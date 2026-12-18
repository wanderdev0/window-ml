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
    /** When set, the next js-worker construction throws once, as an allocation failure would. */
    static throwOnJsConstruct = false;
    constructor(url, opts) {
        if (FakeWorker.throwOnJsConstruct && String(url).endsWith("/js-worker.js")) { FakeWorker.throwOnJsConstruct = false; throw new DOMException("Failed to construct 'Worker'.", "DataCloneError"); }
        this.url = url; this.name = opts?.name; this.posts = []; this.terminated = false; this.throwOn = null; workers.push(this); }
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
const { REAP_LIVE_MS } = await import("../src/python/py-reap.ts");
const H = await import("../src/js-sandbox/js-host.ts");
/** The one sentence both sandboxes answer a cell with when its entry post throws. */
const NOT_SENT = "Not run: this cell could not be sent to the sandbox. Nothing of it ran; the next cell runs as usual.";
const RAW = /DataCloneError|postMessage|could not be cloned/;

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
/** A send that counts how many times the document answers it, and with what. */
function sendCounted(msg) {
    const answers = [];
    for (const fn of listeners) { if (fn(msg, { id: "test" }, (r) => answers.push(r)) === true) break; }
    return answers;
}
/** Make the NEXT entry post of any worker throw, once: a run's first cell makes its worker and posts in one turn. */
function armNextEntryPost() {
    // A worker binds `postMessage` when it is made, so the wrapper it holds outlives the restore below: it throws once only.
    const orig = FakeWorker.prototype.postMessage;
    let spent = false;
    FakeWorker.prototype.postMessage = function (m) { if (!spent && isEntry(m)) { spent = true; FakeWorker.prototype.postMessage = orig; throw new DOMException("Failed to execute 'postMessage' on 'Worker': could not be cloned.", "DataCloneError"); } return orig.call(this, m); };
    return () => { FakeWorker.prototype.postMessage = orig; };
}
/** A Python run's worker after one answered cell, ready to throw on its next entry post. */
async function pyReady(run) {
    const first = await pyCell(run);
    first.w.reply({ id: first.id, ok: true, stdout: "" });
    await first.answer;
    first.w.throwOn = isEntry;
    return first.w;
}
const pyFailing = (run, code = "x = 1") => send({ type: "PY_RUN", code, hardened: true, tables: null, principal: `run:${run}`, wire: { client: `c-${run}`, run } });
/** A JS cell of `run` on `client`'s wire, handed on; its post (null when none reached a worker). */
async function jsWired(run, client) {
    const answer = send({ type: "JS_RUN", run, script: "return 1", wire: { client } });
    await settle();
    const w = jsWorkers().findLast((x) => x.posts.some((p) => p.script !== undefined));
    return { answer, w, post: w?.posts.findLast((p) => p.script !== undefined) };
}
const jsDone = (id) => ({ id, ok: true, value: 1, logs: [], droppedLogChars: 0, broken: false });

// --- Python: the failed cell never reaches the worker ---

test("Python: the worker received nothing of a cell whose entry post threw (passes already: the throw precedes the push)", async () => {
    const w = await pyReady("p-none");
    await answerNow(pyFailing("p-none", "marker_never_sent = 1"));
    assert.equal(w.posts.some((p) => p.code === "marker_never_sent = 1"), false);
});

// --- Python: the answer ---

test("Python: a cell whose entry post throws is answered at once with exactly CELL_NOT_SENT", async () => {
    const w = await pyReady("p-text");
    const r = await answerNow(pyFailing("p-text"));
    assert.notEqual(r, UNANSWERED, "the service worker hears back at once, not at a cap");
    assert.equal(r.ok, false);
    assert.equal(H.CELL_NOT_SENT, NOT_SENT);
    assert.equal(r.error, NOT_SENT);
    assert.doesNotMatch(String(r.error), RAW);
    void w;
});

// --- Python: nothing armed for the failed cell outlives it ---

test("Python: after the throw, ticking past 120 s ends no worker and drops no namespace (the start bound never fires)", async () => {
    const w = await pyReady("p-tick");
    await answerNow(pyFailing("p-tick"));
    mock.timers.tick(120_000 + 1);
    await settle();
    assert.equal(w.terminated, false, "the worker never got the cell, so no start bound may kill it");
    assert.deepEqual(sent.filter((m) => m.type === "PY_NS_DROPPED" && m.run === "p-tick"), [], "the run's namespace is intact");
});

test("Python: after the throw, the cell's wire handle is free: a JS cell of the same client gets its wire", async () => {
    await pyReady("p-wire");
    await answerNow(pyFailing("p-wire"));
    const js = await jsWired("j-after-p-wire", "c-p-wire");
    assert.equal(js.post?.wire, true, "a leftover wire entry would run this cell with no wire");
});

// --- Python: the run goes on ---

test("Python: the run's next cell reaches the same worker and reads no namespace-reset line", async () => {
    const w = await pyReady("p-next");
    await answerNow(pyFailing("p-next"));
    mock.timers.tick(120_000 + 1);
    await settle();
    const next = await pyCell("p-next");
    assert.equal(next.w, w, "the run's next cell reaches the same worker");
    next.w.reply({ id: next.id, ok: true, stdout: "" });
    assert.equal((await next.answer).nsReset, undefined, "no loss line: the namespace is intact");
});

// --- JavaScript: the run's first cell ---

test("JS: the worker received nothing of a first cell whose entry post threw", async () => {
    const answers = [];
    const disarm = armNextEntryPost();
    for (const fn of listeners) { if (fn({ type: "JS_RUN", run: "j-none", script: "marker_never_sent", wire: undefined }, { id: "test" }, (r) => answers.push(r)) === true) break; }
    await settle();
    disarm();
    assert.equal(workers.some((x) => x.posts.some((p) => p.script === "marker_never_sent")), false);
});

test("JS: a first cell whose entry post throws is answered exactly once, with CELL_NOT_SENT and no raw text", async () => {
    const disarm = armNextEntryPost();
    const answers = sendCounted({ type: "JS_RUN", run: "j-first", script: "return 1" });
    await settle();
    disarm();
    assert.equal(answers.length, 1, "JS_RUN hears back once, not never and not twice");
    assert.equal(answers[0].ok, false);
    assert.equal(answers[0].message ?? answers[0].error, NOT_SENT);
    assert.doesNotMatch(JSON.stringify(answers[0]), RAW);
});

test("JS: the worker of a failed first cell is not ended for it", async () => {
    const disarm = armNextEntryPost();
    sendCounted({ type: "JS_RUN", run: "j-first-live", script: "return 1" });
    await settle();
    disarm();
    const w = jsWorkers().at(-1);
    mock.timers.tick(L.JS_CELL_MS + L.JS_KILL_MS + 1);
    await settle();
    assert.equal(w.terminated, false);
});

test("JS: after a failed first cell, the next cell of that client gets its wire", async () => {
    const disarm = armNextEntryPost();
    send({ type: "JS_RUN", run: "j-first-wire", script: "return 1", wire: { client: "c-j-first-wire" } });
    await settle();
    disarm();
    const next = await jsWired("j-first-wire", "c-j-first-wire");
    assert.equal(next.post?.wire, true, "a leftover wire entry would run this cell with no wire");
});

// --- JavaScript: a queued cell ---

/** A run with a finished-soon first cell, a second queued cell that will fail to post, and a third behind it. */
async function queued(run, client) {
    const one = await jsCell(run);
    const w = jsWorkers().findLast((x) => x.posts.some((p) => p.script !== undefined));
    const firstId = w.posts.findLast((p) => p.script !== undefined).id;
    const twoAnswers = sendCounted({ type: "JS_RUN", run, script: "return 2", ...(client ? { wire: { client } } : {}) });
    const three = send({ type: "JS_RUN", run, script: "return 3" });
    await settle();
    w.throwOn = isEntry;
    w.reply(jsDone(firstId));
    await settle();
    return { w, one, twoAnswers, three, firstId };
}

test("JS: the worker received nothing of a queued cell whose entry post threw (passes already)", async () => {
    const { w } = await queued("j-q-none");
    assert.equal(w.posts.some((p) => p.script === "return 2"), false);
});

test("JS: a queued cell whose entry post throws is answered exactly once, at once, with CELL_NOT_SENT", async () => {
    const { twoAnswers } = await queued("j-q-text");
    assert.equal(twoAnswers.length, 1, "answered now, not at the cell's kill");
    assert.equal(twoAnswers[0].ok, false);
    assert.equal(twoAnswers[0].message ?? twoAnswers[0].error, NOT_SENT);
    assert.doesNotMatch(JSON.stringify(twoAnswers[0]), RAW);
});

test("JS: the cell queued behind the failed one starts without a timer tick, and the worker is not ended by the kill window", async () => {
    const { w, firstId, three } = await queued("j-q-next");
    const started = w.posts.findLast((p) => p.script === "return 3");
    assert.ok(started, "the next cell's post reaches the worker with no tick");
    assert.ok(started.id > firstId);
    w.reply(jsDone(started.id));
    assert.equal((await three).ok, true);
    mock.timers.tick(L.JS_CELL_MS + L.JS_KILL_MS + 1);
    await settle();
    assert.equal(w.terminated, false, "the worker is not terminated for the failed cell");
});

test("JS: after a failed queued cell, the next cell of that client gets its wire", async () => {
    const { w, three, firstId } = await queued("j-q-wire", "c-j-q-wire");
    w.reply(jsDone(w.posts.findLast((p) => p.script === "return 3").id));
    await three;
    const next = await jsWired("j-q-wire", "c-j-q-wire");
    assert.equal(next.post?.wire, true, "a leftover wire entry would run this cell with no wire");
    void firstId;
});

// --- Python: the worker is still reaped when its idle clock was stopped for a cell that never arrived ---

/** The reap's takeDropped ask, if the worker was posted one after the last entry. */
const reapAsked = (w) => w.posts.at(-1)?.takeDropped === true;

test("Python: after a failed entry post, an idle worker is reaped after REAP_LIVE_MS (the clock the cell stopped is restarted)", async () => {
    const w = await pyReady("p-reap");
    await answerNow(pyFailing("p-reap"));
    mock.timers.tick(REAP_LIVE_MS);
    await settle();
    assert.equal(reapAsked(w), true, "the reap asked the worker for its late drops");
});

test("Python: control: after an answered cell, the same tick makes the reap's ask", async () => {
    const first = await pyCell("p-reap-ctl");
    first.w.reply({ id: first.id, ok: true, stdout: "" });
    await first.answer;
    mock.timers.tick(REAP_LIVE_MS);
    await settle();
    assert.equal(reapAsked(first.w), true);
});

// --- Python: the run's first cell ---

test("Python: a fresh run's first cell whose entry post throws leaves a live worker, no namespace drop, and the next cell runs on it", async () => {
    const disarm = armNextEntryPost();
    const r = await answerNow(pyFailing("p-fresh"));
    disarm();
    assert.equal(r.error, NOT_SENT);
    const next = await pyCell("p-fresh");
    assert.ok(next.w, "the next cell reaches a worker");
    assert.equal(next.w.posts.some((p) => p.code === "pass"), true);
    next.w.reply({ id: next.id, ok: true, stdout: "" });
    await next.answer;
    mock.timers.tick(120_000 + 1);
    await settle();
    assert.equal(next.w.terminated, false, "no start bound of the failed cell may kill the worker");
    assert.deepEqual(sent.filter((m) => m.type === "PY_NS_DROPPED" && m.run === "p-fresh"), []);
});

// --- Python: a library a worker never received ---

test("Python: a library cell whose entry post throws does not mark the worker as holding a library: removing one restarts nothing", async () => {
    const disarm = armNextEntryPost();
    const r = await answerNow(send({ type: "PY_RUN", code: "", hardened: true, tables: null, principal: "run:p-lib", library: { op: "load", lib: { name: "x" } }, wire: { client: "c-p-lib", run: "p-lib" } }));
    disarm();
    assert.equal(r.error, NOT_SENT);
    const w = pyWorkers().at(-1);
    assert.deepEqual(await send({ type: "PY_DROP_LIBRARIES" }), { ok: true, restarted: 0 });
    assert.equal(w.terminated, false);
    assert.deepEqual(sent.filter((m) => m.type === "PY_NS_DROPPED" && m.run === "p-lib"), []);
});

test("Python: control: after a library cell that was sent, removing a library restarts its worker", async () => {
    const answer = send({ type: "PY_RUN", code: "", hardened: true, tables: null, principal: "run:p-lib-ctl", library: { op: "load", lib: { name: "x" } }, wire: { client: "c-p-lib-ctl", run: "p-lib-ctl" } });
    await settle();
    const w = pyWorkers().at(-1);
    w.reply({ id: w.posts.at(-1).id, ok: true, stdout: "" });
    await answer;
    assert.deepEqual(await send({ type: "PY_DROP_LIBRARIES" }), { ok: true, restarted: 1 });
    assert.equal(w.terminated, true);
});

test("Python: a later library cell whose entry post throws keeps the mark an earlier sent library cell set", async () => {
    const answer = send({ type: "PY_RUN", code: "", hardened: true, tables: null, principal: "run:p-keep", library: { op: "load", lib: { name: "x" } }, wire: { client: "c-p-keep", run: "p-keep" } });
    await settle();
    const w = pyWorkers().at(-1);
    w.reply({ id: w.posts.at(-1).id, ok: true, stdout: "" });
    await answer;
    w.throwOn = isEntry;
    const r = await answerNow(send({ type: "PY_RUN", code: "", hardened: true, tables: null, principal: "run:p-keep", library: { op: "load", lib: { name: "y" } }, wire: { client: "c-p-keep", run: "p-keep" } }));
    assert.equal(r.error, NOT_SENT);
    assert.deepEqual(await send({ type: "PY_DROP_LIBRARIES" }), { ok: true, restarted: 1 });
    assert.equal(w.terminated, true);
});

// --- JavaScript: the run's worker could not be made ---

test("JS: a js-worker that cannot be constructed answers JS_RUN exactly once, with CELL_NOT_SENT and no raw text", async () => {
    FakeWorker.throwOnJsConstruct = true;
    const answers = sendCounted({ type: "JS_RUN", run: "j-ctor", script: "return 1" });
    await settle();
    FakeWorker.throwOnJsConstruct = false;
    assert.equal(answers.length, 1);
    assert.equal(answers[0].ok, false);
    assert.equal(answers[0].message, NOT_SENT);
    assert.doesNotMatch(JSON.stringify(answers[0]), RAW);
});
