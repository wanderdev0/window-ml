// python-entry-post.test.mjs — a cell whose ENTRY post to its worker throws (the post that hands the worker the code), in
// both sandboxes of the offscreen document: the cell is answered once, at once, and nothing armed for it outlives it.
// The offscreen document is imported for real under a mocked `chrome`, a fake `Worker` and mocked timers, as
// tests/python-ns-dropped.test.mjs does. The fake worker throws on the post `throwOn` picks, as a structured clone or
// an allocation failure would.

import { test, mock } from "node:test";
import assert from "node:assert/strict";

mock.timers.enable({ apis: ["setTimeout"] });

// --- a fake chrome and Worker around the real offscreen document ---

const listeners = [];
const sent = [];
const workers = [];
class FakeWorker {
    constructor(url, opts) { this.url = url; this.name = opts?.name; this.posts = []; this.terminated = false; this.throwOn = null; workers.push(this); }
    postMessage(m) {
        if (this.throwOn?.(m)) { this.throwOn = null; throw new DOMException("Failed to execute 'postMessage' on 'Worker': could not be cloned.", "DataCloneError"); }
        this.posts.push(m);
    }
    terminate() { this.terminated = true; }
    /** A message from the worker. A browser reports what its handler throws and goes on, so this does too. */
    reply(data) { try { this.onmessage({ data }); } catch (e) { this.handlerThrew = e; } }
}
globalThis.Worker = FakeWorker;
globalThis.chrome = {
    runtime: {
        id: "test",
        getURL: (p) => `chrome-extension://test/${p}`,
        onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: (m) => { sent.push(m); return Promise.resolve(undefined); },
    },
};
await import("../src/offscreen.ts");
const L = await import("../src/js-sandbox/limits.ts");

const send = (msg, sender = { id: "test" }) => new Promise((resolve) => {
    for (const fn of listeners) { if (fn(msg, sender, resolve) === true) return; }
    resolve(undefined);
});
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
const UNANSWERED = Symbol("unanswered");
/** The answer if it has come by now, else UNANSWERED. */
const answerNow = async (answer) => Promise.race([answer, settle().then(() => UNANSWERED)]);
const isEntry = (m) => typeof m?.code === "string" || typeof m?.script === "string";
const pyWorkers = () => workers.filter((w) => w.url.endsWith("/python-worker.js"));
const jsWorkers = () => workers.filter((w) => w.url.endsWith("/js-worker.js"));

/** A PY_RUN of the run's own cell; resolves once it was handed on, with the worker it reached (or the run's worker). */
async function pyCell(run) {
    const before = new Map(workers.map((w) => [w, w.posts.length]));
    const answer = send({ type: "PY_RUN", code: "pass", hardened: true, tables: null, principal: `run:${run}`, wire: { client: `c-${run}`, run } });
    await settle();
    const w = pyWorkers().find((x) => x.posts.length > (before.get(x) ?? 0));
    return { answer, w, id: w?.posts.at(-1).id };
}
/** A JS_RUN of the run's cell; resolves once it was handed on. */
async function jsCell(run) {
    const answer = send({ type: "JS_RUN", run, script: "return 1" });
    await settle();
    return { answer };
}
const jsDone = (id) => ({ id, ok: true, value: 1, logs: [], droppedLogChars: 0, broken: false });

// --- Python: the entry post throws ---

test("a Python cell whose entry post throws is answered at once, and the worker holding the run's namespace is not killed for it 120 s later", async () => {
    const first = await pyCell("p-entry");
    first.w.reply({ id: first.id, ok: true, stdout: "" });
    await first.answer;
    const w = first.w;
    w.throwOn = isEntry;
    const answer = send({ type: "PY_RUN", code: "x = 1", hardened: true, tables: null, principal: "run:p-entry", wire: { client: "c-p-entry", run: "p-entry" } });
    const r = await answerNow(answer);
    assert.notEqual(r, UNANSWERED, "the service worker hears back at once, not at a cap");
    assert.equal(r.ok, false);
    mock.timers.tick(120_000 + 1);
    await settle();
    assert.equal(w.terminated, false, "the worker never got the cell, so no start bound may kill it");
    assert.deepEqual(sent.filter((m) => m.type === "PY_NS_DROPPED" && m.run === "p-entry"), [], "the run's namespace is intact");
    const next = await pyCell("p-entry");
    assert.equal(next.w, w, "the run's next cell reaches the same worker");
});

test("a Python cell whose entry post throws is not answered with the browser's own text", async () => {
    const first = await pyCell("p-text");
    first.w.reply({ id: first.id, ok: true, stdout: "" });
    await first.answer;
    first.w.throwOn = isEntry;
    const r = await answerNow(send({ type: "PY_RUN", code: "x = 1", hardened: true, tables: null, principal: "run:p-text", wire: { client: "c-p-text", run: "p-text" } }));
    assert.notEqual(r, UNANSWERED);
    assert.doesNotMatch(String(r.error), /DataCloneError|postMessage|could not be cloned/);
});

// --- JavaScript: the entry post throws ---

test("a JS cell whose entry post throws, the run's first, is answered at once", async () => {
    const answer = send({ type: "JS_RUN", run: "j-first", script: "return 1" });
    // The run's worker is made and posted to in the same turn as JS_RUN, so the throw is armed on the class, for one post.
    const orig = FakeWorker.prototype.postMessage;
    FakeWorker.prototype.postMessage = function (m) { FakeWorker.prototype.postMessage = orig; if (isEntry(m)) throw new DOMException("could not be cloned.", "DataCloneError"); return orig.call(this, m); };
    const r = await answerNow(answer);
    FakeWorker.prototype.postMessage = orig;
    assert.notEqual(r, UNANSWERED, "JS_RUN hears back once, not never");
    assert.equal(r.ok, false);
});

test("a queued JS cell whose entry post throws is answered at once, not at the cell's kill, and the run's next cell starts", async () => {
    const one = await jsCell("j-queue");
    const w = jsWorkers().findLast((x) => x.posts.some((p) => p.script !== undefined));
    const firstId = w.posts.findLast((p) => p.script !== undefined).id;
    const two = await jsCell("j-queue");   // queued behind the first
    w.throwOn = isEntry;
    w.reply(jsDone(firstId));
    assert.equal((await one.answer).ok, true);
    const r = await answerNow(two.answer);
    assert.notEqual(r, UNANSWERED, `answered now, not after ${L.JS_CELL_MS + L.JS_KILL_MS} ms`);
    assert.equal(r.ok, false);
    const three = await jsCell("j-queue");
    assert.ok(jsWorkers().some((x) => !x.terminated && x.posts.some((p) => p.script !== undefined && p.id > firstId)), "the run's next cell reaches a worker");
    void three;
});
