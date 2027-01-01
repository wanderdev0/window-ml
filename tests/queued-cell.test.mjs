// queued-cell.test.mjs — the cell queue of docs/spec/ASYNC_CALLS.md: a python_exec sent while its run's detached cell still
// runs waits for the kernel (sw-python-task.ts `takeKernel`), attached first, then as a task, and what starts, removes or
// refuses it.
//
// The real worker modules and the real python_exec tool under a mocked `chrome`: each cell's PY_RUN stays in flight until the
// test ends it by its code, and the attached wait is ended by a mocked clock.

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { CONSUMERS } from "../src/sw/policy-valid.ts";

const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
globalThis.indexedDB = new IDBFactory();

const T = { timeout: 20000 };
const EXT = "ext-id";
const sent = [], answers = new Map(), session = {};
let sync = {}, local = {}, cancelHow = "interrupted", onSend = null, onLocal = null, namespace = { held: true }, tailAnswer = { running: true, text: "" };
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
    offscreen: { hasDocument: async () => true },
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
const { pyKernelBusy, pyQueueFull, pyDetachedText, blocksNext, dropPyTaskMemory, rehydratePyTask } = await import("../src/sw/sw-python-task.ts");
const { pythonStarted, pythonNamespace } = await import("../src/sw/sw-python.ts");
const { taskAction, endTasks, openTasks, hydrateTasks, dropAllTaskMemory, cancelLevelLostTasks, stopTaskByPerson, taskStarted, taskOutputOf, withTasks, taskRowsOf, LEVEL_LOST, PERSON_STOPPED } = await import("../src/sw/sw-tasks.ts");
const { buildWorkerTools, grantRunPython } = await import("../src/sw/worker-tools.ts");
const { taskRowOf, personCancel } = await import("../src/sw/sw-task-feed.ts");
const { runControllers, runInboxes, workerRunsStarting } = await import("../src/sw/sw-runs.ts");
const { wireClient } = await import("../src/sw/ml-wire-serve.ts");
const { clientTurnStopped } = await import("../src/sw/sw-call-dispatch.ts");
const { setPythonDialectForTest } = await import("../src/agent/python-dialect.ts");
const { PY_LEASE_MS } = await import("../src/python/py-lease.ts");
const { __resetPrivacyCopy, PRIVACY_KEY, PRIVACY_REFUSAL } = await import("../src/sw/sw-privacy.ts");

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

// --- waiting attached, then as a task ---

test("a cell sent while the run's detached cell runs waits, and starts attached with its own lease when that cell is done", T, async () => {
    const run = newRun(); await hold(run);
    try {
        let settled = false;
        const p = run.call("b()", { expect_ms: 40 }); p.then(() => { settled = true; });
        await flush();
        assert.equal(run.sent("b()").length, 0, "it was sent while the kernel was held");
        run.end("hold()");
        await until(() => run.sent("b()").length === 1);
        await new Promise((r) => setTimeout(r, 80));
        assert.equal(settled, false, "its lease ran before the sandbox said it started");
        run.start("b()"); run.end("b()", { stdout: "hi" });
        assert.match(await p, /hi/);
        assert.equal(taskRowsOf(run.runId).length, 1, "a cell that started in time became a task");
    } finally { await run.done(); }
});

test("past the wait it answers with its own task id, nothing of it sent, and starts detached when the kernel is free", T, async () => {
    const run = newRun(), holder = await hold(run);
    try {
        const { text, id } = await queue(run, "b()");
        assert.ok(text.startsWith(`Queued: python_exec is task ${id}, waiting for task ${holder} to end. Nothing of it has run. It starts on its own when ${holder} is done or cancelled, with the names ${holder} leaves; if ${holder} fails, it is not run. `), text);
        assert.doesNotMatch(text, / {2}/);
        assert.notEqual(id, holder);
        assert.equal(run.sent("b()").length, 0);
        assert.equal(run.row(id).queuedBehind, holder);
        assert.match(pyKernelBusy(run.runId), new RegExp(holder), "the kernel is still the running cell's");
        run.end("hold()");
        await until(() => run.sent("b()").length === 1);
        assert.equal(run.row(id).queuedBehind, undefined);
        assert.match(pyKernelBusy(run.runId), new RegExp(id));
        run.end("b()", { stdout: "late" });
        await until(() => run.row(id).status === "done");
        assert.match(run.row(id).text, /late/);
    } finally { await run.done(); }
});

test("the kernel passes to the waiting cell in the step the running one ends: no other call finds it free", T, async () => {
    const run = newRun(); await hold(run);
    try {
        const { id } = await queue(run, "b()");
        const seen = [];
        const holder = pyKernelBusy(run.runId);
        run.end("hold()");
        for (let i = 0; i < 200 && !run.sent("b()").length; i++) { seen.push(pyKernelBusy(run.runId)); await Promise.resolve(); }
        await until(() => run.sent("b()").length === 1);
        assert.ok(seen.every((s) => s === holder || s?.includes(id)), JSON.stringify([...new Set(seen)]));
    } finally { await run.done(); }
});

test("the row leaves the queue before its cell is sent, so a stored row that waits never ran", T, async () => {
    const run = newRun(); await hold(run);
    try {
        const { id } = await queue(run, "b()");
        let atSend;
        onSend = (m) => { if (m.type === "PY_RUN" && m.code === "b()") atSend = run.row(id).queuedBehind; };
        run.end("hold()");
        await until(() => run.sent("b()").length === 1);
        assert.equal(atSend, undefined);
        const before = run.row(id).startedMs;
        await new Promise((r) => setTimeout(r, 15));
        run.start("b()");
        assert.ok(run.row(id).startedMs > before, "its time, and so its cap, counts from the sandbox's start");
    } finally { onSend = null; await run.done(); }
});

test("one cell waits per run: a further one is refused at once, naming both tasks, and another run's cell is not", T, async () => {
    const run = newRun(), holder = await hold(run), other = newRun();
    try {
        const { id } = await queue(run, "b()");
        assert.equal(await run.call("c()"), `threw: busy: task ${holder} is running in this run's Python and task ${id} is queued behind it; await or cancel one first (the task tool).`);
        assert.equal(run.sent("c()").length, 0);
        assert.equal(pyQueueFull(other.runId), null);
        const p = other.call("d()");
        await until(() => other.sent("d()").length === 1);
        other.end("d()"); await p;
        run.end("hold()");
        await until(() => run.sent("b()").length === 1);
        assert.equal(pyQueueFull(run.runId), null, "once it runs, the next may wait behind it");
    } finally { await run.done(); await other.done(); }
});

// --- how the cell before it ended ---

test("blocksNext: done and interrupted let the next cell run; a failure, lost names or an unknown end do not", () => {
    assert.equal(blocksNext("t1", "done", null), null);
    assert.equal(blocksNext("t1", "cancelled", { how: "interrupted" }), null);
    assert.match(blocksNext("t1", "cancelled", { how: "killed" }), /names were lost/);
    assert.equal(blocksNext("t1", "failed", null), "task t1 failed");
    assert.equal(blocksNext("t1", "orphaned", null), "how task t1 ended is not known");
    assert.equal(blocksNext("t1", "cancelled", null), "how task t1 ended is not known");
});

test("the running cell cancelled with its names kept starts the waiting one; cancelled with them lost, or failed, does not", T, async () => {
    for (const [how, r, starts] of [["interrupted", {}, true], ["killed", {}, false], [null, { ok: false, error: "ValueError" }, false]]) {
        const run = newRun(), holder = await hold(run);
        try {
            const { id } = await queue(run, "b()");
            if (how) { cancelHow = how; await taskAction(run.runId, { op: "cancel", id: holder }); }
            run.end("hold()", r);
            if (starts) { await until(() => run.sent("b()").length === 1); continue; }
            await until(() => run.row(id).status === "failed");
            assert.match(run.row(id).text, how ? /^Not run: task t\w+ was cancelled and this run's names were lost with it\. Nothing of it ran; send it again if you still need it\.$/ : /^Not run: task t\w+ failed\. Nothing of it ran; send it again if you still need it\.$/);
            assert.equal(run.sent("b()").length, 0);
            assert.equal(pyKernelBusy(run.runId), null);
        } finally { cancelHow = "interrupted"; await run.done(); }
    }
});

test("a cell still waiting attached when the running one fails is told so in its call, and is not sent", T, async () => {
    const run = newRun(); await hold(run);
    try {
        const p = run.call("b()"); await flush();
        run.end("hold()", { ok: false, error: "ValueError" });
        assert.match(await p, /Not run: task t\w+ failed\./);
        assert.equal(run.sent("b()").length, 0);
        assert.equal(pyQueueFull(run.runId), null);
    } finally { await run.done(); }
});

test("a third cell waits on how the queued one ends once it runs: failed, or cancelled with the names lost, and it is not run", T, async () => {
    for (const [how, r, why] of [[null, { ok: false, error: "ValueError" }, "failed"], ["killed", {}, "was cancelled and this run's names were lost with it"]]) {
        const run = newRun(); await hold(run);
        try {
            const { id: second } = await queue(run, "b()");
            run.end("hold()");
            await until(() => run.sent("b()").length === 1);
            run.start("b()");
            const { id: third } = await queue(run, "c()");
            assert.equal(run.row(third).queuedBehind, second);
            if (how) { cancelHow = how; await taskAction(run.runId, { op: "cancel", id: second }); }
            run.end("b()", r);
            await until(() => run.row(third).status !== "running");
            assert.equal(run.row(third).status, "failed");
            assert.equal(run.row(third).text, `Not run: task ${second} ${why}. Nothing of it ran; send it again if you still need it.`);
            assert.equal(run.sent("c()").length, 0);
            assert.equal(pyKernelBusy(run.runId), null);
        } finally { cancelHow = "interrupted"; await run.done(); }
    }
});

/** The stops that are not the model's, and the reason each one's row gives. */
const OTHER_STOPS = [
    ["the person's Stop", (r, id) => stopTaskByPerson(r.runId, id), PERSON_STOPPED],
    ["a lost agent level", (r) => cancelLevelLostTasks(r.runId), LEVEL_LOST],
];
/** Stop the running cell of `id` with its sandbox ended, then kept: the row says the names are lost only of the first, and of the second that the earlier ones are kept (this sandbox reports no more). */
async function assertStopNames(make) {
    for (const [who, stop, why] of OTHER_STOPS) for (const [how, text] of [["killed", `${why.replace(/\.$/, "")}; this run's names are lost.`], ["interrupted", `${why.replace(/\.$/, "")}; this run's earlier names are kept; those this cell set may not be.`]]) {
        const run = newRun(), id = await make(run), at = `${who}, ${how}`;
        try {
            cancelHow = how;
            await stop(run, id);
            await until(() => run.row(id).status !== "running");
            assert.equal(run.cancels().length, 1, at);
            assert.deepEqual([run.row(id).status, run.row(id).text], ["cancelled", text], at);
            assert.ok(run.inbox().some((m) => m.includes(id) && m.includes(text)), `${at}: ${run.inbox()}`);
        } finally { cancelHow = "interrupted"; await run.done(); }
    }
}

test("a cell started from the queue, stopped by the person or a lost agent level, says the names are lost when its sandbox was ended, and not otherwise", T, () => assertStopNames(async (run) => {
    await hold(run);
    const { id } = await queue(run, "b()");
    run.end("hold()");
    await until(() => run.sent("b()").length === 1);
    run.start("b()");
    return id;
}));

test("a queued cell cancelled between the free kernel and its send touched no name, so the third cell behind it runs", T, async () => {
    const run = newRun(), code = "import js\nb()"; await hold(run);
    let open;
    try {
        const { id } = await queue(run, code, {}, { approved: false });
        // The second cell's check at its start is held on its read of the trusted sites.
        local = { ml_site_always: ["https://x.example"] };
        let checking = false;
        const gate = new Promise((r) => { open = r; });
        onLocal = (k) => { if ([k].flat().includes("ml_site_selfapprove") && !checking) { checking = true; return gate; } };
        run.end("hold()");
        await until(() => checking);
        const p = run.call("c()"); await flush();
        assert.match(pyQueueFull(run.runId), new RegExp(`task ${id} is running .* another cell is queued behind it`));
        await taskAction(run.runId, { op: "cancel", id });
        await until(() => run.sent("c()").length === 1);
        open(); await flush();
        assert.equal(run.row(id).status, "cancelled");
        assert.equal(run.sent(code).length, 0);
        run.start("c()"); run.end("c()", { stdout: "third" });
        assert.match(await p, /third/);
    } finally { open?.(); onLocal = null; local = {}; await run.done(); }
});

test("an earlier holder's end that arrives after the next cell took the kernel leaves it that cell's", T, async () => {
    const run = newRun();
    try {
        // Read back after a restart: its cancel frees the kernel, and its own end comes later.
        const old = rehydratePyTask(run.runId, { id: "t0000aa", ref: { kind: "py", cell: "wpy-old" } });
        assert.match(pyKernelBusy(run.runId), /t0000aa/);
        await old.exec.cancel();
        assert.equal(pyKernelBusy(run.runId), null);
        const id = await hold(run, "b()");
        old.settle({ status: "failed", text: "late", result: null });
        await old.exec.settled; await flush();
        assert.match(pyKernelBusy(run.runId) ?? "the kernel is free", new RegExp(`task ${id} `));
    } finally { await run.done(); }
});

// --- removal: nothing is sent, and the running cell is left alone ---

test("a cell that reaches the queue with its turn already stopped ends at once: nothing waits and nothing is sent", T, async () => {
    const run = newRun(); await hold(run);
    try {
        run.ctl.abort();
        let said = null;
        void run.call("b()").then((x) => { said = x; });
        await flush();
        assert.equal(said, "threw: not run: its turn was stopped");
        assert.equal(pyQueueFull(run.runId), null);
        run.end("hold()"); await flush();
        assert.equal(run.sent("b()").length, 0);
    } finally { await run.done(); }
});

test("a cell started from the queue carries no turn: a Stop of the one that queued it leaves it running", T, async () => {
    const run = newRun(), clientOf = (code) => wireClient(run.sent(code)[0].wire.client);
    await hold(run);
    try {
        assert.equal(clientOf("hold()").turn, run.ctl.signal, "control: a cell sent by its call carries its turn");
        const { id } = await queue(run, "b()");
        run.end("hold()");
        await until(() => run.sent("b()").length === 1);
        run.start("b()");
        assert.equal(clientOf("b()").turn, undefined);
        run.ctl.abort(); await flush();
        assert.equal(run.row(id).status, "running");
        assert.deepEqual(run.cancels(), []);
        assert.equal(clientTurnStopped(clientOf("b()")), false);
        run.end("b()", { stdout: "ran on" });
        await until(() => run.row(id).status === "done");
        assert.match(run.row(id).text, /ran on/);
    } finally { await run.done(); }
});

test("a Stop of the turn removes a cell waiting attached, and leaves one that is a task and the running cell", T, async () => {
    const run = newRun(); await hold(run);
    try {
        const p = run.call("b()"); await flush();
        run.ctl.abort();
        assert.match(await p, /its turn was stopped/);
        run.end("hold()"); await flush();
        assert.equal(run.sent("b()").length, 0);
    } finally { await run.done(); }
    const two = newRun(); await hold(two);
    try {
        const { id } = await queue(two, "b()");
        two.ctl.abort(); await flush();
        assert.equal(two.row(id).status, "running");
        assert.deepEqual(two.cancels(), []);
        two.end("hold()");
        await until(() => two.sent("b()").length === 1);
        const client = wireClient(two.sent("b()")[0].wire.client);
        assert.equal(client.task, id, "its calls are the task's");
        assert.equal(clientTurnStopped(client), false, "the stopped turn it was sent in refuses its calls");
    } finally { await two.done(); }
});

test("a task cancel, the person's Stop, a lost agent level and the session's end each remove a waiting cell unsent", T, async () => {
    for (const [name, act, keepsHolder] of [
        ["cancel", (r, id) => taskAction(r.runId, { op: "cancel", id }), true],
        ["person", (r, id) => stopTaskByPerson(r.runId, id), true],
        ["level", (r) => cancelLevelLostTasks(r.runId), false],
        ["release", (r) => endTasks(r.runId), false],
    ]) {
        const run = newRun(); await hold(run);
        try {
            const { id } = await queue(run, "b()");
            const said = await act(run, id);
            if (name === "cancel") assert.equal(said, `task ${id}: it had not started; nothing of it ran.`);
            await flush();
            if (name !== "release") assert.equal(run.row(id).status, "cancelled", name);
            if (keepsHolder) assert.deepEqual(run.cancels(), [], `${name} reached the running cell`);
            assert.equal(pyQueueFull(run.runId), null, name);
            run.end("hold()"); await flush();
            assert.equal(run.sent("b()").length, 0, `${name}: it was sent`);
            assert.equal(pyKernelBusy(run.runId), null, name);
        } finally { await run.done(); }
    }
});

test("a cancel, or a lost agent level, in the steps between the free kernel and the send still keeps the cell from being sent", T, async () => {
    const acts = [(r, id) => taskAction(r.runId, { op: "cancel", id }), (r) => cancelLevelLostTasks(r.runId)];
    for (const act of acts) {
      // Every microtask of the window: from the kernel passing on until the cell is out, where the window ends.
      let wait = 0;
      for (let open = true; open; wait++) {
        const run = newRun(); await hold(run);
        try {
            const { id } = await queue(run, "b()");
            run.end("hold()");
            for (let i = 0; i < 500 && !pyKernelBusy(run.runId)?.includes(id); i++) await Promise.resolve();
            assert.match(pyKernelBusy(run.runId), new RegExp(id));
            for (let i = 0; i < wait; i++) await Promise.resolve();
            const early = run.sent("b()").length === 0;
            if (!early) { open = false; continue; }
            await act(run, id); await flush();
            // A loss counts from its own step. A cancel reads the stored tasks first, so the send can come before it: then the
            // cell it interrupts is the one that was sent.
            const out = run.sent("b()").length;
            if (out && act === acts[0]) assert.ok(run.cancels().some((m) => m.cell === run.sent("b()")[0].cell), `sent and not interrupted, ${wait} microtasks into the window`);
            else assert.equal(out, 0, `sent after a stop ${wait} microtasks into the window`);
            if (out) run.end("b()");
            await until(() => run.row(id).status !== "running");
            assert.equal(run.row(id).status, "cancelled");
            assert.equal(pyKernelBusy(run.runId), null, "the kernel stayed held by a cell that never ran");
        } finally { await run.done(); }
      }
      assert.ok(wait > 5, `positive control: the window was stepped through (${wait})`);
    }
});

test("a cancel right after the send, before the sandbox has the cell, interrupts it as it starts", T, async () => {
    const run = newRun(); await hold(run);
    try {
        const { id } = await queue(run, "b()");
        run.end("hold()"); await until(() => run.sent("b()").length === 1);
        cancelHow = undefined;   // the offscreen document knows no such cell yet
        const p = taskAction(run.runId, { op: "cancel", id });
        await until(() => run.cancels().length === 1); await flush();
        assert.equal(run.row(id).status, "running", "not told ended while the cell may still start");
        cancelHow = "interrupted";
        run.start("b()");
        await until(() => run.cancels().length === 2);
        run.end("b()", { error: "KeyboardInterrupt" });
        await p; await until(() => run.row(id).status !== "running");
        assert.equal(run.row(id).status, "cancelled");
    } finally { cancelHow = "interrupted"; await run.done(); }
});

test("a cancel while the sandbox's document is gone keeps the cell from being sent a second time", T, async () => {
    const run = newRun(); await hold(run);
    let p;
    try {
        const { id } = await queue(run, "b()");
        cancelHow = undefined;
        onSend = (m) => {
            if (m.type !== "PY_RUN" || m.code !== "b()") return;
            p = taskAction(run.runId, { op: "cancel", id });
            return new Promise((_, no) => setTimeout(() => no(new Error("Could not establish connection. Receiving end does not exist.")), 20));
        };
        run.end("hold()"); await until(() => run.row(id).status !== "running"); await p;
        assert.equal(run.sent("b()").length, 1, "the one send that reached nothing");
        assert.equal(run.row(id).status, "cancelled");
        assert.equal(pyKernelBusy(run.runId), null);
    } finally { onSend = null; cancelHow = "interrupted"; await run.done(); }
});

test("a waiting cell that is cancelled leaves no approval: no client of it is open, and the same code sent again is judged anew", T, async () => {
    const run = newRun(); await hold(run);
    try {
        const { id } = await queue(run, "import js\nb()");
        await taskAction(run.runId, { op: "cancel", id });
        run.end("hold()"); await flush();
        assert.equal(pyKernelBusy(run.runId), null);
        assert.match(await run.call("import js\nb()", {}, { code: null, approved: false }), /needs approval/);
        assert.equal(run.sent("import js\nb()").length, 0);
    } finally { await run.done(); }
});

// --- judged again at its start ---

test("privacy mode turned on while a cell waits: it is not run, in privacy mode's own words", T, async () => {
    const run = newRun(); await hold(run);
    try {
        const { id } = await queue(run, "b()");
        local = { [PRIVACY_KEY]: { all: true, tabs: [], urls: {}, pending: [] } }; __resetPrivacyCopy();
        run.end("hold()");
        await until(() => run.row(id).status === "failed");
        assert.equal(run.row(id).text, `Not run: ${PRIVACY_REFUSAL}`);
        assert.equal(run.sent("b()").length, 0);
    } finally { local = {}; __resetPrivacyCopy(); await run.done(); }
});

test("a cell no one approved is judged again at its start: a setting turned off, or a site no longer trusted, ends it not run", T, async () => {
    for (const [grant, code] of [[{ inside: true, code: null, approved: false }, "b()"], [{ approved: false }, "import js\nb()"]]) {
        const run = newRun(); await hold(run);
        try {
            sync = { autoApprovePython: true };
            const { id } = await queue(run, code, {}, grant);
            sync = { autoApprovePython: false };
            run.end("hold()");
            await until(() => run.row(id).status !== "running");
            assert.match(run.row(id).text, /^Not run: .*needs the person's approval\. Nothing of it ran/);
            assert.equal(run.sent(code).length, 0);
        } finally { sync = {}; await run.done(); }
    }
});

test("a waiting cell inside the dialect still runs when its site lost its trust during the wait; one outside it does not", T, async () => {
    // The verdict on a cell that was not run is always "outside", so an inside one is a stand-in; the inside try is the real one.
    setPythonDialectForTest((c) => c === "b()");
    try { for (const [code, goes, grant] of [["b()", true, {}], ["c()", true, { inside: true, code: null }], ["import js\nb()", false, {}]]) {
        const run = newRun(); await hold(run);
        try {
            sync = { autoApprovePython: true };
            local = { ml_site_always: ["https://x.example"], ml_site_selfapprove: ["https://x.example"] };
            const { id } = await queue(run, code, {}, { approved: false, ...grant });
            local = {};
            run.end("hold()");
            await until(() => run.sent(code).length === 1 || run.row(id).status !== "running");
            assert.equal(run.sent(code).length, goes ? 1 : 0, run.row(id).text);
            if (!goes) { assert.match(run.row(id).text, /^Not run: .*needs the person's approval/); continue; }
            run.end(code, { stdout: "ran" });
            await until(() => run.row(id).status === "done");
        } finally { local = {}; sync = {}; await run.done(); }
    } } finally { setPythonDialectForTest(null); }
});

test("a queued cell with no approval of its own, or another cell's, is refused at the send when its site lost its trust since the start's check", T, async () => {
    const code = "import js\nb()", key = "ml_site_selfapprove";
    // `passes`: how many reads of the trusted sites still find this one. The start's check makes the first, for a cell no
    // one approved, and the send's own check the next.
    for (const [grant, passes, goes] of [[{ approved: false }, Infinity, true], [{ approved: false }, 1, false], [{ code: "import js\nother()" }, 0, false]]) {
        const run = newRun(); await hold(run);
        try {
            const { id } = await queue(run, code, {}, grant);
            let reads = 0;
            onLocal = (k) => { if ([k].flat().includes(key)) local = { ml_site_always: ["https://x.example"], [key]: reads++ < passes ? ["https://x.example"] : [] }; };
            run.end("hold()");
            await until(() => run.sent(code).length === 1 || run.row(id).status !== "running");
            assert.equal(run.sent(code).length, goes ? 1 : 0, JSON.stringify([grant, passes, run.row(id).text]));
            if (!goes) { assert.match(run.row(id).text, /^Not run: /); assert.equal(reads, passes + 1, "refused by the send's own check"); }
        } finally { onLocal = null; local = {}; await run.done(); }
    }
});

test("an inside try that turns out to be outside the dialect after its wait ends not run, and raises no card", T, async () => {
    const run = newRun(); await hold(run);
    try {
        sync = { autoApprovePython: true };
        const { id } = await queue(run, "b()", {}, { inside: true, code: null, approved: false });
        run.end("hold()");
        await until(() => run.sent("b()").length === 1);
        run.end("b()", { ok: false, notInDialect: "import of os" });
        await until(() => run.row(id).status === "failed");
        assert.match(run.row(id).text, /^Not run: it is outside the read-only dialect \(import of os\), so it needs the person's approval\. Nothing of it ran; send it again/);
        assert.equal(run.row(id).askWaiting, undefined);
    } finally { sync = {}; await run.done(); }
});

test("pythonNamespace passes on that a cell outside the dialect ran in the run's sandbox, also when no names are held", async () => {
    try {
        namespace = { held: true, count: 2, marked: true };
        assert.deepEqual(await pythonNamespace("r"), { held: true, marked: true, count: 2 });
        namespace = { held: false, marked: true };
        assert.deepEqual(await pythonNamespace("r"), { held: false, marked: true });
        namespace = { held: true };
        assert.deepEqual(await pythonNamespace("r"), { held: true });
    } finally { namespace = { held: true }; }
});

test("no policy decides a Python cell: one that does must be read again at a waiting cell's start", () => {
    // `recheck` (src/sw/worker-tools.ts) reads the setting and the site's trust again, and no policy (ASYNC_CALLS.md, the cell queue).
    // A `files-edit` rule judges a delete when the running cell asks and again directly before the removal; it never decides a cell's start.
    assert.deepEqual([...CONSUMERS].sort(), ["act", "fetch", "files", "files-edit", "page", "setting", "sh"], "a consumer that can cover a python_exec cell is read again in `recheck`; then add it here");
});

// --- what the model reads of a waiting cell ---

test("await, tail and ml.current.tasks say a waiting cell has not started, and behind which task", T, async () => {
    const run = newRun(), holder = await hold(run);
    try {
        const { id } = await queue(run, "b()");
        assert.equal(await taskAction(run.runId, { op: "tail", id }), `It has not started: it is queued behind task ${holder}.`);
        assert.equal(await taskAction(run.runId, { op: "await", id, timeout_ms: 10 }), `task ${id} has not started: it is queued behind task ${holder}. Await or cancel that one, or cancel this one.`);
        const { tasks } = await withTasks({}, run.runId);
        const row = Object.fromEntries(tasks.columns.map((c, i) => [c, tasks.rows.find((r) => r[0] === id)[i]]));
        assert.deepEqual([row.status, row.started, row.elapsed_ms], ["queued", null, null]);
    } finally { await run.done(); }
});

test("the person's read of a queued cell says what it waits for, then that it has not started yet, then its printed lines", T, async () => {
    const run = newRun(), holder = await hold(run);
    try {
        const { id } = await queue(run, "b()");
        const reads = () => sent.filter((m) => m.type === "PY_TAIL").length;
        let before = reads();
        const queued = await taskOutputOf(run.runId, id);
        assert.deepEqual([queued.status, queued.text], ["running", `It has not started: it is queued behind task ${holder}.`]);
        assert.equal(reads(), before, "a cell that was not sent was asked for its output");
        run.end("hold()");
        await until(() => run.sent("b()").length === 1);
        tailAnswer = { running: false };
        before = reads();
        assert.equal((await taskOutputOf(run.runId, id)).text, "It has not started yet.");
        assert.equal(reads(), before + 1);
        run.start("b()");
        tailAnswer = { running: true, text: "one\ntwo\n", marks: [], dropped: false, total: 8 };
        const printed = await taskOutputOf(run.runId, id);
        assert.equal(printed.text, "stdout (2 lines so far):\none\ntwo");
        assert.equal(typeof printed.rev, "string");
    } finally { tailAnswer = { running: true, text: "" }; await run.done(); }
});

test("a tail of a queued cell sent to the sandbox and not yet started there says it has not started yet", T, async () => {
    const run = newRun(); await hold(run);
    try {
        const { id } = await queue(run, "b()");
        run.end("hold()");
        await until(() => run.sent("b()").length === 1);
        tailAnswer = { running: false };
        assert.equal(await taskAction(run.runId, { op: "tail", id }), "It has not started yet.");
    } finally { tailAnswer = { running: true, text: "" }; await run.done(); }
});

test("a tail of a queued cell that started, and that the sandbox no longer holds, says it has just ended", T, async () => {
    const run = newRun(); await hold(run);
    try {
        const { id } = await queue(run, "b()");
        run.end("hold()");
        await until(() => run.sent("b()").length === 1);
        run.start("b()");
        tailAnswer = { running: false };
        assert.equal(await taskAction(run.runId, { op: "tail", id }), "It has just ended; its result arrives on its own.");
    } finally { tailAnswer = { running: true, text: "" }; await run.done(); }
});

test("the detached text says one more cell can wait", () => {
    assert.ok(pyDetachedText("tabc123", 15_000, null, "").includes(" Until it ends, one more python_exec in this run can wait behind it; any after that is refused. "));
});

// --- what the person's task list is sent ---

test("the task list's row says which task a queued cell waits behind, and no longer once it starts or ends", T, async () => {
    const run = newRun(), holder = await hold(run);
    const owner = { session: `local:${run.runId}`, run: run.runId, step: null, gone: false, title: null };
    const listed = (id) => taskRowOf(run.row(id), owner, false);
    try {
        const { id } = await queue(run, "b()");
        assert.equal(listed(id).queuedBehind, holder);
        assert.equal(listed(id).status, "running", "no new status: an older client still reads the row");
        assert.ok(!("queuedBehind" in listed(holder)), "the running cell waits for nothing");
        assert.ok(!("queuedBehind" in taskRowOf({ ...run.row(id), status: "cancelled" }, owner, false)), "an ended row waits for nothing");
        run.end("hold()");
        await until(() => run.sent("b()").length === 1);
        assert.ok(!("queuedBehind" in listed(id)), "started");
        run.end("b()");
        await until(() => run.row(id).status === "done");
        assert.ok(!("queuedBehind" in listed(id)), "ended");
    } finally { await run.done(); }
});

// --- a worker restart, and rows stored before the queue ---

/** What an eviction loses, after the stored rows are written. */
async function evict(run) { await flush(); dropAllTaskMemory(); dropPyTaskMemory(); await hydrateTasks(run.runId); await flush(); }

test("a restarted worker ends a waiting cell not run, never as lost or running, and it is not sent when the running one ends", T, async () => {
    const run = newRun(); await hold(run);
    try {
        const { id } = await queue(run, "b()");
        const holder = run.sent("hold()").length;
        await evict(run);
        await until(() => run.row(id).status === "failed");
        assert.match(run.row(id).text, /^Not run: the extension's service worker restarted while it was queued\. Nothing of it ran/);
        run.end("hold()"); await flush();
        assert.equal(run.sent("b()").length, 0);
        assert.equal(run.sent("hold()").length, holder);
    } finally { await run.done(); }
});

// A restarted worker attaches a cell again only after the sandbox said it still holds it (sw-tasks.ts `hydrateTasks`), so
// an attached cell the sandbox no longer holds has ended: the stored row does not need to say whether it had started.
test("a restart leaves the tail of a queued cell the sandbox holds as it was, started or not, and says it has just ended only once the sandbox dropped it", T, async () => {
    for (const started of [false, true]) {
        const run = newRun(); await hold(run);
        try {
            const { id } = await queue(run, "b()");
            run.end("hold()");
            await until(() => run.sent("b()").length === 1);
            if (started) run.start("b()");
            const read = () => taskAction(run.runId, { op: "tail", id });
            const before = await read();
            assert.equal(before, "stdout: nothing printed yet");
            await evict(run);
            assert.equal(await read(), before, `started: ${started}`);
            tailAnswer = { running: false };
            assert.equal(await read(), "It has just ended; its result arrives on its own.", `started: ${started}`);
        } finally { tailAnswer = { running: true, text: "" }; await run.done(); }
    }
});

test("a waiting row stored with the person's Stop, or its site's lost level, ends as that stop after a restart, in its own words", T, async () => {
    for (const [mark, text] of [["personStopped", PERSON_STOPPED], ["levelLost", LEVEL_LOST]]) {
        const run = newRun(); await hold(run);
        try {
            const { id } = await queue(run, "b()");
            await flush();
            const key = `ml_tasks:${run.runId}`;
            session[key] = session[key].map((r) => (r.id === id ? { ...r, [mark]: true } : r));
            await evict(run);
            await until(() => run.row(id).status !== "running");
            assert.deepEqual([run.row(id).status, run.row(id).text], ["cancelled", text], mark);
            assert.deepEqual(run.inbox().filter((m) => m.includes(id)), [`[task ${id} cancelled: ${text}]`], mark);
            run.end("hold()"); await flush();
            assert.equal(run.sent("b()").length, 0, mark);
        } finally { await run.done(); }
    }
});

test("a running row stored before the queue (no queuedBehind) is attached again as before", T, async () => {
    const run = newRun(), id = await hold(run);
    try {
        await flush();
        const stored = session[`ml_tasks:${run.runId}`].find((r) => r.id === id);
        assert.ok(!("queuedBehind" in stored));
        await evict(run);
        assert.equal(run.row(id).status, "running");
        assert.match(pyKernelBusy(run.runId), new RegExp(id));
    } finally { await run.done(); }
});

test("a running cell read back after a restart, stopped by the person or a lost agent level, says the names are lost when its sandbox was ended, and not otherwise", T, () => assertStopNames(async (run) => {
    const id = await hold(run);
    await evict(run);
    assert.equal(run.row(id).status, "running");
    return id;
}));

// --- the person's Stop from a row shown queued (`ifQueued`): the worker decides whether the Python confirm is owed ---

const OWED = { confirmed: false, owed: "may-reset-python" };

test("ifQueued on a cell still queued stops it unsent, and the running cell is left alone", T, async () => {
    const run = newRun(); await hold(run);
    try {
        const { id } = await queue(run, "b()");
        assert.deepEqual(await stopTaskByPerson(run.runId, id, { ifQueued: true }), { confirmed: true });
        assert.equal(run.row(id).status, "cancelled");
        assert.deepEqual(run.cancels(), []);
        run.end("hold()"); await flush();
        assert.equal(run.sent("b()").length, 0);
    } finally { await run.done(); }
});

test("ifQueued on a cell that started touches nothing: it runs on, its result is delivered, and a later Stop still works", T, async () => {
    const run = newRun(); await hold(run);
    try {
        const { id } = await queue(run, "b()");
        run.end("hold()");
        await until(() => run.sent("b()").length === 1);
        run.start("b()"); await flush();
        const stored = () => JSON.stringify(session[`ml_tasks:${run.runId}`].find((r) => r.id === id));
        const before = stored();
        assert.deepEqual(await stopTaskByPerson(run.runId, id, { ifQueued: true }), OWED);
        await flush();
        assert.equal(run.row(id).status, "running");
        assert.deepEqual(run.cancels(), [], "no PY_CANCEL");
        assert.equal(stored(), before, "nothing was written to its row");
        run.end("b()", { stdout: "made it" });
        await until(() => run.row(id).status === "done");
        assert.ok(run.inbox().some((m) => m.startsWith(`[task ${id} `) && m.includes("made it") && !m.includes("person")), run.inbox().join("\n"));
    } finally { await run.done(); }
});

test("after an owed answer an ordinary Stop, without the field, stops the running cell", T, async () => {
    const run = newRun(), id = await hold(run);
    try {
        assert.deepEqual(await stopTaskByPerson(run.runId, id, { ifQueued: true }), OWED);
        assert.deepEqual(await stopTaskByPerson(run.runId, id), { confirmed: true });
        assert.equal(run.row(id).status, "cancelled");
        assert.equal(run.cancels().length, 1);
    } finally { await run.done(); }
});

test("TASK_CANCEL reads ifQueued only when it is `true`; any other value stops as a Stop without the field does", T, async () => {
    for (const ifQueued of [undefined, false, 1, "true", {}]) {
        const run = newRun(), id = await hold(run);
        try {
            const said = await personCancel({ session: `local:${run.runId}`, run: run.runId, id, ...(ifQueued === undefined ? {} : { ifQueued }) });
            assert.deepEqual(said, { confirmed: true }, JSON.stringify(ifQueued));
            assert.equal(run.cancels().length, 1, JSON.stringify(ifQueued));
        } finally { await run.done(); }
    }
    const run = newRun(), id = await hold(run);
    try {
        assert.deepEqual(await personCancel({ session: `local:${run.runId}`, run: run.runId, id, ifQueued: true }), OWED);
        assert.deepEqual(run.cancels(), []);
    } finally { await run.done(); }
});

test("a cell whose start lands while the Stop awaits its read-back is decided on the state after it", T, async () => {
    const run = newRun(); await hold(run);
    try {
        const { id } = await queue(run, "b()");
        assert.ok(run.row(id).queuedBehind, "queued as the click arrives");
        const p = stopTaskByPerson(run.runId, id, { ifQueued: true });
        taskStarted(run.runId, id);   // in the step after the call, so before its await resumes
        assert.deepEqual(await p, OWED);
        assert.equal(run.row(id).status, "running");
    } finally { await run.done(); }
});
