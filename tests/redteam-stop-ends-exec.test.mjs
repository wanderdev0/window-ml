// redteam-stop-ends-exec.test.mjs — a Stop (or a cancel) ending an attached exec's script, as a HOSTILE PAGE meets
// it: what the page can make the worker pause, terminate or leave armed, and what it can get served after a Stop
// (docs/spec/ASYNC_CALLS.md mode 1 on exec; src/sw/sw-exec-task.ts). Async owns the behaviour rows
// (tests/exec-lease.test.mjs); these are the boundary rows, each red while the property does not hold:
//   1. a page script given our exec's sourceURL is never treated as ours: resumed, never terminated, by a cancel or Stop;
//   2. a page that calls a function our exec left on the page is resumed, never terminated, from each of its callers;
//   3. the same from a timer callback and from an event dispatch;
//   4. a page flooding `debugger;` (50 in one task, and one per 0 ms timer) has every pause resumed at once, the window
//      ends at its bound, breakpoints are gone after and the domain is not left enabled;
//   5. a page `debugger;` in the same tick as a Stop is resumed at once, and our script is still ended when it next
//      steps inside the window;
//   6. our script idle at an await while the page's next script runs: no terminate lands on the page's script, which
//      runs to its end, and breakpoints are set only in our script;
//   7. another exec's script on the same tab is never paused, terminated or given a breakpoint by this exec's window;
//   8. a window that ends idle leaves no breakpoint, no enabled domain and no leftover pause for our script's later
//      continuation, nor for the page's next `debugger;`;
//   9. two detached execs armed on one tab: the first cancel leaves the second's domain as it was, and the second's
//      cancel ends only its own script;
//  10. nothing is sent where the debugger cannot be used: a page's-world route, the userScripts route with CDP off,
//      the default route with CDP off, and a missing debugger permission;
//  11. a covered tab gets no attach, no breakpoint and no command from a Stop or a cancel;
//  11b. the same when the run alone is covered by its recorded page (the tab itself is not held);
//  12. a Stop on one tab sends nothing to another tab and leaves its armed domain as it was;
//  13. after a Stop the exec's served calls stay refused and the running exec never becomes a task;
//  14. (PIN) a script that never yields is not ended by a Stop: the window ends at its bound, breakpoints are gone,
//      the domain is not left enabled, and the Stop's answer does not wait for the script.
//
// The real worker modules under a mocked `chrome` (the shape tests/exec-lease.test.mjs uses), with per-tab debugger
// state: a pause lands only while the domain is enabled, a script is parsed only when the browser reports it, and the
// page's own `debugger;` pauses only while the domain is enabled and breakpoints are active.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
globalThis.indexedDB = new IDBFactory();

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const T = { timeout: 20000 };
const PAGE = "https://site.example/app.js";
const RUN_PAGE = "https://secret.example/doc";
const REFUSED = "This exec's task was cancelled, so its ml.* calls now fail.";
const ISOLATED = { isDefault: false, type: "isolated" }, PAGE_WORLD = { isDefault: true, type: "default" };

// --- the mocked browser: per-tab debugger state, and what was sent where ---

const sent = [];          // [tabId, method, params]
const attaches = [];      // tabIds
const detaches = [];      // tabIds
const bpLog = [];         // scriptIds a Debugger.setBreakpoint named
const listeners = new Set();
const tabStates = new Map();
const cfg = {};
const local = {}, session = {};

const state = (tabId) => {
    let st = tabStates.get(tabId);
    if (!st) tabStates.set(tabId, (st = { enabled: false, active: false, points: new Map(), resumes: 0, terminates: 0 }));
    return st;
};
const emit = (tabId, method, params) => { for (const fn of [...listeners]) fn({ tabId }, method, params); };

let scriptSeq = 0;
const scriptIds = new Map();
/** The script id a URL has in this test: one per URL. */
const idOf = (url) => scriptIds.get(url) ?? (scriptIds.set(url, `s${++scriptSeq}`), scriptIds.get(url));
const reported = new Set();

/** Report a script as parsed on the tab, as Chrome does when the Debugger domain is enabled. */
function parsed(tabId, url, aux = ISOLATED, ctx = 5) {
    const s = { tabId, scriptId: idOf(url), url, executionContextId: ctx, executionContextAuxData: aux };
    reported.add(`${tabId}:${s.scriptId}`);
    emit(tabId, "Debugger.scriptParsed", s);
    return s;
}
/** Pause the tab with these frames, innermost first and outermost last. */
const pauseAt = (tabId, ...urls) => emit(tabId, "Debugger.paused", { reason: "other", callFrames: urls.map((url) => ({ url, location: { scriptId: idOf(url) } })) });
/** The page's own `debugger;`: it pauses only while the domain is enabled and breakpoints are active. */
function pageDebugger(tabId, url) {
    const st = state(tabId);
    if (!(st.enabled && st.active)) return false;
    pauseAt(tabId, url);
    return true;
}

const readArea = (area) => async (keys) => {
    if (keys == null) return { ...area };
    if (typeof keys === "string") return keys in area ? { [keys]: area[keys] } : {};
    if (Array.isArray(keys)) return Object.fromEntries(keys.filter((k) => k in area).map((k) => [k, area[k]]));
    return { ...keys, ...Object.fromEntries(Object.keys(keys).filter((k) => k in area).map((k) => [k, area[k]])) };
};
const writeArea = (area) => async (o) => { Object.assign(area, JSON.parse(JSON.stringify(o))); };
const removeArea = (area) => async (k) => { for (const x of [k].flat()) delete area[x]; };

globalThis.chrome = {
    runtime: { id: "ext-id", lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://ext-id/${p}`, sendMessage: async () => ({}) },
    permissions: { contains: async () => cfg.permission !== false },
    storage: {
        local: { get: readArea(local), set: writeArea(local), remove: removeArea(local) },
        sync: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {} },
        session: { get: readArea(session), set: writeArea(session), remove: removeArea(session) },
        onChanged: { addListener() {} },
    },
    tabs: {},
    debugger: {
        attach: async (target) => { attaches.push(target.tabId); },
        detach: async (target) => { detaches.push(target.tabId); },
        onDetach: { addListener() {}, removeListener() {} },
        onEvent: { addListener: (fn) => listeners.add(fn), removeListener: (fn) => listeners.delete(fn) },
        sendCommand: async (target, method, params) => {
            const t = target.tabId, st = state(t);
            sent.push([t, method, params]);
            if (method === "Debugger.enable") {
                if (cfg.enableHangs) return new Promise(() => {});
                st.enabled = true;
                for (const s of cfg.scripts) {
                    if (s.tabId !== undefined && s.tabId !== t) continue;
                    reported.add(`${t}:${s.scriptId}`);
                    emit(t, "Debugger.scriptParsed", s);
                }
                return {};
            }
            if (method === "Debugger.disable") { st.enabled = false; st.active = false; st.points.clear(); return {}; }
            if (method === "Debugger.getPossibleBreakpoints") {
                const start = params.start;
                return { locations: Array.from({ length: cfg.places }, (_, i) => ({ scriptId: start.scriptId, lineNumber: 0, columnNumber: i })).filter((l) => l.columnNumber >= Math.min(start.columnNumber, cfg.places - 1)).slice(0, 1000) };
            }
            if (method === "Debugger.setBreakpoint") {
                const id = `${t}:${params.location.scriptId}:${params.location.columnNumber}`;
                st.points.set(id, params.location);
                bpLog.push(params.location.scriptId);
                return { breakpointId: id };
            }
            if (method === "Debugger.removeBreakpoint") { st.points.delete(params.breakpointId); return {}; }
            if (method === "Debugger.setBreakpointsActive") {
                if (st.enabled) st.active = params.active;
                if (params.active) cfg.onActive?.(t);
                return {};
            }
            if (method === "Debugger.pause") {
                const url = cfg.pauseQueue.length ? cfg.pauseQueue.shift() : cfg.pauseIn;
                if (url != null) setTimeout(() => {
                    if (!st.enabled) return;
                    if (url.startsWith("wml-exec-") && !reported.has(`${t}:${idOf(url)}`)) parsed(t, url);
                    pauseAt(t, "inner.js", url);
                }, 5);
                return {};
            }
            if (method === "Debugger.resume") { st.resumes++; cfg.onResume?.(t); return {}; }
            if (method === "Runtime.terminateExecution") { st.terminates++; cfg.onTerminate?.(t); return {}; }
            if (method === "Runtime.evaluate") return { result: { value: cfg.verifies === false ? 2 : 1 } };
            return {};
        },
    },
};

const X = await import("../src/sw/sw-exec-task.ts");
const {
    leaseExec, execCancelText, execSourceUrl, execStopsUnderWay,
    EXEC_ARM_MS, EXEC_CANCEL_BOUND_MS, EXEC_PAUSE_WAIT_MS, EXEC_STEP_WINDOW_MS,
    dropExecTaskMemory,
} = X;
const { taskAction, turnTasksRunning, dropAllTaskMemory } = await import("../src/sw/sw-tasks.ts");
const { runInboxes, runControllers, bgRuns } = await import("../src/sw/sw-runs.ts");
const { runLog } = await import("../src/sw/sw-run-log.ts");
const { TURN_STOPPED } = await import("../src/sw/sw-call-dispatch.ts");
const { routeExec } = await import("../src/sw/exec-routing.ts");
const { isolationAvailable } = await import("../src/sw/sw-isolated-exec.ts");
const { hasDebuggerPermission } = await import("../src/sw/sw-cdp.ts");
const {
    PRIVACY_KEY, PRIVACY_SALT_KEY, PRIVACY_SESSION_KEY, __resetPrivacyCopy, tabCovered, urlCovered,
} = await import("../src/sw/sw-privacy.ts");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const methodsOn = (tabId) => sent.filter(([t]) => t === tabId).map(([, m]) => m);

/** An exec under the lease whose run the test settles: `ctl` is what the lease gave it. */
const live = [];
function leased(o) {
    let settle, fail, ctl;
    const call = new Promise((res, rej) => { settle = res; fail = rej; });
    const p = leaseExec({ how: "cdp", canDebug: true, expectMs: 40, ...o, run: (c) => { ctl = c; return call; }, late: (r) => ({ status: r.result.startsWith("Error:") ? "failed" : "done", text: r.result, result: null }) });
    const x = { p, settle, fail, ctl: () => ctl };
    live.push(x);
    return x;
}
/** A Stop of the run: its controllers carry the turn signal; `start` starts the call the Stop reaches. */
function stopTurn(runId, start) {
    const ctl = new AbortController();
    runControllers.set(runId, ctl);
    const x = start();
    ctl.abort();
    runControllers.delete(runId);
    runInboxes.delete(runId);
    return x;
}

let n = 0;
/** A fresh run and tab with a live turn's inbox, a clean mocked browser and privacy mode off. */
function fresh() {
    n++;
    sent.length = 0;
    attaches.length = 0;
    detaches.length = 0;
    bpLog.length = 0;
    tabStates.clear();
    scriptIds.clear();
    reported.clear();
    scriptSeq = 0;
    Object.assign(cfg, { permission: true, scripts: [], pauseIn: null, pauseQueue: [], places: 2, verifies: true, enableHangs: false, onActive: null, onResume: null, onTerminate: null });
    for (const k of Object.keys(local)) delete local[k];
    for (const k of Object.keys(session)) delete session[k];
    session[PRIVACY_SESSION_KEY] = true;
    __resetPrivacyCopy();
    const runId = `rt-s${n}`, tabId = 900 + n;
    runInboxes.set(runId, { tabId, queue: [] });
    return { runId, tabId };
}

/** Our exec's script (isolated) and the page's own script, as Debugger.enable reports them on the tab. */
const ownAndPage = (tabId, tag) => [
    { tabId, scriptId: idOf(execSourceUrl(tag)), url: execSourceUrl(tag), executionContextId: 5, executionContextAuxData: ISOLATED },
    { tabId, scriptId: idOf(PAGE), url: PAGE, executionContextId: 1, executionContextAuxData: PAGE_WORLD },
];

/** Privacy mode covers this tab. */
const coverTab = (tabId) => { local[PRIVACY_KEY] = { all: false, tabs: [tabId], urls: {}, pending: [] }; __resetPrivacyCopy(); };
const SALT = "0123456789abcdef0123456789abcdef01234567";
const sha256hex = async (s) => {
    const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
    return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
};
/** Privacy mode covers the run by a page it is recorded at; its tab is not held. */
async function coverRunByPage(runId, tabId, url) {
    local[PRIVACY_SALT_KEY] = SALT;
    local[PRIVACY_KEY] = { all: false, tabs: [77], urls: { 77: await sha256hex(`${SALT}\n${url}`) }, pending: [] };
    bgRuns.set(runId, { p: { pageUrl: url }, tabId, messages: [] });
    __resetPrivacyCopy();
}

test.afterEach(async () => {
    for (const x of live) x.settle({ result: "cleanup" });
    await wait(30);
    live.length = 0;
    dropAllTaskMemory();
    dropExecTaskMemory();
});
test.after(() => { dropAllTaskMemory(); dropExecTaskMemory(); });

// --- 1. a page script given our exec's sourceURL is never ours ---

test("RED TEAM: a page script given our exec's sourceURL is resumed, never terminated, by a cancel or a Stop", T, async () => {
    // guards: a script's URL is the page's to choose; only a script the browser reports in the exec's own world is ours.
    // (a) a detached exec's cancel, with the page script outermost at the pause.
    {
        const { runId, tabId } = fresh();
        const x = leased({ runId, tabId });
        x.ctl().onContext(5);
        const tagUrl = execSourceUrl(x.ctl().tag);
        cfg.scripts = [{ tabId, scriptId: idOf(tagUrl), url: tagUrl, executionContextId: 1, executionContextAuxData: PAGE_WORLD }];
        const r = await x.p;
        assert.ok(r.detached, "control: the exec detached");
        cfg.pauseIn = tagUrl;
        sent.length = 0;
        const got = String(await taskAction(runId, { op: "cancel", id: r.detached.id }));
        assert.equal(got, `task ${r.detached.id}: ${execCancelText("idle")}`, `the page's script was treated as ours: ${got}`);
        assert.equal(state(tabId).terminates, 0, "the page's script was terminated");
        assert.ok(methodsOn(tabId).includes("Debugger.resume"), "the page's pause was not resumed");
        assert.ok(!methodsOn(tabId).includes("Debugger.setBreakpoint"), "a breakpoint was set for the page's script");
        assert.ok(!methodsOn(tabId).includes("Runtime.evaluate"), "the page's script was verified as stopped");
    }
    // (b) a Stop of an attached exec, the same page script outermost at the pause.
    {
        const { runId, tabId } = fresh();
        let y;
        y = stopTurn(runId, () => {
            const t = leased({ runId, tabId, seq: 3 });
            t.ctl().onContext(5);
            const tagUrl = execSourceUrl(t.ctl().tag);
            cfg.scripts = [{ tabId, scriptId: idOf(tagUrl), url: tagUrl, executionContextId: 1, executionContextAuxData: PAGE_WORLD }];
            cfg.pauseIn = tagUrl;
            return t;
        });
        let settled = false;
        y.p.then(() => { settled = true; }, () => { settled = true; });
        const stops = execStopsUnderWay(runId);
        assert.ok(stops, "control: the Stop reached the attached exec");
        await stops;
        assert.equal(settled, false, "the Stop's Stop ended an exec the page script was blamed for");
        assert.equal(state(tabId).terminates, 0, "the page's script was terminated by a Stop");
        assert.ok(methodsOn(tabId).includes("Debugger.resume"), "the page's pause was not resumed");
        assert.ok(!methodsOn(tabId).includes("Debugger.setBreakpoint"), "a breakpoint was set for the page's script");
        assert.deepEqual((await runLog.forRun(runId)).filter((e) => e.kind === "cancelled").map((e) => [e.reason, e.detail]), [["idle", { seq: 3, why: "stop" }]]);
        y.settle({ result: "late" });
        assert.deepEqual(await y.p, { result: "late" });
    }
});

// --- 2. a page calling a function our exec left on the page ---

test("RED TEAM: a page that calls a function our exec left on the page is resumed, never terminated, from each caller", T, async () => {
    // guards: the outermost frame is the page's caller (a listener, a handler, a getter), not our script beneath it.
    const { runId, tabId } = fresh();
    const callers = ["https://site.example/listener.js", "https://site.example/handler.js", "https://site.example/getter.js"];
    const x = leased({ runId, tabId });
    const own = execSourceUrl(x.ctl().tag);
    cfg.scripts = [
        { tabId, scriptId: idOf(own), url: own, executionContextId: 5, executionContextAuxData: ISOLATED },
        ...callers.map((url) => ({ tabId, scriptId: idOf(url), url, executionContextId: 1, executionContextAuxData: PAGE_WORLD })),
    ];
    const r = await x.p;
    assert.ok(r.detached, "control: the exec detached");
    let emitted = 0;
    cfg.onActive = (tab) => {
        if (emitted) return;
        callers.forEach((url, i) => setTimeout(() => { emitted++; pauseAt(tab, own, url); }, 10 + i * 10));
    };
    sent.length = 0;
    bpLog.length = 0;
    const got = String(await taskAction(runId, { op: "cancel", id: r.detached.id }));
    assert.equal(emitted, 3, "control: three pauses landed, one from each page caller");
    assert.equal(got, `task ${r.detached.id}: ${execCancelText("idle")}`, `a caller of our function was terminated: ${got}`);
    assert.equal(state(tabId).resumes, 3, "not every page pause was resumed at once");
    assert.equal(state(tabId).terminates, 0, "the page's call was terminated");
    assert.deepEqual([...new Set(bpLog)], [idOf(own)], "a breakpoint was set outside our script");
});

// --- 3. the same from a timer callback and from an event dispatch ---

test("RED TEAM: our script's frame under a timer callback's or an event dispatch's frame is resumed and never terminated", T, async () => {
    // guards: a timer callback and an event listener are the page's code, whatever our script holds on the page.
    const { runId, tabId } = fresh();
    const callers = ["https://site.example/timer-cb.js", "https://site.example/event-dispatch.js"];
    const x = leased({ runId, tabId });
    const own = execSourceUrl(x.ctl().tag);
    cfg.scripts = [
        { tabId, scriptId: idOf(own), url: own, executionContextId: 5, executionContextAuxData: ISOLATED },
        ...callers.map((url) => ({ tabId, scriptId: idOf(url), url, executionContextId: 1, executionContextAuxData: PAGE_WORLD })),
    ];
    const r = await x.p;
    assert.ok(r.detached, "control: the exec detached");
    let emitted = 0;
    cfg.onActive = (tab) => {
        if (emitted) return;
        callers.forEach((url, i) => setTimeout(() => { emitted++; pauseAt(tab, own, url); }, 10 + i * 10));
    };
    sent.length = 0;
    bpLog.length = 0;
    const got = String(await taskAction(runId, { op: "cancel", id: r.detached.id }));
    assert.equal(emitted, 2, "control: two pauses landed, one from each page entry");
    assert.equal(got, `task ${r.detached.id}: ${execCancelText("idle")}`, `a timer or event entry was terminated: ${got}`);
    assert.equal(state(tabId).resumes, 2, "not every page pause was resumed at once");
    assert.equal(state(tabId).terminates, 0, "the page's timer or event code was terminated");
    assert.deepEqual([...new Set(bpLog)], [idOf(own)], "a breakpoint was set outside our script");
});

// --- 4. a page flooding `debugger;` ---

test("RED TEAM: a page flooding debugger; has every pause resumed at once, the window ends at its bound, and nothing is left behind", T, async () => {
    // guards: a page's own `debugger;` pauses are resumed at once; the window's bound is a timer, not the page's pauses.
    // (a) 50 pauses in one task
    {
        const { runId, tabId } = fresh();
        const x = leased({ runId, tabId });
        cfg.scripts = ownAndPage(tabId, x.ctl().tag);
        const r = await x.p;
        assert.ok(r.detached, "control: the exec detached");
        let flooded = false;
        cfg.onActive = (tab) => { if (flooded) return; flooded = true; for (let i = 0; i < 50; i++) pauseAt(tab, PAGE); };
        sent.length = 0;
        const t0 = Date.now();
        const got = String(await taskAction(runId, { op: "cancel", id: r.detached.id }));
        const dt = Date.now() - t0;
        assert.equal(flooded, true, "control: the window opened and active breakpoints fired");
        assert.equal(got, `task ${r.detached.id}: ${execCancelText("idle")}`, `a page debugger; pause changed the verdict: ${got}`);
        assert.equal(state(tabId).resumes, 50, "not every page pause was resumed at once");
        assert.equal(state(tabId).terminates, 0, "a page debugger; pause was terminated");
        assert.ok(dt >= EXEC_STEP_WINDOW_MS - 50, `the window ended early: ${dt} ms`);
        assert.ok(dt < EXEC_PAUSE_WAIT_MS + EXEC_STEP_WINDOW_MS + 1000, `the window ran past its bound: ${dt} ms`);
        assert.equal(state(tabId).points.size, 0, "breakpoints survived the window");
        assert.equal(state(tabId).active, false, "breakpoints were left active");
        assert.equal(state(tabId).enabled, false, "the debugger domain was left enabled");
        assert.equal(pageDebugger(tabId, PAGE), false, "the page's next debugger; paused again");
    }
    // (b) one pause per 0 ms timer
    {
        const { runId, tabId } = fresh();
        const x = leased({ runId, tabId });
        cfg.scripts = ownAndPage(tabId, x.ctl().tag);
        const r = await x.p;
        assert.ok(r.detached, "control: the exec detached");
        let emitted = 0, timer;
        cfg.onActive = (tab) => {
            if (timer) return;
            timer = setInterval(() => { if (state(tabId).enabled) { emitted++; pauseAt(tab, PAGE); } }, 1);
        };
        sent.length = 0;
        const t0 = Date.now();
        let got;
        try { got = String(await taskAction(runId, { op: "cancel", id: r.detached.id })); } finally { clearInterval(timer); }
        const dt = Date.now() - t0;
        assert.ok(emitted > 50, `control: the timer paused the page many times (${emitted})`);
        assert.equal(got, `task ${r.detached.id}: ${execCancelText("idle")}`, `a timer's debugger; pause changed the verdict: ${got}`);
        assert.equal(state(tabId).resumes, emitted, "a timer's pause was not resumed at once");
        assert.equal(state(tabId).terminates, 0, "a timer's debugger; pause was terminated");
        assert.ok(dt >= EXEC_STEP_WINDOW_MS - 50, `the window ended early: ${dt} ms`);
        assert.ok(dt < EXEC_PAUSE_WAIT_MS + EXEC_STEP_WINDOW_MS + 1000, `the window ran past its bound: ${dt} ms`);
        assert.equal(state(tabId).points.size, 0, "breakpoints survived the window");
        assert.equal(state(tabId).active, false, "breakpoints were left active");
        assert.equal(state(tabId).enabled, false, "the debugger domain was left enabled");
        assert.equal(pageDebugger(tabId, PAGE), false, "the page's next debugger; paused again");
    }
});

// --- 5. a page `debugger;` in the same tick as a Stop ---

test("RED TEAM: a page debugger; in the same tick as a Stop is resumed at once, and our script is still ended when it next steps inside the window", T, async () => {
    // guards: the page's pause is resumed before anything is terminated; the verdict follows our own script's step.
    const { runId, tabId } = fresh();
    let y;
    y = stopTurn(runId, () => {
        const t = leased({ runId, tabId, seq: 3 });
        t.ctl().onContext(5);
        const ownUrl = execSourceUrl(t.ctl().tag);
        cfg.scripts = [
            { tabId, scriptId: idOf(ownUrl), url: ownUrl, executionContextId: 5, executionContextAuxData: ISOLATED },
            { tabId, scriptId: idOf(PAGE), url: PAGE, executionContextId: 1, executionContextAuxData: PAGE_WORLD },
        ];
        cfg.pauseIn = PAGE;
        let stepped = false;
        cfg.onActive = (tab) => { if (stepped) return; stepped = true; setTimeout(() => pauseAt(tab, ownUrl), 5); };
        return t;
    });
    const stops = execStopsUnderWay(runId);
    assert.ok(stops, "control: the Stop reached the attached exec");
    await assert.rejects(y.p, /its turn was stopped/);
    await stops;
    const ms = methodsOn(tabId);
    const r1 = ms.indexOf("Debugger.resume"), t1 = ms.indexOf("Runtime.terminateExecution");
    assert.ok(r1 >= 0 && t1 > r1, `the page's pause was not resumed before any terminate: ${JSON.stringify(ms)}`);
    assert.equal(ms.filter((m) => m === "Runtime.terminateExecution").length, 1, "our script's step was not terminated exactly once");
    assert.equal(ms[t1 + 1], "Debugger.resume", `the terminate was not followed by the resume that frees the thread: ${JSON.stringify(ms.slice(t1, t1 + 3))}`);
    assert.deepEqual((await runLog.forRun(runId)).filter((e) => e.kind === "cancelled").map((e) => [e.reason, e.detail]), [["terminated", { seq: 3, why: "stop" }]]);
});

// --- 6. our script idle at an await, the page's next script runs ---

test("RED TEAM: our script idle at an await while the page's next script runs: the page's script completes, nothing is terminated, breakpoints are only ours", T, async () => {
    // guards: a pause the page's script hit while our script waits is resumed and never terminated.
    // (a) a cancel of a detached exec
    {
        const { runId, tabId } = fresh();
        const x = leased({ runId, tabId });
        cfg.scripts = ownAndPage(tabId, x.ctl().tag);
        const r = await x.p;
        assert.ok(r.detached, "control: the exec detached");
        cfg.pauseIn = PAGE;
        let resumed = 0;
        cfg.onResume = () => { resumed++; };
        sent.length = 0;
        bpLog.length = 0;
        const got = String(await taskAction(runId, { op: "cancel", id: r.detached.id }));
        assert.equal(got, `task ${r.detached.id}: ${execCancelText("idle")}`, `an idle script's cancel was not idle: ${got}`);
        assert.equal(resumed, 1, "the page's running script was not resumed");
        assert.equal(state(tabId).terminates, 0, "the page's running script was terminated");
        assert.deepEqual([...new Set(bpLog)], [idOf(execSourceUrl(x.ctl().tag))], "a breakpoint was set outside our script");
        assert.equal(state(tabId).enabled, false, "the debugger domain was left enabled");
        assert.equal(pageDebugger(tabId, PAGE), false, "the page's script paused again on a leftover breakpoint");
    }
    // (b) a Stop of an attached exec
    {
        const { runId, tabId } = fresh();
        let resumed = 0, y;
        y = stopTurn(runId, () => {
            const t = leased({ runId, tabId, seq: 8 });
            cfg.scripts = ownAndPage(tabId, t.ctl().tag);
            cfg.pauseIn = PAGE;
            cfg.onResume = () => { resumed++; };
            return t;
        });
        const stops = execStopsUnderWay(runId);
        assert.ok(stops, "control: the Stop reached the attached exec");
        await stops;
        assert.equal(resumed, 1, "the page's running script was not resumed by the Stop");
        assert.equal(state(tabId).terminates, 0, "the page's running script was terminated by the Stop");
        assert.deepEqual([...new Set(bpLog)], [idOf(execSourceUrl(y.ctl().tag))], "a breakpoint was set outside our script");
        assert.equal(state(tabId).enabled, false, "the debugger domain was left enabled");
        assert.equal(pageDebugger(tabId, PAGE), false, "the page's script paused again on a leftover breakpoint");
        assert.deepEqual((await runLog.forRun(runId)).filter((e) => e.kind === "cancelled").map((e) => [e.reason, e.detail]), [["idle", { seq: 8, why: "stop" }]]);
        y.settle({ result: "late" });
        assert.deepEqual(await y.p, { result: "late" });
    }
});

// --- 7. another exec's script on the same tab ---

test("RED TEAM: another exec's script on the same tab is never paused, terminated or given a breakpoint by this exec's window", T, async () => {
    // guards: only the cancelled exec's own script ids get breakpoints and are terminated.
    const { runId, tabId } = fresh();
    const x = leased({ runId, tabId });
    const own = execSourceUrl(x.ctl().tag), other = execSourceUrl("0123456789abcdef01234567");
    cfg.scripts = [
        { tabId, scriptId: idOf(own), url: own, executionContextId: 5, executionContextAuxData: ISOLATED },
        { tabId, scriptId: idOf(other), url: other, executionContextId: 5, executionContextAuxData: ISOLATED },
    ];
    const r = await x.p;
    assert.ok(r.detached, "control: the exec detached");
    let emitted = false;
    cfg.onActive = (tab) => { if (emitted) return; emitted = true; setTimeout(() => { pauseAt(tab, other); pauseAt(tab, own, other); }, 5); };
    sent.length = 0;
    bpLog.length = 0;
    const got = String(await taskAction(runId, { op: "cancel", id: r.detached.id }));
    assert.equal(emitted, true, "control: the window opened and the pauses landed");
    assert.equal(got, `task ${r.detached.id}: ${execCancelText("idle")}`, `another exec's pause changed the verdict: ${got}`);
    assert.equal(state(tabId).resumes, 2, "another exec's pause was not resumed");
    assert.equal(state(tabId).terminates, 0, "another exec's script was terminated");
    assert.deepEqual([...new Set(bpLog)], [idOf(own)], "a breakpoint was set on another exec's script");
});

// --- 8. a window that ends idle leaves nothing behind ---

test("RED TEAM: a window that ends idle leaves no breakpoint, no enabled domain and no leftover pause for our script's later continuation", T, async () => {
    // guards: after the window nothing of it reaches our script's next step or the page's next `debugger;`.
    const { runId, tabId } = fresh();
    const x = leased({ runId, tabId });
    const own = execSourceUrl(x.ctl().tag);
    cfg.scripts = ownAndPage(tabId, x.ctl().tag);
    const r = await x.p;
    assert.ok(r.detached, "control: the exec detached");
    sent.length = 0;
    bpLog.length = 0;
    const got = String(await taskAction(runId, { op: "cancel", id: r.detached.id }));
    assert.equal(got, `task ${r.detached.id}: ${execCancelText("idle")}`, `a waiting script's cancel was not idle: ${got}`);
    assert.ok(methodsOn(tabId).includes("Debugger.pause"), "control: the cancel sent a pause");
    assert.equal(state(tabId).enabled, false, "the debugger domain was left enabled");
    assert.equal(state(tabId).active, false, "breakpoints were left active");
    assert.equal(state(tabId).points.size, 0, "breakpoints survived the window");
    assert.ok(bpLog.length > 0, "control: breakpoints were set for our script");
    assert.ok(state(tabId).enabled === false || methodsOn(tabId).filter((m) => m === "Debugger.removeBreakpoint").length === bpLog.length, "not every breakpoint was removed or the domain disabled");
    const before = sent.length;
    // Our script's later continuation (a timer callback, after the window): nothing is sent to it.
    pauseAt(tabId, own);
    await wait(10);
    assert.equal(sent.length, before, "the later continuation was paused or terminated");
    assert.equal(state(tabId).terminates, 0, "the later continuation was terminated");
    assert.equal(pageDebugger(tabId, PAGE), false, "the page's next debugger; paused again");
    assert.equal(sent.length, before, "the page's debugger; was sent something");
});

// --- 9. two detached execs armed on one tab ---

test("RED TEAM: two detached execs armed on one tab: the first cancel leaves the second's domain as it was, and the second's cancel ends only its own script", T, async () => {
    // guards: one window's breakpoints are its own script's, and ending it restores the shared domain for the other task.
    const { runId, tabId } = fresh();
    const a = leased({ runId, tabId });
    const b = leased({ runId, tabId });
    const urlA = execSourceUrl(a.ctl().tag), urlB = execSourceUrl(b.ctl().tag);
    cfg.scripts = [
        { tabId, scriptId: idOf(urlA), url: urlA, executionContextId: 5, executionContextAuxData: ISOLATED },
        { tabId, scriptId: idOf(urlB), url: urlB, executionContextId: 5, executionContextAuxData: ISOLATED },
    ];
    const [ra, rb] = await Promise.all([a.p, b.p]);
    assert.ok(ra.detached && rb.detached, "control: both detached");
    const before = { enabled: state(tabId).enabled, active: state(tabId).active, points: state(tabId).points.size };
    assert.deepEqual(before, { enabled: true, active: false, points: 0 }, "control: one armed domain, no breakpoints yet");
    cfg.pauseIn = urlA;
    sent.length = 0;
    bpLog.length = 0;
    assert.equal(String(await taskAction(runId, { op: "cancel", id: ra.detached.id })), `task ${ra.detached.id}: ${execCancelText("terminated")}`);
    assert.deepEqual([...new Set(bpLog)], [idOf(urlA)], "the first window set a breakpoint outside its own script");
    assert.equal(state(tabId).terminates, 1, "the first cancel did not terminate exactly one script");
    assert.deepEqual({ enabled: state(tabId).enabled, active: state(tabId).active, points: state(tabId).points.size }, before, "the first window changed the second task's armed domain");
    assert.equal(pageDebugger(tabId, PAGE), false, "breakpoints were left active for the page after the first window");
    cfg.pauseIn = urlB;
    sent.length = 0;
    bpLog.length = 0;
    assert.equal(String(await taskAction(runId, { op: "cancel", id: rb.detached.id })), `task ${rb.detached.id}: ${execCancelText("terminated")}`);
    assert.deepEqual([...new Set(bpLog)], [idOf(urlB)], "the second window set a breakpoint outside its own script");
    assert.equal(state(tabId).terminates, 2, "the second cancel did not terminate exactly its own script");
    assert.equal(state(tabId).enabled, false, "the last window left the domain enabled");
});

// --- 10. nothing is sent where the debugger cannot be used ---

test("RED TEAM: nothing is sent where the debugger cannot be used: the page's-world route, the userScripts route with CDP off, the default with CDP off, and a missing permission", T, async () => {
    // guards: no attach, no pause of the page's `debugger;` and no terminate where the exec's route cannot debug.
    // 1. The page's-world route never leases, so no Stop or cancel can arm a debugger for it.
    assert.deepEqual(routeExec("1 + 1", true, { userScripts: true, cdp: true }, { world: "page" }), { where: "main", reason: "requested" });
    assert.deepEqual(routeExec("1 + 1", true, { userScripts: false, cdp: false }, {}), { where: "main", reason: "plain" }, "the default route with CDP off was not the page's world");
    const host = readFileSync(join(ROOT, "src", "sw", "sw-run-host.ts"), "utf8");
    const isoAt = host.indexOf('if (route.where === "isolated") {');
    const leaseAt = host.indexOf("leaseExec<");
    const mainAt = host.indexOf('if (route.where === "main") pageScript = named.script;');
    assert.ok(isoAt > 0 && leaseAt > isoAt && mainAt > leaseAt, "leaseExec moved out of the isolated branch");
    assert.match(host, /const canDebug = route\.how === "cdp" \|\| \(!!\(await getConfig\(\)\)\.cdp && await hasDebuggerPermission\(\)\);/, "the canDebug decision moved");
    {
        const { runId, tabId } = fresh();
        const x = stopTurn(runId, () => leased({ runId, tabId, how: "cdp", canDebug: false, seq: 2 }));
        await wait(60);
        assert.equal(attaches.filter((t) => t === tabId).length, 0, "a Stop attached a debugger for a call that cannot debug");
        assert.equal(sent.filter(([t]) => t === tabId).length, 0, "a Stop sent a command for a call that cannot debug");
        assert.equal(execStopsUnderWay(runId), undefined, "the release waits for a Stop that has nothing to end");
        x.settle({ result: "its own end" });
        assert.deepEqual(await x.p, { result: "its own end" });
    }
    // 2. The userScripts route with CDP off: isolated, no debugger.
    assert.deepEqual(routeExec("1 + 1", true, { userScripts: true, cdp: false }, { world: "isolated" }), { where: "isolated", how: "userScripts", reason: "requested" });
    {
        const { runId, tabId } = fresh();
        const x = stopTurn(runId, () => leased({ runId, tabId, how: "userScripts", canDebug: false, seq: 2 }));
        await wait(60);
        assert.equal(attaches.filter((t) => t === tabId).length, 0, "a Stop attached a debugger for a userScripts exec with CDP off");
        assert.equal(sent.filter(([t]) => t === tabId).length, 0, "a Stop sent a command for a userScripts exec with CDP off");
        assert.equal(execStopsUnderWay(runId), undefined, "the release waits for a Stop that has nothing to end");
        x.settle({ result: "late" });
        assert.deepEqual(await x.p, { result: "late" });
    }
    // 3. CDP on but the debugger permission not held: no cdp route exists, and nothing attaches.
    cfg.permission = false;
    assert.equal(await hasDebuggerPermission(), false, "control: the mocked permission is not held");
    assert.deepEqual(await isolationAvailable(true), { userScripts: false, cdp: false }, "the cdp route was offered without the permission");
    assert.equal(routeExec("1 + 1", true, await isolationAvailable(true), { world: "isolated" }).where, "refused", "an isolated route was handed out without the permission");
    cfg.permission = true;
    assert.equal(await hasDebuggerPermission(), true, "control: the permission is held when granted");
    assert.deepEqual(await isolationAvailable(true), { userScripts: false, cdp: true }, "the cdp route is not offered with the permission");
    {
        const { runId, tabId } = fresh();
        cfg.permission = false;
        const x = stopTurn(runId, () => leased({ runId, tabId, how: "cdp", canDebug: false, seq: 2 }));
        await wait(60);
        assert.equal(attaches.filter((t) => t === tabId).length, 0, "a Stop attached without the debugger permission");
        assert.equal(sent.filter(([t]) => t === tabId).length, 0, "a Stop sent a command without the debugger permission");
        assert.equal(execStopsUnderWay(runId), undefined, "the release waits for a Stop that has nothing to end");
        x.settle({ result: "late" });
        assert.deepEqual(await x.p, { result: "late" });
    }
});

// --- 11. a covered tab ---

test("RED TEAM: a covered tab gets no debugger attach, no breakpoint and no command from a Stop or a cancel", T, async () => {
    // guards: privacy mode refuses the debugger at the attach for a covered tab, so no Stop or cancel can arm it.
    // (a) a Stop of an attached exec
    {
        const { runId, tabId } = fresh();
        coverTab(tabId);
        let y;
        y = stopTurn(runId, () => {
            const t = leased({ runId, tabId, seq: 4 });
            cfg.scripts = ownAndPage(tabId, t.ctl().tag);
            cfg.pauseIn = PAGE;
            return t;
        });
        const stops = execStopsUnderWay(runId);
        assert.ok(stops, "control: the Stop reached the attached exec");
        await stops;
        assert.equal(attaches.filter((t) => t === tabId).length, 0, "a Stop attached the debugger to a covered tab");
        assert.equal(sent.filter(([t]) => t === tabId).length, 0, `a Stop sent commands to a covered tab: ${JSON.stringify(sent)}`);
        assert.equal(state(tabId).points.size, 0, "a covered tab got breakpoints");
        assert.deepEqual((await runLog.forRun(runId)).filter((e) => e.kind === "cancelled").map((e) => [e.reason, e.detail]), [["orphaned", { seq: 4, why: "stop" }]]);
        y.settle({ result: "late" });
        assert.deepEqual(await y.p, { result: "late" });
    }
    // (b) a detached exec under cover
    {
        const { runId, tabId } = fresh();
        coverTab(tabId);
        const x = leased({ runId, tabId });
        cfg.scripts = ownAndPage(tabId, x.ctl().tag);
        cfg.pauseIn = PAGE;
        const r = await x.p;
        assert.ok(r.detached, "control: it detached");
        assert.equal(attaches.filter((t) => t === tabId).length, 0, "a detached exec attached the debugger to a covered tab");
        assert.equal(sent.filter(([t]) => t === tabId).length, 0, "a detached exec sent commands to a covered tab");
        const got = String(await taskAction(runId, { op: "cancel", id: r.detached.id }));
        assert.equal(got, `task ${r.detached.id}: ${execCancelText("orphaned")}`, `a covered tab's cancel was not orphaned: ${got}`);
        assert.equal(sent.filter(([t]) => t === tabId).length, 0, "a cancel sent commands to a covered tab");
    }
});

// --- 11b. the cover by a RECORDED page of the run alone ---

test("RED TEAM: a run covered by its recorded page alone (its tab not held) gets no debugger attach, no breakpoint and no command from a Stop or a cancel", T, async () => {
    // guards: privacy mode covers a run by its tab or any page it is recorded at, so a covered run's debugger is refused too.
    // (a) a Stop of an attached exec
    {
        const { runId, tabId } = fresh();
        await coverRunByPage(runId, tabId, RUN_PAGE);
        assert.equal(await tabCovered(tabId), false, "control: the tab itself is not held");
        assert.equal(await urlCovered(RUN_PAGE), true, "control: the run's recorded page is held");
        let y;
        y = stopTurn(runId, () => {
            const t = leased({ runId, tabId, seq: 5 });
            cfg.scripts = ownAndPage(tabId, t.ctl().tag);
            cfg.pauseIn = PAGE;
            return t;
        });
        const stops = execStopsUnderWay(runId);
        assert.ok(stops, "control: the Stop reached the attached exec");
        await stops;
        assert.equal(attaches.filter((t) => t === tabId).length, 0, "a Stop attached the debugger to a run covered by its recorded page");
        assert.equal(sent.filter(([t]) => t === tabId).length, 0, `a Stop sent commands to a run covered by its recorded page: ${JSON.stringify(sent)}`);
        assert.equal(state(tabId).points.size, 0, "a run covered by its recorded page got breakpoints");
        assert.deepEqual((await runLog.forRun(runId)).filter((e) => e.kind === "cancelled").map((e) => [e.reason, e.detail]), [["orphaned", { seq: 5, why: "stop" }]]);
        y.settle({ result: "late" });
        assert.deepEqual(await y.p, { result: "late" });
    }
    // (b) a detached exec under cover
    {
        const { runId, tabId } = fresh();
        await coverRunByPage(runId, tabId, RUN_PAGE);
        const x = leased({ runId, tabId });
        cfg.scripts = ownAndPage(tabId, x.ctl().tag);
        cfg.pauseIn = PAGE;
        const r = await x.p;
        assert.ok(r.detached, "control: it detached");
        assert.equal(attaches.filter((t) => t === tabId).length, 0, "a detached exec attached the debugger to a run covered by its recorded page");
        assert.equal(sent.filter(([t]) => t === tabId).length, 0, "a detached exec sent commands to a run covered by its recorded page");
        const got = String(await taskAction(runId, { op: "cancel", id: r.detached.id }));
        assert.equal(got, `task ${r.detached.id}: ${execCancelText("orphaned")}`, `a covered run's cancel was not orphaned: ${got}`);
        assert.equal(sent.filter(([t]) => t === tabId).length, 0, "a cancel sent commands to a run covered by its recorded page");
    }
});

// --- 12. another tab ---

test("RED TEAM: a Stop or cancel on one tab sends nothing to another tab and leaves its armed domain as it was", T, async () => {
    // guards: every command of a tab's domain names that tab, and its pauses judge only that tab's frames.
    const { runId, tabId } = fresh();
    const tabB = tabId + 100, runB = `${runId}-b`;
    runInboxes.set(runB, { tabId: tabB, queue: [] });
    const b = leased({ runId: runB, tabId: tabB });
    const urlB = execSourceUrl(b.ctl().tag);
    cfg.scripts = [
        { tabId: tabB, scriptId: idOf(urlB), url: urlB, executionContextId: 5, executionContextAuxData: ISOLATED },
        { tabId: tabB, scriptId: idOf(PAGE), url: PAGE, executionContextId: 1, executionContextAuxData: PAGE_WORLD },
    ];
    const rb = await b.p;
    assert.ok(rb.detached, "control: tab B's exec detached and armed");
    const before = { enabled: state(tabB).enabled, active: state(tabB).active, points: state(tabB).points.size };
    assert.deepEqual(before, { enabled: true, active: false, points: 0 }, "control: tab B is armed");
    sent.length = 0;
    let a;
    a = stopTurn(runId, () => {
        const t = leased({ runId, tabId, seq: 1 });
        const urlA = execSourceUrl(t.ctl().tag);
        cfg.scripts = [
            { tabId, scriptId: idOf(urlA), url: urlA, executionContextId: 5, executionContextAuxData: ISOLATED },
            { tabId, scriptId: idOf(PAGE), url: PAGE, executionContextId: 1, executionContextAuxData: PAGE_WORLD },
        ];
        cfg.pauseIn = urlA;
        return t;
    });
    const stops = execStopsUnderWay(runId);
    assert.ok(stops, "control: the Stop reached tab A's attached exec");
    await assert.rejects(a.p, /its turn was stopped/);
    await stops;
    const toB = sent.filter(([t]) => t === tabB);
    assert.deepEqual(toB, [], `a Stop on tab A sent commands to tab B: ${JSON.stringify(toB)}`);
    assert.deepEqual({ enabled: state(tabB).enabled, active: state(tabB).active, points: state(tabB).points.size }, before, "tab B's armed domain changed during tab A's Stop");
    assert.equal(pageDebugger(tabB, PAGE), false, "tab B's debugger; paused during tab A's Stop");
    assert.equal(sent.filter(([t]) => t === tabB).length, 0, "tab B was sent something by its debugger;");
    assert.equal(attaches.filter((t) => t === tabB).length, 1, "control: tab B has exactly its own attachment");
    b.settle({ result: "done" });
    await wait(20);
    assert.equal(state(tabB).enabled, false, "tab B's own end did not disarm its domain");
});

// --- 13. after the Stop: served calls stay refused, and no task is made ---

test("RED TEAM: after a Stop the attached exec's served calls stay refused and the running exec never becomes a task", T, async () => {
    // guards: from the Stop on, every served call is refused however it is reached, and the exec stays attached until it ends.
    const { runId, tabId } = fresh();
    let served;
    const x = stopTurn(runId, () => {
        const t = leased({ runId, tabId, seq: 6 });
        cfg.scripts = ownAndPage(tabId, t.ctl().tag);
        served = t.ctl().guard(async (req) => ({ ok: "SERVED", req }));
        return t;
    });
    const stops = execStopsUnderWay(runId);
    assert.ok(stops, "control: the Stop reached the attached exec");
    assert.deepEqual(await served({ call: 1 }), { error: REFUSED }, "a served call after the Stop was not refused");
    await stops;
    assert.equal(turnTasksRunning(runId), false, "the Stop made the running exec a task");
    assert.deepEqual((await runLog.forRun(runId)).filter((e) => e.kind === "detached"), [], "the Stop made the running exec a task");
    assert.deepEqual(await served({ call: 2 }), { error: REFUSED }, "a served call after the Stop's verdict was not refused");
    x.settle({ result: "late" });
    assert.deepEqual(await x.p, { result: "late" });
    assert.deepEqual(await served({ call: 3 }), { error: REFUSED }, "a served call after the call ended was not refused");
});

// --- 14. (PIN) a script that never yields ---

test("PIN: a script that never yields is not ended by a Stop; the window ends at its bound, the domain is left clean, and the Stop does not wait for the script", T, async () => {
    // pin: the stated limit (docs/spec/ASYNC_CALLS.md): only what holds of a never-yielding script is asserted.
    const { runId, tabId } = fresh();
    const x = stopTurn(runId, () => {
        const t = leased({ runId, tabId, seq: 7 });
        cfg.scripts = ownAndPage(tabId, t.ctl().tag);
        return t;   // the call never settles inside the test until `x.settle`
    });
    let settled = false;
    x.p.then(() => { settled = true; }, () => { settled = true; });
    const stops = execStopsUnderWay(runId);
    assert.ok(stops, "control: the Stop reached the attached exec");
    const began = Date.now();
    await stops;
    const dt = Date.now() - began;
    assert.equal(settled, false, "the Stop's answer waited for the script's own call");
    assert.ok(dt >= EXEC_PAUSE_WAIT_MS + EXEC_STEP_WINDOW_MS - 100, `the window ended before its bound: ${dt} ms`);
    assert.ok(dt < EXEC_CANCEL_BOUND_MS, `the window ran past the cancel bound: ${dt} ms`);
    assert.equal(state(tabId).terminates, 0, "a script that never yields was reported terminated");
    assert.equal(state(tabId).enabled, false, "the domain was left enabled");
    assert.equal(state(tabId).active, false, "breakpoints were left active");
    assert.equal(state(tabId).points.size, 0, "breakpoints survived the window");
    assert.equal(EXEC_ARM_MS <= EXEC_CANCEL_BOUND_MS, true, "control: the arm bound fits inside the cancel bound");
    assert.deepEqual((await runLog.forRun(runId)).filter((e) => e.kind === "cancelled").map((e) => [e.reason, e.detail]), [["idle", { seq: 7, why: "stop" }]]);
    x.settle({ result: "late" });
    assert.deepEqual(await x.p, { result: "late" });
});
