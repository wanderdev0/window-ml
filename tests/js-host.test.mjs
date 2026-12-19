// js-host.test.mjs — the offscreen document's side of the JS sandbox (docs/spec/JS_SANDBOX.md, P2): one worker per run,
// cells in order, the kill counted on engine time only, and each `ml` call handed to the wire, never another cell's.
// The worker and the clock are fakes; the engine itself is js-sandbox.test.mjs's.

import { test } from "node:test";
import assert from "node:assert/strict";

const { JsHost } = await import("../src/js-sandbox/js-host.ts");
const L = await import("../src/js-sandbox/limits.ts");

/** A host over fake workers, a fake clock and fake timers; `fire()` runs every timer due by the clock. */
function rig(bounds = { cellMs: 100, killMs: 10, idleMs: 1000 }) {
    let t = 0;
    const timers = new Set();
    const workers = [], relayed = [], bound = new Map();
    const deps = {
        newWorker() {
            const w = { posted: [], terminated: false, onmessage: null, onerror: null,
                postMessage(m) { this.posted.push(m); }, terminate() { this.terminated = true; },
                say(data) { this.onmessage?.({ data }); } };
            workers.push(w);
            return w;
        },
        bindWire(wire, post, cellId) { if (bound.has(wire.client)) return false; bound.set(wire.client, { post, cellId }); return true; },
        unbindWire(wire, cellId) { if (bound.get(wire.client)?.cellId === cellId) bound.delete(wire.client); },
        relay(wire, call, failed) { relayed.push({ wire, call, failed }); },
        setTimer(fn, ms) { const h = { fn, at: t + ms }; timers.add(h); return h; },
        clearTimer(h) { timers.delete(h); },
        now: () => t,
    };
    const host = new JsHost(deps, bounds);
    const advance = (ms) => { t += ms; for (const h of [...timers]) if (h.at <= t) { timers.delete(h); h.fn(); } };
    return { host, workers, relayed, bound, advance };
}
const ok = (id, value) => ({ id, ok: true, value, logs: [], droppedLogChars: 0, broken: false });

// --- cells, workers and order ---

test("a run's cells run on one worker, in order; another run gets its own", async () => {
    const { host, workers } = rig();
    const a1 = host.runCell("A", "return 1"), a2 = host.runCell("A", "return 2"), b1 = host.runCell("B", "return 3");
    assert.equal(workers.length, 2);
    assert.deepEqual(workers[0].posted, [{ id: 1, script: "return 1", wire: false }], "the second cell waits for the first");
    workers[0].say(ok(1, 1));
    assert.equal((await a1).value, 1);
    assert.deepEqual(workers[0].posted[1], { id: 3, script: "return 2", wire: false });
    workers[0].say(ok(3, 2));
    workers[1].say(ok(2, 3));
    assert.equal((await a2).value, 2);
    assert.equal((await b1).value, 3);
});

test("a worker's word for another cell id, or a malformed one, answers nothing", async () => {
    const { host, workers } = rig();
    let done = false;
    const p = host.runCell("A", "x").then((r) => (done = true, r));
    workers[0].say(ok(99, "forged"));
    workers[0].say({ id: 1 });
    workers[0].say(null);
    await Promise.resolve();
    assert.equal(done, false);
    workers[0].say(ok(1, "real"));
    assert.equal((await p).value, "real");
});

// --- the kill, on engine time ---

test("past cellMs + killMs of running time the worker is ended, its wire unbound, and the cell reads the kill's words", async () => {
    const { host, workers, advance, bound } = rig();
    const p = host.runCell("A", "for(;;){}", { client: "c1", run: "A" });
    advance(109);
    assert.equal(workers[0].terminated, false);
    advance(1);
    assert.equal(workers[0].terminated, true);
    assert.equal(bound.has("c1"), false, "a late ML_ANSWER finds no entry");
    assert.deepEqual(await p, { ok: false, stop: "kill", message: L.JS_BOUND_TEXT.kill, logs: [], droppedLogChars: 0, broken: true });
});

test("time the engine waits on an ml answer is not the cell's: the kill counts running time only", async () => {
    const { host, workers, advance } = rig();
    const p = host.runCell("A", "await ml.getModel()", { client: "c1", run: "A" });
    advance(60);
    workers[0].say({ id: 1, engine: "wait" });
    advance(10_000);
    assert.equal(workers[0].terminated, false, "a long wait never kills");
    workers[0].say({ id: 1, engine: "run" });
    advance(49);
    assert.equal(workers[0].terminated, false);
    advance(1);
    assert.equal(workers[0].terminated, true, "60 + 50 = cellMs + killMs of running time");
    assert.equal((await p).stop, "kill");
});

test("engine bursts between many ml waits SUM: the kill lands once their total reaches cellMs + killMs", async () => {
    const { host, workers, advance } = rig();
    const p = host.runCell("A", "for (;;) await ml.getModel()", { client: "c1", run: "A" });
    for (let i = 0; i < 10; i++) {          // 10 bursts of 10 ms of engine time, each followed by a long wait
        advance(10);
        workers[0].say({ id: 1, engine: "wait" });
        advance(5_000);
        workers[0].say({ id: 1, engine: "run" });
    }
    assert.equal(workers[0].terminated, false, "100 ms of engine time: under the 110 ms bound");
    advance(9);
    assert.equal(workers[0].terminated, false);
    advance(1);
    assert.equal(workers[0].terminated, true, "the 110th ms of engine time, whatever the waits between");
    assert.equal((await p).stop, "kill");
});

test("a repeated mark changes nothing: run after run does not re-arm a fresh budget, wait after wait does not refund", async () => {
    const { host, workers, advance } = rig();
    const p = host.runCell("A", "x", { client: "c1", run: "A" });
    advance(50);
    workers[0].say({ id: 1, engine: "run" });
    workers[0].say({ id: 1, engine: "run" });
    advance(30);
    workers[0].say({ id: 1, engine: "wait" });
    workers[0].say({ id: 1, engine: "wait" });
    advance(200);
    assert.equal(workers[0].terminated, false, "no kill timer armed by the repeated run fires while the engine waits on ml");
    workers[0].say({ id: 1, engine: "run" });
    advance(29);
    assert.equal(workers[0].terminated, false);
    advance(1);
    assert.equal(workers[0].terminated, true, "50 + 30 + 30 = 110");
    assert.equal((await p).stop, "kill");
});

test("a cell queued behind a killed one runs on a fresh worker", async () => {
    const { host, workers, advance } = rig();
    const p1 = host.runCell("A", "for(;;){}"), p2 = host.runCell("A", "return 2");
    advance(110);
    assert.equal((await p1).stop, "kill");
    assert.equal(workers.length, 2);
    assert.deepEqual(workers[1].posted, [{ id: 2, script: "return 2", wire: false }]);
    workers[1].say(ok(2, 2));
    assert.equal((await p2).value, 2);
});

test("a worker's error is a crash; a broken outcome ends the worker; the next cell starts a fresh one", async () => {
    const { host, workers } = rig();
    const p = host.runCell("A", "x");
    workers[0].onerror({ message: "boom" });
    assert.deepEqual(await p, { ok: false, stop: "crashed", message: L.JS_BOUND_TEXT.crashed, logs: [], droppedLogChars: 0, broken: true });
    const q = host.runCell("A", "y");
    workers[1].say({ ...ok(2, null), ok: false, stop: "crashed", message: L.JS_BOUND_TEXT.crashed, broken: true });
    assert.equal((await q).stop, "crashed");
    assert.equal(workers[1].terminated, true);
    host.runCell("A", "z");
    assert.equal(workers.length, 3);
});

test("an idle run's worker ends after idleMs; endRun ends it at once and answers a cell in flight as killed", async () => {
    const { host, workers, advance, bound } = rig();
    const p = host.runCell("A", "x");
    workers[0].say(ok(1, 1));
    await p;
    advance(999);
    assert.equal(workers[0].terminated, false);
    advance(1);
    assert.equal(workers[0].terminated, true);
    const q = host.runCell("A", "y", { client: "c2", run: "A" });
    host.endRun("A");
    assert.equal(workers[1].terminated, true);
    assert.equal(bound.has("c2"), false);
    assert.equal((await q).stop, "kill");
});

// --- the cell's ml ---

test("an ml call is relayed on the cell's own wire; a cell with no wire is refused and nothing is relayed", async () => {
    const { host, workers, relayed, bound } = rig();
    const p = host.runCell("A", "s", { client: "c1", run: "A" });
    assert.equal(bound.get("c1").cellId, 1);
    workers[0].say({ id: 1, mlCall: { seq: 1, call: "getModel", args: "not-an-array" } });
    assert.deepEqual(relayed.map((r) => [r.wire, r.call]), [[{ client: "c1", run: "A" }, { seq: 1, call: "getModel", args: [] }]]);
    bound.get("c1").post({ id: 1, mlAnswer: { seq: 1, answer: { seq: 1, value: "m" } } });
    assert.deepEqual(workers[0].posted.at(-1), { id: 1, mlAnswer: { seq: 1, answer: { seq: 1, value: "m" } } });
    workers[0].say(ok(1, "m"));
    await p;
    assert.equal(bound.has("c1"), false, "the wire is unbound when the cell ends");

    const q = host.runCell("B", "s");
    workers[1].say({ id: 2, mlCall: { seq: 1, call: "sh.run", args: [] } });
    assert.equal(relayed.length, 1);
    assert.equal(workers[1].posted.at(-1).mlAnswer.answer.error.code, "Refused");
    workers[1].say(ok(2, null));
    await q;
});

test("an answer arriving after its cell ended reaches no later cell", async () => {
    const { host, workers, relayed, bound } = rig();
    const p = host.runCell("A", "s", { client: "c1", run: "A" });
    workers[0].say({ id: 1, mlCall: { seq: 1, call: "getModel", args: [] } });
    const stale = bound.get("c1").post;
    workers[0].say(ok(1, null));
    await p;
    const q = host.runCell("A", "t");
    const before = workers[0].posted.length;
    stale({ id: 1, mlAnswer: { seq: 1, answer: { seq: 1, value: "late" } } });
    relayed[0].failed("late failure");
    assert.equal(workers[0].posted.length, before);
    workers[0].say(ok(2, null));
    await q;
});

test("a cell whose handle is bound already runs with no wire: its calls are refused here and nothing is relayed", async () => {
    const { host, workers, relayed, bound } = rig();
    bound.set("taken", { post() {}, cellId: -1 });
    const p = host.runCell("A", "s", { client: "taken", run: "A" });
    assert.deepEqual(workers[0].posted[0], { id: 1, script: "s", wire: false });
    workers[0].say({ id: 1, mlCall: { seq: 1, call: "config", args: [] } });
    assert.equal(relayed.length, 0);
    assert.equal(workers[0].posted.at(-1).mlAnswer.answer.error.code, "Refused");
    workers[0].say(ok(1, null));
    await p;
    assert.equal(bound.get("taken").cellId, -1, "the other binding is left as it was");
});
