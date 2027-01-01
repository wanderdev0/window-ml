// exec-lease.test.mjs — mode 1 of docs/spec/ASYNC_CALLS.md on exec: a worker-built run's isolated exec that outruns its
// lease detaches into a page-bound task that ends with its turn (sw-exec-task.ts `leaseExec`), the inner-call clock, the
// cancel through the debugger (armed or not, our frame or the page's, idle), the turn's end and a page change through the
// task table (sw-tasks.ts), and the texts the model reads.
//
// The real worker modules under a mocked `chrome`: `debugger.sendCommand` records what the cancel sends and answers as a
// test chose (a pause landing in a given frame, or none; an enable that never answers). The exec itself is a promise the
// test settles, given the lease's controls. Real timers, small leases.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
globalThis.indexedDB = new IDBFactory();

const T = { timeout: 20000 };
const session = {};
/** What the mocked debugger was sent, in order: [method, params]. */
const sent = [];
const listeners = new Set();
/** How the mock answers: where a pause lands (a frame URL, or null for none; `pauseQueue` gives each pause its own, in
 *  order, before `pauseIn`), whether the enable answers, and whether the verify's evaluate confirms. A pause lands only
 *  while the Debugger domain is enabled, as in Chrome. A frame whose URL is a call's own (`wml-exec-…`) is reported as
 *  parsed in an isolated world first, as a user-script world's script is. `places` breakpoints fit in each script, `points`
 *  are the ones set now, `active` whether they are active, and `onActive` runs when they become so. */
const dbg = { pauseIn: null, pauseQueue: [], enableHangs: false, enabled: false, verifies: true, scripts: [], onTerminate: null, places: 2, points: new Set(), active: false, onActive: null };
const ISOLATED = { isDefault: false, type: "isolated" }, PAGE_WORLD = { isDefault: true, type: "default" };
/** The script id a frame of `url` has: one per URL. */
const scriptIds = new Map();
const idOf = (url) => scriptIds.get(url) ?? (scriptIds.set(url, `s${scriptIds.size + 1}`), scriptIds.get(url));
/** Report a script as parsed. */
const parsed = (tabId, url, aux = ISOLATED, ctx = 5) => emit(tabId, "Debugger.scriptParsed", { scriptId: idOf(url), url, executionContextId: ctx, executionContextAuxData: aux });
/** Pause the tab with these frames, outermost last. */
const pauseAt = (tabId, ...urls) => emit(tabId, "Debugger.paused", { reason: "other", callFrames: urls.map((url) => ({ url, location: { scriptId: idOf(url) } })) });
const emit = (tabId, method, params) => { for (const fn of [...listeners]) fn({ tabId }, method, params); };
globalThis.chrome = {
    runtime: { id: "ext-id", lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://ext-id/${p}`, sendMessage: async () => ({}) },
    permissions: { contains: async () => true },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {} },
        session: {
            get: async (k) => { const keys = typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k ?? session); return Object.fromEntries(keys.filter((x) => x in session).map((x) => [x, session[x]])); },
            set: async (o) => { Object.assign(session, JSON.parse(JSON.stringify(o))); }, remove: async (k) => { for (const x of [k].flat()) delete session[x]; },
        },
        onChanged: { addListener() {} },
    },
    tabs: {},
    debugger: {
        attach: async () => {},
        detach: async () => {},
        onDetach: { addListener() {}, removeListener() {} },
        onEvent: { addListener: (fn) => listeners.add(fn), removeListener: (fn) => listeners.delete(fn) },
        sendCommand: async (target, method, params) => {
            sent.push([method, params]);
            if (method === "Debugger.enable") {
                if (dbg.enableHangs) return new Promise(() => {});
                dbg.enabled = true;
                for (const s of dbg.scripts) emit(target.tabId, "Debugger.scriptParsed", s);
                return {};
            }
            if (method === "Debugger.disable") { dbg.enabled = false; dbg.points.clear(); dbg.active = false; return {}; }
            if (method === "Debugger.getPossibleBreakpoints") return { locations: Array.from({ length: dbg.places }, (_, i) => ({ scriptId: params.start.scriptId, lineNumber: 0, columnNumber: i })).filter((l) => l.columnNumber >= Math.min(params.start.columnNumber, dbg.places - 1)).slice(0, 1000) };   // V8 answers the last place again past it
            if (method === "Debugger.setBreakpoint") { const breakpointId = `${params.location.scriptId}:${params.location.columnNumber}`; dbg.points.add(breakpointId); return { breakpointId }; }
            if (method === "Debugger.removeBreakpoint") { dbg.points.delete(params.breakpointId); return {}; }
            if (method === "Debugger.setBreakpointsActive") { dbg.active = params.active; if (params.active) dbg.onActive?.(target.tabId); return {}; }
            if (method === "Debugger.pause") {
                const url = dbg.pauseQueue.length ? dbg.pauseQueue.shift() : dbg.pauseIn;
                if (url !== null && dbg.enabled) setTimeout(() => {
                    if (url.startsWith("wml-exec-")) parsed(target.tabId, url);
                    pauseAt(target.tabId, "inner.js", url);
                }, 5);
                return {};
            }
            if (method === "Runtime.terminateExecution") dbg.onTerminate?.();
            if (method === "Runtime.evaluate") return { result: { value: dbg.verifies ? 1 : 2 } };
            return {};
        },
    },
};

const X = await import("../src/sw/sw-exec-task.ts");
const { leaseExec, execDetachedText, execCancelText, execCapText, withExecLease, EXEC_EXPECT_IGNORED_NOTE, EXEC_DETACH_DESC, EXEC_EXPECT_PARAM, EXEC_LEASE_MS, EXEC_LEASE_MAX_MS, EXEC_DETACHED_MAX_MS, ExecTail } = X;
const { taskAction, endTurnTasks, turnTasksRunning, cancelPageTasks, openTasks, closeTurnTasks, dropAllTaskMemory, detachTask, setTaskTurnHost, cancelLevelLostTasks, taskOutputOf } = await import("../src/sw/sw-tasks.ts");
const { runInboxes, runControllers, bgRuns } = await import("../src/sw/sw-runs.ts");
const { runLog } = await import("../src/sw/sw-run-log.ts");
const { TURN_STOPPED, dispatchClock, dispatchedAfter, noteDispatch } = await import("../src/sw/sw-call-dispatch.ts");
const { __resetPrivacyCopy, PRIVACY_KEY, PRIVACY_SALT_KEY } = await import("../src/sw/sw-privacy.ts");
const { withoutWorld } = await import("../src/sw/exec-routing.ts");
const { offersTask } = await import("../src/tools/task-tool.ts");
const { lifetimesClause } = await import("../src/agent/prompts.ts");

let n = 0;
/** A fresh run and tab, with a live turn's inbox. */
function fresh() {
    n++;
    sent.length = 0;
    Object.assign(dbg, { pauseIn: null, pauseQueue: [], enableHangs: false, enabled: false, verifies: true, scripts: [], onTerminate: null, places: 2, points: new Set(), active: false, onActive: null });
    const runId = `run-x${n}`;
    runInboxes.set(runId, { tabId: 900 + n, queue: [] });
    return { runId, tabId: 900 + n };
}

/** An exec under the lease whose run the test settles: `ctl` is what the lease gave it. */
function leased(o) {
    let settle, fail, ctl;
    const call = new Promise((res, rej) => { settle = res; fail = rej; });
    const p = leaseExec({ how: "cdp", canDebug: true, expectMs: 40, ...o, run: (c) => { ctl = c; return call; }, late: (r) => ({ status: r.result.startsWith("Error:") ? "failed" : "done", text: r.result, result: null }) });
    return { p, settle, fail, ctl: () => ctl };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const methods = () => sent.map(([m]) => m);

// --- the texts ---

test("an exec Detached text leads with its cancel at the answer, never with ending the turn, and names the await's cap", async () => {
    const { TASK_AWAIT_MAX_MS } = await import("../src/sw/sw-tasks.ts");
    const t = execDetachedText("t1", EXEC_LEASE_MS, 9000, "");
    assert.ok(t.startsWith(`Detached: exec detached as task t1 after 15 s. It ends when you answer, so await it before you answer if you need its result; an await waits at most ${TASK_AWAIT_MAX_MS / 1000} s. If still running then, it is cancelled, as it is if the page navigates or the tab closes, and at 5 min at the latest. `), t);
    assert.ok(t.endsWith(" You expected ~9 s and it is still running: investigate the stall, or use the task tool (await, tail, cancel). Its result arrives as a [task t1 …] message."), t);
    assert.doesNotMatch(t, /end it|end your turn|starts your next turn/, "a call the answer cancels was told to end the turn");
});

test("execDetachedText: each of rule 2's cases, with the figures read from their constants, and none of them empty or padded", () => {
    const def = execDetachedText("t1", EXEC_LEASE_MS, null, "");
    assert.match(def, /after 15 s\. .* No expect_ms was given, so the 15 s default applied/);
    assert.match(def, /\. It ends when you answer, so await it before you answer if you need its result; an await waits at most 150 s\. If still running then, it is cancelled, as it is if the page navigates or the tab closes, and at 5 min at the latest\. /);
    assert.match(def, /Its result arrives as a \[task t1 …\] message\.$/);
    const long = execDetachedText("t1", EXEC_LEASE_MAX_MS, 400_000, "");
    assert.match(long, /You expected ~400 s, and an exec runs attached for at most 150 s, so it is running as expected: wait for it, or use the task tool/);
    const stall = execDetachedText("t1", 9000, 9000, "console (1 lines so far):\nhi");
    assert.match(stall, /You expected ~9 s and it is still running: investigate the stall, or use the task tool/);
    assert.match(stall, /\nOutput so far:\nconsole \(1 lines so far\):\nhi$/);
    for (const t of [def, long, stall, EXEC_DETACH_DESC, EXEC_EXPECT_PARAM, EXEC_EXPECT_IGNORED_NOTE, execCapText("t1", "idle"), ...["terminated", "idle", "not-confirmed", "orphaned"].map(execCancelText)]) {
        assert.doesNotMatch(t, / {2}/, "no double spaces");
        assert.doesNotMatch(t, /undefined|NaN|\(\)/, t);
        assert.ok(t.trim().length > 20);
    }
    assert.doesNotMatch(def, /sign-in/, "no sign-in hint: its task ends with the turn");
});

test("the description, expect_ms and the lifetimes list read the lease's figures from their constants", () => {
    assert.ok(EXEC_DETACH_DESC.includes(`(or ${EXEC_LEASE_MS / 1000} s without it)`));
    assert.ok(EXEC_EXPECT_PARAM.includes(`At most ${EXEC_LEASE_MAX_MS / 1000} s`));
    assert.match(EXEC_DETACH_DESC, /one in the page's world never detaches: the call ends within 120 s\.$/);
    assert.ok(lifetimesClause(30, 60).includes(`An exec task: until you answer, the page changes, or ${EXEC_DETACHED_MAX_MS / 60_000} min.`));
    assert.equal(execCapText("t9", "terminated"), "exec task t9 was cancelled at the 5 min cap: It was stopped; the page's state is as the script left it. A timer or listener it set may still run in the page.");
});

test("each cancel verdict has its own text, and only 'terminated' says the script stopped", () => {
    const texts = ["terminated", "idle", "not-confirmed", "orphaned"].map(execCancelText);
    assert.equal(new Set(texts).size, 4);
    assert.match(texts[0], /stopped/);
    for (const t of texts.slice(1)) assert.match(t, /ml\.\* calls now fail/);
});

// --- what a worker-driven run's model is offered ---

test("withExecLease gives exec expect_ms and the detach sentence, once, and leaves every other tool alone", () => {
    const tools = [{ name: "exec", description: "Run JS.", parameters: { type: "object", properties: { js: { type: "string" } } } }, { name: "click", description: "Click.", parameters: { type: "object", properties: {} } }];
    const once = withExecLease(tools);
    assert.equal(once[0].description, `Run JS. ${EXEC_DETACH_DESC}`);
    assert.equal(once[0].parameters.properties.expect_ms.description, EXEC_EXPECT_PARAM);
    assert.equal(once[1], tools[1]);
    assert.deepEqual(withExecLease(once), once, "applied twice, nothing doubles");
    assert.equal(tools[0].parameters.properties.expect_ms, undefined, "the run's own tools are not edited");
});

test("expect_ms never reaches the page: withoutWorld drops it beside world", () => {
    assert.deepEqual(withoutWorld({ js: "1", expect_ms: 5000, world: "page" }), { js: "1" });
    assert.deepEqual(withoutWorld({ js: "1", expect_ms: 5000 }), { js: "1" });
});

test("a run with exec is offered the task tool", () => {
    assert.equal(offersTask(false, ["exec"]), true);
    assert.equal(offersTask(false, ["click"]), false);
});

// --- the lease ---

test("an exec that ends inside its lease answers its result, and no task exists", T, async () => {
    const { runId, tabId } = fresh();
    const x = leased({ runId, tabId, expectMs: 200 });
    await wait(20);
    x.settle({ result: "42" });
    assert.deepEqual(await x.p, { result: "42" });
    assert.equal(turnTasksRunning(runId), false);
    assert.deepEqual(methods(), [], "nothing armed");
});

test("the call's signal: live while it runs, past its detach too, aborted when the call ends and when its task's cancel begins", T, async () => {
    const a = fresh(), x = leased({ ...a, expectMs: 200 });
    await wait(5);
    assert.equal(x.ctl().signal.aborted, false);
    x.settle({ result: "42" });
    await x.p;
    assert.equal(x.ctl().signal.aborted, true, "ended attached");
    const b = fresh(), y = leased({ ...b, expectMs: 20 });
    const d = await y.p;
    assert.equal(y.ctl().signal.aborted, false, "a detach does not end it");
    const c = taskAction(b.runId, { op: "cancel", id: d.detached.id });
    await wait(0);
    assert.equal(y.ctl().signal.aborted, true, "before the cancel is answered");
    y.settle({ result: "late" });
    await c;
});

test("past its lease it detaches: the answer names the task, the console so far, and the late result reaches the turn's inbox", T, async () => {
    const { runId, tabId } = fresh();
    const live = [];
    const x = leased({ runId, tabId, expectMs: 40, onStream: (t) => live.push(t) });
    await wait(5);
    x.ctl().stream("line one\n");
    const r = await x.p;
    assert.ok(r.detached, "detached");
    assert.match(r.detached.text, /^Detached: exec detached as task t[0-9a-f]{6} after 0 s\. It ends when you answer.* You expected ~0 s and it is still running/);
    assert.match(r.detached.text, /Output so far:\nconsole \(1 lines so far\):\nline one$/);
    assert.deepEqual(live, ["line one\n"], "the step saw the line while attached");
    x.ctl().stream("line two\n");
    assert.deepEqual(live, ["line one\n"], "after the detach, the step no longer does");
    assert.ok(turnTasksRunning(runId));
    assert.deepEqual(methods().slice(0, 2), ["Debugger.enable", "Debugger.setBreakpointsActive"], "armed at the detach");
    assert.match(String(await taskAction(runId, { op: "tail", id: r.detached.id })), /line one\nline two/);
    x.settle({ result: "done: 7" });
    await wait(30);
    const inbox = runInboxes.get(runId).queue;
    assert.equal(inbox.length, 1);
    assert.match(inbox[0].text, new RegExp(`^\\[task ${r.detached.id} done after \\d+ s: done: 7\\]$`));
    assert.ok(methods().includes("Debugger.disable"), "disarmed when it ended");
});

test("the person's read of a detached exec answers its console lines with the times they were streamed at, and `same` for the revision sent back", T, async () => {
    const { runId, tabId } = fresh();
    const x = leased({ runId, tabId, expectMs: 40, onStream: () => {} });
    try {
        await wait(5);
        x.ctl().stream("line one\n", 111);
        const r = await x.p;
        x.ctl().stream("line two\n", 222);
        const a = await taskOutputOf(runId, r.detached.id);
        const head = "console (2 lines so far):\n";
        assert.equal(a.status, "running");
        assert.equal(a.text, `${head}line one\nline two`);
        assert.deepEqual(a.marks, [[head.length, 111], [head.length + "line one\n".length, 222]]);
        assert.equal(typeof a.rev, "string");
        assert.deepEqual(await taskOutputOf(runId, r.detached.id, a.rev), { status: "running", same: true });
    } finally { x.settle({ result: "done" }); await wait(30); }
});

test("a detached exec task ends with the answer (turnBound), the clause the task tool's description gives it", T, async () => {
    const { runId, tabId } = fresh();
    const x = leased({ runId, tabId, expectMs: 40 });
    const r = await x.p;
    assert.ok(r.detached, "detached");
    assert.ok(turnTasksRunning(runId), "an exec task outlives the turn");
    assert.ok((await import("../src/tools/task-tool.ts")).taskTool((d) => d).description.includes("; an exec or fetch_url task ends with your answer."));
    x.settle({ result: "done" });
    await wait(30);
});

/** Stop the turn of an exec that runs attached, as the composer does. */
function stopTurn(runId, start) {
    const ctl = new AbortController();
    runControllers.set(runId, ctl);
    const x = start();
    ctl.abort();
    runControllers.delete(runId);
    runInboxes.delete(runId);
    return x;
}

test("a Stop while an exec runs attached: it never detaches into a task nothing would end, its served calls are refused, and its script is ended", T, async () => {
    const { runId, tabId } = fresh();
    let names = 0;
    const x = stopTurn(runId, () => {
        const y = leased({ runId, tabId, expectMs: 40, seq: 3 });
        y.ctl().atStop(async () => { names++; });
        dbg.scripts = [{ scriptId: idOf(`wml-exec-${y.ctl().tag}`), url: `wml-exec-${y.ctl().tag}`, executionContextId: 5, executionContextAuxData: ISOLATED }];
        dbg.onActive = (tab) => pauseAt(tab, `wml-exec-${y.ctl().tag}`);
        return y;
    });
    const served = x.ctl().guard(async () => ({ ok: "read" }));
    assert.deepEqual(await served({}), { error: "This exec's task was cancelled, so its ml.* calls now fail." });
    assert.ok(X.execStopsUnderWay(runId), "the turn's release has something to wait for");
    await assert.rejects(x.p, new RegExp(TURN_STOPPED.slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.equal(turnTasksRunning(runId), false);
    assert.ok(methods().includes("Runtime.terminateExecution"));
    assert.equal(names, 1, "its names are recorded once");
    await wait(20);
    assert.equal(X.execStopsUnderWay(runId), undefined);
    assert.deepEqual([dbg.enabled, dbg.active, dbg.points.size], [false, false, 0], "nothing is left on the tab");
    assert.deepEqual((await runLog.forRun(runId)).filter((e) => e.kind === "cancelled").map((e) => [e.reason, e.detail]), [["terminated", { seq: 3, why: "stop" }]]);
});

test("a Stop of an attached exec sends nothing where the debugger may not be used, and nothing after a call that ended by itself first", T, async () => {
    const a = fresh();
    const x = stopTurn(a.runId, () => leased({ ...a, canDebug: false }));
    await wait(60);
    assert.deepEqual(methods(), []);
    assert.equal(X.execStopsUnderWay(a.runId), undefined);
    x.settle({ result: "late" });
    assert.deepEqual(await x.p, { result: "late" }, "it is only no longer awaited, as before");

    const b = fresh();
    dbg.enableHangs = true;   // the thread is busy at the Stop
    let names = 0;
    const y = stopTurn(b.runId, () => { const l = leased(b); l.ctl().atStop(async () => { names++; }); return l; });
    await wait(10);
    y.settle({ result: "its own end" });
    assert.deepEqual(await y.p, { result: "its own end" });
    await wait(20);
    assert.ok(!methods().includes("Debugger.pause"), "a call that ended has nothing to stop");
    assert.equal(names, 0, "its names are not ended a second time");
    assert.deepEqual((await runLog.forRun(b.runId)).filter((e) => e.kind === "cancelled"), [], "nothing says it was cancelled");
    assert.equal(X.execStopsUnderWay(b.runId), undefined, "and the release waits no longer");
});

test("a Stop of an attached exec whose script was not sent yet sends nothing; once it was sent, the Stop ends it", T, async () => {
    const a = fresh();
    const x = stopTurn(a.runId, () => { const l = leased(a); l.ctl().onBody(null); return l; });
    await wait(60);
    assert.deepEqual(methods(), []);
    assert.equal(X.execStopsUnderWay(a.runId), undefined, "the turn's release waits for nothing");
    x.settle({ result: "not run" });
    await x.p;

    const b = fresh();
    const y = stopTurn(b.runId, () => { const l = leased(b); l.ctl().onBody(null); l.ctl().onBody({ lineNumber: 0, columnNumber: 0 }); return l; });
    await wait(60);
    assert.ok(methods().includes("Debugger.enable"), "control: sent, it is ended");
    y.settle({ result: "x" });
    await y.p.catch(() => {});
});

test("a run that does not stream tool output opens no console channel for the exec, and its tail says it cannot be read", T, async () => {
    const { runId, tabId } = fresh();
    const x = leased({ runId, tabId });
    assert.equal(x.ctl().stream, undefined, "no tap: the world gets no messaging and no binding it would not have had");
    const r = await x.p;
    assert.doesNotMatch(r.detached.text, /Output so far/);
    assert.equal(await taskAction(runId, { op: "tail", id: r.detached.id }), `task ${r.detached.id} running for 0 s. ${X.EXEC_TAIL_ABSENT}`);
    x.settle({ result: "x" });
});

test("time inside an inner ml.sh call is not charged: the exec does not detach while the inner call outlasts the lease", T, async () => {
    const { runId, tabId } = fresh();
    const x = leased({ runId, tabId, expectMs: 80 });
    await wait(5);
    const inner = x.ctl().inner(() => wait(250));
    let early = null;
    void x.p.then((v) => { early = v; });
    await inner;
    assert.equal(early, null, "not detached while the inner call ran");
    await wait(20);
    assert.equal(early, null, "about 5 ms charged so far, under the 80 ms lease");
    x.settle({ result: "ok" });
    assert.deepEqual(await x.p, { result: "ok" });
});

test("the exec's own time past the lease, after an inner call, still detaches it", T, async () => {
    const { runId, tabId } = fresh();
    const x = leased({ runId, tabId, expectMs: 60 });
    await x.ctl().inner(() => wait(100));
    const r = await x.p;
    assert.ok(r.detached);
    x.settle({ result: "late" });
});

// --- the cancel ---

test("unarmed (no debugger allowed), a cancel sends nothing and says the exec is only no longer awaited; its served calls are refused", T, async () => {
    const { runId, tabId } = fresh();
    const x = leased({ runId, tabId, canDebug: false });
    const served = x.ctl().guard(async () => ({ ok: "read" }));
    const r = await x.p;
    assert.equal(await taskAction(runId, { op: "cancel", id: r.detached.id }), `task ${r.detached.id}: ${execCancelText("orphaned")}`);
    assert.deepEqual(methods(), [], "no pause, no terminate: an unanswered terminate lands on whoever runs next");
    assert.deepEqual(await served({}), { error: "This exec's task was cancelled, so its ml.* calls now fail." });
    await wait(20);
    assert.match(runInboxes.get(runId).queue[0].text, new RegExp(`^\\[task ${r.detached.id} orphaned after \\d+ s: It is no longer awaited`), "an unconfirmed cancel leaves it orphaned, not cancelled");
});

test("an enable still pending (the thread was busy at the detach): the cancel is 'orphaned' and sends no terminate", T, async () => {
    const { runId, tabId } = fresh();
    dbg.enableHangs = true;
    const x = leased({ runId, tabId });
    const r = await x.p;
    const c = await taskAction(runId, { op: "cancel", id: r.detached.id });
    assert.match(String(c), /no longer awaited/);
    assert.ok(!methods().includes("Runtime.terminateExecution"));
    assert.ok(!methods().includes("Debugger.pause"));
});

test("armed, a pause in the task's own frame (its sourceURL) is terminated, resumed, then verified", T, async () => {
    const { runId, tabId } = fresh();
    const x = leased({ runId, tabId });
    dbg.pauseIn = `wml-exec-${x.ctl().tag}`;
    const r = await x.p;
    const c = await taskAction(runId, { op: "cancel", id: r.detached.id });
    assert.equal(c, `task ${r.detached.id}: ${execCancelText("terminated")}`);
    const m = methods();
    assert.ok(m.indexOf("Runtime.terminateExecution") > m.indexOf("Debugger.pause"));
    assert.ok(m.indexOf("Debugger.resume") > m.indexOf("Runtime.terminateExecution"), "resumed after the terminate was sent");
    assert.ok(m.lastIndexOf("Runtime.evaluate") > m.indexOf("Debugger.resume"), "verified after");
    await wait(20);
    assert.match(runInboxes.get(runId).queue[0].text, new RegExp(`^\\[task ${r.detached.id} cancelled after \\d+ s: It was stopped`));
});

test("whose script a paused frame is: the call's tag in the call's world, as the browser reports the world", T, async () => {
    const own = (tag) => `wml-exec-${tag}`;
    const cases = [
        { name: "the tag in the CDP world's context", ctx: 77, url: own, in: 77, ends: true },
        { name: "that context without the tag (an earlier exec's timer in the kept world)", ctx: 77, url: () => "wml-exec-earlier", in: 77, ends: false },
        { name: "the tag in another context", ctx: 77, url: own, in: 78, ends: false },
        { name: "the tag in an isolated world, no context known (userScripts)", url: own, in: 5, ends: true },
        { name: "the tag in another isolated world, no context known (the stated limit)", url: own, in: 9, ends: true },
        { name: "the tag in the page's own world", url: own, in: 1, aux: PAGE_WORLD, ends: false },
        { name: "the tag in a script whose world was not reported", url: own, in: 5, aux: undefined, bare: true, ends: false },
    ];
    for (const c of cases) {
        const { runId, tabId } = fresh();
        const x = leased({ runId, tabId });
        if (c.ctx) x.ctl().onContext(c.ctx);
        const r = await x.p;
        const url = c.url(x.ctl().tag);
        if (c.bare) emit(tabId, "Debugger.scriptParsed", { scriptId: idOf(url), url, executionContextId: c.in });
        else parsed(tabId, url, c.aux ?? ISOLATED, c.in);
        const cancel = taskAction(runId, { op: "cancel", id: r.detached.id });
        await wait(10);
        sent.length = 0;
        pauseAt(tabId, "inner.js", url);
        assert.deepEqual(methods(), c.ends ? ["Runtime.terminateExecution", "Debugger.resume"] : ["Debugger.resume"], c.name);
        assert.equal(await cancel, `task ${r.detached.id}: ${execCancelText(c.ends ? "terminated" : "idle")}`, c.name);
        x.settle({ result: "late" });
    }
});

test("armed, a pause in the page's own code is resumed and never terminated: the verdict is idle", T, async () => {
    const { runId, tabId } = fresh();
    const x = leased({ runId, tabId });
    dbg.pauseIn = "https://site.example/app.js";
    const r = await x.p;
    const c = await taskAction(runId, { op: "cancel", id: r.detached.id });
    assert.equal(c, `task ${r.detached.id}: ${execCancelText("idle")}`);
    assert.ok(!methods().includes("Runtime.terminateExecution"));
    assert.ok(methods().includes("Debugger.resume"));
});

test("armed, no pause within the wait: idle, and the pending pause is taken back by a disable", T, async () => {
    const { runId, tabId } = fresh();
    const x = leased({ runId, tabId });
    const r = await x.p;
    sent.length = 0;
    const c = await taskAction(runId, { op: "cancel", id: r.detached.id });
    assert.match(String(c), /not running code just then/);
    assert.deepEqual(methods().slice(0, 2), ["Debugger.pause", "Debugger.disable"]);
    assert.ok(!methods().includes("Runtime.terminateExecution"));
});

test("armed, a terminate the verify does not confirm settles the task orphaned, never cancelled", T, async () => {
    const { runId, tabId } = fresh();
    const x = leased({ runId, tabId });
    dbg.pauseIn = `wml-exec-${x.ctl().tag}`;
    dbg.verifies = false;
    const r = await x.p;
    const c = await taskAction(runId, { op: "cancel", id: r.detached.id });
    assert.equal(c, `task ${r.detached.id}: ${execCancelText("not-confirmed")}`);
    assert.ok(methods().includes("Runtime.terminateExecution"), "positive control: the terminate was sent");
    await wait(20);
    assert.match(runInboxes.get(runId).queue[0].text, new RegExp(`^\\[task ${r.detached.id} orphaned after \\d+ s: `), "a stop sent and not confirmed is orphaned (confirmedVerdict)");
});

// --- the step window: a script that waits at an await when it is cancelled ---

/** A detached exec whose script is known to the tab, waiting at an await: no pause lands by itself. */
async function waiting(o) {
    const x = leased(o);
    const r = await x.p;
    const url = `wml-exec-${x.ctl().tag}`;
    parsed(o.tabId, url);
    sent.length = 0;
    return { ...x, id: r.detached.id, url, script: idOf(url), cancel: () => taskAction(o.runId, { op: "cancel", id: r.detached.id }) };
}
const setOn = () => new Set(sent.filter(([m]) => m === "Debugger.setBreakpoint").map(([, p]) => p.location.scriptId));

test("a script waiting at an await is ended at its next step: breakpoints on its own scripts only, and none left", T, async () => {
    const f = fresh();
    const x = await waiting(f);
    parsed(f.tabId, "https://site.example/app.js", PAGE_WORLD);
    parsed(f.tabId, "wml-exec-other");
    dbg.onActive = () => setTimeout(() => pauseAt(f.tabId, x.url), 50);
    assert.equal(await x.cancel(), `task ${x.id}: ${execCancelText("terminated")}`);
    assert.deepEqual([...setOn()], [x.script]);
    assert.deepEqual([dbg.enabled, dbg.active, dbg.points.size], [false, false, 0]);
    assert.ok(methods().lastIndexOf("Runtime.evaluate") > methods().indexOf("Debugger.disable"), "confirmed once, after the window");
});

test("a script with more places than one answer holds: read in pages from where its own code begins", T, async () => {
    const f = fresh();
    dbg.places = 2500;
    const x = await waiting(f);
    x.ctl().onBody({ lineNumber: 0, columnNumber: 300 });
    dbg.onActive = null;
    const cancel = x.cancel();
    await wait(1000);
    const at = sent.filter(([m]) => m === "Debugger.setBreakpoint").map(([, p]) => p.location.columnNumber);
    assert.deepEqual([at.length, at[0], at.at(-1)], [2200, 300, 2499]);
    assert.equal(methods().filter((m) => m === "Debugger.getPossibleBreakpoints").length, 3);
    assert.equal(dbg.points.size, 2200);
    await cancel;
    assert.equal(dbg.points.size, 0);
});

test("two branches of one script are both ended: the window is kept after the first terminate", T, async () => {
    const f = fresh();
    const x = await waiting(f);
    dbg.onActive = () => { setTimeout(() => pauseAt(f.tabId, x.url), 20); setTimeout(() => pauseAt(f.tabId, x.url), 400); };
    await x.cancel();
    assert.equal(methods().filter((m) => m === "Runtime.terminateExecution").length, 2);
});

test("in the window a page's frame outermost is resumed at once and never terminated, also when it called into our script", T, async () => {
    const f = fresh();
    const x = await waiting(f);
    dbg.onActive = () => { for (let i = 0; i < 50; i++) pauseAt(f.tabId, ...(i % 2 ? [x.url, "https://site.example/app.js"] : ["https://site.example/app.js"])); };
    const t0 = Date.now();
    assert.equal(await x.cancel(), `task ${x.id}: ${execCancelText("idle")}`);
    assert.ok(Date.now() - t0 < X.EXEC_PAUSE_WAIT_MS + X.EXEC_STEP_WINDOW_MS + 500, "the pauses held the window open");
    assert.equal(methods().filter((m) => m === "Debugger.resume").length, 50);
    assert.ok(!methods().includes("Runtime.terminateExecution"));
    assert.equal(dbg.enabled, false);
});

test("the window ends when the call ends by itself with nothing terminated", T, async () => {
    const f = fresh();
    const x = await waiting(f);
    dbg.onActive = () => setTimeout(() => x.settle({ result: "the real value" }), 20);
    const t0 = Date.now();
    await x.cancel();
    assert.ok(Date.now() - t0 < X.EXEC_STEP_WINDOW_MS);
    await wait(20);
    assert.match(runInboxes.get(f.runId).queue[0].text, /done after \d+ s: the real value\]$/);
});

test("a window that ends leaves another armed task of the tab as it was, and that task's own cancel still ends it", T, async () => {
    for (const pending of [false, true]) {
        const f = fresh();
        const a = await waiting(f), b = await waiting(f);
        const before = [dbg.enabled, dbg.active, dbg.points.size];
        // A pause of the page's takes the pending one; without it, only a disable does.
        if (!pending) dbg.pauseIn = "https://site.example/app.js";
        assert.equal(await a.cancel(), `task ${a.id}: ${execCancelText("idle")}`);
        assert.deepEqual([...setOn()], [a.script], "control: the window was opened, for the first task alone");
        assert.deepEqual([dbg.enabled, dbg.active, dbg.points.size], before);
        assert.equal(methods().includes("Debugger.disable"), pending, "the domain is disabled only to take a pending pause back");
        dbg.pauseIn = null;
        dbg.onActive = () => pauseAt(f.tabId, b.url);
        assert.equal(await b.cancel(), `task ${b.id}: ${execCancelText("terminated")}`);
    }
});

test("two windows at once: the one that ends first leaves the other's breakpoints set and active", T, async () => {
    const f = fresh();
    const a = await waiting(f), b = await waiting(f);
    const first = a.cancel();
    await wait(300);
    const second = b.cancel();
    dbg.onActive = null;
    await first;
    assert.deepEqual([dbg.enabled, dbg.active, new Set([...dbg.points].map((p) => p.split(":")[0]))], [true, true, new Set([b.script])]);
    pauseAt(f.tabId, a.url);
    assert.ok(!methods().includes("Runtime.terminateExecution"), "a frame of the ended window is anyone else's");
    pauseAt(f.tabId, b.url);
    assert.equal(await second, `task ${b.id}: ${execCancelText("terminated")}`);
    assert.deepEqual([dbg.active, dbg.points.size], [false, 0]);
});

// --- two tasks on one tab share its armed domain ---

test("two detached execs on one tab: the first one ending leaves the domain armed for the second, whose cancel still terminates", T, async () => {
    const { runId, tabId } = fresh();
    const a = leased({ runId, tabId }), b = leased({ runId, tabId });
    const [ra, rb] = await Promise.all([a.p, b.p]);
    a.settle({ result: "first" });
    await wait(20);
    dbg.pauseIn = `wml-exec-${b.ctl().tag}`;
    assert.equal(await taskAction(runId, { op: "cancel", id: rb.detached.id }), `task ${rb.detached.id}: ${execCancelText("terminated")}`, "the first task's disarm counted its user, not the tab's");
    assert.ok(ra.detached.id !== rb.detached.id);
});

test("two cancels at once on one tab share its pauses: each ends its own script, and both terminate", T, async () => {
    const { runId, tabId } = fresh();
    const a = leased({ runId, tabId }), b = leased({ runId, tabId });
    const [ra, rb] = await Promise.all([a.p, b.p]);
    for (const x of [a, b]) parsed(tabId, `wml-exec-${x.ctl().tag}`);
    dbg.pauseQueue = [`wml-exec-${a.ctl().tag}`, `wml-exec-${b.ctl().tag}`];
    const [ca, cb] = await Promise.all([taskAction(runId, { op: "cancel", id: ra.detached.id }), taskAction(runId, { op: "cancel", id: rb.detached.id })]);
    assert.equal(ca, `task ${ra.detached.id}: ${execCancelText("terminated")}`);
    assert.equal(cb, `task ${rb.detached.id}: ${execCancelText("terminated")}`, "a pause in the second one's frame ended it");
});

test("an idle cancel with another task on the tab enables the domain again, so the other's cancel still pauses and terminates", T, async () => {
    const { runId, tabId } = fresh();
    const a = leased({ runId, tabId }), b = leased({ runId, tabId });
    const [ra, rb] = await Promise.all([a.p, b.p]);
    sent.length = 0;
    assert.equal(await taskAction(runId, { op: "cancel", id: ra.detached.id }), `task ${ra.detached.id}: ${execCancelText("idle")}`);
    const m = methods();
    assert.ok(m.lastIndexOf("Debugger.enable") > m.indexOf("Debugger.disable"), `the pending pause was taken back and the domain enabled again: ${m.join(", ")}`);
    dbg.pauseQueue = [`wml-exec-${b.ctl().tag}`];
    assert.equal(await taskAction(runId, { op: "cancel", id: rb.detached.id }), `task ${rb.detached.id}: ${execCancelText("terminated")}`);
});

/** Privacy mode holding `url` under another tab, for `f`. */
async function whileHeld(url, f) {
    const get = chrome.storage.local.get, salt = "a".repeat(64);
    const local = { [PRIVACY_SALT_KEY]: salt, [PRIVACY_KEY]: { all: false, tabs: [77], urls: { 77: createHash("sha256").update(`${salt}\n${url}`).digest("hex") }, pending: [] } };
    const hold = () => { chrome.storage.local.get = async (k) => (typeof k === "string" ? { [k]: local[k] } : { ...local }); __resetPrivacyCopy(); };
    try { return await f(hold); } finally { chrome.storage.local.get = get; __resetPrivacyCopy(); }
}

test("a run privacy mode covers uses no domain another run armed on the same tab, by its detach, its cancel or its Stop", T, async () => {
    const PAGE = "https://held.example/doc";
    const other = fresh();
    const a = await waiting(other);
    const { tabId } = other, runId = `${other.runId}-held`;
    runInboxes.set(runId, { tabId, queue: [] });
    bgRuns.set(runId, { tabId, p: { pageUrl: PAGE }, messages: [] });
    try {
        await whileHeld(PAGE, async (hold) => {
            hold();
            const b = leased({ runId, tabId });
            const r = await b.p;
            dbg.pauseIn = `wml-exec-${b.ctl().tag}`;
            assert.equal(await taskAction(runId, { op: "cancel", id: r.detached.id }), `task ${r.detached.id}: ${execCancelText("orphaned")}`);
            const c = stopTurn(runId, () => leased({ runId, tabId, seq: 4 }));
            await X.execStopsUnderWay(runId);
            c.settle({ result: "late" });
            await c.p;
            assert.deepEqual(sent, [], "nothing was sent for it");
            assert.deepEqual([dbg.enabled, dbg.active], [true, false], "and the domain is as the other run armed it");
        });
        dbg.pauseIn = a.url;
        assert.equal(await a.cancel(), `task ${a.id}: ${execCancelText("terminated")}`, "control: the other run's own cancel still uses it");
    } finally { bgRuns.delete(runId); runInboxes.delete(runId); }
});

test("a cover that begins while a cancel's own commands are under way does not recall them", T, async () => {
    const PAGE = "https://held.example/doc";
    const f = fresh();
    const x = await waiting(f);
    bgRuns.set(f.runId, { tabId: f.tabId, p: { pageUrl: PAGE }, messages: [] });
    try {
        await whileHeld(PAGE, async (hold) => {
            dbg.onActive = (tab) => { dbg.onActive = null; hold(); pauseAt(tab, x.url); };
            assert.equal(await x.cancel(), `task ${x.id}: ${execCancelText("terminated")}`);
            assert.deepEqual([dbg.enabled, dbg.active, dbg.points.size], [false, false, 0], "and its window leaves nothing on the tab");
        });
    } finally { bgRuns.delete(f.runId); }
});

test("a call that ends while its detach is still reading the cover arms nothing", T, async () => {
    const get = chrome.storage.local.get;
    let answer;
    const held = new Promise((r) => { answer = r; });
    /** One detached call whose cover read waits for `held` when `hold`; what was sent by the time it is over. */
    const run = async (hold) => {
        const f = fresh();
        bgRuns.set(f.runId, { tabId: f.tabId, p: { pageUrl: "https://site.example/doc" }, messages: [] });
        let reads = 0;
        if (hold) chrome.storage.local.get = async (...a) => { reads++; await held; return get(...a); };
        __resetPrivacyCopy();
        try {
            const x = leased(f);
            await wait(80);
            if (hold) assert.ok(reads > 0, "control: the detach's cover read is waiting");
            const before = methods().includes("Debugger.enable");
            x.settle({ result: "done" });
            await wait(20);
            answer();
            await x.p;
            await wait(50);
            return [before, methods().includes("Debugger.enable")];
        } finally { chrome.storage.local.get = get; bgRuns.delete(f.runId); __resetPrivacyCopy(); }
    };
    assert.deepEqual(await run(true), [false, false], "it had ended before the read answered");
    assert.deepEqual(await run(false), [true, true], "control: with the read answered at once, the detach arms");
});

test("a breakpoint that is answered after its window has ended is removed, while another exec keeps the domain", T, async () => {
    const f = fresh();
    const a = await waiting(f);
    const g = { runId: `${f.runId}-b`, tabId: f.tabId };
    runInboxes.set(g.runId, { tabId: g.tabId, queue: [] });
    const send = chrome.debugger.sendCommand;
    let late;
    const go = new Promise((r) => { late = r; });
    let held = 0;
    try {
        const b = await waiting(g);
        chrome.debugger.sendCommand = async (target, method, params) => {
            if (method === "Debugger.setBreakpoint" && params.location.columnNumber === 1) { held++; await go; }
            return send(target, method, params);
        };
        dbg.onActive = (tab) => { dbg.onActive = null; pauseAt(tab, a.url); };
        assert.equal(await a.cancel(), `task ${a.id}: ${execCancelText("terminated")}`);
        assert.deepEqual([held, dbg.enabled, dbg.points.size], [1, true, 0], "control: one is unanswered, and the other exec keeps the domain on");
        late();
        await wait(20);
        assert.ok(sent.some(([m, p]) => m === "Debugger.setBreakpoint" && p.location.columnNumber === 1), "control: it was set after all");
        assert.equal(dbg.points.size, 0, "none is left in the page");
        b.settle({ result: "done" });
    } finally { chrome.debugger.sendCommand = send; runInboxes.delete(g.runId); }
});

test("the attach that ends a stopped call's script is no new use of the debugger: the turn's release still detaches", T, async () => {
    const { releaseDebuggerAfter } = await import("../src/sw/sw-cdp.ts");
    const detach = chrome.debugger.detach, gone = [];
    chrome.debugger.detach = async ({ tabId }) => { gone.push(tabId); };
    try {
        const { runId, tabId } = fresh();
        const x = stopTurn(runId, () => leased({ runId, tabId, seq: 3 }));
        x.p.catch(() => {});
        const stops = X.execStopsUnderWay(runId);
        assert.ok(stops, "control: the Stop is under way");
        releaseDebuggerAfter(tabId, stops, 60_000);
        await stops;
        await wait(20);
        assert.ok(methods().includes("Debugger.enable"), "control: it attached for the Stop");
        assert.deepEqual(gone, [tabId]);
        x.settle({ result: "late" });
    } finally { chrome.debugger.detach = detach; }
});

test("a real result that arrives while the cancel verifies wins over the verdict", T, async () => {
    const { runId, tabId } = fresh();
    const x = leased({ runId, tabId });
    dbg.pauseIn = `wml-exec-${x.ctl().tag}`;
    const r = await x.p;
    dbg.onTerminate = () => x.settle({ result: "the real value" });   // the script returned as the terminate went out
    await taskAction(runId, { op: "cancel", id: r.detached.id });
    await wait(20);
    assert.match(runInboxes.get(runId).queue[0].text, /done after \d+ s: the real value\]$/);
});

test("an error that arrives while the cancel runs is the terminate's: the verdict stands", T, async () => {
    const { runId, tabId } = fresh();
    const x = leased({ runId, tabId });
    dbg.pauseIn = `wml-exec-${x.ctl().tag}`;
    const r = await x.p;
    dbg.onTerminate = () => x.settle({ result: "Error: The exec stopped before it finished" });
    await taskAction(runId, { op: "cancel", id: r.detached.id });
    await wait(20);
    assert.match(runInboxes.get(runId).queue[0].text, /cancelled after \d+ s: It was stopped/);
});

test("a task that ends before the debugger attaches for its hold: it is not attached", T, async () => {
    const attached = [], attach = chrome.debugger.attach;
    chrome.debugger.attach = async (t) => { attached.push(t.tabId); };
    try {
        const kept = X.armExecTask(9101);
        assert.equal(await kept.armed, true, "control: a task still running has its tab armed");
        assert.deepEqual(attached, [9101]);
        kept.disarm();
        const ended = X.armExecTask(9102);
        ended.disarm();
        assert.equal(await ended.armed, false);
        assert.deepEqual(attached, [9101]);
    } finally { chrome.debugger.attach = attach; }
});

// --- the turn's end and a page change ---

test("the turn's end cancels a running exec task and parks what the cancel did for the next turn; it starts no turn", T, async () => {
    const { runId, tabId } = fresh();
    const x = leased({ runId, tabId, canDebug: false });
    const r = await x.p;
    runInboxes.delete(runId);
    closeTurnTasks(runId);
    await endTurnTasks(runId);
    assert.equal(turnTasksRunning(runId), false);
    x.settle({ result: "too late" });
    await wait(20);
    runInboxes.set(runId, { tabId, queue: [] });
    openTasks(runId, () => {});
    const q = runInboxes.get(runId).queue;
    assert.equal(q.length, 1, "parked once, and the late result dropped");
    assert.match(q[0].text, new RegExp(`^\\[task ${r.detached.id} orphaned after \\d+ s: it was still running when your turn ended: It is no longer awaited`));
});

test("the turn's end starts no turn even with a turn host, a worker-built run and its tab there", T, async () => {
    const { runId, tabId } = fresh();
    const starts = [];
    const tabsGet = globalThis.chrome.tabs.get;
    globalThis.chrome.tabs.get = async (id) => ({ id, url: "https://site.example/page" });
    bgRuns.set(runId, { p: { runId, builtBy: "worker" }, tabId, messages: [] });
    setTaskTurnHost({ start: async (id, task) => { starts.push({ id, task }); return true; }, say: () => {} });
    try {
        const x = leased({ runId, tabId, canDebug: false });
        const r = await x.p;
        runInboxes.delete(runId);
        closeTurnTasks(runId);
        await endTurnTasks(runId);
        await wait(50);
        assert.deepEqual(starts, [], "the turn's end parked the cancel and started nothing");
        // Positive control: the same world's host does start a turn for a task that finishes on its own.
        const id = detachTask(runId, { tool: "ml.sh", startedMs: Date.now(), leaseMs: 1, expectMs: null, exec: { cancel: async () => ({ confirmed: true, text: "" }), tail: () => null, tailAbsent: "", settled: Promise.resolve({ status: "done", text: "built", result: null }) } });
        await wait(50);
        assert.deepEqual(starts.map((s) => s.task), [id], `the host was wired: ${JSON.stringify(starts)} (exec task ${r.detached.id})`);
    } finally { setTaskTurnHost(null); bgRuns.delete(runId); globalThis.chrome.tabs.get = tabsGet; }
});

test("a page change and the turn's end at once cancel a task once: the first claims it", T, async () => {
    const { runId } = fresh();
    let cancels = 0;
    const id = detachTask(runId, { tool: "exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, exec: { pageBound: true, turnBound: true, tail: () => "", tailAbsent: "", settled: new Promise(() => {}),
        cancel: async () => { cancels++; await wait(30); return { confirmed: true, text: "stopped." }; } } });
    await Promise.all([cancelPageTasks(runId), cancelPageTasks(runId), endTurnTasks(runId)]);
    assert.equal(cancels, 1, "one cancel for one task");
    const q = runInboxes.get(runId).queue;
    assert.equal(q.length, 1);
    assert.equal(q[0].text, `[task ${id} cancelled: it ran in the page this run left]`);
});

test("the turn's end owns the cancel it starts: an executor that ends itself before its cancel returns still parks the turn-end line, never its own end", T, async () => {
    const { runId } = fresh();
    const { detachTask } = await import("../src/sw/sw-tasks.ts");
    let end;
    const settled = new Promise((r) => { end = r; });
    const id = detachTask(runId, { tool: "exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, exec: { pageBound: true, turnBound: true, tail: () => "", tailAbsent: "", settled,
        cancel: async () => { end({ status: "cancelled", text: "the executor's own end", result: null }); await wait(60); return { confirmed: true, text: "stopped." }; } } });
    runInboxes.delete(runId);
    await endTurnTasks(runId);
    runInboxes.set(runId, { tabId: 1, queue: [] });
    openTasks(runId, () => {});
    const q = runInboxes.get(runId).queue;
    assert.equal(q.length, 1);
    assert.match(q[0].text, new RegExp(`^\\[task ${id} cancelled after \\d+ s: it was still running when your turn ended: stopped\\.\\]$`));
});

test("a page change owns the cancel it starts: an executor that ends itself before its cancel returns still parks the page's line, never its own end", T, async () => {
    const { runId } = fresh();
    let end;
    const settled = new Promise((r) => { end = r; });
    const id = detachTask(runId, { tool: "exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, exec: { pageBound: true, turnBound: true, tail: () => "", tailAbsent: "", settled,
        cancel: async () => { end({ status: "cancelled", text: "the executor's own end", result: null }); await wait(60); return { confirmed: true, text: "stopped." }; } } });
    await cancelPageTasks(runId);
    await wait(20);
    const q = runInboxes.get(runId).queue;
    assert.equal(q.length, 1);
    assert.equal(q[0].text, `[task ${id} cancelled: it ran in the page this run left]`);
});

test("a turn's end leaves a runtime-bound task alone", T, async () => {
    const { runId } = fresh();
    const { detachTask } = await import("../src/sw/sw-tasks.ts");
    let cancelled = false;
    detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, exec: { pageBound: false, cancel: async () => { cancelled = true; return { confirmed: true, text: "" }; }, tail: () => "", tailAbsent: "", settled: new Promise(() => {}) } });
    await endTurnTasks(runId);
    assert.equal(cancelled, false);
});

test("a page change cancels a detached exec with the page's line, and its late result is dropped", T, async () => {
    const { runId, tabId } = fresh();
    const x = leased({ runId, tabId, canDebug: false });
    const r = await x.p;
    await cancelPageTasks(runId);
    x.settle({ result: "from the old page" });
    await wait(20);
    const q = runInboxes.get(runId).queue;
    assert.equal(q.length, 1);
    assert.equal(q[0].text, `[task ${r.detached.id} orphaned: it ran in the page this run left, and its cancel was not confirmed]`);
});

// --- the tail ---

test("ExecTail keeps the last EXEC_TAIL_BYTES characters and shows the last lines asked for", () => {
    const t = new ExecTail(10);
    t.push("aaaa\nbbbb\ncccc\n");
    assert.equal(t.lines(5, 100), "console (2 lines so far):\nbbbb\ncccc");
    assert.equal(new ExecTail().lines(3, 100), "console: nothing printed yet");
});

/** A registered value whose characters no header or filler holds: any of them in a masked tail is a fragment. */
const CUT_ALPHABET = "§¶¤¦©®°±µ";
const CUT_VALUE = "§¶¤¦©®°±µ§¶¤¦©®°";
const cutLeaks = (t) => [...t].some((c) => CUT_ALPHABET.includes(c));

test("a detached exec's tails cut where they split no registered value: the detached answer's and `task tail`'s, at exec's 500 characters", T, async () => {
    const { _setRegistryForTest: setReg } = await import("../src/sw/sw-secret-registry.ts");
    const { forPerson } = await import("../src/sw/sw-scrub.ts");
    setReg([{ name: "CUT_SEC", value: CUT_VALUE }]);
    try {
        for (const d of [1, 8, CUT_VALUE.length - 1]) {
            const { runId, tabId } = fresh();
            const x = leased({ runId, tabId, expectMs: 40, onStream: () => {} });
            await wait(5);
            // One line: the 500-character cap's window starts `d` characters into the value.
            x.ctl().stream(`${"a".repeat(600)}${CUT_VALUE}${"b".repeat(500 - CUT_VALUE.length + d)}`);
            try {
                const r = await x.p;
                assert.ok(r.detached, "detached");
                const told = forPerson(r.detached.text);
                assert.ok(!cutLeaks(told), `d=${d}: the detached answer's tail carries no fragment: ${JSON.stringify(told.slice(-120))}`);
                const tailed = forPerson(String(await taskAction(runId, { op: "tail", id: r.detached.id })));
                assert.ok(!cutLeaks(tailed), `d=${d}: task tail carries no fragment: ${JSON.stringify(tailed.slice(-120))}`);
                assert.match(tailed, /b{20}/, "the tail is there");
            } finally { x.settle({ result: "done" }); await wait(30); }
        }
    } finally { setReg([]); }
});

// --- what the person's task list says it runs (the summary) ---

const { _setRegistryForTest } = await import("../src/sw/sw-secret-registry.ts");

/** The summary the stored row of a run's one task holds, once the scrub has written it. */
async function storedSummary(runId) {
    for (let i = 0; i < 200; i++) {
        const row = session[`ml_tasks:${runId}`]?.[0];
        if (row && "summary" in row) return row.summary;
        await wait(5);
    }
    return session[`ml_tasks:${runId}`]?.[0]?.summary;
}

test("a detached exec's summary is its script's first line, cut of a registered value, and the stored row never holds the raw line", T, async () => {
    const SECRET = { name: "PLUG_PASSWORD", value: "REALSECRET-exec-42" };
    _setRegistryForTest([SECRET]);
    try {
        const { runId, tabId } = fresh();
        const x = leased({ runId, tabId, code: `\n  const pw = "${SECRET.value}";   fill(pw);\nawait other();` });
        try {
            assert.match((await x.p).detached?.id ?? "", /^t/, "it detached");
            const summary = await storedSummary(runId);
            assert.equal(summary, `const pw = "[REDACTED:PLUG_PASSWORD]"; fill(pw);`);
            assert.ok(!JSON.stringify(session[`ml_tasks:${runId}`]).includes(SECRET.value), "the stored row holds the registered value");
        } finally { x.settle({ result: "ok" }); }
    } finally { _setRegistryForTest([]); }
});

test("an exec whose first non-blank line is a comment says the comment; one with no non-blank line says \"exec\"", T, async () => {
    const a = fresh();
    const x = leased({ ...a, code: "\n\n  // fetch the fares\nawait go();" });
    try {
        assert.match((await x.p).detached?.id ?? "", /^t/, "it detached");
        assert.equal(await storedSummary(a.runId), "// fetch the fares");
    } finally { x.settle({ result: "ok" }); }
    const b = fresh();
    const y = leased({ ...b, code: "  \n\t\n" });
    try {
        assert.match((await y.p).detached?.id ?? "", /^t/, "it detached");
        assert.equal(await storedSummary(b.runId), "exec");
    } finally { y.settle({ result: "ok" }); }
});

/** A field of the stored row of a run's one task, once the row is written. */
async function storedField(runId, field) {
    for (let i = 0; i < 200; i++) {
        const row = session[`ml_tasks:${runId}`]?.[0];
        if (row && field in row) return row[field];
        await wait(5);
    }
    return session[`ml_tasks:${runId}`]?.[0]?.[field];
}

// --- a stopped turn's exec, and the time of a lost level (sw-call-dispatch.ts) ---

test("a stopped turn's attached exec passes its lease while the turn's loop still waits on it: no task, no detached answer", T, async () => {
    const { runId, tabId } = fresh();
    const ctl = new AbortController();
    runControllers.set(runId, ctl);
    const x = leased({ runId, tabId, expectMs: 40 });
    let answer;
    void x.p.then((r) => { answer = r; });
    ctl.abort();
    await wait(120);
    assert.ok(runInboxes.has(runId), "control: the turn has not settled");
    assert.equal(answer, undefined, `past its lease it still waits for the script: ${JSON.stringify(answer)}`);
    assert.equal(turnTasksRunning(runId), false, "no task");
    assert.equal((session[`ml_tasks:${runId}`] ?? []).length, 0, "no stored row");
    x.settle({ result: "late" });
    assert.deepEqual(await x.p, { result: "late" });
    runControllers.delete(runId);
});

/**
 * Run a script in a user-script world played here, the turn stopping at a chosen step.
 * @param stopAt the step during which the Stop lands: "configure", "expression" or "probe"
 * @returns what the browser was asked to run, in order, and the call's answer
 */
async function inUserScripts(stopAt) {
    const { runInUserScriptWorld } = await import("../src/sw/sw-isolated-exec.ts");
    let stopped = false;
    const ran = [];
    const step = (name) => { ran.push(name); if (name === stopAt) stopped = true; };
    chrome.webNavigation = { getFrame: async () => ({ documentId: "doc-7", frameId: 0 }) };
    chrome.userScripts = {
        configureWorld: async () => step("configure"),
        // The expression form does not parse, so nothing of it runs: no result, and no started marker for the probe.
        execute: async ({ js }) => {
            const first = !ran.includes("expression");
            step(js[0].code === "globalThis.__mlIsoStarted" ? "probe" : first ? "expression" : "body");
            return [{ result: ran.at(-1) === "body" ? { __mlWrapped: true, v: "2", logs: [] } : undefined }];
        },
    };
    try { return { ran, answer: await runInUserScriptWorld(7, "doc-7", "r1", "const a = 1; return a + 1;", { reads: [] }, undefined, undefined, { stopped: () => stopped }) }; }
    finally { delete chrome.userScripts; delete chrome.webNavigation; }
}

test("control: in a user-script world a script that is no expression is tried as one, probed, then run as a body", T, async () => {
    const { ran, answer } = await inUserScripts(null);
    assert.deepEqual(ran, ["configure", "expression", "probe", "body"]);
    assert.equal(answer.value, "2");
});

for (const [when, at, forms] of [
    ["before the expression form", "configure", ["configure"]],
    ["during the expression form", "expression", ["configure", "expression"]],
    ["during the probe before the body form", "probe", ["configure", "expression", "probe"]],
]) {
    test(`Stop in a user-script world ${when}: no later form is sent`, T, async () => {
        const { ran, answer } = await inUserScripts(at);
        assert.deepEqual(ran, forms);
        assert.ok(answer.error, JSON.stringify(answer));
        if (at !== "probe") assert.equal(answer.error, TURN_STOPPED);
    });
}

for (const stop of [false, true]) {
    test(stop ? "Stop through the debugger while the expression form answers a SyntaxError: the body form is not sent" : "control: through the debugger a SyntaxError of the expression form sends the body form", T, async () => {
        const { runInCdpWorld } = await import("../src/sw/sw-isolated-exec.ts");
        let stopped = false;
        const evals = [];
        const real = chrome.debugger.sendCommand;
        chrome.webNavigation = { getFrame: async () => ({ documentId: "doc-7", frameId: 0 }) };
        chrome.debugger.sendCommand = async (_t, method, params) => {
            if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F1" } } };
            if (method === "Page.createIsolatedWorld") return { executionContextId: 11 };
            if (method !== "Runtime.evaluate") return {};
            evals.push(params.expression);
            if (evals.length > 1) return { result: { value: { __mlWrapped: true, v: "2", logs: [] } } };
            stopped = stop;
            return { exceptionDetails: { text: "Uncaught", exception: { description: "SyntaxError: Unexpected token 'const'" } } };
        };
        try {
            const answer = await runInCdpWorld(870 + Number(stop), "doc-7", "r1", "const a = 1; return a + 1;", { reads: [] }, undefined, undefined, { stopped: () => stopped });
            assert.equal(evals.length, stop ? 1 : 2, "the forms sent");
            if (stop) assert.equal(answer.error, TURN_STOPPED); else assert.equal(answer.value, "2");
        } finally { chrome.debugger.sendCommand = real; delete chrome.webNavigation; }
    });
}

test("a call that detaches while the lost level's read of the stored tasks is still out ends at once, for the lost level", T, async () => {
    const { runId } = fresh();
    assert.ok(noteDispatch(runId, 3, new AbortController().signal));
    const real = chrome.storage.session.get;
    let free, held = false;
    const gate = new Promise((r) => { free = r; });
    chrome.storage.session.get = async (k) => { if (!held && [k].flat().includes(`ml_tasks:${runId}`)) { held = true; await gate; } return real(k); };
    let cancels = 0;
    try {
        const loss = cancelLevelLostTasks(runId);
        assert.ok(held, "control: the read is out");
        const id = detachTask(runId, { tool: "exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 3,
            exec: { pageBound: true, turnBound: true, tail: () => "", tailAbsent: "", settled: new Promise(() => {}), cancel: async () => { cancels++; return { confirmed: true, text: "stopped." }; } } });
        const ends = async () => (await runLog.forRun(runId)).filter((e) => e.subsystem === "task" && e.kind === "cancelled" && e.detail?.id === id).map((e) => e.reason);
        for (let i = 0; i < 100 && !(await ends()).length; i++) await wait(5);
        assert.deepEqual(await ends(), ["level-lost"], "ended before the read answered");
        free();
        await loss;
        assert.deepEqual(await ends(), ["level-lost"], "and once");
        assert.equal(cancels, 1);
    } finally { free(); chrome.storage.session.get = real; }
});

test("a clock set back between a dispatch and the loss: the loss is not stamped earlier than the dispatch", (t) => {
    let now = Date.now() + 1e7;
    t.mock.method(Date, "now", () => now);
    const { runId } = fresh();
    assert.ok(noteDispatch(runId, 3, new AbortController().signal));
    now -= 5000;
    const loss = dispatchClock();
    assert.equal(loss, now + 5000, "the loss has the dispatch's time");
    assert.equal(dispatchedAfter(runId, 3, loss), false, "so the call does not count as a later one");
});

// --- what Stop costs, by how the exec runs (the list's stopCost) ---

test("a detached exec's stored row says what Stop costs: through the debugger it kills the script, in the userScripts world it only stops waiting", T, async () => {
    for (const [how, cost] of [["cdp", "kills-process"], ["userScripts", "stops-waiting"]]) {
        const { runId, tabId } = fresh();
        const x = leased({ runId, tabId, how, code: "await go();" });
        try {
            assert.match((await x.p).detached?.id ?? "", /^t/, `${how} detached`);
            assert.equal(await storedField(runId, "stopCost"), cost, `how ${how}`);
        } finally { x.settle({ result: "ok" }); }
    }
});

// --- the person's Stop on a task another end has claimed ---

test("a Stop on an exec whose turn-end cancel is still pending answers at once, sends no second cancel, and does not wait on the first", T, async () => {
    const { stopTaskByPerson } = await import("../src/sw/sw-tasks.ts");
    const { runId, tabId } = fresh();
    const x = leased({ runId, tabId });
    const r = await x.p;
    const ending = endTurnTasks(runId);   // no pause lands: its cancel takes EXEC_PAUSE_WAIT_MS
    await wait(20);
    const t0 = Date.now();
    const ans = await stopTaskByPerson(runId, r.detached.id);
    const took = Date.now() - t0;
    assert.deepEqual(ans, { confirmed: true });
    assert.ok(took < X.EXEC_PAUSE_WAIT_MS / 2, `Stop waited ${took} ms on a cancel another end had claimed`);
    await ending;
    assert.equal(methods().filter((m) => m === "Debugger.pause").length, 1, "one cancel reached the debugger");
    assert.ok(!(await runLog.forRun(runId)).some((e) => e.reason === "person"), "the person's Stop wrote its own end over the turn's");
});

// --- concurrent rounds: today's order (tests only, before the change) ---

test("a round whose first exec outruns its lease: the second call starts only once the first has detached, while the exec still runs (flips under concurrent rounds)", T, async () => {
    // docs/spec/ASYNC_CALLS.md, "Concurrent rounds", "Today": a call that can detach holds the round for its lease. The loop
    // is the real one, its runTool the real lease around an exec the test never settles until the end.
    const { runAgentLoop } = await import("../src/agent/agent-loop.ts");
    const { runId, tabId } = fresh();
    const stamps = {};
    let exec;
    const turns = [{ content: "", tool_calls: [{ id: "c1", name: "exec", arguments: { n: 1 } }, { id: "c2", name: "safe", arguments: { n: 2 } }] }, { content: "done", tool_calls: [] }];
    let i = 0;
    const msgs = [];
    const deps = {
        callModel: async () => turns[i++],
        runTool: async (name, args) => {
            stamps[`start:${args.n}`] = Date.now();
            if (name !== "exec") return { result: "ran:safe" };
            const r = await leaseExec({ runId, tabId, how: "cdp", canDebug: true, expectMs: 80, run: () => new Promise((res) => { exec = res; }), late: (x) => ({ status: "done", text: x.result, result: null }) });
            stamps.detached = Date.now();
            return { result: r.detached ? r.detached.text : r.result };
        },
        approve: async () => true, autoApprove: () => null,
        buildMessages: (task) => [{ role: "user", content: task }],
        pushAssistant: (m, msg) => m.push({ role: "assistant", ...msg }),
        pushToolResult: (m, call, result) => { msgs.push(call.id); m.push({ role: "tool", tool_call_id: call.id, content: result }); },
        emit: () => {},
    };
    await runAgentLoop("x", { tools: [{ name: "exec" }, { name: "safe" }] }, deps);
    assert.ok(stamps.detached - stamps["start:1"] >= 70, `the first call held the round for its lease (${stamps.detached - stamps["start:1"]} ms)`);
    assert.ok(stamps["start:2"] >= stamps.detached, "the second call started only after the first had detached");
    assert.ok(turnTasksRunning(runId), "the exec was still running when the round went on: it detached, it did not end");
    assert.deepEqual(msgs, ["c1", "c2"]);
    exec({ result: "late" });
    await wait(30);
});

// --- two execs on one tab, and a thread that does not answer ---

test("an exec that detaches while an earlier one's cancel still records its names is armed, and its cancel ends it", T, async () => {
    const { runId, tabId } = fresh();
    const a = leased({ runId, tabId });
    a.ctl().atStop(() => wait(400));
    const ra = await a.p;
    dbg.pauseQueue = [`wml-exec-${a.ctl().tag}`];
    const first = taskAction(runId, { op: "cancel", id: ra.detached.id });
    for (let i = 0; dbg.enabled && i < 500; i++) await wait(20);
    assert.equal(dbg.enabled, false, "control: the first cancel's window is over");
    const b = leased({ runId, tabId, expectMs: 10 });
    const rb = await b.p;
    dbg.pauseQueue = [`wml-exec-${b.ctl().tag}`];
    const second = await taskAction(runId, { op: "cancel", id: rb.detached.id });
    assert.equal(await first, `task ${ra.detached.id}: ${execCancelText("terminated")}`);
    assert.equal(second, `task ${rb.detached.id}: ${execCancelText("terminated")}`);
    assert.equal(dbg.enabled, false, "and the domain is disabled again");
});

/** Answer some of the debugger's commands another way while `f` runs. */
async function answering(how, f) {
    const real = chrome.debugger.sendCommand;
    chrome.debugger.sendCommand = async (t, m, p) => how(m, p, () => real(t, m, p));
    try { return await f(); } finally { chrome.debugger.sendCommand = real; }
}

for (const [other, silent] of [[false, ["Debugger.disable"]], [true, ["Debugger.setBreakpointsActive", "Debugger.removeBreakpoint", "Debugger.disable"]]])
    test(`a busy thread that does not answer the window's clean-up holds no cancel past its bound (${other ? "another exec of the tab armed" : "the only one"})`, T, async () => {
        const f = fresh();
        const y = other ? leased(f) : null;
        if (y) await y.p;
        const x = await waiting(f);
        dbg.pauseIn = "https://page.example/app.js";
        const r = await answering((m, p, real) => { if (!silent.includes(m) || p?.active) return real(); sent.push([m, p]); return new Promise(() => {}); },
            () => Promise.race([x.cancel(), wait(X.EXEC_CANCEL_BOUND_MS + 1000).then(() => "no answer")]));
        assert.equal(r, `task ${x.id}: ${execCancelText("idle")}`);
        assert.ok(methods().includes(silent[0]), "control: the clean-up was sent");
        y?.settle({ result: "x" });
    });

/** Two detached execs of one tab, the first cancelled idle with the domain's enable unanswered: `f` gets the second's cancel and the answer. */
async function enabledAgainLate(f) {
    const at = fresh();
    const a = leased(at), b = leased(at);
    const [ra, rb] = await Promise.all([a.p, b.p]);
    let answer;
    const held = new Promise((r) => { answer = r; });
    await answering(async (m, p, real) => { if (m === "Debugger.enable") await held; return real(); }, async () => {
        assert.equal(await taskAction(at.runId, { op: "cancel", id: ra.detached.id }), `task ${ra.detached.id}: ${execCancelText("idle")}`);
        sent.length = 0;
        dbg.pauseQueue = [`wml-exec-${b.ctl().tag}`];
        await f({ cancel: () => taskAction(at.runId, { op: "cancel", id: rb.detached.id }), ended: `task ${rb.detached.id}: ${execCancelText("terminated")}`, answer });
    });
}

test("a cancel that begins while the domain is being enabled again sends its pause only once that is answered, and ends its script", T, () => enabledAgainLate(async ({ cancel, ended, answer }) => {
    const c = cancel();
    await wait(60);
    assert.ok(!methods().includes("Debugger.pause"), `sent before the enable was answered: ${methods().join(", ")}`);
    answer();
    assert.equal(await c, ended);
    const m = methods();
    assert.ok(m.indexOf("Debugger.setBreakpointsActive") < m.indexOf("Debugger.pause"), `the earlier window's last command comes first: ${m.join(", ")}`);
}));

test("an enable that is not answered holds the next cancel for its bound only, and its late answer leaves that cancel's breakpoints active", T, () => enabledAgainLate(async ({ cancel, answer }) => {
    const c = cancel();
    await wait(X.EXEC_TERMINATE_MS + 100);
    assert.ok(methods().includes("Debugger.pause"), "the cancel went on past the bound");
    const before = sent.length;
    answer();
    await wait(50);
    assert.ok(sent.slice(before).some(([m]) => m === "Debugger.enable"), "control: the enable was answered");
    assert.deepEqual(sent.slice(before).filter(([m, p]) => m === "Debugger.setBreakpointsActive" && !p.active), [], "made inactive while the cancel's window is open");
    await c;
}));

test("an arm let go of while its enable is unanswered disables the domain, except when a newer arm of the tab has it on", T, async () => {
    for (const newer of [false, true]) {
        const { tabId } = fresh();
        let answer;
        const held = new Promise((r) => { answer = r; });
        let first = true;
        await answering(async (m, p, real) => { if (m === "Debugger.enable" && first) { first = false; await held; } return real(); }, async () => {
            const a = X.armExecTask(tabId);
            await wait(20);
            assert.equal(first, false, "control: its enable is waiting");
            a.disarm();
            const b = newer ? X.armExecTask(tabId) : null;
            if (b) assert.equal(await b.armed, true, "control: the newer one is armed");
            answer();
            assert.equal(await a.armed, false);
            assert.deepEqual([methods().includes("Debugger.disable"), dbg.enabled], [!newer, newer]);
            b?.disarm();
            assert.equal(dbg.enabled, false, "the last one disables it");
        });
    }
});

test("a script that returns while its cancel waits for the enable ends that cancel, and the tab's newer exec stays armed", T, async () => {
    const at = fresh();
    const a = leased(at), b = leased(at);
    const [ra, rb] = await Promise.all([a.p, b.p]);
    let answer, first = true;
    const held = new Promise((r) => { answer = r; });
    await answering(async (m, p, real) => { if (m === "Debugger.enable" && first) { first = false; await held; } return real(); }, async () => {
        await taskAction(at.runId, { op: "cancel", id: ra.detached.id });
        assert.equal(first, false, "control: the enable waits");
        a.settle({ result: "a" });
        const c = taskAction(at.runId, { op: "cancel", id: rb.detached.id });
        await wait(20);
        b.settle({ result: "b" });
        await wait(20);
        const d = leased(at);
        const rd = await d.p;
        await wait(50);
        answer();
        assert.equal(await c, `task ${rb.detached.id}: ${execCancelText("idle")}`);
        await wait(50);
        assert.equal(dbg.enabled, true, "the newer exec's domain is still on");
        dbg.pauseQueue = [`wml-exec-${d.ctl().tag}`];
        assert.equal(await taskAction(at.runId, { op: "cancel", id: rd.detached.id }), `task ${rd.detached.id}: ${execCancelText("terminated")}`);
    });
});

test("places that arrive after the window's end make no breakpoint active while another exec of the tab is armed", T, async () => {
    const f = fresh();
    const y = leased(f);
    await y.p;
    const x = await waiting(f);
    let late;
    await answering((m, p, real) => m === "Debugger.getPossibleBreakpoints" ? new Promise((r) => { late = async () => r(await real()); }) : real(), async () => {
        await x.cancel();
        assert.ok(late, "control: the places were asked for");
        sent.length = 0;
        await late();
        await wait(50);
        assert.deepEqual(sent.filter(([m, p]) => m === "Debugger.setBreakpoint" || (m === "Debugger.setBreakpointsActive" && p.active)), []);
        assert.deepEqual([dbg.enabled, dbg.active, dbg.points.size], [true, false, 0]);
    });
    y.settle({ result: "x" });
});

test("the place a call names for its script is where the script begins in the source that is sent, in both worlds", T, async () => {
    const { runInUserScriptWorld, runInCdpWorld } = await import("../src/sw/sw-isolated-exec.ts");
    const code = "const placed = 1; return placed + 1;";
    const seen = [];
    let place, answer;
    const hooks = { tag: "place", onBody: (p) => { place = p; } };
    const note = (world, source) => { if (source.includes(code.slice(0, -1))) seen.push([world, source, place]); };
    chrome.webNavigation = { getFrame: async () => ({ documentId: "doc-7", frameId: 0 }) };
    chrome.userScripts = { configureWorld: async () => {}, execute: async ({ js }) => { note("userScripts", js[0].code); return [{ result: undefined }]; } };
    try {
        await runInUserScriptWorld(7, "doc-7", "r1", code, { reads: [] }, undefined, undefined, hooks);
        answer = await answering((m, p) => {
            if (m === "Page.getFrameTree") return { frameTree: { frame: { id: "F1" } } };
            if (m === "Page.createIsolatedWorld") return { executionContextId: 11 };
            if (m === "Runtime.evaluate") note("cdp", p.expression);
            return m === "Runtime.evaluate" ? { result: { value: { __mlWrapped: true, v: "2", logs: [] } } } : {};
        }, () => runInCdpWorld(880, "doc-7", "r1", code, { reads: [] }, undefined, undefined, hooks));
    } finally { delete chrome.userScripts; delete chrome.webNavigation; }
    assert.deepEqual([...new Set(seen.map(([w]) => w))], ["userScripts", "cdp"], `control: both worlds were sent the script (${JSON.stringify(answer)})`);
    for (const [world, source, p] of seen) {
        assert.ok(p.lineNumber > 0, "control: the wrapper's helpers stand in front of it");
        assert.match((source.split("\n")[p.lineNumber] ?? "").slice(p.columnNumber) + "\n" + source.split("\n").slice(p.lineNumber + 1).join("\n"), /^[({\s]*const placed = 1;/, world);
    }
});

test.after(() => dropAllTaskMemory());
