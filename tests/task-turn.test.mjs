// task-turn.test.mjs — a finished detached task starts the run's next turn (docs/spec/ASYNC_CALLS.md rule 4b, slice C):
// the decision in sw-tasks.ts (`startTurnFor`) against a fake turn host, with the worker's modules imported directly.
// The real start (userRunAction -> hostRun), the coalescing and the person's message during a start are in
// task-starts-turn.test.mjs, which runs the built bundle.

import { test } from "node:test";
import assert from "node:assert/strict";

const T = { timeout: 20000 };
const sync = { taskNotifyOnly: undefined, taskTurnChainMax: undefined };
const sessionStore = {};
const tabs = new Map([[7, { id: 7, url: "https://site.example/page" }]]);
globalThis.chrome = {
    runtime: { id: "ext-id", lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => p },
    // A tab id below 0 throws SYNCHRONOUSLY, as Chrome's argument check does (tabs.json: minimum 0).
    tabs: {
        get: (id) => {
            if (!(Number.isInteger(id) && id >= 0)) throw new Error("Error in invocation of tabs.get(integer tabId, optional function callback): Error at parameter 'tabId': Value must be at least 0.");
            const t = tabs.get(id);
            return t ? Promise.resolve({ ...t }) : Promise.reject(new Error("No tab with id"));
        },
    },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => { const o = { ...(d ?? {}) }; for (const [k, v] of Object.entries(sync)) if (v !== undefined) o[k] = v; return o; }, set: async () => {} },
        session: {
            get: async (k) => { const keys = typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k ?? sessionStore); return Object.fromEntries(keys.filter((x) => x in sessionStore).map((x) => [x, structuredClone(sessionStore[x])])); },
            set: async (o) => { Object.assign(sessionStore, structuredClone(o)); }, remove: async (k) => { for (const x of [k].flat()) delete sessionStore[x]; },
        },
        onChanged: { addListener() {} },
    },
};
const { awaitTask, cancelPageTasks, cellEnded, endTurnTasks, detachTask, endTasks, setTaskTurnHost, resetTaskChain, chainMax, dropAllTaskMemory, hydrateTasks, openTasks } = await import("../src/sw/sw-tasks.ts");
const { bgRuns, runInboxes, startingControllers, beginStart, endStart, runControllers, releaseSessionTokens } = await import("../src/sw/sw-runs.ts");
const { runLog } = await import("../src/sw/sw-run-log.ts");
const { DEFAULT_CONFIG } = await import("../src/contract/contract-config.ts");

let n = 0;
const until = async (f, ms = 3000) => { const t0 = Date.now(); while (!(await f())) { if (Date.now() - t0 > ms) throw new Error("timed out waiting"); await new Promise((r) => setTimeout(r, 5)); } };
const settle = () => new Promise((r) => setTimeout(r, 30));

/** A settled worker-built run on tab 7 (or `builtBy` another), and a fake host that records the turns it is asked to start and the lines it says. */
function world({ builtBy = "worker", tabId = 7, hostStarts = true } = {}) {
    const runId = `run-turn-${++n}`;
    bgRuns.set(runId, { p: { runId, ...(builtBy ? { builtBy } : {}) }, tabId, messages: [] });
    const starts = [], lines = [];
    setTaskTurnHost({
        // Registers the run as starting before its first await, as the real start does.
        start: async (id, task, line) => { starts.push({ id, task, line }); if (!hostStarts) return false; beginStart(id, tabId); return true; },
        say: (id, text) => lines.push({ id, text }),
    });
    /** Detach a task of the run and return a function that ends it. */
    const detach = (target = runId) => {
        let end;
        const settled = new Promise((r) => { end = r; });
        const id = detachTask(target, { tool: "ml.sh", startedMs: Date.now() - 2000, leaseMs: 1000, expectMs: null, exec: { cancel: async () => ({ confirmed: true, text: "x" }), tail: () => null, tailAbsent: "", settled } });
        return { id, end: (o = {}) => end({ status: "done", text: "built", result: null, ...o }) };
    };
    const log = async () => (await runLog.all()).filter((e) => e.run === runId);
    const reasons = async () => (await log()).filter((e) => e.kind === "not-started").map((e) => e.reason);
    /** The turn the fake started has run and ended: the run is settled again. */
    const turnEnds = () => { for (const e of [...(startingControllers.get(runId) ?? [])]) endStart(runId, e.ctl); };
    return { runId, starts, lines, detach, log, reasons, turnEnds };
}
const reset = () => { sync.taskNotifyOnly = undefined; sync.taskTurnChainMax = undefined; setTaskTurnHost(null); tabs.set(7, { id: 7, url: "https://site.example/page" }); };

// --- a completion with no turn running starts one ---

test("a task that finishes with no turn running starts exactly one turn, naming the task, and says nothing else", T, async () => {
    reset();
    const w = world();
    const a = w.detach();
    a.end();
    await until(() => w.starts.length === 1);
    await settle();
    assert.equal(w.starts.length, 1);
    assert.equal(w.starts[0].id, w.runId);
    assert.equal(w.starts[0].task, a.id);
    assert.match(w.starts[0].line, new RegExp(`^Turn started by task ${a.id} \\(done after \\d+ s\\)\\.$`));
    assert.deepEqual(w.lines, [], "the host announces the start line itself, as part of the start");
    assert.ok((await w.log()).some((e) => e.kind === "turn-started" && e.detail?.chain === 1));
    await endTasks(w.runId);
});

test("two results that finish together start one turn: the second sees the first's starting turn and parks as busy", T, async () => {
    reset();
    const w = world();
    const a = w.detach(), b = w.detach();
    a.end(); b.end();
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(w.starts.length, 1, "one turn for two completions");
    assert.deepEqual(await w.reasons(), ["busy"]);
    await endTasks(w.runId);
});

test("a result that finishes while a turn is live goes to its inbox and starts nothing", T, async () => {
    reset();
    const w = world();
    runInboxes.set(w.runId, { tabId: 7, queue: [] });
    openTasks(w.runId, () => {});
    const a = w.detach();
    a.end();
    await until(() => runInboxes.get(w.runId).queue.length === 1);
    await settle();
    assert.equal(w.starts.length, 0);
    runInboxes.delete(w.runId);
    await endTasks(w.runId);
});

test("a completion never starts a turn for another run", T, async () => {
    reset();
    const w = world();
    const other = world();   // replaces the fake host with an equal one, over its own run
    const a = other.detach();
    a.end();
    await until(() => other.starts.length === 1);
    await settle();
    assert.equal(other.starts.length, 1);
    assert.equal(other.starts[0].id, other.runId);
    assert.ok(!other.starts.some((s) => s.id === w.runId), "the first run was not started");
    await endTasks(w.runId); await endTasks(other.runId);
});

test("a start the host could not make gives the count back, parks the result and logs start-refused", T, async () => {
    reset();
    const w = world({ hostStarts: false });
    const a = w.detach();
    a.end();
    await until(async () => (await w.reasons()).includes("start-refused"));
    assert.equal(sessionStore[`ml_task_chain:${w.runId}`], 0, "the count was given back");
    await endTasks(w.runId);
});

// --- the reasons a result only parks ---

test("notify-only: the result parks, the person sees the line, no turn starts", T, async () => {
    reset(); sync.taskNotifyOnly = true;
    const w = world();
    const a = w.detach();
    a.end();
    await until(async () => (await w.reasons()).includes("notify-only"));
    assert.equal(w.starts.length, 0);
    assert.match(w.lines[0].text, new RegExp(`^task ${a.id} done; its result is read at your next message`));
    await endTasks(w.runId);
});

test("no tab: the result parks with a run-log record, no turn and no line", T, async () => {
    reset();
    const w = world();
    tabs.delete(7);
    const a = w.detach();
    a.end();
    await until(async () => (await w.reasons()).includes("no-tab"));
    assert.equal(w.starts.length, 0);
    assert.deepEqual(w.lines, []);
    await endTasks(w.runId);
});

test("a run with no tab (TABLESS_RUN.md): its task's result parks as no-tab, with no turn and no line, and nothing throws", T, async () => {
    reset();
    const w = world({ tabId: -1 });
    const a = w.detach();
    a.end();
    await until(async () => (await w.reasons()).includes("no-tab"));
    assert.equal(w.starts.length, 0, "a task does not start a turn for a run with no tab");
    assert.deepEqual(w.lines, []);
    await endTasks(w.runId);
});

test("a tab on a page the extension owns hosts no turn", T, async () => {
    reset();
    const w = world();
    tabs.set(7, { id: 7, url: "chrome-extension://abc/chat.html" });
    const a = w.detach();
    a.end();
    await until(async () => (await w.reasons()).includes("own-page"));
    assert.equal(w.starts.length, 0);
    await endTasks(w.runId);
});

test("a page-built run: the result parks and no turn starts", T, async () => {
    reset();
    const w = world({ builtBy: null });
    const a = w.detach();
    a.end();
    await until(async () => (await w.reasons()).includes("page-run"));
    assert.equal(w.starts.length, 0);
    await endTasks(w.runId);
});

test("a run archived or released first: its late result is dropped with a run-log record and starts nothing", T, async () => {
    reset();
    const w = world();
    const a = w.detach();
    await endTasks(w.runId, "archived");
    a.end();
    await until(async () => (await w.log()).some((e) => e.kind === "dropped"));
    await settle();
    assert.equal(w.starts.length, 0);
    assert.deepEqual(await w.reasons(), []);
    // The same through the session release hook.
    const v = world();
    const b = v.detach();
    releaseSessionTokens(v.runId);
    b.end();
    await until(async () => (await v.log()).some((e) => e.kind === "dropped"));
    assert.equal(v.starts.length, 0);
});

test("a task ended by its page's change or its turn's end starts no turn, also when a cell read the end and then failed", T, async () => {
    const ends = { nothing: null, page: [{ pageBound: true }, cancelPageTasks], turn: [{ turnBound: true }, endTurnTasks] };
    for (const [how, e] of Object.entries(ends)) {
        reset();
        const w = world();
        let end;
        const settled = new Promise((r) => { end = r; });
        const id = detachTask(w.runId, { tool: "exec", startedMs: Date.now(), leaseMs: 1000, expectMs: null, exec: { cancel: async () => ({ confirmed: true, text: "x" }), tail: () => null, tailAbsent: "", settled, ...(e?.[0] ?? {}) } });
        const cell = { runId: w.runId, key: `cell-${how}`, signal: new AbortController().signal };
        const read = awaitTask(cell, id);
        await settle();
        if (e) await e[1](w.runId); else end({ status: "done", text: "built", result: null });
        assert.equal((await read).status, e ? "cancelled" : "done", how);
        assert.equal(w.starts.length, 0, `${how}: the cell holds the result`);
        cellEnded(cell, false);
        await settle();
        assert.equal(w.starts.length, e ? 0 : 1, `${how}: only a task that ended by itself starts a turn`);
        if (e) {
            runInboxes.set(w.runId, { tabId: 7, queue: [] });
            openTasks(w.runId, () => {});
            assert.deepEqual(runInboxes.get(w.runId).queue.map((x) => x.task), [id], `${how}: the next turn reads it`);
            runInboxes.delete(w.runId);
        }
        await endTasks(w.runId);
    }
});

// --- the chain cap ---

test("the chain: 5 started turns in a row, the 6th completion parks with the cap line; the person's message resets the count", T, async () => {
    reset();
    const w = world();
    for (let i = 1; i <= 5; i++) {
        const t = w.detach();
        t.end();
        await until(() => w.starts.length === i);
        w.turnEnds();
    }
    assert.equal(sessionStore[`ml_task_chain:${w.runId}`], 5);
    const six = w.detach();
    six.end();
    await until(async () => (await w.reasons()).includes("chain-cap"));
    assert.equal(w.starts.length, 5, "the sixth started nothing");
    assert.match(w.lines.at(-1).text, new RegExp(`task ${six.id} done; 5 turns in a row .*taskTurnChainMax = 5.*read at your next message`));
    resetTaskChain(w.runId);   // the person's message
    assert.equal(sessionStore[`ml_task_chain:${w.runId}`], undefined);
    const seven = w.detach();
    seven.end();
    await until(() => w.starts.length === 6);
    await endTasks(w.runId);
});

test("the cap is the setting, and a value outside 1..20 reads as 5", T, async () => {
    reset(); sync.taskTurnChainMax = 2;
    const w = world();
    for (let i = 1; i <= 2; i++) { const t = w.detach(); t.end(); await until(() => w.starts.length === i); w.turnEnds(); }
    const c = w.detach(); c.end();
    await until(async () => (await w.reasons()).includes("chain-cap"));
    assert.equal(w.starts.length, 2);
    for (const bad of [0, 21, -3, 2.5 * 100, "7", NaN, null, undefined]) assert.equal(chainMax(bad), 5, String(bad));
    assert.equal(chainMax(1), 1); assert.equal(chainMax(20), 20); assert.equal(chainMax(7.9), 7);
    await endTasks(w.runId);
});

test("the count survives a worker eviction: a fresh worker reads it from session storage and the cap still holds", T, async () => {
    reset(); sync.taskTurnChainMax = 2;
    const w = world();
    for (let i = 1; i <= 2; i++) { const t = w.detach(); t.end(); await until(() => w.starts.length === i); w.turnEnds(); }
    dropAllTaskMemory();   // the worker was evicted: only session storage is left
    await hydrateTasks(w.runId);
    const c = w.detach(); c.end();
    await until(async () => (await w.reasons()).includes("chain-cap"));
    assert.equal(w.starts.length, 2, "the third did not start: the count came back from storage");
    await endTasks(w.runId);
    assert.equal(sessionStore[`ml_task_chain:${w.runId}`], undefined, "the run's end removes the count");
});

// --- the upgrade: what slice B wrote, read by this code ---

test("a stored task table from before slice C (no chain key) reads as count 0, and a config without the new keys reads as the defaults", T, async () => {
    reset();
    const w = world();
    sessionStore[`ml_tasks:${w.runId}`] = [{ v: 1, id: "t0old01", tool: "ml.sh", startedMs: Date.now() - 9000, leaseMs: 1000, expectMs: null, status: "done", result: null, text: "old result", delivered: false, endedMs: Date.now() - 5000, code: 0 }];
    assert.equal(sessionStore[`ml_task_chain:${w.runId}`], undefined);
    await hydrateTasks(w.runId);
    const a = w.detach(); a.end();
    await until(() => w.starts.length === 1);
    assert.equal(sessionStore[`ml_task_chain:${w.runId}`], 1, "counted from 0");
    assert.equal(DEFAULT_CONFIG.taskNotifyOnly, false);
    assert.equal(DEFAULT_CONFIG.taskTurnChainMax, 5);
    await endTasks(w.runId);
});

// --- what a detached call is told about the wake, and the await's cap ---

const { wakesOnFinish, taskAction, TASK_AWAIT_MAX_MS } = await import("../src/sw/sw-tasks.ts");
const { PY_LEASE_MAX_MS } = await import("../src/python/py-lease.ts");
const { mock } = await import("node:test");

/** A detached task of `runId` with `tool` (and `turnBound`), and a function that ends it. */
function detachAs(runId, tool, turnBound = false) {
    let end;
    const settled = new Promise((r) => { end = r; });
    const id = detachTask(runId, { tool, startedMs: Date.now(), leaseMs: 1000, expectMs: null, exec: { cancel: async () => ({ confirmed: true, text: "x" }), tail: () => null, tailAbsent: "", settled, ...(turnBound ? { turnBound: true } : {}) } });
    return { id, end: (o = {}) => end({ status: "done", text: "built", result: null, ...o }) };
}

/** What `task await` answers when it waits `timeoutMs` and the task is still running then, on a mocked clock. */
async function awaitOut(runId, id, timeoutMs) {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
    try {
        const p = taskAction(runId, { op: "await", id, timeout_ms: timeoutMs });
        for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
        mock.timers.tick(Math.min(timeoutMs, TASK_AWAIT_MAX_MS));
        return await p;
    } finally { mock.timers.reset(); }
}

test("the default is a wake: a worker-built run on its tab, with the settings as shipped, is told its finish starts the next turn", T, async () => {
    reset();
    const w = world();
    assert.equal(await wakesOnFinish(w.runId), true);
    await endTasks(w.runId);
});

test("a worker run's first turn, live on its tab and not yet settled once, is a wake", T, async () => {
    reset();
    const { workerRunsStarting } = await import("../src/sw/sw-runs.ts");
    const runId = `run-turn-first-${++n}`;
    workerRunsStarting.add(runId);
    runInboxes.set(runId, { tabId: 7, queue: [] });   // what the run host sets while the turn is live
    assert.equal(bgRuns.has(runId), false, "the first turn has no bgRuns entry");
    assert.equal(await wakesOnFinish(runId), true);
    runInboxes.set(runId, { tabId: -1, queue: [] });
    assert.equal(await wakesOnFinish(runId), false, "a first turn with no tab is not a wake");
    runInboxes.delete(runId); workerRunsStarting.delete(runId);
});

test("a run that settled with no tab and is started again on a tab is a wake: the live turn's tab is read before the settled run's", T, async () => {
    reset();
    const w = world({ tabId: -1 });
    runInboxes.set(w.runId, { tabId: 7, queue: [] });   // the new turn, live on tab 7
    assert.equal(await wakesOnFinish(w.runId), true);
    runInboxes.delete(w.runId);
    assert.equal(await wakesOnFinish(w.runId), false, "settled with no tab again, no wake");
    await endTasks(w.runId);
});

test("no wake is promised for a page-built run", T, async () => {
    reset();
    const w = world({ builtBy: "page" });
    assert.equal(await wakesOnFinish(w.runId), false);
    await endTasks(w.runId);
});

test("no wake is promised under taskNotifyOnly", T, async () => {
    reset(); sync.taskNotifyOnly = true;
    const w = world();
    assert.equal(await wakesOnFinish(w.runId), false);
    await endTasks(w.runId);
});

test("no wake is promised with the chain at taskTurnChainMax", T, async () => {
    reset(); sync.taskTurnChainMax = 3;
    const w = world();
    sessionStore[`ml_task_chain:${w.runId}`] = 3;
    assert.equal(await wakesOnFinish(w.runId), false);
    await endTasks(w.runId);
});

test("no wake is promised for a run with no tab", T, async () => {
    reset();
    const w = world({ tabId: -1 });
    assert.equal(await wakesOnFinish(w.runId), false);
    await endTasks(w.runId);
});

test("the promise holds: a run told its finish starts the next turn gets that turn; with its tab closed first, none starts and the result parks", T, async () => {
    reset();
    const w = world();
    assert.equal(await wakesOnFinish(w.runId), true);
    const a = w.detach();
    a.end();
    await until(() => w.starts.length === 1);
    assert.equal(w.starts[0].task, a.id);
    await endTasks(w.runId);
    reset();
    const closed = world();
    assert.equal(await wakesOnFinish(closed.runId), true);
    const b = closed.detach();
    tabs.delete(7);
    b.end();
    await until(async () => (await closed.reasons()).includes("no-tab"));
    await settle();
    assert.equal(closed.starts.length, 0, "a turn started for a closed tab");
    await endTasks(closed.runId);
});

test("an await waits at most TASK_AWAIT_MAX_MS, the attached ceiling, and says so; past it a task that outlives the answer is told to end the turn", T, async () => {
    reset();
    assert.equal(TASK_AWAIT_MAX_MS, PY_LEASE_MAX_MS, "the await's cap is the attached ceiling");
    const w = world();
    const a = detachAs(w.runId, "ml.sh");
    const said = await awaitOut(w.runId, a.id, 600_000);
    assert.match(said, new RegExp(`^task ${a.id} is still running, ${TASK_AWAIT_MAX_MS / 1000} s after it started; an await waits at most ${TASK_AWAIT_MAX_MS / 1000} s, so this one stopped there\\. `));
    assert.ok(said.endsWith("If you need nothing else from this turn, end it: while this tab stays open its finish starts your next turn."), said);
    a.end();
    await endTasks(w.runId);
});

test("past the cap with no wake to come, the await says the finish starts no turn; a task the answer cancels is told so", T, async () => {
    reset(); sync.taskNotifyOnly = true;
    const w = world();
    const a = detachAs(w.runId, "python_exec");
    const quiet = await awaitOut(w.runId, a.id, 600_000);
    assert.ok(quiet.endsWith("so this one stopped there. Its finish does not start a turn in this run: await again if this answer needs it."), quiet);
    reset();
    const e = detachAs(w.runId, "exec", true);
    const bound = await awaitOut(w.runId, e.id, 600_000);
    assert.ok(bound.endsWith("so this one stopped there. It ends when you answer: await again if you need its result."), bound);
    assert.doesNotMatch(bound, /end it|starts your next turn/, "a task the answer cancels was told to end the turn");
    a.end(); e.end();
    await endTasks(w.runId);
});

test("a Stop during an await past the cap is not the cap: the answer keeps its own words", T, async () => {
    reset();
    const w = world();
    const ctl = new AbortController();
    runControllers.set(w.runId, ctl);
    const a = detachAs(w.runId, "ml.sh");
    const p = taskAction(w.runId, { op: "await", id: a.id, timeout_ms: 600_000 });
    await settle();
    ctl.abort();
    const said = await p;
    assert.doesNotMatch(said, /at most|stopped there/, said);
    assert.match(said, new RegExp(`^task ${a.id} is still running, \\d+ s after it started; you expected it within ${TASK_AWAIT_MAX_MS / 1000} s more\\.`));
    runControllers.delete(w.runId);
    a.end();
    await endTasks(w.runId);
});

test("an await within the cap keeps its own words: the model's estimate, no cap sentence", T, async () => {
    reset();
    const w = world();
    const a = detachAs(w.runId, "ml.sh");
    const said = await awaitOut(w.runId, a.id, 40_000);
    assert.match(said, new RegExp(`^task ${a.id} is still running, 40 s after it started; you expected it within 40 s more\\. Investigate the stall, or await, tail or cancel it\\.$`));
    assert.doesNotMatch(said, /at most/);
    a.end();
    await endTasks(w.runId);
});

test("upgrade: a chain count an older worker stored at the cap, read by a fresh worker, promises no wake", T, async () => {
    reset(); sync.taskTurnChainMax = 2;
    const w = world();
    sessionStore[`ml_task_chain:${w.runId}`] = 2;   // what setChain wrote before this change: a bare number
    dropAllTaskMemory();
    assert.equal(await wakesOnFinish(w.runId), false);
    sessionStore[`ml_task_chain:${w.runId}`] = 1;
    dropAllTaskMemory();
    assert.equal(await wakesOnFinish(w.runId), true, "under the cap it is a wake");
    await endTasks(w.runId);
});

test("the task tool's await line names the await's cap, the figure TASK_AWAIT_MAX_MS holds", async () => {
    const { taskTool } = await import("../src/tools/task-tool.ts");
    const { description } = taskTool((d) => d);
    assert.ok(description.includes(`await: wait up to timeout_ms (your estimate, at most ${TASK_AWAIT_MAX_MS / 1000} s) for its result; `), description);
});

// --- the await's cut text, whole: each of its three endings ---

test("an await stopped at its cap says each ending word for word, as the fixture the panel interview shows holds it", T, async () => {
    const { awaitCutHead, AWAIT_CUT_ENDINGS } = await import("./fixtures/await-cut-texts.mjs");
    const cut = TASK_AWAIT_MAX_MS / 1000;
    reset();
    const w = world();
    const a = detachAs(w.runId, "ml.sh");
    assert.equal(await awaitOut(w.runId, a.id, 600_000), awaitCutHead(a.id, cut) + AWAIT_CUT_ENDINGS.wake);
    reset(); sync.taskNotifyOnly = true;
    const q = detachAs(w.runId, "python_exec");
    assert.equal(await awaitOut(w.runId, q.id, 600_000), awaitCutHead(q.id, cut) + AWAIT_CUT_ENDINGS.none);
    reset();
    const e = detachAs(w.runId, "exec", true);
    assert.equal(await awaitOut(w.runId, e.id, 600_000), awaitCutHead(e.id, cut) + AWAIT_CUT_ENDINGS.turnBound);
    // At the cap itself the cut text does not apply: only an await asked for MORE than the cap was cut.
    const f = detachAs(w.runId, "ml.sh");
    assert.doesNotMatch(await awaitOut(w.runId, f.id, TASK_AWAIT_MAX_MS), /stopped there/);
    a.end(); q.end(); e.end(); f.end();
    await endTasks(w.runId);
});

// --- an await that ran out with no timeout_ms given: its whole answer ---

test("an await given no timeout_ms opens the same way, then says the lease's default applied", T, async () => {
    reset();
    const w = world();
    const a = detachAs(w.runId, "ml.sh");
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
    let said;
    try {
        const p = taskAction(w.runId, { op: "await", id: a.id });
        for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
        mock.timers.tick(1000);
        said = await p;
    } finally { mock.timers.reset(); }
    assert.equal(said, `task ${a.id} is still running, 1 s after it started; no timeout_ms was given, so the 1 s default applied. Estimate (timeout_ms) or investigate.`);
    a.end();
    await endTasks(w.runId);
});
