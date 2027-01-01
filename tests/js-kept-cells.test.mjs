// js-kept-cells.test.mjs — what a no-tab JavaScript cell leaves running (docs/spec/JS_SANDBOX.md, "What a cell leaves running"), with
// the REAL js-worker (built, dist/js-worker.js) and engine under the REAL host (js-host.ts): the worker's side and the host's are one protocol, and a fake of
// either would only repeat what the other was written to expect. The host's clock and kill are faked in the second half.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const { JsHost } = await import("../src/js-sandbox/js-host.ts");
const L = await import("../src/js-sandbox/limits.ts");

const turns = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const BASE = "chrome-extension://abcdefgh/";
const WORKER = new vm.Script(readFileSync("dist/js-worker.js", "utf8"));

/** The built js-worker as the browser would start it: a realm and a `self` of its own, messages copied and delivered in order, later. */
function realWorker() {
    const w = { posted: [], terminated: false, onmessage: null, onerror: null,
        postMessage(m) { const c = structuredClone(m); this.posted.push(c); setImmediate(() => { if (!this.terminated) ctx.onmessage({ data: c }); }); },
        terminate() { this.terminated = true; } };
    const ctx = { console, WebAssembly, URL, TextDecoder, TextEncoder, Promise, Response, performance, setTimeout, clearTimeout,
        fetch: async (u) => { assert.equal(String(u), `${BASE}quickjs-ng.wasm`); return new Response(readFileSync("dist/quickjs-ng.wasm"), { headers: { "content-type": "application/wasm" } }); },
        postMessage: (m) => { const c = structuredClone(m); setImmediate(() => { if (!w.terminated) w.onmessage?.({ data: c }); }); } };
    ctx.self = ctx;
    ctx.location = { href: `${BASE}js-worker.js` };
    WORKER.runInContext(vm.createContext(ctx));
    return w;
}

/** A host over real workers. `calls` are the cells' `ml` calls, each answered by hand; `cell(script, o)` runs one and keeps its end. */
async function rig({ workers: n = 2, bounds } = {}) {
    const ready = [];
    for (let i = 0; i < n; i++) ready.push(realWorker());
    const used = [], calls = [], bound = new Map();
    const host = new JsHost({
        newWorker: () => { const w = ready.shift(); used.push(w); return w; },
        bindWire: (wire, post, id) => { if (bound.has(wire.client)) return false; bound.set(wire.client, { post, id }); return true; },
        unbindWire: (wire, id) => { if (bound.get(wire.client)?.id === id) bound.delete(wire.client); },
        relay: (wire, call, failed) => {
            const at = bound.get(wire.client);
            calls.push({ client: wire.client, ...call, failed, answer: (f) => at.post({ id: at.id, mlAnswer: { seq: call.seq, answer: { seq: call.seq, ...f } } }) });
        },
        setTimer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
        clearTimer: (t) => clearTimeout(t),
        now: () => performance.now(),
    }, bounds);
    let c = 0;
    const cell = (script, { run = "A", from = 1, capMs = 600_000, client = `c${++c}` } = {}) => {
        const o = { client, ends: [] };
        o.out = host.runCell(run, script, { client, run }, { capMs, from, onLeft: (l) => o.ends.push(l) });
        return o;
    };
    const until = async (f) => { for (let i = 0; i < 2000 && !f(); i++) await new Promise((r) => setTimeout(r, 1)); assert.ok(f(), `never: ${f}`); };
    return { host, used, calls, bound, cell, until };
}

// --- a kept cell beside the next one ---

test("a cell that left a call open answers, the next cell of the run starts beside it, and each call is answered on its own cell", async () => {
    const r = await rig();
    const a = r.cell("globalThis.mark = 'a'; ml.sh.run('a').then((v) => console.log('a got', v, typeof globalThis.other)); return 1");
    const ra = await a.out;
    assert.deepEqual([ra.ok, ra.value, ra.kept], [true, 1, true]);
    const b = r.cell("globalThis.other = 1; const v = await ml.sh.run('b'); return [v, typeof globalThis.mark]");
    await r.until(() => r.calls.length === 2);
    assert.equal(r.used.length, 1, "one worker");
    assert.deepEqual(r.calls.map((c) => [c.client, c.args[0]]), [["c1", "a"], ["c2", "b"]]);
    r.calls[1].answer({ value: "B" });
    const rb = await b.out;
    assert.deepEqual([rb.value, rb.kept], [["B", "undefined"], undefined], "its own realm, and nothing of it kept");
    assert.deepEqual(a.ends, [], "the kept cell waits on");
    r.calls[0].answer({ value: "A" });
    await r.until(() => a.ends.length);
    assert.deepEqual(a.ends, [{ ok: true, answered: 1, failed: 0, logs: [{ level: "log", text: "a got A undefined" }], droppedLogChars: 0, broken: false }]);
    assert.equal(r.bound.size, 0, "no wire is left bound");
});

test("a call that answered before the script returned still ends a kept cell after its answer, once", async () => {
    const r = await rig();
    // Both answers are in the worker before the script, held by its own second call, can settle.
    const a = r.cell("ml.sh.run('x').then(() => console.log('late')); await ml.sh.run('y'); return 1");
    await r.until(() => r.calls.length === 2);
    r.calls[1].answer({ value: 1 });
    r.calls[0].answer({ value: 1 });
    const out = await a.out;
    await turns();
    const printed = [...out.logs, ...a.ends.flatMap((e) => e.logs)].map((l) => l.text);
    assert.deepEqual(printed, ["late"], "its line is told once, on the answer or on the end");
    assert.equal(a.ends.length, out.kept ? 1 : 0);
});

test(`past ${L.JS_KEPT_MAX} kept cells what the next one left is cancelled at its return; once one has ended there is room again`, async () => {
    const r = await rig();
    const left = "ml.sh.run('x').then(() => console.log('ran')); return 1";
    const some = [];
    for (let i = 0; i < L.JS_KEPT_MAX; i++) { some.push(r.cell(left)); assert.equal((await some[i].out).kept, true); }
    const over = r.cell(left), ro = await over.out;
    assert.deepEqual([ro.ok, ro.value, ro.kept, ro.leftCancelled], [true, 1, undefined, true]);
    assert.equal(r.bound.has(over.client), false, "its wire closed at its return");
    r.calls[0].answer({ value: 1 });
    await r.until(() => some[0].ends.length);
    assert.equal((await r.cell(left).out).kept, true);
});

test("a cell with no wire is never kept, and its refused call ends with it", async () => {
    const r = await rig();
    r.bound.set("taken", { post() {}, id: -1 });
    const c = r.cell("ml.sh.run('x').catch((e) => console.log(e.code)); return 1", { client: "taken" });
    const out = await c.out;
    assert.deepEqual([out.ok, out.kept, out.leftCancelled, r.calls.length], [true, undefined, undefined, 0]);
});

// --- its ends ---

test("a cancel closes the wire first; alone in the worker the worker goes, beside another cell only the cancelled runtime does", async () => {
    const r = await rig();
    const a = r.cell("ml.sh.run('a').then(() => console.log('A RAN')); return 1"), b = r.cell("ml.sh.run('b').then(() => console.log('b ran')); return 2");
    await a.out; await b.out;
    const late = r.calls[0];
    assert.equal(await r.host.cancelKept(a.client), true);
    assert.equal(r.bound.has(a.client), false);
    assert.deepEqual(a.ends.map((e) => e.stop), ["cancelled"]);
    assert.equal(r.used[0].terminated, false, "the other cell runs on");
    late.answer({ value: 1 });   // an answer that was on its way
    await turns();
    r.calls[1].answer({ value: 1 });
    await r.until(() => b.ends.length);
    assert.deepEqual(b.ends[0].logs.map((l) => l.text), ["b ran"]);
    assert.deepEqual(a.ends[0].logs, [], "nothing of the cancelled cell ran after its cancel");
    assert.equal(await r.host.cancelKept(a.client), false, "gone: nothing to cancel");
    const c = r.cell("ml.sh.run('c'); return 3");
    await c.out;
    await r.host.cancelKept(c.client);
    assert.equal(r.used[0].terminated, true, "alone: the worker ends with it");
});

test("the turn's end ends the cell in flight and spares the kept one; with nothing kept it ends the worker, and with the last kept cell the worker goes", async () => {
    const r = await rig();
    const a = r.cell("ml.sh.run('a').then(() => console.log('on')); return 1");
    await a.out;
    const b = r.cell("await ml.sh.run('b'); console.log('B RAN'); await ml.sh.run('b2'); return 2");
    await r.until(() => r.calls.length === 2);
    const inFlight = r.calls[1];
    r.host.endRun("A");
    assert.equal((await b.out).stop, "kill");
    assert.equal(r.bound.has(b.client), false);
    inFlight.answer({ value: 1 });
    await turns();
    assert.equal(r.calls.length, 2, "the ended cell made no further call");
    assert.deepEqual([r.used[0].terminated, a.ends.length], [false, 0]);
    r.calls[0].answer({ value: 1 });
    await r.until(() => a.ends.length);
    assert.deepEqual(a.ends[0].logs.map((l) => l.text), ["on"]);
    assert.equal(r.used[0].terminated, true, "its turn is over and nothing is left in it");
    const c = r.cell("await ml.sh.run('c'); return 3");
    await r.until(() => r.calls.length === 3);
    r.host.endRun("A");
    assert.equal((await c.out).stop, "kill");
    assert.equal(r.used[1].terminated, true);
});

test("a later service worker's cell ends what an earlier one's left, in every run; the same one's, or an earlier start, ends nothing", async () => {
    const r = await rig({ workers: 4 });
    const a = r.cell("ml.sh.run('a'); return 1", { run: "A", from: 10 }), b = r.cell("ml.sh.run('b'); return 1", { run: "B", from: 10 });
    await a.out; await b.out;
    await r.cell("return 1", { run: "C", from: 10 }).out;
    await r.cell("return 1", { run: "C", from: 9 }).out;
    assert.deepEqual([a.ends.length, b.ends.length], [0, 0]);
    await r.cell("return 1", { run: "C", from: 11 }).out;
    assert.deepEqual([a.ends, b.ends].map((e) => e.map((x) => x.stop)), [["cancelled"], ["cancelled"]]);
    assert.equal(r.bound.size, 0);
});

test("a kept cell's call that reached no service worker ends the cell; an attached one's answers as an error", async () => {
    const r = await rig();
    const a = r.cell("await ml.sh.run('a').catch((e) => console.log(e.code)); ml.sh.run('b'); return 1");
    await r.until(() => r.calls.length === 1);
    r.calls[0].failed("gone");
    assert.deepEqual((await a.out).logs.map((l) => l.text), ["Failed"]);
    r.calls[1].failed("gone");
    assert.deepEqual(a.ends.map((e) => e.stop), ["cancelled"]);
});

test("the host's own cap ends a kept cell, counted from the cell's start", async () => {
    const r = await rig();
    const a = r.cell("ml.sh.run('a'); return 1", { capMs: 30 });
    await a.out;
    await r.until(() => a.ends.length);
    assert.equal(a.ends[0].stop, "cancelled");
    assert.equal(r.bound.size, 0);
});

test("a kept cell's lines are read while it runs, one entry a console call, and not once it has ended", async () => {
    const r = await rig();
    const a = r.cell("console.log('before'); (async () => { await ml.sh.run('a'); console.log('one\\ntwo'); await ml.sh.run('b') })(); return 1");
    await a.out;
    assert.deepEqual(r.host.lateLines(a.client), [], "what it printed before its return is its step's");
    r.calls[0].answer({ value: 1 });
    await r.until(() => r.calls.length === 2);
    await turns(3);
    assert.deepEqual(r.host.lateLines(a.client), ["one\ntwo"]);
    r.calls[1].answer({ value: 1 });
    await r.until(() => a.ends.length);
    assert.equal(r.host.lateLines(a.client), null);
});

// --- running time and the engine's failure, on a fake clock and a fake worker ---

/** As js-host.test.mjs's rig: fake workers, a fake clock, and a cell with an end to look at. */
function faked(bounds = { cellMs: 100, killMs: 10, idleMs: 1000 }) {
    let t = 0;
    const timers = new Set(), workers = [];
    const host = new JsHost({
        newWorker: () => { const w = { posted: [], terminated: false, onmessage: null, postMessage(m) { this.posted.push(m); }, terminate() { this.terminated = true; }, say(data) { this.onmessage({ data }); } }; workers.push(w); return w; },
        bindWire: () => true, unbindWire() {}, relay() {},
        setTimer: (fn, ms) => { const h = { fn, at: t + ms }; timers.add(h); return h; }, clearTimer: (h) => timers.delete(h), now: () => t,
    }, bounds);
    const advance = (ms) => { t += ms; for (const h of [...timers]) if (h.at <= t && timers.delete(h)) h.fn(); };
    const cell = (n, { run = "A", capMs = 1e6, from = 1 } = {}) => { const o = { ends: [] }; o.out = host.runCell(run, n, { client: n, run }, { capMs, from, onLeft: (l) => o.ends.push(l) }); return o; };
    return { host, workers, advance, cell };
}
const plain = (id, extra = {}) => ({ id, ok: true, value: id, logs: [], droppedLogChars: 0, broken: false, ...extra });
const keep = (w, id) => { w.say({ id, engine: "run" }); w.say({ id, engine: "wait" }); w.say(plain(id, { kept: true })); };

test("a cell posted beside a kept one pays for its own running time only: its kill is armed when the engine starts on it", async () => {
    const r = faked();
    const a = r.cell("a"); keep(r.workers[0], 1); await a.out;
    const w = r.workers[0], b = r.cell("b");
    assert.deepEqual(w.posted.map((m) => m.mark), [undefined, true], "only a cell beside a kept one is asked to say when it starts");
    w.say({ id: 1, engine: "run" });   // the kept cell's stretch holds the thread
    r.advance(90);
    w.say({ id: 1, engine: "wait" });
    w.say({ id: 2, engine: "run" });
    r.advance(109);
    assert.equal(w.terminated, false, "b has run 109 ms, not 199");
    w.say(plain(2));
    assert.equal((await b.out).value, 2);
});

test("a kept cell's cap counts the time the script took before it answered", async () => {
    const r = faked();
    const a = r.cell("a", { capMs: 300 }), w = r.workers[0];
    w.say({ id: 1, engine: "wait" });
    r.advance(200);
    w.say(plain(1, { kept: true }));
    await a.out;
    r.advance(99);
    assert.deepEqual(a.ends, [], "299 ms after its start");
    r.advance(1);
    assert.deepEqual(a.ends.map((e) => e.stop), ["cancelled"]);
});

test("a cell that settles after a later service worker's cell came keeps nothing running", async () => {
    const r = faked();
    const a = r.cell("a", { from: 1 });
    r.cell("b", { run: "B", from: 2 });
    assert.deepEqual(a.ends, [], "it is still attached");
    keep(r.workers[0], 1);
    assert.equal((await a.out).value, 1);
    assert.deepEqual(a.ends.map((e) => e.stop), ["cancelled"]);
    assert.equal(r.workers[0].terminated, true);
});

test("a kept cell past its running time ends the worker: it reads the kill, another kept cell that the sandbox went, a queued script runs on a fresh one", async () => {
    const r = faked();
    const a = r.cell("a"); keep(r.workers[0], 1); await a.out;
    const b = r.cell("b"); keep(r.workers[0], 2); await b.out;
    const c = r.cell("c"), d = r.cell("d");
    r.workers[0].say({ id: 2, engine: "run" });
    r.advance(110);
    assert.equal(r.workers[0].terminated, true);
    assert.deepEqual([b.ends.map((e) => [e.stop, e.message]), a.ends.map((e) => e.stop)], [[["kill", L.JS_BOUND_TEXT.kill]], ["lost"]]);
    assert.deepEqual([(await c.out).stop], ["crashed"], "the one in flight did not run long itself");
    assert.equal(r.workers[1].posted[0].script, "d");
    r.workers[1].say(plain(4));
    assert.equal((await d.out).value, 4);
});

test("a cancel during a cell's stretch answers when the stretch ends, or with the worker's end at the cell's bound", async () => {
    for (const late of [false, true]) {
        const r = faked();
        const a = r.cell("a"); keep(r.workers[0], 1); await a.out;
        const b = r.cell("b"); keep(r.workers[0], 2); await b.out;
        r.workers[0].say({ id: 1, engine: "run" });
        let over = false;
        const c = r.host.cancelKept("a").then(() => { over = true; });
        await turns(2);
        assert.equal(over, false, "still in its stretch");
        if (late) r.advance(110); else r.workers[0].say({ id: 1, left: { ok: false, stop: "cancelled", message: "", logs: [], droppedLogChars: 0, broken: false } });
        await c;
        assert.deepEqual([r.workers[0].terminated, b.ends.map((e) => e.stop)], late ? [true, ["lost"]] : [false, []]);
        assert.deepEqual(a.ends.map((e) => e.stop), ["cancelled"]);
    }
});

test("an engine that broke under one cell ends the worker and every kept cell with it, none as done, and a queued script still runs", async () => {
    const r = faked();
    const a = r.cell("a"); keep(r.workers[0], 1); await a.out;
    const b = r.cell("b"), c = r.cell("c");
    r.workers[0].say({ id: 2, ok: false, stop: "crashed", message: L.JS_BOUND_TEXT.crashed, logs: [], droppedLogChars: 0, broken: true });
    assert.equal((await b.out).stop, "crashed");
    assert.deepEqual([r.workers[0].terminated, a.ends.map((e) => [e.ok, e.stop])], [true, [[false, "lost"]]]);
    r.workers[1].say(plain(3));
    assert.equal((await c.out).value, 3);
});

test("a worker that says `kept` of a cell that may leave nothing is answered as an ordinary end", async () => {
    const r = faked();
    const out = r.host.runCell("A", "x", { client: "x", run: "A" });
    r.workers[0].say(plain(1, { kept: true }));
    assert.equal((await out).kept, undefined);
    assert.equal(await r.host.cancelKept("x"), false);
});
