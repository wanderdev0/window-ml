// stopped-call-mark.test.mjs — the mark a cell with the JavaScript bridges lifted leaves on its run (sw-python.ts `markPythonBridged`).
//
// A cell never sent to the sandbox leaves the run unmarked; a mark an earlier cell set stays. The mark is written before the
// cell is sent, so each hold on it is ended by a cell that was sent, or by a call that ended without sending one. The real
// worker modules and the real python_exec tool under a mocked `chrome`; "stored" is read past an eviction.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
globalThis.indexedDB = new IDBFactory();

const T = { timeout: 20000 };
const EXT = "ext-id";
const sent = [], answers = new Map(), session = {};
let sync = {}, local = {}, cancelHow = "interrupted", onSend = null, onLocal = null, onDocument = null, namespace = { held: true }, tailAnswer = { running: true, text: "" };
globalThis.chrome = {
    runtime: {
        id: EXT, lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://${EXT}/${p}`,
        sendMessage: async (m) => {
            sent.push(JSON.parse(JSON.stringify(m)));
            await onSend?.(m);
            if (m.type === "PY_CANCEL") return { how: cancelHow };
            if (m.type === "PY_TAIL") return tailAnswer;
            if (m.type === "PY_HAS_RUN") return namespace;
            if (m.type === "PY_RESULT") return { result: null };
            if (m.type === "PY_RUN") return new Promise((r) => answers.set(m.cell, r));
            return { ok: true, stdout: "" };
        },
    },
    offscreen: { hasDocument: async () => { await onDocument?.(); return true; } },
    storage: {
        local: { get: async (k) => { await onLocal?.(k); return Object.fromEntries([k].flat().filter((x) => x in local).map((x) => [x, local[x]])); }, set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}), chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", ...sync }), set: async () => {} },
        session: {
            get: async (k) => { const keys = typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k ?? session); return Object.fromEntries(keys.filter((x) => x in session).map((x) => [x, session[x]])); },
            set: async (o) => { Object.assign(session, JSON.parse(JSON.stringify(o))); }, remove: async (k) => { for (const x of [k].flat()) delete session[x]; },
        },
        onChanged: { addListener() {} },
    },
    tabs: {},
};
const { pythonStarted, markPythonBridged, pythonRunBridged, deletePythonRun, evictBridgedCopyForTest, runPython } = await import("../src/sw/sw-python.ts");
const { taskAction, endTasks, openTasks, taskRowsOf } = await import("../src/sw/sw-tasks.ts");
const { buildWorkerTools, grantRunPython } = await import("../src/sw/worker-tools.ts");
const { runControllers, runInboxes, workerRunsStarting } = await import("../src/sw/sw-runs.ts");
const { forgetOffscreen } = await import("../src/sw/sw-offscreen.ts");
const { PY_LEASE_MS } = await import("../src/python/py-lease.ts");

const OFFSCREEN = { id: EXT, url: `chrome-extension://${EXT}/offscreen.html` };
const until = async (f, ms = 3000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error("timed out waiting"); await new Promise((r) => setTimeout(r, 5)); } };
const flush = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };

let n = 0;
/** A worker-hosted run in a live turn, with the real python_exec: `call` sends one cell under its own approval. */
function newRun() {
    const runId = `run-queue-${++n}`, ctl = new AbortController(), from = sent.length;
    workerRunsStarting.add(runId);
    runControllers.set(runId, ctl);
    runInboxes.set(runId, { tabId: 7, queue: [] });
    openTasks(runId, () => {});
    const tool = buildWorkerTools(runId, 7, () => "https://x.example/", ["python_exec"]).find((t) => t.name === "python_exec");
    const run = {
        runId, ctl,
        /** Every PY_RUN of this run whose code is `code` (all of them without one). */
        sent: (code) => sent.slice(from).filter((m) => m.type === "PY_RUN" && m.wire?.run === runId && (code === undefined || m.code === code)),
        cancels: () => sent.slice(from).filter((m) => m.type === "PY_CANCEL"),
        call: (code, args = {}, grant = {}) => {
            grantRunPython(runId, { sheets: [], code, turn: ctl.signal, approved: true, ...grant });
            const p = Promise.resolve(tool.run({ code, ...args })).then((r) => (typeof r === "string" ? r : r.content), (e) => `threw: ${e.message}`);
            p.finally(() => grantRunPython(runId, null));
            return p;
        },
        start: (code) => pythonStarted({ type: "PY_STARTED", cell: run.sent(code).at(-1).cell }, OFFSCREEN),
        /** End a cell in flight. */
        end: (code, r = {}) => answers.get(run.sent(code).at(-1).cell)({ ok: true, stdout: "", ...r }),
        inbox: () => runInboxes.get(runId)?.queue.map((q) => q.text) ?? [],
        row: (id) => taskRowsOf(runId).find((r) => r.id === id),
        done: async () => { for (const m of run.sent()) answers.get(m.cell)?.({ ok: true, stdout: "" }); await endTasks(runId); runControllers.delete(runId); runInboxes.delete(runId); workerRunsStarting.delete(runId); },
    };
    return run;
}
const idIn = (text) => /as task (t[0-9a-f]{6})|is task (t[0-9a-f]{6})/.exec(text)?.slice(1).find(Boolean);
/** Give `run` a detached cell holding its kernel; returns its task id. */
async function hold(run, code = "hold()") {
    const p = run.call(code, { expect_ms: 20 });
    await until(() => run.sent(code).length === 1);
    run.start(code);
    const text = await p;
    assert.match(text, /^Detached: /);
    return idIn(text);
}
/** Send a cell that waits attached past the bound, so it becomes a task; returns its text and id. */
async function queue(run, code, args, grant) {
    mock.timers.enable({ apis: ["setTimeout"] });
    let p;
    try { p = run.call(code, args, grant); await flush(); mock.timers.tick(PY_LEASE_MS); } finally { mock.timers.reset(); }
    const text = await p;
    assert.match(text, /^Queued: /, text);
    return { text, id: idIn(text) };
}

/** The mark as this worker sees it, then as a worker started after an eviction does. */
const marked = async (runId) => { const here = await pythonRunBridged(runId); evictBridgedCopyForTest(); return [here, await pythonRunBridged(runId)]; };

// --- a call that sends no cell takes its mark back ---

test("a mark whose cell is never sent is taken back; one whose cell was sent stays, whatever ends the call", async () => {
    const unsent = await markPythonBridged("m-unsent");
    assert.equal(await pythonRunBridged("m-unsent"), true, "control: it is there before the cell is sent");
    await unsent.release();
    assert.deepEqual(await marked("m-unsent"), [false, false]);
    const sentOne = await markPythonBridged("m-sent");
    sentOne.sent();
    await sentOne.release();
    assert.deepEqual(await marked("m-sent"), [true, true]);
});

test("a mark an earlier cell set stays when a later cell is not sent: in this worker, and after an eviction", async () => {
    for (const evicted of [false, true]) {
        const id = `m-earlier-${evicted}`, first = await markPythonBridged(id);
        first.sent();
        await first.release();
        if (evicted) evictBridgedCopyForTest();
        await (await markPythonBridged(id)).release();
        assert.deepEqual(await marked(id), [true, true], `evicted: ${evicted}`);
    }
});

test("two cells hold one mark: it stays while either may be sent, and goes with the last that was not", async () => {
    const [a, b] = await Promise.all([markPythonBridged("m-two"), markPythonBridged("m-two")]);
    await a.release();
    await a.release();
    assert.equal(await pythonRunBridged("m-two"), true, "the other cell still holds it, and one hold ends once");
    await b.release();
    assert.deepEqual(await marked("m-two"), [false, false]);
});

test("a mark taken back while its own write is in flight is gone once that write ends, and the next read waits for it", async () => {
    const area = chrome.storage.session, real = area.set;
    let go, began;
    const writing = new Promise((r) => { began = r; });
    area.set = async (o) => { area.set = real; began(); await new Promise((r) => { go = r; }); return real(o); };
    const making = markPythonBridged("m-slow");
    await writing;
    const ended = making.then((m) => m.release());
    go();
    await making;
    assert.equal(await pythonRunBridged("m-slow"), false);
    await ended;
    assert.deepEqual(await marked("m-slow"), [false, false]);
});

test("a hold from before the run's namespace was dropped leaves a later mark alone", async () => {
    const old = await markPythonBridged("m-dropped");
    deletePythonRun("m-dropped");
    const next = await markPythonBridged("m-dropped");
    await old.release();
    assert.equal(await pythonRunBridged("m-dropped"), true);
    await next.release();
    assert.deepEqual(await marked("m-dropped"), [false, false]);
});

test("with storage unavailable, this worker's copy follows the same rule", async () => {
    const area = chrome.storage.session, real = area.get;
    area.get = async () => { throw new Error("no storage"); };
    try {
        const a = await markPythonBridged("m-nostore");
        assert.equal(await pythonRunBridged("m-nostore"), true, "control: marked in memory");
        await a.release();
        assert.equal(await pythonRunBridged("m-nostore"), false);
    } finally { area.get = real; }
});

// --- the two places the mark stays, on the cautious side ---

test("a mark whose worker is evicted while its cell is still unsent stays", async () => {
    const m = await markPythonBridged("m-evicted");
    evictBridgedCopyForTest();
    await m.release();
    assert.deepEqual(await marked("m-evicted"), [true, true]);
});

test("a cell whose send failed counts as sent: its mark stays", async () => {
    const m = await markPythonBridged("m-failed");
    let tried = 0;
    onSend = (x) => { if (x.type === "PY_RUN") { tried++; throw new Error("Could not establish connection. Receiving end does not exist."); } };
    try {
        const r = await runPython({ code: "import js" }, "r-failed", { ownSurface: false, untrusted: async () => true, disclose: false, tabUrl: () => "", runGated: true, wireRun: "m-failed", pyCodeOk: () => true, stopped: () => false, onSend: m.sent });
        assert.ok(tried > 0 && r.error, "control: it was sent, and the send failed");
    } finally { onSend = null; }
    await m.release();
    assert.deepEqual(await marked("m-failed"), [true, true]);
});

// --- where the cell is sent ---

test("onSend runs once the stop has been read, and not for a cell that is refused", async () => {
    const caller = (stopped, onSend) => ({ ownSurface: false, untrusted: async () => true, disclose: false, tabUrl: () => "", runGated: true, wireRun: "m-run", pyCodeOk: () => true, stopped, onSend });
    let told = 0;
    const r = await runPython({ code: "import js" }, "r1", caller(() => true, () => told++));
    assert.match(String(r.error), /turn was stopped/);
    assert.equal(told, 0);
    const from = sent.length, live = runPython({ code: "import js" }, "r2", caller(() => false, () => { told++; assert.ok(!sent.slice(from).some((m) => m.type === "PY_RUN"), "told before the message goes"); }));
    await until(() => sent.slice(from).some((m) => m.type === "PY_RUN"));
    assert.equal(told, 1);
    answers.get(undefined)({ ok: true, stdout: "" });
    await live;
});

test("a queued cell keeps the mark after its call ended; cancelled before it starts, the mark goes", T, async () => {
    const run = newRun();
    try {
        await hold(run);
        const mark = await markPythonBridged(run.runId);
        const { id } = await queue(run, "queued()", {}, { bridges: true, mark });
        await mark.release();
        assert.equal(await pythonRunBridged(run.runId), true, "control: the queued cell may still be sent");
        await taskAction(run.runId, { op: "cancel", id });
        await flush();
        assert.equal(run.row(id).status, "cancelled", "control: the queued cell was cancelled");
        assert.equal(run.sent("queued()").length, 0, "control: it was never sent");
        assert.deepEqual(await marked(run.runId), [false, false]);
    } finally { await run.done(); }
});

test("a queued cell that starts keeps the mark for good", T, async () => {
    const run = newRun();
    try {
        await hold(run);
        const mark = await markPythonBridged(run.runId);
        await queue(run, "queued()", {}, { bridges: true, mark });
        await mark.release();
        run.end("hold()");
        await until(() => run.sent("queued()").length === 1);
        run.start("queued()");
        run.end("queued()");
        await flush();
        assert.deepEqual(await marked(run.runId), [true, true]);
    } finally { await run.done(); }
});

test("a cell stopped while it waits attached for the kernel leaves no mark", T, async () => {
    const run = newRun();
    try {
        await hold(run);
        const mark = await markPythonBridged(run.runId);
        const p = run.call("waits()", {}, { bridges: true, mark });
        await flush();
        run.ctl.abort();
        assert.match(await p, /turn was stopped/);
        await mark.release();
        assert.equal(run.sent("waits()").length, 0, "control: it was never sent");
        assert.deepEqual(await marked(run.runId), [false, false]);
    } finally { await run.done(); }
});

test("a cell stopped as the sandbox's document is looked up, before it is sent, leaves no mark", T, async () => {
    const run = newRun();
    let looked = 0;
    try {
        const mark = await markPythonBridged(run.runId);
        forgetOffscreen();   // looked up once, then remembered
        onDocument = () => { looked++; run.ctl.abort(); };
        assert.match(await run.call("starts()", {}, { bridges: true, mark }), /turn was stopped/);
        await mark.release();
        await flush();
        assert.ok(looked > 0, "control: the stop came in that wait");
        assert.equal(run.sent("starts()").length, 0, "control: it was never sent");
        assert.deepEqual(await marked(run.runId), [false, false]);
    } finally { onDocument = null; await run.done(); }
});
