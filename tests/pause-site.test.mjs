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
const { openWireClient, serveWireCall } = await import("../src/sw/ml-wire-serve.ts");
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
async function cell(deadline) {
    const runId = `wire-deadline-${++n}`;
    const ctl = new AbortController();
    runControllers.set(runId, ctl);
    turnByRun.set(runId, () => ({ origin: {} }));
    const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, emit: () => {}, stepOf: () => 1, running: () => true, waitMs: 5000 });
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

const SITE = { line: 2, col: 14, endLine: 3, endCol: 9 };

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
        const c = await cell(undefined);
        try {
            const p = c.call(member, argsOf(c), SITE);
            const a = await waitCard(c.runId);
            assert.equal(a.state, "pending");
            assert.deepEqual(a.site, SITE);
            await denyCard(c.runId);
            await p;
        } finally { c.close(); }
    });

    test(`${member}: a call that sent no site, or a malformed one, raises an ask with no site key`, async () => {
        native = host().onNative;
        for (const site of [undefined, null, "2:14", { line: 0, col: 1, endLine: 1, endCol: 2 }, { line: 1, col: 1.5, endLine: 1, endCol: 2 }, { line: 3, col: 0, endLine: 2, endCol: 4 }, { line: 1, col: 0, endLine: 1 }, { line: 1, col: -1, endLine: 1, endCol: 2 }, [1, 2, 3, 4]]) {
            const c = await cell(undefined);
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
        { line: 1, col: 0, endLine: 0, endCol: 1 }, { line: 2, col: 5, endLine: 2, endCol: 4 }, { line: 1e9, col: 0, endLine: 1e9, endCol: 1 }, { line: 1, col: 0, endLine: 1, endCol: 1e9 }])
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
