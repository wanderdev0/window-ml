// js-offscreen.test.mjs — the JS sandbox in the REAL offscreen document (docs/spec/JS_SANDBOX.md, P2): the `ml` wire's
// map shared with Python, one sandbox per handle, an answer that never crosses to the other sandbox's worker, and the
// handle's entry gone at every end a cell can have. The offscreen document is imported for real under a mocked `chrome`
// and a fake `Worker`, as tests/python-run-namespace.test.mjs does; that file's wire rows are Python's, unedited.
// Not here: the offscreen document CLOSING. Its map dies with it, and the service worker's half (the client closed, so
// a later ML_ANSWER is sent nowhere) is the JS_RUN sender's row, with the service worker.

import { test, mock } from "node:test";
import assert from "node:assert/strict";

// --- a fake chrome and Worker around the real offscreen document ---

const listeners = [];
const sentToWorker = [];
let sendReply = () => undefined;
const workers = [];
class FakeWorker {
    constructor(url, opts) { this.url = url; this.name = opts?.name; this.posts = []; this.terminated = false; workers.push(this); }
    postMessage(m) { this.posts.push(m); }
    terminate() { this.terminated = true; }
    reply(data) { this.onmessage({ data }); }
}
globalThis.Worker = FakeWorker;
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => { const t = realSetTimeout(fn, ms, ...rest); if (ms >= 60_000) t.unref?.(); return t; };
globalThis.chrome = {
    runtime: {
        id: "test",
        getURL: (p) => `chrome-extension://test/${p}`,
        onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: (m) => { sentToWorker.push(m); const r = sendReply(m); return r instanceof Error ? Promise.reject(r) : Promise.resolve(r); },
    },
};
await import("../src/offscreen.ts");
const L = await import("../src/js-sandbox/limits.ts");

const send = (msg, sender = { id: "test" }) => new Promise((resolve) => {
    let handled = false;
    for (const fn of listeners) { if (fn(msg, sender, resolve) === true) { handled = true; break; } }
    if (!handled) resolve(undefined);
});
const tick = () => new Promise((r) => realSetTimeout(r, 0));
const jsWorkers = () => workers.filter((w) => w.url.endsWith("/js-worker.js"));
const pyWorkers = () => workers.filter((w) => w.url.endsWith("/python-worker.js"));
const done = (id, extra = {}) => ({ id, ok: true, value: null, logs: [], droppedLogChars: 0, broken: false, ...extra });
const mlCalls = () => sentToWorker.filter((m) => m.type === "ML_CALL");

/** Start a JS cell for `run` on `client`; resolves once it reached its worker, with that worker and the post. */
async function jsCell(run, client, sender = { id: "test" }) {
    const answer = send({ type: "JS_RUN", run, script: "return 1", ...(client ? { wire: { client } } : {}) }, sender);
    await tick();
    const w = jsWorkers().find((x) => x.posts.some((p) => p.script !== undefined && !p.answered && (p.answered = true)));
    return { answer, w, post: w?.posts.findLast((p) => p.script !== undefined) };
}
/** Start a Python cell on `client` and leave it running; resolves with its worker and the post. */
async function pyCell(run, client) {
    const posted = new Map(workers.map((w) => [w, w.posts.length]));
    const answer = send({ type: "PY_RUN", code: "pass", hardened: true, tables: null, principal: `run:${run}`, wire: { client, run } });
    await tick();
    const w = pyWorkers().find((x) => x.posts.length > (posted.get(x) ?? 0));
    return { answer, w, post: w.posts.at(-1) };
}

// --- who may start a cell ---

test("JS_RUN is the service worker's word only: a tab's, or another extension's, starts nothing", async () => {
    const before = jsWorkers().length;
    assert.equal(await send({ type: "JS_RUN", run: "r0", script: "return 1" }, { id: "test", tab: { id: 1 } }), undefined);
    assert.equal(await send({ type: "JS_RUN", run: "r0", script: "return 1" }, { id: "other" }), undefined);
    assert.equal(jsWorkers().length, before);
});

// --- one sandbox per handle, and answers that never cross ---

test("a JS cell's ml call goes out stamped with its handle and run, and the answer, an ask's later one too, reaches it", async () => {
    sendReply = (m) => m.type === "ML_CALL" ? (m.call === "gated" ? { seq: m.seq, ask: {} } : { seq: m.seq, value: 7 }) : undefined;
    try {
        const { answer, w, post } = await jsCell("r1", "mlw-j1");
        assert.equal(post.wire, true);
        assert.ok(!JSON.stringify(post).includes("mlw-j1"), "the handle never reaches the worker");
        w.reply({ id: post.id, mlCall: { seq: 1, call: "config", args: [{ client: "mlw-other", run: "other" }], client: "forged", run: "forged" } });
        await tick();
        assert.deepEqual([mlCalls().at(-1).client, mlCalls().at(-1).run], ["mlw-j1", "r1"], "neither the call's fields nor its arguments stamp it");
        assert.deepEqual(mlCalls().at(-1).args, [{ client: "mlw-other", run: "other" }], "the arguments go as they are, as arguments");
        assert.deepEqual(w.posts.at(-1), { id: post.id, mlAnswer: { seq: 1, answer: { seq: 1, value: 7 } } });
        w.reply({ id: post.id, mlCall: { seq: 2, call: "gated", args: [] } });
        await tick();
        assert.equal(w.posts.filter((p) => p.mlAnswer?.seq === 2).length, 0);
        assert.deepEqual(await send({ type: "ML_ANSWER", client: "mlw-j1", answer: { seq: 2, value: "yes" } }), { ok: true });
        assert.deepEqual(w.posts.at(-1).mlAnswer, { seq: 2, answer: { seq: 2, value: "yes" } });
        w.reply(done(post.id));
        assert.equal((await answer).ok, true);
    } finally { sendReply = () => undefined; }
});

test("a handle a Python cell holds: a JS cell on it gets no wire, relays nothing, and the answer reaches only Python", async () => {
    const py = await pyCell("x1", "mlw-same-1");
    const js = await jsCell("x1j", "mlw-same-1");
    assert.equal(js.post.wire, false, "the JS cell runs with no wire");
    const sent = mlCalls().length;
    js.w.reply({ id: js.post.id, mlCall: { seq: 1, call: "config", args: [] } });
    await tick();
    assert.equal(mlCalls().length, sent, "nothing went out on the handle");
    assert.equal(js.w.posts.at(-1).mlAnswer.answer.error.code, "Refused");
    const jsPosts = js.w.posts.length;
    await send({ type: "ML_ANSWER", client: "mlw-same-1", answer: { seq: 9, value: "for-python" } });
    assert.equal(js.w.posts.length, jsPosts, "the JS worker was posted nothing");
    assert.deepEqual(py.w.posts.at(-1).mlAnswer, { seq: 9, answer: { seq: 9, value: "for-python" } }, "positive control: Python got it");
    js.w.reply(done(js.post.id));
    await js.answer;
    py.w.reply({ id: py.post.id, ok: true, stdout: "" });
    await py.answer;
});

test("a handle a JS cell holds: a Python cell on it relays nothing, and the answer reaches only the JS worker", async () => {
    const js = await jsCell("x2", "mlw-same-2");
    assert.equal(js.post.wire, true);
    const py = await pyCell("x2p", "mlw-same-2");
    const sent = mlCalls().length;
    py.w.reply({ id: py.post.id, mlCall: { seq: 1, call: "config", args: [] } });
    await tick();
    assert.equal(mlCalls().length, sent, "nothing went out on the handle");
    assert.equal(py.w.posts.at(-1).mlAnswer.answer.error.code, "Refused");
    const pyPosts = py.w.posts.length;
    await send({ type: "ML_ANSWER", client: "mlw-same-2", answer: { seq: 4, value: "for-js" } });
    assert.equal(py.w.posts.length, pyPosts, "the Python worker was posted nothing");
    assert.deepEqual(js.w.posts.at(-1).mlAnswer, { seq: 4, answer: { seq: 4, value: "for-js" } }, "positive control: JS got it");
    py.w.reply({ id: py.post.id, ok: true, stdout: "" });
    await py.answer;
    js.w.reply(done(js.post.id));
    await js.answer;
});

test("an ML_ANSWER for a handle no cell holds (forged) is posted to no worker", async () => {
    const js = await jsCell("x3", "mlw-real-3");
    const counts = workers.map((w) => w.posts.length);
    assert.equal(await send({ type: "ML_ANSWER", client: "mlw-forged", answer: { seq: 1, value: "x" } }), undefined);
    assert.deepEqual(workers.map((w) => w.posts.length), counts);
    js.w.reply(done(js.post.id));
    await js.answer;
});

// --- a Python cell's end unbinds only its own entry: the handle's sandbox AND the cell's id ---

test("a Python cell killed after a later Python cell rebound its handle leaves the later cell's wire answering", async () => {
    // Two runs, so two workers; B's bind replaces A's entry, and A's start timeout kills A alone, 60 s before B's.
    sendReply = (m) => m.type === "ML_CALL" ? { seq: m.seq, value: "for-b" } : undefined;
    mock.timers.enable({ apis: ["setTimeout"] });
    let b;
    try {
        const a = await pyCell("own-a", "mlw-own-1");
        mock.timers.tick(60_000);
        b = await pyCell("own-b", "mlw-own-1");
        assert.notEqual(a.w, b.w);
        mock.timers.tick(60_001);
        const killed = await Promise.race([a.answer, new Promise((r) => realSetTimeout(() => r("not answered"), 500))]);
        assert.equal(killed?.ok, false, "A's start timeout killed A");
        assert.equal(b.w.terminated, false, "B's worker is untouched");
        b.w.reply({ id: b.post.id, mlCall: { seq: 2, call: "config", args: [] } });
        await tick(); await tick();
        assert.ok(mlCalls().some((m) => m.client === "mlw-own-1" && m.seq === 2), "B's call went out on the handle");
        assert.deepEqual(b.w.posts.at(-1), { id: b.post.id, mlAnswer: { seq: 2, answer: { seq: 2, value: "for-b" } } }, "B's call is answered");
    } finally {
        mock.timers.reset();
        sendReply = () => undefined;
        if (b) { b.w.reply({ id: b.post.id, ok: true, stdout: "" }); await b.answer; }
    }
});

test("a Python cell ending with the same id as the JS cell holding its handle leaves the JS cell's wire answering", async () => {
    // The two sandboxes count cell ids apart (offscreen.ts `nextId`, js-host.ts `seq`): finish throwaway cells on
    // whichever side is behind until the next ids meet, so the JS cell's id and the Python cell's id are one N.
    const pyNext = async () => {
        const p = await pyCell("own-pad-py", `mlw-own-pad-${workers.length}-${Date.now()}`);
        p.w.reply({ id: p.post.id, ok: true, stdout: "" });
        await p.answer;
        return p.post.id + 1;
    };
    const jsNext = async () => {
        const j = await jsCell("own-pad-js");
        j.w.reply(done(j.post.id));
        await j.answer;
        return j.post.id + 1;
    };
    let nextPy = await pyNext();
    let nextJs = await jsNext();
    while (nextPy !== nextJs) {
        if (nextPy < nextJs) nextPy = await pyNext(); else nextJs = await jsNext();
    }
    const js = await jsCell("own-js", "mlw-own-2");
    let py;
    try {
        assert.equal(js.post.wire, true);
        py = await pyCell("own-py", "mlw-own-2");
        assert.equal(py.post.id, js.post.id, "the Python cell's id is the JS cell's");
        py.w.reply({ id: py.post.id, ok: true, stdout: "" });
        assert.equal((await py.answer).ok, true);
        assert.deepEqual(await send({ type: "ML_ANSWER", client: "mlw-own-2", answer: { seq: 5, value: "still-js" } }), { ok: true });
        assert.deepEqual(js.w.posts.at(-1), { id: js.post.id, mlAnswer: { seq: 5, answer: { seq: 5, value: "still-js" } } }, "the JS cell is answered");
    } finally {
        if (py && !(await Promise.race([py.answer.then(() => true), new Promise((r) => realSetTimeout(() => r(false), 50))]))) { py.w.reply({ id: py.post.id, ok: true, stdout: "" }); await py.answer; }
        js.w.reply(done(js.post.id));
        await js.answer;
    }
});

// --- the handle's entry is gone at every end ---

/** After the cell ended, a late answer for its handle reaches no worker, and the handle can be bound afresh. */
async function assertGone(client) {
    const counts = workers.map((w) => w.posts.length);
    assert.equal(await send({ type: "ML_ANSWER", client, answer: { seq: 1, value: "late" } }), undefined, "no entry answers");
    assert.deepEqual(workers.map((w) => w.posts.length), counts, "no worker was posted the late answer");
}

const ENDS = [
    ["a normal return", {}],
    ["a throw", { ok: false, stop: "threw", message: "Error: x" }],
    ["the time bound", { ok: false, stop: "time", message: L.JS_BOUND_TEXT.time }],
    ["the memory bound", { ok: false, stop: "memory", message: L.JS_BOUND_TEXT.memory }],
    ["a wasm abort (the worker restarts)", { ok: false, stop: "crashed", message: L.JS_BOUND_TEXT.crashed, broken: true }],
    ["a promise that never settled", { ok: false, stop: "pending", message: "The script's promise never settled: nothing it was waiting for can answer." }],
];
for (const [name, outcome] of ENDS) {
    test(`the handle's entry is gone after ${name}`, async () => {
        const client = `mlw-end-${name.replace(/\W+/g, "-")}`;
        const js = await jsCell(`end-${client}`, client);
        js.w.reply(done(js.post.id, outcome));
        const got = await js.answer;
        assert.equal(got.ok, outcome.ok ?? true);
        await assertGone(client);
    });
}

test("the handle's entry is gone after the kill (an interrupt that did not land)", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
        const js = await jsCell("end-kill", "mlw-end-kill");
        mock.timers.tick(L.JS_CELL_MS + L.JS_KILL_MS);
        const got = await js.answer;
        assert.deepEqual([got.stop, got.message, js.w.terminated], ["kill", L.JS_BOUND_TEXT.kill, true]);
        await assertGone("mlw-end-kill");
    } finally { mock.timers.reset(); }
});

test("the handle's entry is gone after the run ends (JS_END_RUN), and the cell in flight reads the kill", async () => {
    // Under mock timers no bound can end the cell, so only JS_END_RUN can answer it; a real-time race says if it did not.
    mock.timers.enable({ apis: ["setTimeout"] });
    let js;
    try {
        js = await jsCell("end-run", "mlw-end-run");
        assert.equal(await send({ type: "JS_END_RUN", run: "end-run" }), undefined);
        const got = await Promise.race([js.answer, new Promise((r) => realSetTimeout(() => r("not answered"), 1_000))]);
        assert.equal(got?.stop, "kill", "the run's end, not a bound, ended the cell");
    } finally { mock.timers.reset(); }
    assert.equal(js.w.terminated, true);
    await assertGone("mlw-end-run");
});

test("the worker's own error is a crash, and the handle's entry is gone", async () => {
    const js = await jsCell("end-err", "mlw-end-err");
    js.w.onerror({ message: "boom" });
    assert.equal((await js.answer).stop, "crashed");
    await assertGone("mlw-end-err");
});

// --- a table's bytes never move for a JS cell ---

test("a JS cell's ml.table answer that is bytes is Absent before any read: no secret forms asked, no bytes posted", async () => {
    const H = await import("../src/js-sandbox/js-host.ts");
    for (const data of [{ kind: "value", key: "tbl-1", label: "t" }, { kind: "file", path: "/files/a.parquet" }]) {
        sendReply = (m) => m.type === "ML_CALL" ? { seq: m.seq, value: { data, source: { label: "s" } } } : undefined;
        try {
            const client = `mlw-tb-${data.kind}`;
            const js = await jsCell(`tb-${data.kind}`, client);
            const before = sentToWorker.length;
            js.w.reply({ id: js.post.id, mlCall: { seq: 1, call: "table", args: ["s"] } });
            await tick(); await tick();
            const after = sentToWorker.slice(before).map((m) => m.type);
            assert.deepEqual(after, ["ML_CALL"], `${data.kind}: nothing but the call itself left the document (no FILES_SECRET_FORMS)`);
            const posted = js.w.posts.at(-1);
            assert.deepEqual(posted.mlAnswer, { seq: 1, answer: { seq: 1, error: { code: "Absent", message: H.JS_TABLE_BYTES } } });
            assert.equal("buffer" in posted.mlAnswer, false, "no bytes beside the answer");
            js.w.reply(done(js.post.id));
            await js.answer;
        } finally { sendReply = () => undefined; }
    }
    // Positive control: the same stored-table answer to a PYTHON cell goes on to read (it asks for the secret forms).
    sendReply = (m) => m.type === "ML_CALL" ? { seq: m.seq, value: { data: { kind: "value", key: "tbl-1" }, source: { label: "s" } } } : m.type === "FILES_SECRET_FORMS" ? { forms: null } : undefined;
    try {
        const py = await pyCell("tb-py", "mlw-tb-py");
        const before = sentToWorker.length;
        py.w.reply({ id: py.post.id, mlCall: { seq: 1, call: "table", args: ["s"] } });
        await tick(); await tick();
        assert.ok(sentToWorker.slice(before).some((m) => m.type === "FILES_SECRET_FORMS"), "Python's read went ahead");
        py.w.reply({ id: py.post.id, ok: true, stdout: "" });
        await py.answer;
    } finally { sendReply = () => undefined; }
});

test("a JS cell's ml.table answer of rows passes as it is", async () => {
    sendReply = (m) => m.type === "ML_CALL" ? { seq: m.seq, value: { rows: [[1, 2]] } } : undefined;
    try {
        const js = await jsCell("tb-rows", "mlw-tb-rows");
        js.w.reply({ id: js.post.id, mlCall: { seq: 1, call: "table", args: ["current"] } });
        await tick(); await tick();
        assert.deepEqual(js.w.posts.at(-1).mlAnswer, { seq: 1, answer: { seq: 1, value: { rows: [[1, 2]] } } });
        js.w.reply(done(js.post.id));
        await js.answer;
    } finally { sendReply = () => undefined; }
});

// --- a relay the worker never answered (the worker stopped) ---

const CHROME_TEXT = "A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received";
const restarted = (call) => `ml.${call}: the extension restarted before this call answered. It may not have run.`;
const rejectWithChrome = (m) => m.type === "ML_CALL" ? new Error(CHROME_TEXT) : undefined;
/** The error a cell's worker was posted for `seq`, once the relay settled; the relay posts exactly one answer for it. */
const answerError = (w, seq) => {
    const answers = w.posts.filter((p) => p.mlAnswer?.seq === seq);
    assert.equal(answers.length, 1, "exactly one answer for the seq");
    return answers[0].mlAnswer.answer.error;
};

for (const call of ["fetch", "sh"]) {
    test(`a Python cell's ml.${call} the worker never answered reads that the extension restarted, never Chrome's transport text`, async () => {
        sendReply = rejectWithChrome;
        try {
            const py = await pyCell(`rej-py-${call}`, `mlw-rej-py-${call}`);
            py.w.reply({ id: py.post.id, mlCall: { seq: 1, call, args: [] } });
            await tick();
            const err = answerError(py.w, 1);
            assert.equal(err.code, "Failed");
            assert.equal(err.message, restarted(call));
            assert.ok(!/message channel|listener/.test(err.message), "no Chrome text");
            py.w.reply({ id: py.post.id, ok: true, stdout: "" });
            await py.answer;
        } finally { sendReply = () => undefined; }
    });
}

for (const call of ["fetch", "sh"]) {
    test(`a JS cell's ml.${call} the worker never answered reads that the extension restarted, never Chrome's transport text`, async () => {
        sendReply = rejectWithChrome;
        try {
            const { answer, w, post } = await jsCell(`rej-js-${call}`, `mlw-rej-js-${call}`);
            w.reply({ id: post.id, mlCall: { seq: 1, call, args: [] } });
            await tick();
            const err = answerError(w, 1);
            assert.equal(err.code, "Failed");
            assert.equal(err.message, restarted(call));
            assert.ok(!/message channel|listener/.test(err.message), "no Chrome text");
            w.reply(done(post.id));
            await answer;
        } finally { sendReply = () => undefined; }
    });
}

test("a Python cell's ml call that asks first gets no answer until ML_ANSWER, then exactly that one", async () => {
    sendReply = (m) => m.type === "ML_CALL" ? { seq: m.seq, ask: {} } : undefined;
    try {
        const py = await pyCell("ask-py", "mlw-ask-py");
        py.w.reply({ id: py.post.id, mlCall: { seq: 1, call: "fetch", args: [] } });
        await tick();
        assert.equal(py.w.posts.filter((p) => p.mlAnswer?.seq === 1).length, 0, "an ask first answer is not posted");
        assert.deepEqual(await send({ type: "ML_ANSWER", client: "mlw-ask-py", answer: { seq: 1, value: "yes" } }), { ok: true });
        await tick();
        const answers = py.w.posts.filter((p) => p.mlAnswer?.seq === 1);
        assert.equal(answers.length, 1, "exactly one answer for the seq");
        assert.deepEqual(answers[0].mlAnswer, { seq: 1, answer: { seq: 1, value: "yes" } });
        py.w.reply({ id: py.post.id, ok: true, stdout: "" });
        await py.answer;
    } finally { sendReply = () => undefined; }
});

test("control: a relay that resolves with an answer is passed to the cell unchanged, in Python and in JS", async () => {
    sendReply = (m) => m.type === "ML_CALL" ? { seq: m.seq, value: "plain" } : undefined;
    try {
        const py = await pyCell("ok-py", "mlw-ok-py");
        py.w.reply({ id: py.post.id, mlCall: { seq: 1, call: "fetch", args: [] } });
        const js = await jsCell("ok-js", "mlw-ok-js");
        js.w.reply({ id: js.post.id, mlCall: { seq: 1, call: "fetch", args: [] } });
        await tick();
        assert.deepEqual(py.w.posts.findLast((p) => p.mlAnswer).mlAnswer, { seq: 1, answer: { seq: 1, value: "plain" } });
        assert.deepEqual(js.w.posts.findLast((p) => p.mlAnswer).mlAnswer, { seq: 1, answer: { seq: 1, value: "plain" } });
        py.w.reply({ id: py.post.id, ok: true, stdout: "" });
        await py.answer;
        js.w.reply(done(js.post.id));
        await js.answer;
    } finally { sendReply = () => undefined; }
});

// --- what a cell left running ---

const keepFrom = (from = 1) => ({ capMs: 600_000, from });
/** A cell whose script settled with a call open: its answer said `kept`. */
async function keptCell(run, client, keep = keepFrom()) {
    const answer = send({ type: "JS_RUN", run, script: "return 1", wire: { client, keep } });
    await tick();
    const w = jsWorkers().findLast((x) => x.posts.some((p) => p.script !== undefined && !p.answered));
    const post = w.posts.findLast((p) => p.script !== undefined);
    post.answered = true;
    w.reply(done(post.id, { kept: true }));
    return { answer: await answer, w, post };
}
const LEFT = { ok: true, answered: 1, failed: 0, logs: [], droppedLogChars: 0, broken: false };

test("a kept cell's end is the answer to the service worker's own question, whether it asked before or after, and is told once", async () => {
    for (const asksFirst of [true, false]) {
        const c = `mlw-kept-${asksFirst}`, k = await keptCell(`k-${asksFirst}`, c);
        assert.equal(k.answer.kept, true);
        let asked = asksFirst ? send({ type: "JS_LEFT", client: c }) : null;
        const before = sentToWorker.length;
        k.w.reply({ id: k.post.id, left: LEFT });
        await tick();
        assert.equal(sentToWorker.length, before, "nothing is sent to the service worker unasked");
        asked ??= send({ type: "JS_LEFT", client: c });
        assert.deepEqual(await asked, LEFT);
        assert.equal(await send({ type: "JS_LEFT", client: c }), null, "and read once");
    }
});

test("a kept cell's calls still go out on its handle, its lines are read and its cancel ends it", async () => {
    const k = await keptCell("k-live", "mlw-live");
    k.w.reply({ id: k.post.id, mlCall: { seq: 3, call: "config", args: [] } });
    await tick();
    assert.deepEqual([mlCalls().at(-1).client, mlCalls().at(-1).seq], ["mlw-live", 3]);
    k.w.reply({ id: k.post.id, late: { level: "log", text: "later" } });
    assert.deepEqual(await send({ type: "JS_TAIL", client: "mlw-live" }), ["later"]);
    const left = send({ type: "JS_LEFT", client: "mlw-live" });
    assert.equal(await send({ type: "JS_CANCEL", client: "mlw-live" }), true);
    assert.equal((await left).stop, "cancelled");
    assert.equal(k.w.terminated, true);
    assert.equal(await send({ type: "JS_TAIL", client: "mlw-live" }), null);
    const calls = mlCalls().length;
    k.w.reply({ id: k.post.id, mlCall: { seq: 4, call: "config", args: [] } });
    assert.equal(mlCalls().length, calls, "a call after the cancel goes nowhere");
});

test("only the service worker's word reaches a kept cell: a tab's, another extension's and a page of ours are not answered", async () => {
    const k = await keptCell("k-who", "mlw-who");
    const others = [{ id: "test", tab: { id: 1 }, url: "https://site.example/" }, { id: "other" }, { id: "test", url: "chrome-extension://test/sidebar/chat.html" }, { id: "test", url: "chrome-extension://test/offscreen.html?x=1" }];
    for (const sender of others) for (const type of ["JS_LEFT", "JS_TAIL", "JS_CANCEL"]) assert.equal(await send({ type, client: "mlw-who" }, sender), undefined, `${type} from ${JSON.stringify(sender)}`);
    for (const sender of others) await send({ type: "JS_RUN", run: "k-who2", script: "return 1", wire: { client: "mlw-who2", keep: keepFrom(99) } }, sender);
    assert.equal(k.w.terminated, false);
    assert.deepEqual(await send({ type: "JS_TAIL", client: "mlw-who" }, { id: "test", url: "chrome-extension://test/background.js" }), [], "control: the service worker is, and the cell still runs");
    await send({ type: "JS_CANCEL", client: "mlw-who" });
});

test("a cell of a later service worker ends what an earlier one's left, and its JS_LEFT finds nothing; the same start, an earlier one or none ends nothing", async () => {
    const k = await keptCell("k-old", "mlw-old", keepFrom(200));
    for (const from of [200, 150, Number.NaN]) {
        const j = send({ type: "JS_RUN", run: `k-other-${from}`, script: "return 1", wire: { client: `mlw-o-${from}`, keep: keepFrom(from) } });
        await tick();
        const w = jsWorkers().at(-1);
        w.reply(done(w.posts.at(-1).id));
        await j;
        assert.equal(k.w.terminated, false, String(from));
    }
    const j = send({ type: "JS_RUN", run: "k-new", script: "return 1", wire: { client: "mlw-new", keep: keepFrom(201) } });
    await tick();
    assert.equal(k.w.terminated, true);
    assert.equal(await send({ type: "JS_LEFT", client: "mlw-old" }), null);
    const w = jsWorkers().at(-1);
    w.reply(done(w.posts.at(-1).id));
    await j;
});

test("a keep whose from or capMs is not a finite number keeps nothing and drops no cell; other keys change nothing", async () => {
    const k = await keptCell("k-num", "mlw-num", { ...keepFrom(250), more: "x" });
    const bad = [];
    for (const v of ["300", null, undefined, Number.NaN, Infinity, [300], true]) bad.push({ capMs: 600_000, from: v }, { capMs: v, from: 300 });
    for (const [i, keep] of bad.entries()) {
        const j = send({ type: "JS_RUN", run: `k-num-${i}`, script: "return 1", wire: { client: `mlw-num-${i}`, keep } });
        await tick();
        const w = jsWorkers().at(-1);
        w.reply(done(w.posts.at(-1).id, { kept: true }));
        assert.equal((await j).kept, undefined, `case ${i}: nothing of it is kept`);
        assert.equal(await send({ type: "JS_LEFT", client: `mlw-num-${i}` }), null);
        assert.equal(k.w.terminated, false, `case ${i}: the kept cell runs on`);
    }
    await send({ type: "JS_CANCEL", client: "mlw-num" });
});
