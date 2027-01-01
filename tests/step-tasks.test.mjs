// A tool step whose call left a background task: what its status dot draws, what the tip says, and the click to the
// session information dialog's Tasks tab (src/sidebar/step-tasks.ts, over the real ToolStep).
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";
import { sameNode } from "./same-node.mjs";

const require = createRequire(import.meta.url);

const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
const win = dom.window;
globalThis.window = win; globalThis.document = win.document; globalThis.Node = win.Node; globalThis.Element = win.Element; globalThis.HTMLElement = win.HTMLElement;
globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
globalThis.cancelAnimationFrame = clearTimeout;
globalThis.getComputedStyle = win.getComputedStyle.bind(win);
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.localStorage = win.localStorage;

const { h, render } = require("preact");
const { signal } = require("@preact/signals");
const services = await import("../src/sidebar/services.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");
const { ToolStep } = await import("../src/sidebar/transcript/agent-detail.tsx");
const { StepStreak } = await import("../src/sidebar/transcript/step-streak.tsx");
const { rowsOfStep, stepTaskDot, taskHost } = await import("../src/sidebar/step-tasks.ts");
const { hostServices } = await import("../src/chat/host-services.ts");
const { webPlatform } = await import("../src/chat/platform.ts");
const { summaryFor, summaryTab } = await import("../src/chat/session-summary.tsx");
const { fixtureTaskService } = await import("../src/chat/task-fixture.ts");

const settle = (ms = 10) => new Promise((r) => setTimeout(r, ms));
async function waitFor(done, cap = 4000) { const end = Date.now() + cap; for (;;) { if (done()) return true; if (Date.now() >= end) return false; await settle(); } }

const NOW = 1_795_100_000_000;
const row = (over = {}) => ({
    id: "t1", kind: "python", lifetime: "overran", summary: "train()", status: "running", startedMs: NOW,
    owner: { session: "laptop:aaaa0001", run: "aaaa0001", step: 2, gone: false, title: null }, waiting: false, stopCost: "may-reset-python", ...over,
});
const ended = (status, over = {}) => row({ status, end: { ms: NOW + 90_000, code: null }, ...over });

// --- which rows are a step's ---------------------------------------------------------------------------------------

test("a row is a step's by session, run and the step's seq, never by the step number", () => {
    const rows = [row(), row({ id: "t2", owner: { ...row().owner, step: 3 } }), row({ id: "t3", owner: { ...row().owner, step: null } }),
        row({ id: "t4", owner: { ...row().owner, run: "bbbb0002", session: "laptop:bbbb0002" } }), row({ id: "t5", owner: { ...row().owner, session: "lab:aaaa0001" } })];
    assert.deepEqual(rowsOfStep(rows, "laptop:aaaa0001", 2).map((r) => r.id), ["t1"]);
    assert.deepEqual(rowsOfStep(rows, "aaaa0001", 2).map((r) => r.id), ["t1", "t5"], "the sidebar's bare hash knows one runtime, whatever the feed calls it");
    assert.deepEqual(rowsOfStep(rows, "laptop:aaaa0001", 7), []);
});

// --- what the dot says -------------------------------------------------------------------------------------------

const dot = (rows, o = {}) => stepTaskDot(rows, { canOpen: true, ...o });

test("running, queued and each end", () => {
    assert.deepEqual(dot([row()]), { status: "pending", tip: "Running in the background as task t1. Click to open Tasks." });
    assert.deepEqual(dot([row({ queuedBehind: "t0" })]), { status: "pending", tip: "Waiting in the background as task t1. Click to open Tasks." });
    assert.deepEqual(dot([ended("done")]), { status: "ok", tip: "Ran in the background and finished. Click to open Tasks.", ms: 90_000 });
    assert.deepEqual(dot([ended("failed")]), { status: "err", tip: "Ran in the background and failed. Click to open Tasks.", ms: 90_000 });
    const stopped = "Ran in the background and was stopped. Click to open Tasks.";
    assert.deepEqual(dot([ended("cancelled")]), { status: "ok", warn: stopped, tip: stopped, ms: 90_000 });
    const lost = "Ran in the background; how it ended is not known, and it may still be running. Click to open Tasks.";
    assert.deepEqual(dot([ended("orphaned")]), { status: "ok", warn: lost, tip: lost, ms: 90_000 });
});

test("a finished task with a non-zero exit code is amber, never a plain green dot", () => {
    const d = dot([ended("done", { end: { ms: NOW + 1000, code: 2 } })]);
    assert.equal(d.warn, "Ran in the background and finished. It exited with code 2. Click to open Tasks.");
    assert.equal(dot([ended("done", { end: { ms: NOW + 1000, code: 0 } })]).warn, undefined);
    assert.ok(dot([ended("done"), ended("done", { id: "t2", end: { ms: NOW, code: 1 } })]).warn, "one of several");
});

test("a task that ended well does not turn a failed step green", () => {
    const d = dot([ended("done")], { stepFailed: true });
    assert.equal(d.status, "err");
    assert.equal(d.tip, "Ran in the background and finished. The step itself failed. Click to open Tasks.");
});

test("a failed step whose task was stopped is red, and says both", () => {
    assert.deepEqual(dot([ended("cancelled")], { stepFailed: true }),
        { status: "err", tip: "Ran in the background and was stopped. The step itself failed. Click to open Tasks.", ms: 90_000 });
});

test("a failed step whose task was lost is red, and says both", () => {
    assert.deepEqual(dot([ended("orphaned")], { stepFailed: true }),
        { status: "err", tip: "Ran in the background; how it ended is not known, and it may still be running. The step itself failed. Click to open Tasks.", ms: 90_000 });
});

test("a failed task on a failed step says the failure once", () => {
    assert.deepEqual(dot([ended("failed")], { stepFailed: true }),
        { status: "err", tip: "Ran in the background and failed. Click to open Tasks.", ms: 90_000 });
});

test("one call with several tasks: pulses while any has not ended, counting only those", () => {
    assert.equal(dot([row(), row({ id: "t2" })]).tip, "Running in the background as 2 tasks. Click to open Tasks.");
    const partly = dot([ended("failed", { id: "t9" }), row(), row({ id: "t2" })]);
    assert.equal(partly.status, "pending");
    assert.equal(partly.tip, "Running in the background as 2 tasks. Click to open Tasks.");
    assert.equal(dot([ended("done", { id: "t9" }), row()]).tip, "Running in the background as task t1. Click to open Tasks.");
    assert.equal(dot([ended("done", { id: "t9" }), row({ queuedBehind: "t0" })]).tip, "Waiting in the background as task t1. Click to open Tasks.");
    assert.equal(dot([ended("done", { id: "t9" }), row({ queuedBehind: "t0" }), row({ id: "t2", queuedBehind: "t1" })]).tip, "Waiting in the background as 2 tasks. Click to open Tasks.");
    assert.equal(dot([row(), row({ id: "t2", queuedBehind: "t1" })]).tip, "Running in the background as 2 tasks. Click to open Tasks.");
});

test("several tasks all ended, mixed: the worst end, counted in the order failed, lost, stopped, finished", () => {
    const d = dot([ended("done"), ended("done", { id: "t2" }), ended("failed", { id: "t3" })]);
    assert.equal(d.status, "err");
    assert.equal(d.tip, "Ran in the background as 3 tasks: 1 failed, 2 finished. Click to open Tasks.");
    assert.equal(dot([ended("done"), ended("cancelled", { id: "t2" }), ended("orphaned", { id: "t3" })]).tip, "Ran in the background as 3 tasks: 1 lost, 1 stopped, 1 finished. Click to open Tasks.");
});

test("several tasks that all ended the same way", () => {
    for (const [status, word, colour] of [["done", "finished", "ok"], ["failed", "failed", "err"], ["cancelled", "stopped", "ok"], ["orphaned", "lost", "ok"]]) {
        const d = dot([ended(status), ended(status, { id: "t2" })]);
        assert.equal(d.tip, `Ran in the background as 2 tasks: all ${word}. Click to open Tasks.`);
        assert.equal(d.status, colour);
    }
});

test("no rows, or an end this build does not know: today's dot", () => {
    assert.equal(dot([]), null);
    assert.equal(dot([ended("paused")]), null);
});

test("where nothing opens, no tip says to click", () => {
    for (const rows of [[row()], [row({ queuedBehind: "t0" })], [ended("done")], [ended("done"), ended("failed", { id: "t2" })]])
        assert.ok(!stepTaskDot(rows, { canOpen: false }).tip.includes("Click"));
});

// --- on the step -------------------------------------------------------------------------------------------------

const KEY = "laptop:aaaa0001";
const root = () => document.getElementById("root");
const step = (over = {}) => ({ step: 1, seq: 2, ts: NOW, tool: "python_exec", arguments: { code: "train()" }, result: "python_exec is task t999 now", toolMs: 15_000, ...over });

/** One session on screen, on the chat page's own services over a stub index, and a fixture task feed. */
function show({ rows = [], background, st = step(), tasks = true, session = {}, list } = {}) {
    render(null, root());
    sessionMap.clear();
    summaryFor.value = null; summaryTab.value = "summary";
    const summary = { id: { runtime: "laptop", hash: "aaaa0001" }, kind: "agent", status: st.pending ? "running" : "done", ...(background ? { background } : {}) };
    const store = { index: signal(new Map([[KEY, summary]])) };
    const feed = fixtureTaskService("laptop", rows);
    services.installServices(hostServices(store, webPlatform, tasks ? { tasks: { runtime: "laptop", list: list ?? feed.list, cancel: feed.cancel } } : {}));
    sessionMap.set(KEY, { hash: KEY, kind: "agent", status: "ok", model: "m", tag: "session", createdTs: 0, lastTs: 0, config: {}, turns: [], steps: [st], ...session });
    render(h(ToolStep, { st, hash: KEY }), root());
    const background_ = (b) => { const next = { ...summary }; if (b) next.background = b; else delete next.background; store.index.value = new Map([[KEY, next]]); };
    return { feed, background: background_ };
}
const button = () => root().querySelector(".astep > button.dot-btn");
const headDot = () => root().querySelector(".astep-head .dot");
const tipText = () => root().querySelector(".astep .dot-tip-line")?.textContent;
const opened = () => !!root().querySelector(".astep.open, .astep-body");

test("a detached step pulses, is a named button, and the click opens the Tasks tab without unfolding the step", async () => {
    show({ rows: [row()], background: { running: 1, waiting: 0 } });
    assert.ok(await waitFor(() => !!button()), root().innerHTML);
    const b = button();
    assert.equal(b.getAttribute("type"), "button");
    assert.equal(b.getAttribute("aria-label"), "Running in the background as task t1. Click to open Tasks.");
    assert.ok(b.querySelector(".dot.pending"));
    assert.equal(headDot() === null, true, "one dot, not two");
    assert.equal(tipText(), "Running in the background as task t1. Click to open Tasks.");
    b.click();
    await settle();
    assert.equal(summaryTab.value, "tasks");
    assert.equal(summaryFor.value, KEY);
    assert.equal(opened(), false);
    assert.equal(b.closest(".astep-head") === null, true, "a button may not sit inside the head's button");
});

test("the dot changes by itself when the task ends after the turn is over, from the index alone", async () => {
    const at = show({ rows: [row()], background: { running: 1, waiting: 0 } });
    assert.ok(await waitFor(() => !!root().querySelector(".dot.pending")));
    const asked = at.feed.listed;
    at.feed.rows = [ended("done", { waiting: true })];
    at.background({ running: 0, waiting: 1 });
    assert.ok(await waitFor(() => !!button()?.querySelector(".dot.ok")), root().innerHTML);
    assert.equal(tipText(), "Ran in the background and finished. Click to open Tasks.");
    assert.equal(at.feed.listed, asked + 1, "one read per change");
    // Read by the run: the counts go, and the row is still listed.
    at.background(null);
    assert.ok(await waitFor(() => at.feed.listed === asked + 2));
    assert.ok(button(), "the click stays while the task is listed");
});

test("a failed step whose task was stopped draws a red dot", async (t) => {
    t.after(() => render(null, root()));
    show({ rows: [ended("cancelled")], background: { running: 0, waiting: 1 }, st: step({ result: "Error: the script threw" }) });
    assert.ok(await waitFor(() => !!button()?.querySelector(".dot.err")), root().innerHTML);
    assert.equal(tipText(), "Ran in the background and was stopped. The step itself failed. Click to open Tasks.");
});

test("a detached cell whose unanswered call failed it draws a red dot on its closed step, and no ask line", async (t) => {
    t.after(() => render(null, root()));
    const taskAsk = { id: "a0123456789abcdef01234567", kind: "fetch", facts: { url: "https://site.example/a" }, state: "timeout", raisedAt: NOW, task: { id: "t1", step: 1, localStep: 1, seq: 2, detachedAt: NOW } };
    show({ rows: [ended("failed")], background: { running: 0, waiting: 1 }, session: { taskAsks: [taskAsk] } });
    assert.ok(await waitFor(() => !!button()?.querySelector(".dot.err")), root().innerHTML);
    assert.equal(opened(), false, "positive control: the step is closed");
    assert.equal(root().querySelectorAll(".task-ask-line, .task-ask-refused").length, 0);
});

test("a task that ends while the feed is being read is read once more, and its end is drawn", async (t) => {
    t.after(() => render(null, root()));
    const running = await fixtureTaskService("laptop", [row()]).list();
    const over = await fixtureTaskService("laptop", [ended("done")]).list();
    const answers = [];
    const at = show({ background: { running: 1, waiting: 0 }, list: () => new Promise((answer) => answers.push(answer)) });
    assert.ok(await waitFor(() => answers.length === 1));
    at.background({ running: 0, waiting: 1 });
    // Nothing outside shows that the change was heard while the read is held: give the effect time to run.
    await settle(100);
    assert.equal(answers.length, 1, "one read at a time");
    answers[0](running);
    assert.ok(await waitFor(() => answers.length === 2), "the change heard during the read is read for");
    answers[1](over);
    assert.ok(await waitFor(() => !!button()?.querySelector(".dot.ok")), root().innerHTML);
    assert.equal(tipText(), "Ran in the background and finished. Click to open Tasks.");
    await settle(50);
    assert.equal(answers.length, 2);
});

test("nothing polls: a running task is read once until something changes", async () => {
    const at = show({ rows: [row()], background: { running: 1, waiting: 0 } });
    assert.ok(await waitFor(() => !!button()));
    await settle(1200);
    assert.equal(at.feed.listed, 1);
});

test("a row that is no longer listed: today's dot, no click, nothing about Tasks", async () => {
    const at = show({ rows: [row()], background: { running: 1, waiting: 0 } });
    assert.ok(await waitFor(() => !!button()));
    at.feed.rows = [];
    at.background(null);
    assert.ok(await waitFor(() => !button()), root().innerHTML);
    assert.ok(headDot().classList.contains("ok"));
    assert.equal(tipText(), "Completed successfully.");
});

test("a session recorded before this, or with no detached call, is never asked and draws today's dot", async () => {
    const at = show({ rows: [row()] });
    await settle(100);
    assert.equal(at.feed.listed, 0);
    assert.ok(headDot().classList.contains("ok"));
    assert.equal(tipText(), "Completed successfully.");
    sameNode(button(), null);
});

test("a task whose result was read long ago is still found, by its say or by the model's own task call", async () => {
    for (const session of [{ says: [{ text: "[task t1 done]", ts: NOW, atStep: 1, task: "t1" }] }, { steps: [step(), { step: 2, seq: 3, tool: "task" }] }]) {
        const at = show({ rows: [ended("failed")], session });
        assert.ok(await waitFor(() => !!button()?.querySelector(".dot.err")), JSON.stringify(session));
        assert.equal(at.feed.listed, 1);
    }
});

test("a step still running, or whose seq no row names, keeps its own dot", async () => {
    const at = show({ rows: [row()], background: { running: 1, waiting: 0 }, st: step({ pending: true, result: undefined }) });
    assert.ok(await waitFor(() => at.feed.listed === 1));
    await settle(30);
    sameNode(button(), null);
    assert.equal(tipText(), "In flight — waiting for the model to respond.");
    const other = show({ rows: [row()], background: { running: 1, waiting: 0 }, st: step({ seq: 9 }) });
    assert.ok(await waitFor(() => other.feed.listed === 1));
    await settle(30);
    sameNode(button(), null);
});

test("a surface with no task feed (the phone) draws today's dot", async () => {
    show({ rows: [row()], background: { running: 1, waiting: 0 }, tasks: false });
    await settle(50);
    sameNode(button(), null);
    assert.ok(headDot().classList.contains("ok"));
    assert.equal(taskHost.value, null);
});

test("a surface with a feed and no information dialog (the HUD card) pulses, and offers no click", async () => {
    show({ background: { running: 1, waiting: 0 } });   // for the session and the step
    const feed = fixtureTaskService("laptop", [row()]);
    services.installServices({ ...services.services(), tasks: feed.list });
    taskHost.value = null;
    sessionMap.get(KEY).background = { running: 1, waiting: 0 };
    render(null, root());
    render(h(ToolStep, { st: step(), hash: KEY }), root());
    assert.ok(await waitFor(() => !!root().querySelector(".astep-head .dot.pending")), root().innerHTML);
    sameNode(button(), null);
    assert.equal(tipText(), "Running in the background as task t1.");
});

test("a task id is drawn as text", async () => {
    show({ rows: [row({ id: "**t1**<img src=x>" })], background: { running: 1, waiting: 0 } });
    assert.ok(await waitFor(() => !!button()));
    sameNode(root().querySelector(".astep img, .astep .dot-tip-line strong"), null);
    assert.ok(tipText().includes("**t1**<img src=x>"));
});

// --- a folded run of calls -----------------------------------------------------------------------------------------

/** A folded streak of python_exec calls at seqs 2 and 3, over the same services as {@link show}. */
function folded({ rows = [], background = { running: 1, waiting: 0 }, tasks = true } = {}) {
    render(null, root());
    sessionMap.clear();
    const summary = { id: { runtime: "laptop", hash: "aaaa0001" }, kind: "agent", status: "done", ...(background ? { background } : {}) };
    const store = { index: signal(new Map([[KEY, summary]])) };
    const feed = fixtureTaskService("laptop", rows);
    services.installServices(hostServices(store, webPlatform, tasks ? { tasks: { runtime: "laptop", list: feed.list, cancel: feed.cancel } } : {}));
    const steps = [step(), step({ step: 2, seq: 3 })];
    sessionMap.set(KEY, { hash: KEY, kind: "agent", status: "ok", model: "m", tag: "session", createdTs: 0, lastTs: 0, config: {}, turns: [], steps });
    const streak = { kind: "streak", tool: "python_exec", tools: ["python_exec"], step: 1, turns: steps.map((st) => ({ step: st.step, localStep: st.step, tools: [st] })) };
    render(h(StepStreak, { s: streak, hash: KEY, render: () => h("i", { class: "member" }) }), root());
    const background_ = (b) => store.index.value = new Map([[KEY, { ...summary, background: b }]]);
    return { feed, background: background_ };
}
const streakHead = () => root().querySelector(".astreak-head");
const streakDot = () => root().querySelector(".astreak-head .astreak-run .dot.pending");
const streakTip = () => root().querySelector(".astreak-run .dot-tip-line")?.textContent;

test("a folded run with a call still running draws the pulsing dot, its sentence in the tip and the row's name", async () => {
    folded({ rows: [row()] });
    assert.ok(await waitFor(() => !!streakDot()), root().innerHTML);
    assert.equal(streakTip(), "Running in the background as task t1.");
    assert.equal(streakHead().getAttribute("aria-label"), "2 python_exec calls. Running in the background as task t1.");
    assert.equal(streakHead().querySelectorAll("button").length, 0);
});

test("two running tasks across the run's calls are counted together", async () => {
    folded({ rows: [row(), row({ id: "t2", owner: { ...row().owner, step: 3 } })] });
    assert.ok(await waitFor(() => !!streakDot()));
    assert.equal(streakTip(), "Running in the background as 2 tasks.");
});

test("the group's dot goes by itself when the task ends, and only a failed one is counted as a failed call is", async () => {
    for (const status of ["done", "failed", "cancelled"]) {
        const at = folded({ rows: [row()] });
        assert.ok(await waitFor(() => !!streakDot()));
        at.feed.rows.splice(0, 1, ended(status));
        at.background({ running: 0, waiting: 1 });
        assert.ok(await waitFor(() => !streakDot()), status);
        assert.equal(streakHead().getAttribute("aria-label"), "2 python_exec calls", status);
        assert.equal(root().querySelector(".astreak-bad")?.textContent ?? "", status === "failed" ? "1 failed" : "", status);
    }
});

test("one failed and one stopped task in a group read as one failed call; a stopped one alone reads nothing", async () => {
    const owned = (step, status) => ({ ...ended(status), id: `t${step}`, owner: { ...row().owner, step } });
    folded({ rows: [owned(2, "failed"), owned(3, "cancelled")], background: { running: 0, waiting: 2 } });
    assert.ok(await waitFor(() => !!root().querySelector(".astreak-bad")), root().innerHTML);
    assert.equal(root().querySelector(".astreak-bad").textContent, "1 failed");
    folded({ rows: [owned(2, "cancelled")], background: { running: 0, waiting: 1 } });
    await settle(50);
    assert.ok(!root().querySelector(".astreak-bad"));
    assert.ok(!streakDot());
});

test("an open group's row draws no dot", async () => {
    folded({ rows: [row()] });
    assert.ok(await waitFor(() => !!streakDot()));
    streakHead().click();
    assert.ok(await waitFor(() => !!root().querySelector(".member")));
    assert.ok(!root().querySelector(".astreak-run"));
    assert.equal(streakHead().getAttribute("aria-label"), "2 python_exec calls");
});

test("a run with no tasks, or a surface with no task feed, draws the row as before", async () => {
    folded({ background: null });
    await settle(50);
    const plain = streakHead().outerHTML;
    assert.ok(!plain.includes("astreak-run"));
    folded({ rows: [row()], tasks: false });
    await settle(50);
    assert.equal(streakHead().outerHTML, plain);
});
