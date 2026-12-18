// redteam-ask-site-worker.test.mjs — what a cell that forges ML_CALL.site must NOT get (#2432, ui/ask-site): no change to
// what is asked, judged, granted or refused; no box on text that is not a call of the asking member; no site on another
// step's or run's code, on a card, on the cell's answer, or in either export. Worker path under a mocked `chrome` and
// tests/fake-native-host.mjs (the one tests/pause-site.test.mjs drives).

import "./stub-css.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { fakeNativeHost } from "./fake-native-host.mjs";

const ROOT = "/w/deadline";
const sync = { shellEnabled: true, shellRoots: [ROOT] };
const wireSent = [];
let native = null;
globalThis.chrome = {
    runtime: {
        id: "test", lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}`,
        sendMessage: async (m) => { wireSent.push(m); },
        connectNative: (name) => {
            const onMsg = [], onDisc = [];
            let closed = false;
            const close = (why) => { if (closed) return; closed = true; setTimeout(() => { globalThis.chrome.runtime.lastError = { message: why }; for (const f of onDisc) f(); globalThis.chrome.runtime.lastError = undefined; }, 0); };
            const end = { send: (m) => { if (!closed) setTimeout(() => { for (const f of onMsg) f(JSON.parse(JSON.stringify(m))); }, 0); }, close };
            const receive = native ? native(name, end) : null;
            if (!receive) close("Specified native messaging host not found.");
            return { name, postMessage: (m) => { if (closed) throw new Error("disconnected"); receive?.(JSON.parse(JSON.stringify(m))); }, disconnect: () => { closed = true; }, onMessage: { addListener: (f) => onMsg.push(f) }, onDisconnect: { addListener: (f) => onDisc.push(f) } };
        },
    },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}), ...sync }), set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
};
const { IDBFactory, IDBKeyRange } = await import("fake-indexeddb");
globalThis.indexedDB ??= new IDBFactory();
globalThis.IDBKeyRange ??= IDBKeyRange;
const { onMlCall } = await import("../src/sw/sw-ml-wire.ts");
const { openWireClient } = await import("../src/sw/ml-wire-serve.ts");
const { hostAsks, stepAsks, raiseAsk } = await import("../src/sw/sw-asks.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
const { runControllers, sessionTokens, turnByRun } = await import("../src/sw/sw-runs.ts");
const { claimValue, storeFetchedBody, valueHolders } = await import("../src/sw/sw-values.ts");

const SEQ = 4;
const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html" };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/**
 * The fake host, which also takes a put: `hello` offers `put`, and a `put` reports a file already there (which always
 * asks); `discard` is answered. Every call it is sent is in `calls`.
 */
function host() {
    const base = fakeNativeHost();
    const calls = [];
    return {
        calls,
        onNative: (name, e) => {
            const inner = base.onNative(name, { close: e.close, send: (m) => e.send(m?.value?.protocol !== undefined ? { ...m, value: { ...m.value, put: { max: 1 << 20 } } } : m) });
            if (!inner) return inner;
            return (msg) => {
                calls.push(msg);
                const { seq, call, args = {} } = msg;
                if (call === "put") return e.send({ seq, value: { id: "put1", path: `${args.cwd}/${args.path}`, root: args.cwd, rel: args.path, exists: true, existingSize: 5, size: args.size, tilde: [] } });
                if (call === "discard") return e.send({ seq, value: {} });
                inner(msg);
            };
        },
    };
}

/** One fake host for the whole file: the worker reuses its native port across runs, so every run talks to this one. */
let sharedHost = null;
function shared() {
    if (!sharedHost) { sharedHost = host(); native = sharedHost.onNative; }
    return sharedHost;
}

let n = 0;
/**
 * A running run with asks hosted, one file held for it, and a full wire client opened by its step SEQ.
 * `call(member, args, site)` makes the call as the offscreen document does.
 */
async function cell(deadline, code) {
    const runId = `rt-ask-site-${++n}`;
    const ctl = new AbortController();
    runControllers.set(runId, ctl);
    turnByRun.set(runId, () => ({ origin: {} }));
    const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, emit: () => {}, stepOf: () => 1, running: () => true, waitMs: 5000, ...(code !== undefined ? { code: () => code } : {}) });
    const bytes = Uint8Array.from({ length: 50 }, (_, i) => i);
    const key = await storeFetchedBody({ bytes, format: "text" }, `file ${runId}`);
    claimValue(key, runId);
    for (let i = 0; i < 100 && !(await valueHolders(key))?.includes(runId); i++) await tick(5);
    const file = sessionTokens(runId).files.note({ id: "aaaaaaa", name: "r.pdf", type: "application/pdf", bytes: bytes.length, pages: 1, read: 1, turn: 1, doc: key, data: key, sha256: createHash("sha256").update(bytes).digest("hex"), chars: 0 });
    const w = openWireClient({ from: { kind: "offscreen" }, run: runId, realm: "full", step: { seq: SEQ, local: { step: 1, seq: SEQ } }, ...(deadline ? { deadline } : {}) });
    let seq = 0;
    const call = (member, args, site) => new Promise((res) => onMlCall({ type: "ML_CALL", client: w.handle, run: runId, seq: ++seq, call: member, args, ...(site !== undefined ? { site } : {}) }, OFFSCREEN, res));
    const close = () => { w.close(); unhost(); ctl.abort(); runControllers.delete(runId); turnByRun.delete(runId); };
    return { runId, ref: `@file:${file.id}`, call, close };
}

/** The pending card this run raised: its descriptor and its approval key. */
async function cardOf(runId) {
    for (let i = 0; i < 400; i++) {
        const [k] = [...pendingApprovals.keys()].filter((x) => x.startsWith(`${runId}:`));
        if (k) return { key: k, descriptor: pendingApprovals.get(k).descriptor };
        await tick(5);
    }
    throw new Error("no card was raised");
}

/** The pending ask the run's step holds once its card is up (the last of the step's asks). */
async function waitCard(runId, seq = SEQ) {
    for (let i = 0; i < 400; i++) {
        const list = stepAsks(runId, seq) ?? [];
        const a = list[list.length - 1];
        if (a?.state === "pending") return a;
        await tick(5);
    }
    throw new Error("no card was raised");
}

/** The span of `needle` in `code` (1-based lines, 0-based columns, the end exclusive). */
function spanOf(code, needle) {
    const at = (i) => { const b = code.slice(0, i).split("\n"); return { line: b.length, col: b[b.length - 1].length }; };
    const i = code.indexOf(needle);
    assert.ok(i >= 0, needle);
    const a = at(i), z = at(i + needle.length);
    return { line: a.line, col: a.col, endLine: z.line, endCol: z.col };
}

/** One `sh.run` call through the real wire with `site`, answering its card with `outcome` ("deny" | "approve"). */
async function shRunTrial(site, outcome) {
    const h = shared();
    const from = h.calls.length;
    const c = await cell(undefined, RUN_CODE);
    try {
        const p = c.call("sh.run", RUN_ARGS, site);
        const a = await waitCard(c.runId);
        const card = await cardOf(c.runId);
        resolveApproval(card.key, { approved: outcome === "approve", source: "user" });
        const answer = await p;
        const finalAsk = stepAsks(c.runId, SEQ)?.slice(-1)[0];
        // The host's own sequence numbers and process ids differ per trial; everything the worker sent is compared.
        const calls = JSON.parse(JSON.stringify(h.calls.slice(from)).replaceAll(c.runId, "R").replace(/"id":"c\d+"/g, '"id":"c"').replace(/"seq":\d+/g, '"seq":0').replace(/"ptr":"out:\d+"/g, '"ptr":"out:0"'));
        return { runId: c.runId, ask: a, finalAsk, descriptor: card.descriptor, answer, calls };
    } finally { c.close(); }
}

const RUN_CODE = 'x = 1\nr = await ml.sh.run(["python3", "x.py"])';
const RUN_CALL = 'ml.sh.run(["python3", "x.py"])';
const RUN_ARGS = [["python3", "x.py"]];
const OWN = spanOf(RUN_CODE, RUN_CALL);
/** What a trial decided and showed, with the one random ask id and the start time masked. */
const canonAsk = (a) => { const { site: _site, ...rest } = a; return JSON.stringify({ ...rest, id: "A", raisedAt: 0 }); };
const canonDesc = (d, runId) => JSON.stringify({ ...d, key: d.key.replace(runId, "R").replace(/a[0-9a-f]{24}/g, "A"), runId: "R", askId: "A", ts: 0 });
/** An answer with the random tool-value tokens and the wall-clock timings masked. */
const canonAnswer = (a) => JSON.stringify(a).replace(/@tool:[0-9a-f]+/g, "@tool:T").replace(/"(durationMs|waitedMs)":\d+/g, '"$1":0');

// --- a forged site decides nothing: the same ask, facts, card, native calls and outcome as no site at all ---

const HOSTILE = [
    ["absent", undefined], ["null", null], ["a string", "ml.sh.run(1)"], ["a number", 42], ["true", true], ["false", false],
    ["an array", [1, 2, 3, 4]], ["an empty object", {}], ["missing endCol", { line: 2, col: 14, endLine: 2 }],
    ["line 0", { line: 0, col: 0, endLine: 2, endCol: 4 }], ["line negative", { line: -1, col: 0, endLine: 2, endCol: 4 }],
    ["line past the limit", { line: 100_001, col: 0, endLine: 100_001, endCol: 1 }], ["line huge", { line: 1e9, col: 0, endLine: 1e9, endCol: 1 }],
    ["col negative", { line: 2, col: -1, endLine: 2, endCol: 38 }], ["col past the limit", { line: 2, col: 0, endLine: 2, endCol: 1_000_001 }],
    ["col huge", { line: 2, col: 0, endLine: 2, endCol: 1e9 }], ["fractional line", { line: 2.5, col: 0, endLine: 3, endCol: 1 }],
    ["fractional col", { line: 2, col: 14.5, endLine: 2, endCol: 38 }], ["NaN line", { line: NaN, col: 0, endLine: 2, endCol: 38 }],
    ["Infinity col", { line: 2, col: 14, endLine: 2, endCol: Infinity }], ["unsafe integer", { line: 2, col: 0, endLine: 2, endCol: Number.MAX_SAFE_INTEGER + 2 }],
    ["string numbers", { line: "2", col: "14", endLine: "2", endCol: "38" }], ["end before start", { line: 2, col: 20, endLine: 2, endCol: 16 }],
    ["end line before start", { line: 2, col: 14, endLine: 1, endCol: 38 }], ["span past the code", { line: 3, col: 0, endLine: 3, endCol: 4 }],
    ["span past its line", { line: 2, col: 14, endLine: 2, endCol: 999 }], ["a function", () => OWN],
    ["prototype-carried numbers", JSON.parse('{"__proto__":{"line":2,"col":10,"endLine":2,"endCol":31}}')],
    ["a constructor object", JSON.parse('{"constructor":{"line":2,"col":10,"endLine":2,"endCol":31}}')],
    ["toString as a number", { line: 2, col: "toString", endLine: 2, endCol: 38 }],
];
const VALID_WITH_EXTRAS = [
    ["a valid span with extra keys", { ...OWN, extra: "<img src=x onerror=alert(1)>", n: '"><img src=x>', of: "<script>", call: "ml.fetch" }],
    ["a valid span carrying an own __proto__ key", JSON.parse(JSON.stringify({ ...OWN, __proto__: { polluted: true } }))],
];

test("R1: a forged or hostile site is judged, carded, run and answered exactly like a call that sent none, and a valid one with extra keys rides only its four numbers", async () => {
    await shRunTrial(undefined, "deny"); // the first call opens the shared host's port; the control that compares trials is the warm one
    const controlDeny = await shRunTrial(undefined, "deny");
    assert.equal(controlDeny.finalAsk.state, "denied", "control: the card was denied");
    assert.equal("site" in controlDeny.ask, false, "control: no site kept");
    const controlApprove = await shRunTrial(undefined, "approve");
    assert.equal(controlApprove.answer.error, undefined, "control: the approved call ran");
    for (const [why, site] of HOSTILE) {
        const t = await shRunTrial(site, "deny");
        assert.equal("site" in t.ask, false, `no site on the ask for ${why}`);
        assert.equal(canonAsk(t.ask), canonAsk(controlDeny.ask), `same ask for ${why}`);
        assert.equal(canonDesc(t.descriptor, t.runId), canonDesc(controlDeny.descriptor, controlDeny.runId), `same card for ${why}`);
        assert.equal(canonAnswer(t.answer), canonAnswer(controlDeny.answer), `same refusal for ${why}`);
        assert.deepEqual(t.calls, controlDeny.calls, `same native calls for ${why}`);
    }
    // A valid site (with or without extras a cell appended) changes nothing either, and keeps exactly the four numbers.
    for (const [why, site] of [["a valid span", OWN], ...VALID_WITH_EXTRAS]) {
        for (const outcome of ["deny", "approve"]) {
            const control = outcome === "deny" ? controlDeny : controlApprove;
            const t = await shRunTrial(site, outcome);
            assert.deepEqual(t.ask.site, OWN, `kept as the four numbers: ${why}`);
            assert.deepEqual(Object.keys(t.ask.site).sort(), ["col", "endCol", "endLine", "line"], `exactly four keys: ${why}`);
            assert.equal(canonAsk(t.ask), canonAsk(control.ask), `same ask: ${why} (${outcome})`);
            assert.equal(canonDesc(t.descriptor, t.runId), canonDesc(control.descriptor, control.runId), `same card: ${why} (${outcome})`);
            assert.equal(canonAnswer(t.answer), canonAnswer(control.answer), `same answer: ${why} (${outcome})`);
            assert.deepEqual(t.calls, control.calls, `same native calls: ${why} (${outcome})`);
        }
    }
    assert.equal(({}).polluted, undefined, "no prototype was polluted");
});

test("R2: the kept site is on the ask's own entry only: not on the card, the facts, the cell's answer, or any wire message to the cell", async () => {
    shared();
    wireSent.length = 0;
    const c = await cell(undefined, RUN_CODE);
    try {
        const p = c.call("sh.run", RUN_ARGS, { ...OWN, n: '"><img src=x>', of: "<script>", extra: "x", call: "ml.fetch" });
        const a = await waitCard(c.runId);
        assert.deepEqual(a.site, OWN, "the ask carries the four numbers alone");
        const card = await cardOf(c.runId);
        assert.equal(/"site"|"endLine"|"endCol"|site-box/.test(JSON.stringify(card.descriptor)), false, "the card names no site");
        assert.equal(/"site"|"endLine"|"endCol"|site-box/.test(JSON.stringify(Object.keys(a.facts))), false, "the facts name no site");
        resolveApproval(card.key, { approved: false, source: "user" });
        const answer = await p;
        assert.equal(/"site"|"endLine"|"endCol"|site-box/.test(JSON.stringify(answer)), false, "the answer to the cell names no site");
        await tick(10);
        assert.equal(wireSent.some((m) => m.type === "ML_ANSWER"), false, "no later wire answer was sent to the cell for a member with no gate");
        assert.equal(/"site"|endLine|endCol/.test(JSON.stringify(wireSent)), false, "no wire message names a site");
    } finally { c.close(); }
    // raiseAsk directly, with extras on a valid span, keeps the four numbers alone too.
    const runId = `rt-ask-site-direct-${++n}`;
    const ctl = new AbortController();
    const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, emit: () => {}, stepOf: () => 1, running: () => true, waitMs: 5000, code: () => RUN_CODE });
    try {
        const p = raiseAsk(runId, SEQ, { kind: "sh", facts: { argv: ["x"] }, site: { ...OWN, call: "ml.sh.run", n: 1, of: 2, extra: "<b>" } });
        const a = await waitCard(runId);
        assert.deepEqual(a.site, OWN);
        assert.deepEqual(Object.keys(a.site).sort(), ["col", "endCol", "endLine", "line"]);
        const card = await cardOf(runId);
        resolveApproval(card.key, { approved: false, source: "user" });
        await p;
    } finally { unhost(); ctl.abort(); }
});

// --- a span is kept only on a call the cell's own code makes, not on text that merely spells one ---
// `site` is display only, but a box on text that is not the asking call misleads the person at the moment they approve.

const raise = raiseAsk;
const FACTS = { argv: ["git", "status"], cwd: { path: "/w", inRoot: true }, effects: "unknown", sandboxed: true, placement: "host-sandbox" };

/** Raise one ask for `call` with `span` in `code` (the worker holding `code` for the step); return whether a site was kept. */
async function keptWith(code, span, call) {
    const runId = `rt-ask-site-span-${++n}`;
    const ctl = new AbortController();
    const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, emit: () => {}, stepOf: () => 1, running: () => true, waitMs: 5000, code: () => code });
    try {
        const p = raise(runId, SEQ, { kind: "sh", facts: FACTS, site: { ...span, call } });
        const a = await waitCard(runId);
        const card = await cardOf(runId);
        resolveApproval(card.key, { approved: false, source: "user" });
        await p;
        return "site" in a ? a.site : undefined;
    } finally { unhost(); ctl.abort(); }
}

/** Every forged span in `rows` (code, needle, call, why) must come back with no site. */
async function assertAllDropped(rows) {
    const kept = [];
    for (const [why, code, needle, call] of rows) {
        const span = spanOf(code, needle);
        if (await keptWith(code, span, call)) kept.push(`${why}: kept ${JSON.stringify(span)}`);
    }
    assert.deepEqual(kept, [], `forged spans not dropped:\n${kept.join("\n")}`);
}

test("R3a (red): a forged span on `ml.sh.run(...)` inside a comment is dropped", async () => {
    const N = 'ml.sh.run(["a"])';
    await assertAllDropped([
        ["whole-line comment, text after `# `", `x = 1\n# ${N}`, N, "ml.sh.run"],
        ["whole-line comment, no space after `#`", `x = 1\n#${N}`, N, "ml.sh.run"],
        ["inline comment after code", `x = 1  # ${N}\nr = 2`, N, "ml.sh.run"],
        ["comment beside the cell's own call of the same member", `r = await ml.sh.run(["b"])  # ${N}`, N, "ml.sh.run"],
        ["comment beside another member's call", `r = await ml.sh.read("b")  # ${N}`, N, "ml.sh.run"],
        ["comment at the end of a multiline block", `if True:\n    pass\n# ${N}`, N, "ml.sh.run"],
    ]);
});

test("R3b (red): a forged span on `ml.sh.run(...)` inside a string literal is dropped, in every string form", async () => {
    const N1 = "ml.sh.run(['a'])", N2 = "ml.sh.run(1)";
    await assertAllDropped([
        ["single-quoted", `s = '${N1}'`, N1, "ml.sh.run"],
        ["double-quoted", `s = "${N2}"`, N2, "ml.sh.run"],
        ["triple-single, one line", `s = '''${N2}'''`, N2, "ml.sh.run"],
        ["triple-double, one line", `s = """${N2}"""`, N2, "ml.sh.run"],
        ["triple-single, own line", `s = '''\n${N1}\n'''`, N1, "ml.sh.run"],
        ["triple-double, own line", `s = """\n${N1}\n"""`, N1, "ml.sh.run"],
        ["raw string", `s = r"${N2}"`, N2, "ml.sh.run"],
        ["byte string", `s = b"${N2}"`, N2, "ml.sh.run"],
        ["f-string braces", `s = f"{${N2}}"`, N2, "ml.sh.run"],
        ["concatenated literal", `s = "x" "${N2}"`, N2, "ml.sh.run"],
        ["a string beside the cell's own call", `s = "${N2}"\nr = await ml.sh.run(["b"])`, N2, "ml.sh.run"],
        ["a module docstring", `"""\n${N1}\n"""\nx = 1`, N1, "ml.sh.run"],
    ]);
});

test("R3c (red): a forged span on text that spells the call inside a longer identifier or another object's attribute is dropped", async () => {
    await assertAllDropped([
        ["after an identifier character (xml.sh.run)", "xml.sh.run(1)", "ml.sh.run(1)", "ml.sh.run"],
        ["after an identifier character (foo_ml.sh.run)", "foo_ml.sh.run(1)", "ml.sh.run(1)", "ml.sh.run"],
        ["after a digit (a1ml.sh.run)", "a1ml.sh.run(1)", "ml.sh.run(1)", "ml.sh.run"],
        ["after a unicode identifier (éml.sh.run)", "éml.sh.run(1)", "ml.sh.run(1)", "ml.sh.run"],
        ["after another object's dot (obj.ml.sh.run)", "obj.ml.sh.run(1)", "ml.sh.run(1)", "ml.sh.run"],
        ["after a chain of attributes (a.b.ml.sh.run)", "a.b.ml.sh.run(1)", "ml.sh.run(1)", "ml.sh.run"],
        ["after a subscript (a[0].ml.sh.run)", "a[0].ml.sh.run(1)", "ml.sh.run(1)", "ml.sh.run"],
        ["after self (self.ml.sh.run)", "self.ml.sh.run(1)", "ml.sh.run(1)", "ml.sh.run"],
    ]);
});

test("R4: a site is checked against the code of the step and the run that raise the ask: another step's or run's span is dropped, and each step's event carries only its own site", async () => {
    const codeA = 'r = await ml.sh.run(["a"])';
    const codeB = 'z = 0\nr = await ml.sh.run(["b"])';
    const spanA = spanOf(codeA, 'ml.sh.run(["a"])');
    const spanB = spanOf(codeB, 'ml.sh.run(["b"])');
    assert.equal(spanA.line, 1);
    assert.equal(spanB.line, 2);
    const events = [];
    const runId = `rt-ask-site-steps-${++n}`;
    const ctl = new AbortController();
    const unhost = hostAsks({
        runId, unattended: false, routing: "ui", signal: ctl.signal, waitMs: 5000, stepOf: (s) => s, running: () => true,
        emit: (seq, asks) => events.push({ seq, asks: asks.map((a) => ({ id: a.id, site: a.site })) }),
        code: (seq) => (seq === 1 ? codeA : seq === 2 ? codeB : undefined),
    });
    try {
        // Step 2 forging step 1's span (its line 1 is not step 2's text) and step 1 forging step 2's (line 2 does not exist in step 1).
        const p2bad = raise(runId, 2, { kind: "sh", facts: FACTS, site: { ...spanA, call: "ml.sh.run" } });
        const a2bad = await waitCard(runId, 2);
        assert.equal("site" in a2bad, false, "step 2 does not keep step 1's span");
        resolveApproval((await cardOf(runId)).key, { approved: false, source: "user" });
        await p2bad;
        const p1bad = raise(runId, 1, { kind: "sh", facts: FACTS, site: { ...spanB, call: "ml.sh.run" } });
        const a1bad = await waitCard(runId, 1);
        assert.equal("site" in a1bad, false, "step 1 does not keep step 2's span");
        resolveApproval((await cardOf(runId)).key, { approved: false, source: "user" });
        await p1bad;
        // Each step's own span is kept, and each emitted event carries only that step's asks and sites.
        events.length = 0;
        const p1 = raise(runId, 1, { kind: "sh", facts: FACTS, site: { ...spanA, call: "ml.sh.run" } });
        const a1 = await waitCard(runId, 1);
        const k1 = (await cardOf(runId)).key;
        const p2 = raise(runId, 2, { kind: "sh", facts: FACTS, site: { ...spanB, call: "ml.sh.run" } });
        const a2 = await waitCard(runId, 2);
        const k2 = [...pendingApprovals.keys()].find((k) => k.startsWith(`${runId}:`) && k !== k1);
        assert.deepEqual(a1.site, spanA);
        assert.deepEqual(a2.site, spanB);
        const ev1 = events.filter((e) => e.seq === 1), ev2 = events.filter((e) => e.seq === 2);
        assert.ok(ev1.length && ev2.length, "both steps emitted");
        for (const e of ev1) {
            assert.ok(e.asks.some((x) => x.id === a1.id), "step 1's event names step 1's new ask");
            assert.equal(e.asks.some((x) => x.id === a2.id), false, "step 1's event names no ask of step 2");
            for (const x of e.asks) if (x.site !== undefined) assert.deepEqual(x.site, spanA, "step 1's event carries only step 1's site");
        }
        for (const e of ev2) {
            assert.ok(e.asks.some((x) => x.id === a2.id), "step 2's event names step 2's new ask");
            assert.equal(e.asks.some((x) => x.id === a1.id), false, "step 2's event names no ask of step 1");
            for (const x of e.asks) if (x.site !== undefined) assert.deepEqual(x.site, spanB, "step 2's event carries only step 2's site");
        }
        resolveApproval(k2, { approved: false, source: "user" });
        resolveApproval(k1, { approved: false, source: "user" });
        await Promise.all([p1, p2]);
    } finally { unhost(); ctl.abort(); }
    // A different run's code never vouches for this run's site.
    const codeY = 'q = 0\nr = await ml.sh.run(["y"])';
    const spanY = spanOf(codeY, 'ml.sh.run(["y"])');
    const runY = `rt-ask-site-runy-${++n}`;
    const ctlY = new AbortController();
    const unhostY = hostAsks({ runId: runY, unattended: false, routing: "ui", signal: ctlY.signal, emit: () => {}, stepOf: () => 1, running: () => true, waitMs: 5000, code: () => codeA });
    try {
        const p = raise(runY, SEQ, { kind: "sh", facts: FACTS, site: { ...spanY, call: "ml.sh.run" } });
        const a = await waitCard(runY);
        assert.equal("site" in a, false, "another run's span is dropped");
        resolveApproval((await cardOf(runY)).key, { approved: false, source: "user" });
        await p;
    } finally { unhostY(); ctlY.abort(); }
});

// --- the site is for the sidebar step card: neither export carries it ---

const { sessionToJson, serializeSessionJson } = await import("../src/sidebar/export/export-json.ts");
const { serializeSession, sessionToHtml } = await import("../src/sidebar/export/export.ts");

/** Every object key anywhere under `v`. */
function keysUnder(v, out = []) {
    if (Array.isArray(v)) { for (const x of v) keysUnder(x, out); }
    else if (v && typeof v === "object") { for (const [k, x] of Object.entries(v)) { out.push(k); keysUnder(x, out); } }
    return out;
}

test("R5: no export (JSON, Markdown, HTML) carries a site or anything drawn from it", async () => {
    const SITE = { line: 424_242, col: 313_131, endLine: 424_242, endCol: 535_353 };
    const code = 'r = await ml.sh.run(["echo", "hi"])';
    const facts = { argv: ["echo", "hi"], program: { path: "/bin/echo", inRoot: false }, cwd: { path: "/w", inRoot: true }, env: { set: [], free: true }, secrets: [], paths: [], repo: null, repoConfigRunsCode: false, effects: [], described: true, why: [], runner: false, mode: "host", sandboxed: true, placement: "host-sandbox" };
    const s = {
        hash: "rt-export", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 2, status: "ok", turns: [], task: "go",
        answers: [{ text: "done", ts: 9, atStep: 1, status: "ok" }],
        steps: [{
            step: 1, seq: 1, ts: 1, tool: "python_exec", arguments: { code }, result: "ok",
            renderIn: { type: "python-in", mode: "script", code },
            asks: [
                { id: "a0123456789abcdef01234567", kind: "sh", facts, state: "allowed", raisedAt: 1, answeredAt: 2, site: SITE },
                { id: "a1123456789abcdef01234567", kind: "sh", facts, state: "pending", raisedAt: 3, site: SITE },
            ],
        }],
    };
    const doc = sessionToJson(s);
    assert.equal(keysUnder(doc).includes("site"), false, "the JSON export document has no site key");
    const json = serializeSessionJson(s);
    for (const sentinel of ["424242", "313131", "535353"]) assert.equal(json.includes(sentinel), false, `the JSON export text does not carry ${sentinel}`);
    assert.equal(doc.session.steps[0].asks.length, 2, "positive control: the asks are exported");
    const { md } = serializeSession(s);
    const html = sessionToHtml(s, "run");
    assert.equal(md.includes(code), true, "positive control: the markdown export shows the cell's code");
    const htmlText = html.replace(/<[^>]*>/g, "");
    assert.equal(htmlText.includes("ml.sh.run"), true, "positive control: the html export shows the cell's code");
    for (const [what, text] of [["markdown", md], ["html", html]]) {
        for (const needle of ["site", "endLine", "endCol", "site-box", "pause-badge", "424242", "313131", "535353"]) assert.equal(text.includes(needle), false, `the ${what} export does not carry ${needle}`);
    }
});
