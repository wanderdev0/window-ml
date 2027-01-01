// sw-js-run.test.mjs — the service worker's sender for the JS sandbox (src/sw/sw-js-run.ts, docs/spec/JS_SANDBOX.md P2):
// the JS_RUN it sends, the cell's one `ml` client (from the generator every client comes from, a whole step budget, the
// ask deadline), the client closed at every end, the offscreen document gone once or for good, and JS_END_RUN.
//
// The real sw-js-run.ts and ml-wire-serve.ts under a mocked `chrome`: the client the JS_RUN names is looked up by its
// handle while the cell "runs".

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let onSend = async () => ({ ok: true, value: null, logs: [], droppedLogChars: 0, broken: false });
const sent = [];
globalThis.chrome = {
    runtime: { id: "test", sendMessage: async (m) => { sent.push(m); return onSend(m); }, onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}` },
    offscreen: { hasDocument: async () => true },
    storage: { local: { get: async () => ({}), set: async () => {} }, session: { get: async () => ({}), set: async () => {} }, sync: { get: async (d) => ({ ...(d ?? {}) }) }, onChanged: { addListener() {} } },
    tabs: {},
};
const { runJsCell, endJsRun, JS_NO_HOST } = await import("../src/sw/sw-js-run.ts");
const { wireClient, openWireClient, deliverIfOpen } = await import("../src/sw/ml-wire-serve.ts");
const { clampDetachedMs } = await import("../src/python/py-lease.ts");
const { STEP_BUDGET } = await import("../src/readonly-exec/limits.ts");
const L = await import("../src/js-sandbox/limits.ts");
const { JS_CELL_MS } = L;

const ok = (extra = {}) => ({ ok: true, value: 1, logs: [], droppedLogChars: 0, broken: false, ...extra });
const STEP = { seq: 4, local: { step: 2, seq: 1 } };

// --- the cell's message and its client ---

test("JS_RUN carries the run, the script and the handle of one open client: full realm, the step, a whole budget, the ask deadline", async () => {
    let seen;
    onSend = async (m) => { seen = { m, client: wireClient(m.wire.client) }; return ok(); };
    const t0 = Date.now();
    const r = await runJsCell({ run: "r1", script: "return 1", step: STEP, detachedMaxMs: 120_000 });
    assert.equal(r.value, 1);
    assert.deepEqual(Object.keys(seen.m).sort(), ["run", "script", "type", "wire"]);
    assert.deepEqual([seen.m.type, seen.m.run, seen.m.script], ["JS_RUN", "r1", "return 1"]);
    assert.match(seen.m.wire.client, /^mlw-[0-9a-f-]{36}$/);
    const c = seen.client;
    assert.ok(c, "the client was open while the cell ran");
    assert.deepEqual([c.run, c.realm, c.from.kind, c.step, c.budget.left], ["r1", "full", "offscreen", STEP, STEP_BUDGET]);
    // JS_CELL_MS counts the engine's time, so a cell waiting on the person is alive past it: the person's cap ends its asks.
    assert.equal(c.deadline.limitMs, clampDetachedMs(120_000));
    assert.ok(c.deadline.at >= t0 + c.deadline.limitMs && c.deadline.at <= Date.now() + c.deadline.limitMs);
});

test("the ask deadline is the person's cap, never the cell's engine time: past the ceiling reads the ceiling, none or nonsense the default", async () => {
    const { PY_DETACHED_MAX_MS } = await import("../src/python/py-lease.ts");
    const cases = [[PY_DETACHED_MAX_MS + 60_000, PY_DETACHED_MAX_MS], [Number.MAX_SAFE_INTEGER, PY_DETACHED_MAX_MS],
        ...[undefined, -1, Number.NaN, "600000"].map((v) => [v, clampDetachedMs(undefined)]),
        [JS_CELL_MS + 1, JS_CELL_MS + 1], [JS_CELL_MS - 1, JS_CELL_MS - 1], [120_000, 120_000]];
    for (const [detachedMaxMs, want] of cases) {
        let limitMs;
        onSend = async (m) => { limitMs = wireClient(m.wire.client)?.deadline.limitMs; return ok(); };
        await runJsCell({ run: "rc", script: "x", ...(detachedMaxMs === undefined ? {} : { detachedMaxMs }) });
        assert.equal(limitMs, want, String(detachedMaxMs));
    }
});

test("a cell opens exactly one client, from openWireClient, and never makes a handle of its own", async () => {
    const opened = [];
    const deps = { send: async (m) => ok(), ensure: async () => {}, forget() {}, open: (c) => { const w = openWireClient(c); opened.push(w.handle); return w; } };
    await runJsCell({ run: "r2", script: "x" }, deps);
    assert.equal(opened.length, 1);
    const src = readFileSync("src/sw/sw-js-run.ts", "utf8");
    assert.ok(!/mlw-|randomUUID/.test(src), "no handle is minted here: one generator for JS and Python");
});

test("a JS cell's handle and a Python cell's handle, open together, differ (one generator)", async () => {
    let jsHandle;
    let release;
    onSend = (m) => { jsHandle = m.wire.client; return new Promise((r) => { release = () => r(ok()); }); };
    const running = runJsCell({ run: "r3", script: "x" });
    await new Promise((r) => setTimeout(r, 0));
    const py = openWireClient({ from: { kind: "offscreen" }, run: "r3", realm: "full" });
    assert.notEqual(py.handle, jsHandle);
    assert.ok(wireClient(jsHandle) && wireClient(py.handle) && wireClient(jsHandle) !== wireClient(py.handle));
    release();
    await running;
    py.close();
});

// --- the client closed at every end ---

const ENDS = [
    ["a value", ok()],
    ["a throw", ok({ ok: false, stop: "threw", message: "Error: x" })],
    ["the time bound", ok({ ok: false, stop: "time", message: L.JS_BOUND_TEXT.time })],
    ["the kill", ok({ ok: false, stop: "kill", message: L.JS_BOUND_TEXT.kill, broken: true })],
    ["a crash", ok({ ok: false, stop: "crashed", message: L.JS_BOUND_TEXT.crashed, broken: true })],
];
for (const [name, answer] of ENDS) {
    test(`after ${name} the client is closed: an answer pushed later is sent nowhere`, async () => {
        let handle;
        onSend = async (m) => { handle = m.wire.client; return answer; };
        const r = await runJsCell({ run: "r-end", script: "x" });
        assert.equal(r.ok, answer.ok);
        assert.equal(wireClient(handle), undefined);
        assert.equal(deliverIfOpen(handle, { seq: 1, value: "late" }, () => assert.fail("nothing is pushed")), false);
    });
}

// --- a stopped call ---

for (const at of [0, 1, 2]) test(at ? `a cell whose call is stopped during wait ${at} for the offscreen document is not sent, and its client is closed` : "control: a call that is not stopped is sent again once the document is back", async () => {
    // guards: a call that was stopped starts nothing after its stop.
    let waits = 0, stopped = false, handle;
    const sent = [];
    const deps = {
        ensure: async () => { if (++waits === at) stopped = true; },
        send: async (m) => { sent.push(stopped); if (sent.length === 1) throw new Error("Could not establish connection. Receiving end does not exist."); return ok(); },
        forget() {}, open: (c) => { const w = openWireClient(c); handle = w.handle; return w; },
    };
    const r = await runJsCell({ run: "r-stop", script: "x", stopped: () => stopped }, deps);
    assert.deepEqual(sent, at === 1 ? [] : at === 2 ? [false] : [false, false], "sent only while the call is live");
    assert.equal(r.ok, at === 0);
    assert.equal(wireClient(handle), undefined);
});

// --- the offscreen document gone ---

test("the offscreen document gone once is created again and the cell runs; gone for good, the cell reads the crash and its client is closed", async () => {
    let calls = 0, forgot = 0;
    const gone = () => Promise.reject(new Error("Could not establish connection. Receiving end does not exist."));
    const once = { send: (m) => (++calls === 1 ? gone() : Promise.resolve(ok())), ensure: async () => {}, forget: () => { forgot++; }, open: openWireClient };
    assert.equal((await runJsCell({ run: "r4", script: "x" }, once)).value, 1);
    assert.deepEqual([calls, forgot], [2, 1]);

    let handle, attempts = 0, forgets = 0;
    const always = { send: (m) => { attempts++; handle = m.wire.client; return gone(); }, ensure: async () => {}, forget() { forgets++; }, open: openWireClient };
    const r = await runJsCell({ run: "r5", script: "x" }, always);
    assert.deepEqual([r.ok, r.stop, r.message, r.broken], [false, "crashed", JS_NO_HOST, true]);
    assert.deepEqual([attempts, forgets], [2, 1], "the second failure is the crash, not a third attempt");
    assert.equal(wireClient(handle), undefined, "no client outlives a document that is gone");
    assert.equal(deliverIfOpen(handle, { seq: 1, value: "late" }, () => assert.fail("nothing is pushed")), false);
});

test("an answer that is not a cell's (nothing, or a stray object) reads as the crash, not as a value", async () => {
    for (const bad of [undefined, null, { data: 1 }, "text"]) {
        onSend = async () => bad;
        const r = await runJsCell({ run: "r6", script: "x" });
        assert.deepEqual([r.ok, r.stop], [false, "crashed"], String(bad));
    }
});

test("the result carries the cell's calls by member, read from its client", async () => {
    onSend = async (m) => {
        const c = wireClient(m.wire.client);
        c.calls.set("config", 2);
        c.calls.set("sh.run", 1);
        return ok();
    };
    const r = await runJsCell({ run: "r7", script: "x" });
    assert.deepEqual(r.wire, [{ member: "config", calls: 2 }, { member: "sh.run", calls: 1 }]);
});

// --- what a cell left running ---

/** A kept cell on a played document: `left(x)` answers its JS_LEFT, `got` is every message sent about it. */
async function keptCell(o = {}) {
    const got = [];
    let left, gone;
    const ended = new Promise((r, x) => { left = r; gone = x; });
    const deps = { ensure: async () => {}, forget() {}, open: openWireClient, send: async (m) => {
        if (m.type === "JS_RUN") return ok({ kept: true });
        got.push([m.type, m.client, !!wireClient(m.client)]);
        if (m.type === "JS_LEFT") return ended;
        return o[m.type]?.();
    } };
    const r = await runJsCell({ run: "r-kept", script: "x" }, deps);
    return { r, got, left, gone };
}
const END = { ok: true, answered: 1, failed: 0, logs: [], droppedLogChars: 0, broken: false };

test("a kept cell's client stays open until the document answers how it ended, and is closed by then", async () => {
    const k = await keptCell();
    assert.equal(k.r.value, 1);
    assert.ok(wireClient(k.r.left.handle), "open while it is kept");
    assert.deepEqual(k.got, [["JS_LEFT", k.r.left.handle, true]], "its end is asked for at once, by its handle");
    k.left(END);
    assert.deepEqual(await k.r.left.ended, END);
    assert.equal(wireClient(k.r.left.handle), undefined);
});

test("a kept cell whose document is gone, or answers nothing a cell's end is, ended with its sandbox, and its client is closed", async () => {
    for (const end of [(k) => k.gone(new Error("The message port closed before a response was received.")), (k) => k.left(null), (k) => k.left({ data: 1 })]) {
        const k = await keptCell();
        end(k);
        const e = await k.r.left.ended;
        assert.deepEqual([e.ok, e.stop], [false, "lost"]);
        assert.equal(wireClient(k.r.left.handle), undefined);
    }
});

test("a kept cell's cancel closes its client before the document hears of it, and a document that is gone is no error", async () => {
    for (const JS_CANCEL of [async () => true, () => Promise.reject(new Error("Receiving end does not exist"))]) {
        const k = await keptCell({ JS_CANCEL });
        await k.r.left.cancel();
        assert.deepEqual(k.got.at(-1), ["JS_CANCEL", k.r.left.handle, false]);
    }
});

test("a kept cell's lines are the document's, and null when it has none or is gone", async () => {
    for (const [JS_TAIL, want] of [[async () => ["a", "b"], ["a", "b"]], [async () => null, null], [() => Promise.reject(new Error("gone")), null]]) {
        const k = await keptCell({ JS_TAIL });
        assert.deepEqual(await k.r.left.lines(), want);
    }
});

test("every cell of one service worker names the same start, and the person's cap within the ceiling", async () => {
    const keeps = [];
    onSend = async (m) => { keeps.push(m.wire.keep); return ok(); };
    for (const detachedMaxMs of [60_000, Number.MAX_SAFE_INTEGER, undefined]) await runJsCell({ run: "rk", script: "x", detachedMaxMs });
    assert.deepEqual(keeps.map((k) => k.capMs), [60_000, clampDetachedMs(Number.MAX_SAFE_INTEGER), clampDetachedMs(undefined)]);
    assert.equal(new Set(keeps.map((k) => k.from)).size, 1);
    assert.ok(keeps[0].from > 0 && keeps[0].from <= Date.now());
});

// --- the run's end ---

test("endJsRun tells the offscreen document JS_END_RUN for that run, and a document that is gone is no error", async () => {
    const got = [];
    endJsRun("r8", { send: async (m) => { got.push(m); } });
    assert.deepEqual(got, [{ type: "JS_END_RUN", run: "r8" }]);
    endJsRun("r9", { send: () => Promise.reject(new Error("Receiving end does not exist")) });
    await new Promise((r) => setTimeout(r, 0));
});
