// pause-site.test.mjs — where in its code a cell was when it made a call that asks (`site`, src/ask-site.ts). DISPLAY ONLY:
// it rides the ML_CALL beside the call, is checked in the worker, and lands on the ask the step's event carries; no
// decision reads it. The path under test is the one the offscreen document uses: an ML_CALL naming the client's
// handle, through `onMlCall` and `shMember` to `shRun`/`shPut`, to `raiseAsk`.
//
// The worker's modules under a mocked `chrome` and a fake process host (tests/fake-native-host.mjs).

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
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

// --- which code a site is checked against: a python_exec step's, and no other kind's ---
// Only Python cells have a site rule (the tokens are Python's). A JS sandbox step carries `arguments.js`, and a JS site
// would need a JS rule first, so any other step's code is not handed to the check at all, even one that has a `code`.

test("cellCodeOf hands the check a python_exec step's code, and nothing for any other step, even one carrying a `code` argument", async () => {
    const { cellCodeOf } = await import("../src/ask-site.ts");
    const code = 'r = await ml.sh.run(["a"])';
    assert.equal(cellCodeOf({ tool: "python_exec", arguments: { code } }), code);
    for (const ev of [{ tool: "exec", arguments: { code } }, { tool: "exec", arguments: { js: code } }, { tool: "run_js", arguments: { code } }, { tool: "python_exec", arguments: { code: 5 } }, { tool: "python_exec" }, undefined])
        assert.equal(cellCodeOf(ev), undefined, JSON.stringify(ev));
});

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

test("the call is found by the code's own tokens: a call over several lines, with `)` in a string, a comment and nested brackets, keeps its site", async () => {
    const code = 'r = await ml.sh.run(\n    ["a", ")"],  # a ) here\n    cwd=str((1, 2)),\n)\nz = 1';
    const needle = 'ml.sh.run(\n    ["a", ")"],  # a ) here\n    cwd=str((1, 2)),\n)';
    assert.deepEqual((await askWith({ code, needle, call: "ml.sh.run" })).site, spanOf(code, needle));
});

test("by the tokens, these are not the call and draw nothing: a span ending at a bracket inside the call, a call inside an f-string, spaces around the dots, a name continued over a line", async () => {
    const drops = [
        ["a span ending at a `)` inside the call", 'r = await ml.sh.run(f(x))', 'ml.sh.run(f(x)'],
        // DECIDED: an f-string is one token, so a real call inside its braces is dropped. A false drop is the safe side
        // for a display hint: the card still shows and is still answered; only the marks are missing.
        ["a call inside an f-string's braces", "r = f\"{await ml.sh.run(['a'])}\"", "ml.sh.run(['a'])"],
        // Python allows both; the tokens read neither as the member's written name, so both are dropped, pinned here.
        ["spaces around the dots", 'r = await ml . sh . run(["a"])', 'ml . sh . run(["a"])'],
        ["a name continued over a line", 'r = await ml.sh.\\\nrun(["a"])', 'ml.sh.\\\nrun(["a"])'],
    ];
    for (const [why, code, needle] of drops) assert.equal("site" in (await askWith({ code, needle, call: "ml.sh.run" })), false, why);
});

test("the token after the member's name must be `(`: a span from the name over an assignment or a comma, ending at a later call's `)`, is dropped", async () => {
    const call = "ml.sh.run";
    // The control: the same names written as a call keep the site, so the drop below is the `(` check and nothing else.
    assert.deepEqual((await askWith({ code: "ml.sh.run(f(x))", span: { line: 1, col: 0, endLine: 1, endCol: 15 }, call })).site, { line: 1, col: 0, endLine: 1, endCol: 15 });
    assert.equal("site" in (await askWith({ code: "ml.sh.run = f(x)", span: { line: 1, col: 0, endLine: 1, endCol: 16 }, call })), false, "the name, `=`, then a call");
    assert.equal("site" in (await askWith({ code: "g(ml.sh.run, f(x))", span: { line: 1, col: 2, endLine: 1, endCol: 17 }, call })), false, "the name, `,`, then a call");
});

test("a span must start ON the member's name: one column early, in the indentation before the call, is dropped", async () => {
    const code = "if x:\n    ml.sh.run(a)", call = "ml.sh.run";
    assert.deepEqual((await askWith({ code, span: { line: 2, col: 4, endLine: 2, endCol: 16 }, call })).site, { line: 2, col: 4, endLine: 2, endCol: 16 }, "the exact span is kept");
    assert.equal("site" in (await askWith({ code, span: { line: 2, col: 3, endLine: 2, endCol: 16 }, call })), false, "one column early");
});

test("a column past its own line's end is dropped, even where that offset lands on the call on the next line", async () => {
    // Line 1 is five characters; column 10 on it, counted on through the newline, is where line 2's call starts.
    const code = "x = 1\nr = ml.sh.run(a)", call = "ml.sh.run";
    assert.deepEqual((await askWith({ code, span: { line: 2, col: 4, endLine: 2, endCol: 16 }, call })).site, { line: 2, col: 4, endLine: 2, endCol: 16 }, "the call in its own line's columns is kept");
    assert.equal("site" in (await askWith({ code, span: { line: 1, col: 10, endLine: 1, endCol: 22 }, call })), false, "line-1 columns running onto line 2");
});

test("code the tokens cannot account for (an unterminated string anywhere in the cell) keeps no site", async () => {
    const code = 'r = await ml.sh.run(["a"])\ns = "never closed', needle = 'ml.sh.run(["a"])';
    assert.equal("site" in (await askWith({ code, needle, call: "ml.sh.run" })), false);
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

test("ml.table through its member: a worker run's Sheet read raises its ask with the site of the call", async () => {
    native = host().onNative;
    const url = "https://docs.google.com/spreadsheets/d/sheet-id-2/edit";
    const code = `x = 1\ndf = await ml.table("${url}")`, site = spanOf(code, `ml.table("${url}")`);
    const c = await cell(undefined, code);
    workerRunsStarting.add(c.runId);
    ensureRunState(c.runId, 3, () => "https://site.example/report");
    try {
        const p = c.call("table", [url], site);
        const a = await waitCard(c.runId);
        assert.equal(a.kind, "sheet", "control: the read asked for the Sheet");
        assert.deepEqual(a.site, site);
        await denyCard(c.runId);
        await p;
    } finally { c.close(); workerRunsStarting.delete(c.runId); dropWorkerTools(c.runId); }
});

// --- a continued turn of a run: the site is checked against the code of the step's own raw seq ---
// Under the real bundle (`dist/background.js` in node:vm, tests/helpers.js `loadBackground`): the run's second turn
// numbers its steps past the first turn's (`seqBase`), and sw-run-host.ts looks the step's code up by the raw seq.

{
const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const SITE_URL = "https://site.example/page";
const PAGE = { url: "chrome-extension://test/sidebar/chat.html" };
const OFFSCREEN_DOC = { ...OFFSCREEN, origin: "chrome-extension://test" };
const T = { timeout: 60000 };
/** Waits until `done()` holds, for at most `cap` macrotasks. */
async function until(done, cap = 8000) { for (let i = 0; i < cap && !done(); i++) await tick(); return done(); }

const URL_OF = (n) => `https://a.test/${n}`;
const CALL = (n) => `ml.fetch("${URL_OF(n)}")`;
/** The cell the first turn runs: no call of ours in it. */
const FIRST = "x = 1";
/** Turn two's first cell: a call of ml.fetch is NOT at the span the second cell's call is at. */
const SECOND_A = `y = 2\nz = 3\nw = 4`;
/** Turn two's second cell: holds its ml.fetch call where the first cell of the turn holds no call. */
const SECOND_B = `a = 1\nr = await ${CALL("b")}`;

test("in a turn that continues a run (seqBase past the first turn's steps), a site is kept against the code of its own step and dropped against another step's", T, async () => {
    // Turn one has one python_exec step (raw seq 1), so turn two's steps are seqs 2 and 3 over raw 1 and 2. A site naming
    // `SECOND_B`'s call is sent from BOTH of turn two's cells: only the second holds a call there.
    const span = spanOf(SECOND_B, CALL("b"));
    // The model, in order: turn one runs a cell and answers; turn two runs two cells and answers.
    const script = [{ code: FIRST }, { say: "one" }, { code: SECOND_A }, { code: SECOND_B }, { say: "two" }];
    let turn = 0, cell = 0;
    const seen = [];   // [seq, site] of each nested fetch ask the worker raised, as its step's event shows it
    let bg;
    bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off", autoApprovePython: true },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" }],
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const step = script[turn++];
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            if (step.say) return jsonResponse({ choices: [{ message: { content: step.say } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${turn}`, type: "function", function: { name: "python_exec", arguments: JSON.stringify({ code: step.code }) } }] } }] });
        },
        onPyRun: async (msg) => {
            if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
            const i = cell++;
            // Turn two's cells make the call, the site being the span of `SECOND_B`'s call whichever cell asks.
            if (i > 0) await bg.send({ type: "ML_CALL", client: msg.wire.client, run: msg.wire.run, seq: 100 + i, call: "fetch", args: [URL_OF(i)], site: span }, OFFSCREEN_DOC);
            return { ok: true, value: 1, stdout: "" };
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish || msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return { result: "ran on the tab" };
        },
    });
    bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    const command = (id, c) => port.send({ type: "cmd", id, command: c });
    const result = async (id, c) => {
        command(id, c);
        assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === id)), `${c.type} is answered`);
        return port.messages.find((m) => m.type === "result" && m.id === id).result;
    };
    const started = await result(900, { type: "agent.start", runtime: "local", task: "probe", maxSteps: 10, target: { kind: "detached" } });
    assert.equal(started.ok, true, JSON.stringify(started));
    const hash = started.data.session.hash;
    port.send({ type: "events", sub: 1, hash });
    const session = { runtime: "local", hash };
    let cmdId = 5000;
    // Every nested ask is declined as soon as it shows, after its site is read off the step's event.
    const answered = new Set();
    const watch = setInterval(() => {
        for (const m of port.messages) {
            const ev = m.type === "stream" && m.message?.type === "event" ? m.message.event : null;
            // The cell's own gate (a cell outside the dialect asks first): approved as it shows.
            if (ev?.awaitingApproval && !answered.has(`gate:${ev.seq}`)) { answered.add(`gate:${ev.seq}`); command(++cmdId, { type: "approval.answer", session, seq: ev.seq, decision: "approve" }); }
            for (const a of ev?.asks ?? []) {
                if (a?.state !== "pending" || answered.has(a.id)) continue;
                answered.add(a.id);
                seen.push({ seq: ev.seq, kind: a.kind, site: a.site });
                command(++cmdId, { type: "approval.answer", session, seq: ev.seq, decision: "deny", ask: a.id });
            }
        }
    }, 1);
    try {
        const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
        assert.ok(await until(() => turn >= 2 && !live(), 20000), "turn one ends");
        assert.equal(seen.length, 0, "control: turn one asked nothing");
        const sent = await result(901, { type: "session.send", session, text: "go on" });
        assert.equal(sent.ok, true, JSON.stringify(sent));
        assert.ok(await until(() => turn >= script.length && !live(), 30000), "turn two ends");
    } finally { clearInterval(watch); }
    assert.deepEqual(seen.map((a) => a.kind), ["fetch", "fetch"], "one nested ask for each of turn two's cells");
    const [first, second] = seen;
    assert.ok(second.seq > first.seq, "the steps are told apart by seq");
    assert.equal(first.seq, 2, "turn two's first step is seq 2 (seqBase 1 over raw seq 1)");
    assert.equal(first.site, undefined, "the first cell holds no call at that span: dropped");
    assert.deepEqual(JSON.parse(JSON.stringify(second.site)), span, "the second cell holds its call there: kept");
});
}
