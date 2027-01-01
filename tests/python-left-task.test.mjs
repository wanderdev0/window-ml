// python-left-task.test.mjs — what an approved Python cell left running as a task of its run (docs/spec/ASYNC_CALLS.md "(b)",
// item 3): who may leave anything, the line on the result, the task's end, cancel and tail, and a detached cell's second task.

// The real worker modules and the real python_exec tool under a mocked `chrome`, which plays the offscreen document: each
// PY_RUN stays in flight until the test ends it by its code, and each PY_LEFT until the test says how the work ended.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
globalThis.indexedDB = new IDBFactory();

const T = { timeout: 20000 };
const EXT = "ext-id";
const sent = [], answers = new Map(), ends = new Map(), session = {};
let local = {}, output = null, onCancel = null, onCellCancel = null;
globalThis.chrome = {
    runtime: {
        id: EXT, lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://${EXT}/${p}`,
        sendMessage: async (m) => {
            sent.push(JSON.parse(JSON.stringify(m)));
            if (m.type === "PY_CANCEL") return onCellCancel?.(m) ?? { how: "ended" };
            if (m.type === "PY_TAIL") return { running: true, text: "" };
            if (m.type === "PY_HAS_RUN") return { held: true };
            if (m.type === "PY_RESULT") return { result: null };
            if (m.type === "PY_RUN") return new Promise((r) => answers.set(m.cell, r));
            if (m.type === "PY_LEFT") return new Promise((r) => ends.set(m.client, r));
            if (m.type === "PY_LEFT_TAIL") return output;
            if (m.type === "PY_LEFT_CANCEL") { ends.get(m.client)?.(onCancel ?? end({ how: "cancelled" })); return true; }
            return { ok: true, stdout: "" };
        },
    },
    offscreen: { hasDocument: async () => true },
    storage: {
        local: { get: async () => local, set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}), chatUrl: "http://host/api/chat/completions", apiKey: "sk-test" }), set: async () => {} },
        session: {
            get: async (k) => { const keys = typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k ?? session); return Object.fromEntries(keys.filter((x) => x in session).map((x) => [x, session[x]])); },
            set: async (o) => { Object.assign(session, JSON.parse(JSON.stringify(o))); }, remove: async (k) => { for (const x of [k].flat()) delete session[x]; },
        },
        onChanged: { addListener() {} },
    },
    tabs: {},
};
const { pyKernelBusy } = await import("../src/sw/sw-python-task.ts");
const { pythonStarted } = await import("../src/sw/sw-python.ts");
const { plainPyOutcome, PLAIN_NOTE } = await import("../src/sw/sw-python-late.ts");
const { taskAction, endTasks, openTasks, closeTurnTasks, endTurnTasks, stopTaskByPerson, taskOutputOf, taskRowsOf, taskCallEnded, taskNow, sendTaskViewsTo, TASK_NOT_STARTED } = await import("../src/sw/sw-tasks.ts");
const { buildWorkerTools, grantRunPython } = await import("../src/sw/worker-tools.ts");
const { runControllers, runInboxes, releaseSessionTokens, workerRunsStarting } = await import("../src/sw/sw-runs.ts");
const { wireClient } = await import("../src/sw/ml-wire-serve.ts");
const { hostTaskAsks, raiseAsk } = await import("../src/sw/sw-asks.ts");
const { detachPyLeft } = await import("../src/sw/sw-py-left.ts");
const { __resetPrivacyCopy, PRIVACY_KEY } = await import("../src/sw/sw-privacy.ts");
const P = await import("../src/python/py-left.ts");

const OFFSCREEN = { id: EXT, url: `chrome-extension://${EXT}/offscreen.html` };
const until = async (f, ms = 3000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error("timed out waiting"); await new Promise((r) => setTimeout(r, 5)); } };
const flush = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
const end = (o = {}) => ({ how: "done", waiting: 0, error: "", text: "", dropped: 0, ...o });
const idOf = (text) => /is task (t[0-9a-f]{6})\. It runs on/.exec(text)?.[1];

let n = 0;
/** A worker-hosted run in a live turn, with the real python_exec. */
function newRun() {
    const runId = `run-left-${++n}`, ctl = new AbortController(), from = sent.length;
    workerRunsStarting.add(runId);
    runControllers.set(runId, ctl);
    runInboxes.set(runId, { tabId: 7, queue: [] });
    openTasks(runId, () => {});
    const tool = buildWorkerTools(runId, 7, () => "https://x.example/", ["python_exec"]).find((t) => t.name === "python_exec");
    const run = {
        runId, ctl,
        sent: (code) => sent.slice(from).filter((m) => m.type === "PY_RUN" && m.wire?.run === runId && m.code === code),
        of: (type) => sent.slice(from).filter((m) => m.type === type),
        call: (code, args = {}, grant = {}) => {
            grantRunPython(runId, { sheets: [], code, turn: ctl.signal, approved: true, step: { seq: 4, local: { step: 1, seq: 4 } }, ...grant });
            const p = Promise.resolve(tool.run({ code, ...args })).then((r) => (typeof r === "string" ? r : r.content), (e) => `threw: ${e.message}`);
            p.finally(() => grantRunPython(runId, null));
            return p;
        },
        client: (code) => run.sent(code).at(-1).wire.client,
        start: (code) => pythonStarted({ type: "PY_STARTED", cell: run.sent(code).at(-1).cell }, OFFSCREEN),
        /** Its script returns. */
        back: (code, r = {}) => answers.get(run.sent(code).at(-1).cell)({ ok: true, stdout: "", ...r }),
        /** What it left running is over. */
        over: (code, o) => ends.get(run.client(code))(end(o)),
        /** A cell that returns with work still running; its text and that work's task. */
        leave: async (code = "go()", r = {}) => {
            const p = run.call(code);
            await until(() => run.sent(code).length === 1);
            run.start(code);
            run.back(code, { value: 1, left: true, ...r });
            const text = await p;
            return { text, id: idOf(text), client: run.client(code) };
        },
        /** A cell past its lease: its task. */
        detach: async (code) => {
            const p = run.call(code, { expect_ms: 20 });
            await until(() => run.sent(code).length === 1);
            run.start(code);
            const text = await p;
            assert.match(text, /^Detached: /);
            return /as task (t[0-9a-f]{6})/.exec(text)[1];
        },
        inbox: () => runInboxes.get(runId)?.queue.map((q) => q.text) ?? [],
        row: (id) => taskRowsOf(runId).find((r) => r.id === id),
        done: async () => { output = null; onCancel = null; onCellCancel = null; await endTasks(runId); runControllers.delete(runId); runInboxes.delete(runId); workerRunsStarting.delete(runId); },
    };
    return run;
}
/** `f` with a run that is always put away. */
const withRun = async (f) => { const run = newRun(); try { await f(run); } finally { await run.done(); } };

// --- who may leave work running, and what the result says ---

test("only a cell outside the dialect is sent with leave to let work run on, with the cap and when this worker started", T, () => withRun(async (run) => {
    const { client } = await run.leave("go()");
    const [m] = run.sent("go()");
    assert.deepEqual(Object.keys(m.left).sort(), ["capMs", "from"]);
    assert.ok(m.left.capMs > 0 && m.left.from <= Date.now());
    assert.equal(run.of("PY_LEFT").filter((x) => x.client === client).length, 1, "its end is asked for at once");
    void run.call("inside()", {}, { inside: true });
    await until(() => run.sent("inside()").length === 1);
    assert.equal("left" in run.sent("inside()")[0], false);
    run.back("inside()");
}));

test("a cell that left work running answers its value and names the task; the task is the cell's own step and code", T, () => withRun(async (run) => {
    const { text, id, client } = await run.leave("go()");
    assert.ok(text.endsWith(P.pyLeftText(id)), text);
    assert.doesNotMatch(text, / {2}/);
    const row = run.row(id);
    assert.deepEqual([row.tool, row.status, row.step, row.cell, row.stopCost], ["python_exec", "running", 4, "go()", "may-reset-python"]);
    assert.equal(wireClient(client).task, id, "its later calls are the task's");
    assert.equal(pyKernelBusy(run.runId), null, "the next cell need not wait for it");
}));

test("a cell that raised and left work running says the error, then the task", T, () => withRun(async (run) => {
    const { text, id } = await run.leave("go()", { ok: false, value: undefined, error: "ValueError: no" });
    assert.match(text, /ValueError: no/);
    assert.ok(id && text.endsWith(P.pyLeftText(id)), text);
}));

test("a cell past the number a run may keep says its tasks were cancelled, and makes no task", T, () => withRun(async (run) => {
    const { text, client } = await run.leave("go()", { left: undefined, leftMany: true });
    assert.ok(text.endsWith(P.PY_LEFT_MANY), text);
    assert.equal(taskRowsOf(run.runId).length, 0);
    assert.equal(wireClient(client), undefined, "its calls are over");
}));

test("a cell that left nothing says nothing of it, and its wire closes", T, () => withRun(async (run) => {
    const { text, client } = await run.leave("go()", { left: undefined });
    assert.doesNotMatch(text, /Still running|asyncio/);
    assert.equal(wireClient(client), undefined);
    assert.equal(run.of("PY_LEFT").length, 0);
}));

test("a cell whose turn is stopped as it returns leaves no task: what it left is cancelled", T, () => withRun(async (run) => {
    const p = run.call("go()");
    await until(() => run.sent("go()").length === 1);
    run.start("go()");
    run.ctl.abort();
    run.back("go()", { value: 1, left: true });
    assert.doesNotMatch(await p, /Still running/);
    await flush();
    assert.equal(taskRowsOf(run.runId).length, 0);
    assert.equal(run.of("PY_LEFT_CANCEL").length, 1);
    assert.equal(wireClient(run.client("go()")), undefined);
}));

// --- how it ends ---

for (const [name, o, status, head] of [
    ["by itself", {}, "done", P.pyLeftDoneText(0)],
    ["with one task waiting for a later cell", { waiting: 1 }, "done", P.pyLeftDoneText(1)],
    ["with several waiting", { waiting: 3 }, "done", P.pyLeftDoneText(3)],
    ["with an error nobody awaited", { error: "KeyError: 'x'" }, "failed", P.pyLeftErrorText("KeyError: 'x'")],
    ["with the run's Python", { how: "lost" }, "failed", P.PY_LEFT_LOST],
    ["at the cap", { how: "cancelled" }, "cancelled", /^stopped: it reached the limit of \d+ min\.$/],
    ["at the cap, by ending the run's Python", { how: "killed" }, "cancelled", /^stopped by restarting this run's Python: .* It had reached the limit of \d+ min\.$/],
]) test(`work that ends ${name} goes to the model once, and its wire closes`, T, () => withRun(async (run) => {
    const { id, client } = await run.leave("go()");
    run.over("go()", o);
    await until(() => run.row(id).status !== "running");
    await flush();
    const row = run.row(id);
    assert.equal(row.status, status);
    if (typeof head === "string") assert.equal(row.text, head); else assert.match(row.text, head);
    assert.equal(run.inbox().length, 1);
    assert.ok(run.inbox()[0].includes(row.text));
    assert.equal(wireClient(client), undefined);
}));

test("the sentences are the accepted ones", () => {
    assert.equal(P.pyLeftDoneText(0), "Nothing this cell left is running any more.");
    assert.equal(P.pyLeftDoneText(1), "Nothing this cell left is running any more. 1 of its asyncio tasks still waits for something only a later cell can give.");
    assert.equal(P.pyLeftDoneText(2), "Nothing this cell left is running any more. 2 of its asyncio tasks still wait for something only a later cell can give.");
    assert.equal(P.pyLeftErrorText("ValueError: bad."), "A task this cell left running raised: ValueError: bad.");
    assert.equal(P.PY_LEFT_MANY, "Its unfinished asyncio tasks were cancelled: this run already keeps 4 cells running in the background.");
});

test("what it printed after its return follows the end, and all of it is kept when the text is cut", T, () => withRun(async (run) => {
    const short = await run.leave("a()");
    run.over("a()", { text: "tick\n" });
    await until(() => run.row(short.id).status !== "running");
    assert.equal(run.row(short.id).text, `${P.pyLeftDoneText(0)}\n\nstdout:\ntick\n`);
    const long = await run.leave("b()");
    run.over("b()", { text: "x".repeat(200_000) });
    await until(() => run.row(long.id).status !== "running");
    assert.ok(run.row(long.id).text.length < 100_000);
    assert.ok(run.row(long.id).value, "the whole output is stored for a pointer");
}));

// --- cancel, tail, and what does not end it ---

test("a cancel of its task ends the work and says so; one that had to end the run's Python says the variables are gone", T, () => withRun(async (run) => {
    const a = await run.leave("a()");
    assert.ok((await taskAction(run.runId, { op: "cancel", id: a.id })).includes(P.PY_LEFT_CANCELLED));
    await flush();
    assert.equal(run.row(a.id).status, "cancelled");
    assert.equal(wireClient(a.client), undefined);
    const b = await run.leave("b()");
    onCancel = end({ how: "killed" });
    assert.ok((await taskAction(run.runId, { op: "cancel", id: b.id })).includes(P.PY_LEFT_KILLED));
    const c = await run.leave("c()");
    await stopTaskByPerson(run.runId, c.id);
    await flush();
    assert.equal(run.row(c.id).status, "cancelled");
    assert.match(run.row(c.id).text, /names are lost/, "the person's stop says it too");
}));

test("from the cancel on its wire serves nothing, before the sandbox has answered", T, () => withRun(async (run) => {
    const { id, client } = await run.leave("go()");
    let answer;
    onCancel = new Promise((r) => { answer = r; });
    const stop = taskAction(run.runId, { op: "cancel", id });
    await until(() => run.of("PY_LEFT_CANCEL").length === 1);
    await flush();
    assert.equal(run.row(id).status, "running");
    assert.equal(wireClient(client), undefined);
    answer(end({ how: "cancelled" }));
    await stop;
}));

test("its tail is what it printed since the return, a sentence before that, and the person reads all that is kept", T, () => withRun(async (run) => {
    const { id } = await run.leave("go()");
    output = { text: "", marks: [], dropped: false, total: 0 };
    assert.ok((await taskAction(run.runId, { op: "tail", id })).includes(P.PY_LEFT_QUIET));
    output = { text: "one\ntwo\n", marks: [], dropped: false, total: 8 };
    assert.match((await taskAction(run.runId, { op: "tail", id, lines: 1 })).content, /two/);
    assert.match(JSON.stringify(await taskOutputOf(run.runId, id)), /one\\ntwo/);
}));

test("releasing the session cancels it", T, () => withRun(async (run) => {
    const { client } = await run.leave("go()");
    releaseSessionTokens(run.runId, "person");
    await until(() => run.of("PY_LEFT_CANCEL").length === 1);
    assert.equal(run.of("PY_LEFT_CANCEL")[0].client, client);
}));

test("neither the turn's Stop nor its end ends it; the end of the session does", T, () => withRun(async (run) => {
    const { id } = await run.leave("go()");
    run.ctl.abort();
    await endTurnTasks(run.runId);
    closeTurnTasks(run.runId);
    await flush();
    assert.equal(run.row(id).status, "running");
    assert.equal(run.of("PY_LEFT_CANCEL").length, 0);
    await endTasks(run.runId);
    assert.equal(run.of("PY_LEFT_CANCEL").length, 1);
}));

test("what it left is judged by its own cell's approval, while a later cell runs and after it", T, () => withRun(async (run) => {
    const { client } = await run.leave("one()", {});
    const own = wireClient(client).grant;
    assert.equal(own.code, "one()");
    const p = run.call("two()", {}, { sheets: ["sheet-two"] });
    await until(() => run.sent("two()").length === 1);
    run.start("two()");
    const at = () => { const g = wireClient(client).grant; return [g === own, g.code, [...g.sheets]]; };
    assert.deepEqual(at(), [true, "one()", []]);
    assert.deepEqual([...wireClient(run.client("two()")).grant.sheets], ["sheet-two"]);
    run.back("two()");
    await p;
    await flush();
    assert.deepEqual(at(), [true, "one()", []]);
}));

test("the views it made since its return go to its cell's step at its end, and none does while privacy mode covers the run", T, () => withRun(async (run) => {
    const view = { handle: "h1", template: "<b>1</b>" }, put = [];
    sendTaskViewsTo((...a) => { put.push(a); });
    const leave = () => {
        let over;
        const ended = new Promise((r) => { over = r; });
        const id = detachPyLeft({ handle: `h-${++n}`, ended, cancel: async () => {}, output: async () => null }, { runId: run.runId, code: "go()", seq: 4, startedMs: Date.now(), capMs: 60_000, views: async () => [view] });
        return { id, over: () => over(end()) };
    };
    try {
        const open = leave();
        open.over();
        await until(() => run.row(open.id).status === "done");
        assert.deepEqual(put, [[run.runId, 4, [view]]]);
        const covered = leave();
        local = { [PRIVACY_KEY]: { all: true, tabs: [], urls: {}, pending: [] } }; __resetPrivacyCopy();
        covered.over();
        await until(() => run.row(covered.id).status === "done");
        assert.match(run.row(covered.id).text, /^Nothing this cell left is running any more\./);
        assert.equal(put.length, 1);
    } finally { local = {}; __resetPrivacyCopy(); sendTaskViewsTo(() => {}); }
}));

// --- a cell that had itself become a task ---

test("a detached cell that returns with work running ends its own task with its result, which names a second task for that work", T, () => withRun(async (run) => {
    const first = await run.detach("go()"), client = run.client("go()");
    run.back("go()", { value: 41, left: true });
    await until(() => run.row(first).status !== "running");
    const row = run.row(first), second = idOf(row.text);
    assert.equal(row.status, "done");
    assert.match(row.text, /41/);
    assert.ok(second && second !== first && row.text.endsWith(P.pyLeftText(second)), row.text);
    assert.equal(run.row(second).status, "running");
    assert.equal(wireClient(client).task, second);
    assert.equal(pyKernelBusy(run.runId), null);
    // A call that arrived as the first task's, still being judged, is the second's now.
    assert.equal(taskNow(run.runId, first), second);
    assert.equal(taskCallEnded(run.runId, first), false);
    run.over("go()");
    await until(() => run.row(second).status !== "running");
    assert.equal(taskCallEnded(run.runId, first), true);
}));

test("a call judged across the cell's return asks as the work's task, not as the one that ended", T, () => withRun(async (run) => {
    const first = await run.detach("go()"), events = [];
    const unhost = hostTaskAsks({ runId: run.runId, routing: "ui", emit: (e) => events.push(structuredClone(e)) });
    try {
        run.back("go()", { value: 41, left: true });
        await until(() => run.row(first).status !== "running");
        const second = idOf(run.row(first).text);
        const ask = raiseAsk(run.runId, 4, { kind: "sh", facts: { argv: ["ls"] }, task: { id: first, arrivedAt: Date.now() } });
        await until(() => events.some((e) => e.ask?.state === "pending"));
        assert.equal(events.find((e) => e.ask?.state === "pending").ask.task.id, second);
        run.over("go()");
        assert.equal((await ask).state, "ended");
    } finally { unhost(); }
}));

test("a detached cell cancelled as it returns leaves no second task", T, () => withRun(async (run) => {
    const first = await run.detach("go()");
    const stop = stopTaskByPerson(run.runId, first);
    run.back("go()", { value: 41, left: true });
    await stop; await flush();
    assert.equal(taskRowsOf(run.runId).length, 1);
    assert.equal(run.of("PY_LEFT_CANCEL").length, 1);
}));

// --- the next cell, while that work holds the thread ---

/** A cell sent beside work that holds Python, past its lease without a start: its text and its task. */
async function heldCell(run, code = "next()") {
    const p = run.call(code, { expect_ms: 20 });
    await until(() => run.sent(code).length === 1);
    const text = await p;
    return { text, id: /as task (t[0-9a-f]{6})/.exec(text)?.[1] };
}

test("a cell that cannot start becomes a task after its lease and names the task that holds Python", T, () => withRun(async (run) => {
    const left = await run.leave("go()"), b = await heldCell(run);
    assert.ok(b.text.includes(`It has not started: the work of task ${left.id} holds Python. Cancel that task to let it start, or use the task tool`), b.text);
    assert.doesNotMatch(b.text, / {2}|still running/);
    assert.ok(pyKernelBusy(run.runId));
    run.start("next()");
    run.back("next()", { value: 9 });
    await until(() => run.row(b.id).status !== "running");
    assert.deepEqual([run.row(b.id).status, /9/.test(run.row(b.id).text), pyKernelBusy(run.runId)], ["done", true, null]);
    assert.equal(run.row(left.id).status, "running");
}));

test("it names every task that may hold Python, each one the task tool can cancel", T, () => withRun(async (run) => {
    const one = await run.leave("a()"), two = await run.leave("b()"), b = await heldCell(run);
    assert.ok(b.text.includes(`It has not started: the work of task ${one.id} or ${two.id} holds Python.`), b.text);
    for (const id of [one.id, two.id]) assert.equal(await taskAction(run.runId, { op: "cancel", id }), `task ${id}: ${P.PY_LEFT_CANCELLED}`);
    run.start("next()"); run.back("next()", { value: 1 });
    await until(() => run.row(b.id).status === "done");
}));

test("a cell that starts beside it has its whole lease from the start, and says nothing of the other task", T, () => withRun(async (run) => {
    const left = await run.leave("go()"), p = run.call("next()", { expect_ms: 120 });
    await until(() => run.sent("next()").length === 1);
    await new Promise((r) => setTimeout(r, 70));
    const at = Date.now();
    run.start("next()");
    const text = await p;
    assert.ok(Date.now() - at >= 115, `${Date.now() - at} ms after the start`);
    assert.match(text, /^Detached: /);
    assert.ok(!text.includes(left.id) && !/not started/.test(text), text);
    run.back("next()");
}));

test("a run with nothing left running waits for its cell's start, however long that takes", T, () => withRun(async (run) => {
    const p = run.call("only()", { expect_ms: 20 });
    await until(() => run.sent("only()").length === 1);
    assert.equal(await Promise.race([p, new Promise((r) => setTimeout(() => r("waits"), 120))]), "waits");
    run.back("only()");
    await p;
}));

test("a cancel of a cell that never started says so, and the cell after it may run", T, () => withRun(async (run) => {
    await run.leave("go()");
    const b = await heldCell(run);
    onCellCancel = () => { run.back("next()", { ok: false, error: "Cancelled before it started: nothing of it ran." }); return { how: "unstarted" }; };
    assert.equal(await taskAction(run.runId, { op: "cancel", id: b.id }), `task ${b.id}: ${TASK_NOT_STARTED}`);
    await flush();
    assert.deepEqual([run.row(b.id).status, pyKernelBusy(run.runId)], ["cancelled", null]);
    const p = run.call("after()");
    await until(() => run.sent("after()").length === 1);
    run.start("after()"); run.back("after()", { value: 5 });
    assert.match(await p, /5/);
}));

// --- a cell whose service worker restarted while it ran ---

test("the plain result of a cell that outlived its worker says what became of its tasks", () => {
    assert.equal(plainPyOutcome({ ok: true, value: 1, left: true }).text, `1\n${PLAIN_NOTE}\n\n${P.PY_LEFT_RESTARTED}`);
    assert.equal(plainPyOutcome({ ok: true, value: 1, leftMany: true }).text, `1\n${PLAIN_NOTE}\n\n${P.PY_LEFT_MANY}`);
    assert.equal(plainPyOutcome({ ok: true, value: 1 }).text, `1\n${PLAIN_NOTE}`);
});
