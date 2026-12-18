// pause-site.test.mjs — where in its code a cell was when it made a call that asks (`site`, src/ask-site.ts). DISPLAY ONLY:
// it rides the ML_CALL beside the call, is checked in the worker, and lands on the ask the step's event carries; no
// decision reads it. The path under test is the one the offscreen document uses: an ML_CALL naming the client's
// handle, through `onMlCall` and `shMember` to `shRun`/`shPut`, to `raiseAsk`.
//
// The worker's modules under a mocked `chrome` and a fake process host (tests/fake-native-host.mjs).

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { fakeNativeHost } from "./fake-native-host.mjs";

const ROOT = "/w/deadline";
const sync = { shellEnabled: true, shellRoots: [ROOT] };
let native = null;
globalThis.chrome = {
    runtime: {
        id: "test", lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}`,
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
const { openWireClient, serveWireCall, wireClient } = await import("../src/sw/ml-wire-serve.ts");
const { askSiteOf } = await import("../src/ask-site.ts");
const { hostAsks, stepAsks, ASK_DEADLINE_MARGIN_MS, deadlineNote } = await import("../src/sw/sw-asks.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
const { runControllers, sessionTokens, turnByRun } = await import("../src/sw/sw-runs.ts");
const { claimValue, storeFetchedBody, valueHolders } = await import("../src/sw/sw-values.ts");

const SEQ = 4;
const LIMIT = 15_000;
const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html" };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
/** A deadline already inside the margin: the cell is killed before anyone could answer. */
const tooNear = () => ({ at: Date.now() + ASK_DEADLINE_MARGIN_MS - 1000, limitMs: LIMIT });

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

let n = 0;
/**
 * A running run with asks hosted, one file held for it, and a full wire client opened by its step SEQ with `deadline`
 * (or none). `call(member, args)` makes the call as the offscreen document does.
 */
async function cell(deadline, code) {
    const runId = `wire-deadline-${++n}`;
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

/** Deny the card this run raises. */
async function denyCard(runId) {
    for (let i = 0; i < 400; i++) {
        const [k] = [...pendingApprovals.keys()].filter((x) => x.startsWith(`${runId}:`));
        if (k) return resolveApproval(k, { approved: false, source: "user" });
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
const SITE = { line: 2, col: 14, endLine: 3, endCol: 9 };
/** What each member's cell wrote, as the worker holds it for the step. */
const CELL = { "sh.run": 'x = 1\nr = await ml.sh.run(["python3", "x.py"])', "sh.put": 'x = 1\nr = await ml.sh.put("@file:aaaaaaa", "r.pdf")', "sh.read": 'x = 1\nr = await ml.sh.read("a.txt")' };
const CALL = { "sh.run": 'ml.sh.run(["python3", "x.py"])', "sh.put": 'ml.sh.put("@file:aaaaaaa", "r.pdf")', "sh.read": 'ml.sh.read("a.txt")' };

/** The first ask the run's step holds once its card is up. */
async function waitCard(runId) {
    for (let i = 0; i < 400; i++) {
        const [a] = stepAsks(runId, SEQ) ?? [];
        if (a) return a;
        await tick(5);
    }
    throw new Error("no card was raised");
}

// --- the site rides the call to the ask ---

for (const [member, argsOf] of [["sh.run", () => [["python3", "x.py"]]], ["sh.put", (c) => [c.ref, "r.pdf"]]]) {
    test(`${member}: the site of the call is on the ask it raises, while the ask waits`, async () => {
        native = host().onNative;
        const c = await cell(undefined, CELL[member]);
        const site = spanOf(CELL[member], CALL[member]);
        try {
            const p = c.call(member, argsOf(c), site);
            const a = await waitCard(c.runId);
            assert.equal(a.state, "pending");
            assert.deepEqual(a.site, site);
            await denyCard(c.runId);
            await p;
        } finally { c.close(); }
    });

    test(`${member}: a call that sent no site, or a malformed one, raises an ask with no site key`, async () => {
        native = host().onNative;
        for (const site of [undefined, null, "2:14", { line: 0, col: 1, endLine: 1, endCol: 2 }, { line: 1, col: 1.5, endLine: 1, endCol: 2 }, { line: 3, col: 0, endLine: 2, endCol: 4 }, { line: 1, col: 0, endLine: 1 }, { line: 1, col: -1, endLine: 1, endCol: 2 }, [1, 2, 3, 4]]) {
            const c = await cell(undefined, CELL[member]);
            try {
                const p = c.call(member, argsOf(c), site);
                const a = await waitCard(c.runId);
                assert.equal("site" in a, false, JSON.stringify(site));
                await denyCard(c.runId);
                await p;
            } finally { c.close(); }
        }
    });
}

// --- what the worker accepts as a site ---

test("askSiteOf keeps exactly the four numbers of a well-formed span and nothing a sender added", () => {
    assert.deepEqual(askSiteOf({ line: 1, col: 0, endLine: 1, endCol: 5 }), { line: 1, col: 0, endLine: 1, endCol: 5 });
    assert.deepEqual(askSiteOf({ ...SITE, extra: "<b>", __proto__: { x: 1 } }), SITE);
    assert.deepEqual(askSiteOf({ line: 2, col: 5, endLine: 2, endCol: 5 }), { line: 2, col: 5, endLine: 2, endCol: 5 }, "an empty span is well-formed; the reader draws nothing for it");
});

test("askSiteOf refuses a span that is not 1-based lines and non-negative whole columns, ends before it starts, or is absurdly far into a file", () => {
    for (const bad of [undefined, null, 5, "x", [], { line: "1", col: 0, endLine: 1, endCol: 1 }, { line: NaN, col: 0, endLine: 1, endCol: 1 }, { line: 1, col: Infinity, endLine: 1, endCol: 1 },
        { line: 1, col: 0, endLine: 0, endCol: 1 }, { line: 2, col: 5, endLine: 2, endCol: 4 }, { line: 1e9, col: 0, endLine: 1e9, endCol: 1 }, { line: 1, col: 0, endLine: 1, endCol: 1e9 },
        { line: 1.5, col: 0, endLine: 2, endCol: 1 }, { line: 1, col: 0.5, endLine: 1, endCol: 3 }, { line: 1, col: 0, endLine: 1.5, endCol: 3 }, { line: 1, col: 0, endLine: 1, endCol: 2.5 }])
        assert.equal(askSiteOf(bad), undefined, JSON.stringify(bad));
});

// --- the wire hands the member the site, checked, and the plain member nothing ---

test("serveWireCall hands a member that takes a site the checked one, and a malformed one is dropped, never refused", async () => {
    const seen = [];
    const member = { run: (...a) => { seen.push(["run", a]); return 1; }, at: (site, ...a) => { seen.push(["at", site, a]); return 2; } };
    const serve = (site) => serveWireCall({ seq: 1, call: "m", args: ["x"], run: null, ...(site !== undefined ? { site } : {}) }, { run: null, members: { m: member }, later: () => {}, isOpen: () => true, scrub: async (s) => s });
    assert.deepEqual(await serve(SITE), { seq: 1, value: 2 });
    assert.deepEqual(seen.pop(), ["at", SITE, ["x"]]);
    assert.deepEqual(await serve({ line: 0 }), { seq: 1, value: 1 });
    assert.deepEqual(seen.pop(), ["run", ["x"]]);
    assert.deepEqual(await serve(undefined), { seq: 1, value: 1 });
    const plain = { run: () => 3 };
    assert.deepEqual(await serveWireCall({ seq: 1, call: "m", args: [], run: null, site: SITE }, { run: null, members: { m: plain }, later: () => {}, isOpen: () => true, scrub: async (s) => s }), { seq: 1, value: 3 }, "a member with no `at` is called as before");
});

test("a site decides nothing: a gated member refuses or asks a call that carries a valid site exactly as it does the same call without one", async () => {
    for (const [why, verdict] of [["deny", () => ({ deny: "not here" })], ["ask, declined", () => ({ ask: "card-1", decided: Promise.resolve(false) })]]) {
        const ran = [], gated = [], later = [];
        const member = { run: () => { ran.push("run"); return 1; }, at: () => { ran.push("at"); return 2; }, gate: async (args) => { gated.push(args); return verdict(); } };
        const serve = (site) => serveWireCall({ seq: 1, call: "m", args: ["x"], run: null, ...(site !== undefined ? { site } : {}) }, { run: null, members: { m: member }, later: (a) => later.push(a), isOpen: () => true, scrub: async (s) => s });
        const plain = await serve(undefined), sited = await serve(SITE);
        await tick(10);
        assert.deepEqual(sited, plain, `${why}: the same answer with a valid site`);
        assert.deepEqual(gated, [["x"], ["x"]], `${why}: the gate decided both calls`);
        assert.deepEqual(ran, [], `${why}: the member ran neither`);
        assert.equal(later.length, why === "deny" ? 0 : 2, why);
        if (why !== "deny") assert.deepEqual(later[0], later[1], `${why}: and the later answer is the same`);
        else assert.equal("error" in plain, true, "control: the call was refused");
    }
});

// --- the worker checks the span against the code IT holds for the step, and keeps it only for a call of the member that asks ---

const { raiseAsk } = await import("../src/sw/sw-asks.ts");
const { workerRunsStarting } = await import("../src/sw/sw-runs.ts");
const { ensureRunState, dropWorkerTools } = await import("../src/sw/worker-tools.ts");
await (await import("../src/sw/sw-policies.ts")).policiesReady;
const { sheetAsk } = await import("../src/sw/sw-ml-table.ts");
const FACTS = { argv: ["git", "status"], cwd: { path: "/w", inRoot: true }, effects: "unknown", sandboxed: true, placement: "host-sandbox" };

/** Raise one ask for `call` with the span of `needle` in `code`, the worker holding `held` (default: `code`) for the step. */
async function askWith(o) {
    const { code, needle, call, span } = o;
    const held = "held" in o ? o.held : code;   // `held: undefined` is the worker holding nothing
    const runId = `wire-verify-${++n}`;
    const ctl = new AbortController();
    const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, emit: () => {}, stepOf: () => 1, running: () => true, waitMs: 5000, ...(held !== undefined ? { code: () => held } : {}) });
    try {
        const p = raiseAsk(runId, SEQ, { kind: "sh", facts: FACTS, site: { ...(span ?? spanOf(code, needle)), ...(call !== undefined ? { call } : {}) } });
        const a = await waitCard(runId);
        await denyCard(runId);
        await p;
        return a;
    } finally { unhost(); ctl.abort(); }
}

test("a span that is a call of the member that asks, by its written name, is kept", async () => {
    for (const [code, needle] of [['r = await ml.sh.run(["a"])', 'ml.sh.run(["a"])'], ['r = await ml.sh.run (["a"])', 'ml.sh.run (["a"])'], ['r = await ml.sh.run\t(["a"])', 'ml.sh.run\t(["a"])'],
        ['r = await ml.sh.run(\n    ["a"])', 'ml.sh.run(\n    ["a"])'], ['x = 1\nawait ml.sh.run(["a"])', 'ml.sh.run(["a"])']]) {
        const a = await askWith({ code, needle, call: "ml.sh.run" });
        assert.deepEqual(a.site, spanOf(code, needle), JSON.stringify(code));
    }
    for (const [call, code, needle] of [["ml.sh.read", 'ml.sh.read("a")', 'ml.sh.read("a")'], ["ml.sh.put", 'ml.sh.put("f", "p")', 'ml.sh.put("f", "p")'], ["ml.fetch", 'r = ml.fetch("https://a.test/")', 'ml.fetch("https://a.test/")'], ["ml.table", 'df = ml.table("https://docs.google.com/x")', 'ml.table("https://docs.google.com/x")']])
        assert.deepEqual((await askWith({ code, needle, call })).site, spanOf(code, needle), call);
});

test("a span that is anything else draws nothing: an alias, a comment, a string, another call, another member, a near name", async () => {
    const drops = [
        ["an aliased call", 'run = ml.sh.run\nr = await run(["a"])', 'run(["a"])', "ml.sh.run"],
        ["a comment", '# ml.sh.run(["a"])\nr = await ml.sh.run(["a"])', '# ml.sh.run(["a"])', "ml.sh.run"],
        ["a string", 's = "ml.sh.run(1)"\nr = await ml.sh.run(["a"])', '"ml.sh.run(1)"', "ml.sh.run"],
        ["another call around it", 'print(await ml.sh.run(["a"]))', 'print(await ml.sh.run(["a"]))', "ml.sh.run"],
        ["another call beside it", 'x = len("a")\nr = await ml.sh.run(["a"])', 'len("a")', "ml.sh.run"],
        ["another member", 'r = await ml.sh.read("a")', 'ml.sh.read("a")', "ml.sh.run"],
        ["a name that only starts the same", 'r = await ml.sh.runner(["a"])', 'ml.sh.runner(["a"])', "ml.sh.run"],
        ["whitespace Python does not allow before the dot", 'r = await ml .sh.run(["a"])', 'ml .sh.run(["a"])', "ml.sh.run"],
        ["a span that stops short of the call's end", 'r = await ml.sh.run(["a"])', 'ml.sh.run(["a"', "ml.sh.run"],
        ["the name alone", 'r = await ml.sh.run(["a"])', 'ml.sh.run', "ml.sh.run"],
        ["a member that is not the one asking", 'r = await ml.fetch("u")', 'ml.fetch("u")', "ml.sh.run"],
    ];
    for (const [why, code, needle, call] of drops) assert.equal("site" in (await askWith({ code, needle, call })), false, why);
});

test("the worker holds no code for the step, or the ask names no member: no site", async () => {
    const code = 'r = await ml.sh.run(["a"])', needle = 'ml.sh.run(["a"])';
    assert.equal("site" in (await askWith({ code, needle, call: "ml.sh.run", held: undefined })), false, "no code held");
    assert.equal("site" in (await askWith({ code, needle, held: code })), false, "no member named");
    assert.equal("site" in (await askWith({ code, needle, call: "ml.sh.run", held: "x = 1" })), false, "the held code has no such span");
    assert.equal("site" in (await askWith({ code, needle, call: "ml.sh.run", held: 'r = await ml.sh.run(["a"])', span: { line: 1, col: 10, endLine: 9, endCol: 4 } })), false, "a span past the held code");
});

test("a span that is a call of the member but not a whole-number span inside the code is dropped, never kept for the text it would slice: a fractional column, an end past its line", async () => {
    const code = 'x = 1\nr = await ml.sh.run(["a"])', needle = 'ml.sh.run(["a"])';
    const own = spanOf(code, needle);
    assert.deepEqual((await askWith({ code, needle, call: "ml.sh.run" })).site, own, "control: the exact span is kept");
    for (const [why, span] of [["a fractional start column", { ...own, col: own.col + 0.5 }], ["a fractional end column", { ...own, endCol: own.endCol - 0.5 }],
        ["an end column past its line", { ...own, endCol: own.endCol + 5 }], ["a start column past its line", { ...own, col: 99, endCol: 99 }]])
        assert.equal("site" in (await askWith({ code, needle, call: "ml.sh.run", span })), false, why);
    const two = 'ml.sh.run(["a"])\nz = 2';
    assert.equal("site" in (await askWith({ code: two, needle, call: "ml.sh.run", span: { line: 1, col: 0, endLine: 1, endCol: needle.length + 4 } })), false, "an end column past the first line, which would read into the second");
});

test("the code is the worker's own: a span pointing at a comment that reads like the call gains nothing", async () => {
    native = host().onNative;
    const held = 'x = 1\nr = await ml.sh.run(["python3", "x.py"])\n# ml.sh.run(["decoy"])';
    const c2 = await cell(undefined, held);
    try {
        const site = spanOf(held, '# ml.sh.run(["decoy"])');
        const p = c2.call("sh.run", [["python3", "x.py"]], site);
        const a = await waitCard(c2.runId);
        assert.equal("site" in a, false);
        await denyCard(c2.runId);
        await p;
    } finally { c2.close(); }
});

// LIMIT of the facade reading the cell's text from `_ml_src`, a namespace global: it is right only while ONE cell runs per
// kernel (python_exec is refused while another holds the kernel, ASYNC_CALLS.md). If two cells ever shared one, the facade
// would compute a span against the other cell's text. Today that holds even under the cell queue and call handles; it would
// break only under a background Python task interleaving with the next cell, because `_ml_src` names the LATEST cell. The worker checks every span against the code it holds for THIS step,
// so the failure is a DROPPED site, never a box on something that is not a call of the member in this step's code.
test("a site computed against a different cell's text is dropped, or lands on this step's own call of that member, never on anything else", async () => {
    const held = 'a = 1\nr = await ml.sh.run(["a"])\n# note: ml.sh.run(["decoy"])\ns = "ml.sh.run(1)"';
    const other = '\n\nprint(1)\nawait asyncio.sleep(0)\nz = await ml.sh.run(["from the other cell"])\n';
    for (const needle of ['ml.sh.run(["from the other cell"])', "print(1)", "asyncio.sleep(0)"]) {
        const a = await askWith({ code: other, needle, call: "ml.sh.run", held });
        assert.equal("site" in a, false, `dropped: ${needle}`);
    }
    // A span that happens to coincide with this step's own call of the member is that call: the marks are right, by luck.
    const own = spanOf(held, 'ml.sh.run(["a"])');
    const a = await askWith({ code: held, call: "ml.sh.run", held, span: own });
    assert.deepEqual(a.site, own);
    // The held code is the authority on every other position too: none that is not a call of the member is ever kept.
    for (const needle of ['# note: ml.sh.run(["decoy"])', '"ml.sh.run(1)"', "a = 1"]) {
        assert.equal("site" in (await askWith({ code: held, needle, call: "ml.sh.run", held })), false, needle);
    }
});

// --- each member that asks hands the site on, under its own name ---

test("ml.fetch: the site of the call is on the ask it raises, when the cell's code holds an ml.fetch call at that span", async () => {
    native = host().onNative;
    const code = 'x = 1\nr = await ml.fetch("https://a.test/data")', site = spanOf(code, 'ml.fetch("https://a.test/data")');
    const c = await cell(undefined, code);
    workerRunsStarting.add(c.runId);
    ensureRunState(c.runId, 3, () => "https://site.example/report");
    try {
        const p = c.call("fetch", ["https://a.test/data"], site);
        const a = await waitCard(c.runId);
        assert.equal(a.kind, "fetch", "control: the fetch asked");
        assert.deepEqual(a.site, site);
        await denyCard(c.runId);
        await p;
    } finally { c.close(); workerRunsStarting.delete(c.runId); dropWorkerTools(c.runId); }
});

test("ml.table: the sheet ask carries the site of the call, when the cell's code holds an ml.table call at that span", async () => {
    const code = 'x = 1\ndf = ml.table("https://docs.google.com/spreadsheets/d/sheet-id-1/edit")', site = spanOf(code, 'ml.table("https://docs.google.com/spreadsheets/d/sheet-id-1/edit")');
    const runId = `wire-sheet-${++n}`;
    const ctl = new AbortController();
    const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, emit: () => {}, stepOf: () => 1, running: () => true, waitMs: 5000, code: () => code });
    const w = openWireClient({ from: { kind: "offscreen" }, run: runId, realm: "full", step: { seq: SEQ, local: { step: 1, seq: SEQ } } });
    try {
        const p = sheetAsk(wireClient(w.handle), runId, "sheet-id-1", "https://docs.google.com/spreadsheets/d/sheet-id-1/edit", { ...site, call: "ml.table" });
        const a = await waitCard(runId);
        assert.equal(a.kind, "sheet", "control: the sheet asked");
        assert.deepEqual(a.site, site);
        await denyCard(runId);
        await assert.rejects(p, (e) => e.code === "Denied");
    } finally { w.close(); unhost(); ctl.abort(); }
});
