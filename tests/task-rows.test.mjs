// task-rows.test.mjs — the background-task list's rules (src/chat/task-rows.ts): the words a row draws, grouping, the
// filters, what "Stop all" stops and says, and the count beside the nav's button. docs/spec/CHAT_PAGE.md,
// "Background tasks".
"use strict";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";

const T = await import("../src/chat/task-rows.ts");
const { demoTaskRows, SUMMARY_AT_CAP } = await import("../src/chat/task-fixture.ts");

const NOW = 1_795_100_000_000;
const KEYS = { waiting: "laptop:3f9a0c21", chat: "laptop:7b21d4e8", gone: "laptop:0ddba115" };
const rows = () => demoTaskRows(NOW, KEYS);
const row = (over = {}) => ({ id: "t1", kind: "sh", lifetime: "background", summary: "x", status: "running", startedMs: NOW - 1000,
    owner: { session: KEYS.waiting, run: "r1", step: 2, gone: false, title: null }, waiting: false, stopCost: "kills-process", ...over });

/** A row's second line as one string, as the list draws its pieces. */
const words = (r, ms = 0, holder) => { const l = T.taskLine(r, ms, holder); return `${l.kind ? `${l.kind} · ` : ""}${l.lead}${l.dur ?? ""}${l.tail}`; };

// --- what a row says ---

test("task rows: each kind draws its tool's name, each status its word, and one wording for an unconfirmed stop", () => {
    assert.deepEqual(Object.values(T.TASK_TOOL), ["ml.sh", "python_exec", "exec", "fetch"]);
    assert.equal(words(row({ status: "failed", end: { ms: NOW, code: 2 } }), 61_000), "Shell · failed after 1m 1s, exit 2");
    assert.equal(words(row({ status: "failed", end: { ms: NOW, code: null } }), 61_000), "Shell · failed after 1m 1s", "no code, no exit");
    assert.equal(words(row({ status: "orphaned" }), 61_000), `Shell · ${T.NOT_CONFIRMED}`);
    assert.equal(T.stopAllReport([true, false, false]), `2 ${T.NOT_CONFIRMED}`, "the report uses the row's own words");
    assert.equal(T.stopAllReport([true, true]), "");
    for (const s of T.TASK_STATUSES) assert.ok(T.taskDot({ status: s }).status, s);
    assert.equal(T.taskDot({ status: "orphaned" }).warn !== undefined, true, "amber, with its own sentence");
});

test("task rows: a kind outside the four draws as its own text, an Object member's name included, and the filter still answers", () => {
    assert.equal(T.taskToolName("sh"), "ml.sh");
    assert.equal(T.taskToolName("wasm"), "wasm");
    assert.equal(T.taskToolName("toString"), "toString", "own keys only, never a prototype member");
    assert.equal(T.taskToolName("__proto__"), "__proto__");
    const odd = [row({ id: "a", kind: "wasm", summary: "x" }), row({ id: "b", kind: "constructor", summary: "y" })];
    assert.deepEqual(T.filterTasks(odd, { statuses: new Set(), text: "WASM" }).map((r) => r.id), ["a"]);
    assert.deepEqual(T.filterTasks(odd, { statuses: new Set(), text: "nothing" }), []);
});

test("task rows: a row with NO kind, or one that is not text, draws a fixed word, never \"undefined\", \"null\" or an object's text, and the filter still answers", () => {
    for (const kind of [undefined, null, "", "   ", 5, {}, ["sh"]]) {
        assert.equal(T.taskToolName(kind), T.TASK_TOOL_UNKNOWN, `kind ${JSON.stringify(kind) ?? "undefined"}`);
    }
    assert.equal(T.TASK_TOOL_UNKNOWN, "unknown tool");
    const odd = [row({ id: "a", kind: undefined, summary: "x" }), row({ id: "b", kind: "sh", summary: "y" })];
    assert.deepEqual(T.filterTasks(odd, { statuses: new Set(), text: "unknown" }).map((r) => r.id), ["a"]);
    assert.deepEqual(T.filterTasks(odd, { statuses: new Set(), text: "undefined" }), []);
});

test("task rows: every stop cost has words, and the Python one names what is lost", () => {
    for (const c of ["kills-process", "may-reset-python", "aborts-request", "stops-waiting"]) assert.ok(T.STOP_COST_WORDS[c], c);
    assert.match(T.STOP_COST_WORDS["may-reset-python"], /Python names are lost/);
});

test("task rows: elapsed runs to the end once ended, to now while running, moved onto this clock, never negative", () => {
    assert.equal(T.taskElapsedMs(row({ startedMs: 1000, end: { ms: 4000, code: 0 } }), NOW), 3000);
    assert.equal(T.taskElapsedMs(row({ startedMs: NOW - 5000 }), NOW), 5000);
    assert.equal(T.taskElapsedMs(row({ startedMs: NOW - 5000 }), NOW, 2000), 3000, "the runtime's clock is 2 s behind this one");
    assert.equal(T.taskElapsedMs(row({ startedMs: NOW + 9000 }), NOW), 0, "a skewed clock never draws a negative time");
});

test("task rows: the owner reads 'run r, step n', or 'run r' with no step", () => {
    assert.equal(T.taskOwnerText({ run: "r2", step: 4 }), "run r2, step 4");
    assert.equal(T.taskOwnerText({ run: "r2", step: null }), "run r2");
});

// --- grouping and the filters ---

test("task rows: grouped by session in the feed's order; a gone session carries its last known title", () => {
    const g = T.groupTasks(rows());
    assert.deepEqual(g.map((x) => x.session), [KEYS.waiting, KEYS.chat, KEYS.gone]);
    assert.deepEqual(g[0].rows.map((r) => r.id), ["t1", "t2", "t3", "t4"]);
    assert.equal(g[2].gone, true);
    assert.equal(g[2].title, "Local preview server");
    assert.equal(g[0].gone, false);
});

test("task rows: the filters narrow by status (none on means all) and by literal text over the tool and the summary", () => {
    const all = rows();
    assert.equal(T.filterTasks(all, { statuses: new Set(), text: "" }).length, all.length);
    assert.deepEqual(T.filterTasks(all, { statuses: new Set(["running"]), text: "" }).map((r) => r.id), ["t1", "t2", "t5", "t8"]);
    assert.deepEqual(T.filterTasks(all, { statuses: new Set(), text: "PYTHON_EXEC" }).map((r) => r.id), ["t2", "t7"], "the tool's name, any case");
    assert.deepEqual(T.filterTasks(all, { statuses: new Set(), text: "rsync" }).map((r) => r.id), ["t5"]);
    assert.deepEqual(T.filterTasks(all, { statuses: new Set(), text: ".*" }), [], "the text is literal, never a pattern");
});

// --- the text filter over the session's heading ---

const LIVE = { [KEYS.waiting]: { title: "Cheapest AMS fare", task: "find a fare" }, [KEYS.chat]: { title: "", task: "KV cache size" } };
const headings = (rs) => T.taskHeadings(rs, (k) => LIVE[k]);
const found = (text, statuses = []) => { const rs = rows(); return T.filterTasks(rs, { statuses: new Set(statuses), text }, headings(rs)); };

test("task headings: a listed session's title, else its task, else a fixed word; a gone one's last known title, else a fixed sentence", () => {
    const h = headings(rows());
    assert.deepEqual([KEYS.waiting, KEYS.chat, KEYS.gone].map(h), ["Cheapest AMS fare", "KV cache size", "Local preview server"]);
    assert.equal(T.taskHeadings(rows(), () => ({}))(KEYS.chat), "Session");
    assert.equal(T.taskHeadings([row()], () => undefined)(KEYS.waiting), "A session that is gone");
});

test("task filters: text in a listed session's heading shows all of that session's rows, any case, as literal text", () => {
    assert.deepEqual(found("cheapest ams").map((r) => r.id), ["t1", "t2", "t3", "t4"]);
    assert.deepEqual(found("kv CACHE").map((r) => r.owner.session).filter((k) => k !== KEYS.chat), [], "a heading drawn from the task counts too");
    assert.equal(found("kv CACHE").length, rows().filter((r) => r.owner.session === KEYS.chat).length);
    assert.deepEqual(found("cheapest.*"), []);
    assert.deepEqual(found("find a fare"), [], "a task the heading does not show is not matched");
});

test("task filters: text in a gone session's heading finds its rows", () => {
    assert.deepEqual(found("preview server").map((r) => r.id), ["t8"]);
});

test("task filters: a heading match and a status chip narrow together", () => {
    assert.deepEqual(found("cheapest", ["running"]).map((r) => r.id), ["t1", "t2"]);
    assert.deepEqual(found("cheapest", ["cancelled"]), []);
});

test("stop all: after a heading match the plan is that session's running rows only", () => {
    const p = T.stopAllPlan(found("cheapest"));
    assert.deepEqual(p.tasks.map((t) => [t.session, t.id]), [[KEYS.waiting, "t1"], [KEYS.waiting, "t2"]]);
    assert.equal(T.stopAllLabel(p.tasks.length, true), "Stop 2 shown");
});

// --- the second line: every kind and status, and the queued row's name ---

test("task line: each kind's word, and a kind outside the four as its own text", () => {
    assert.deepEqual(["sh", "python", "fetch", "exec"].map((kind) => words(row({ kind }), 180_000)),
        ["Shell · running for 3m", "Python · running for 3m", "Fetch · running for 3m", "Script · running for 3m"]);
    assert.equal(words(row({ kind: "wasm" }), 5200), "wasm · running for 5s");
    assert.equal(words(row({ kind: undefined }), 5200), "unknown tool · running for 5s");
});

test("task line: every status, with and without an end time or an exit code", () => {
    const ended = (status, code = null) => row({ status, end: { ms: NOW, code } });
    assert.equal(words(row(), 300_000), "Shell · running for 5m");
    assert.equal(words(ended("done", 0), 4200), "Shell · done in 4.2s");
    assert.equal(words(ended("failed", 2), 61_000), "Shell · failed after 1m 1s, exit 2");
    assert.equal(words(ended("failed", 0), 61_000), "Shell · failed after 1m 1s, exit 0");
    assert.equal(words(ended("failed"), 61_000), "Shell · failed after 1m 1s");
    assert.equal(words(ended("failed", "<i>2</i>"), 61_000), "Shell · failed after 1m 1s", "an exit code that is no number is not drawn");
    assert.equal(words(ended("cancelled"), 60_000), "Shell · cancelled after 1m");
    assert.equal(words(ended("orphaned"), 60_000), "Shell · not confirmed stopped", "no duration: it may still be running");
    assert.equal(words(row({ status: "done" }), 4200), "Shell · done", "no end time, no duration");
    assert.equal(words(row({ status: "cancelled" }), 4200), "Shell · cancelled");
    assert.equal(words(row({ status: "failed" }), 4200), "Shell · failed");
    assert.equal(words(T.asSeen(row(), true), 4200), "Shell · not confirmed stopped", "a stop answered unconfirmed");
    assert.equal(T.asSeen(ended("done"), true).status, "done", "an ended row stays ended");
});

test("task line: a queued row names what it waits for, and falls back to the id", () => {
    const holder = row({ id: "t2", kind: "python", summary: "train the fare model on 40k rows" });
    const queued = row({ id: "t9", kind: "python", queuedBehind: "t2" });
    assert.equal(words(queued, 9000, T.waitingFor([queued, holder], queued)), "Waiting for “train the fare model on 40k rows”");
    assert.equal(T.waitingFor([queued], queued), null);
    assert.equal(words(queued, 9000, null), "queued behind t2");
    assert.equal(T.waitingFor([queued, { ...holder, owner: { ...holder.owner, run: "r2" } }], queued), null, "the same id in another run");
    assert.equal(T.waitingFor([queued, { ...holder, owner: { ...holder.owner, session: KEYS.chat } }], queued), null, "the same id in another session");
    assert.equal(T.waitingFor([queued, { ...holder, summary: "" }], queued), null);
});

// --- the filter chips: present statuses, their counts, and a selected one that reaches zero ---

const chips = (rs, on = []) => T.taskChips(rs, new Set(on)).map((c) => `${c.label} ${c.count}${c.on ? " on" : ""}`);

test("task filters: only statuses some row is under, each counted, queued rows apart from running ones", () => {
    assert.deepEqual(chips(rows()), ["Running 4", "Done 1", "Failed 1", "Cancelled 1", "Not confirmed stopped 1"]);
    const rs = [row({ id: "t1" }), row({ id: "t2" }), row({ id: "t9", queuedBehind: "t2" })];
    assert.deepEqual(chips(rs), ["Running 2", "Waiting 1"]);
    assert.deepEqual(T.filterTasks(rs, { statuses: new Set(["waiting"]), text: "" }).map((r) => r.id), ["t9"]);
    assert.deepEqual(T.filterTasks(rs, { statuses: new Set(["running"]), text: "" }).map((r) => r.id), ["t1", "t2"]);
    assert.deepEqual(chips([T.asSeen(row(), true)]), ["Not confirmed stopped 1"], "an unconfirmed answer is counted at once");
    assert.deepEqual(chips([]), []);
});

test("task filters: a selected one that reaches zero stays, reading 0, so it can be turned off", () => {
    const done = [row({ status: "done", end: { ms: NOW, code: 0 } })];
    assert.deepEqual(chips(done, ["running"]), ["Running 0 on", "Done 1"]);
    assert.deepEqual([...T.toggleChip(new Set(["running"]), "running", done)], []);
});

test("task filters: the address's running preset covers queued rows, and draws no empty Waiting chip", () => {
    const rs = [row({ id: "t2" }), row({ id: "t9", queuedBehind: "t2" })];
    assert.deepEqual(T.filterTasks(rs, { statuses: T.presetChips("running"), text: "" }).map((r) => r.id), ["t2", "t9"]);
    assert.deepEqual(chips([row()], [...T.presetChips("running")]), ["Running 1 on"]);
    assert.deepEqual([...T.toggleChip(T.presetChips("running"), "running", [row()])], [], "turning Running off leaves no hidden filter");
    assert.deepEqual([...T.toggleChip(T.presetChips("running"), "running", rs)], ["waiting"], "a drawn Waiting chip stays on");
    assert.deepEqual([...T.presetChips("failed")], ["failed"]);
    assert.deepEqual([...T.presetChips(null)], []);
});

test("task filters: the text matches the kind's word as well as the tool's name", () => {
    assert.deepEqual(T.filterTasks(rows(), { statuses: new Set(), text: "shell" }).map((r) => r.id), ["t1", "t5", "t6", "t8"]);
});

// --- Stop all ---

test("stop all: the plan is the running rows shown, with how many may reset Python, and its confirm says both", () => {
    const p = T.stopAllPlan(rows());
    assert.deepEqual(p.tasks.map((t) => t.id), ["t1", "t2", "t5", "t8"]);
    assert.equal(p.pythonResets, 1);
    assert.deepEqual(T.stopAllWords(p), { title: "Stop 4 running tasks?", cost: "1 of them may reset Python: its run's Python names are lost." });
    assert.equal(T.stopAllWords(T.stopAllPlan(rows().filter((r) => r.id === "t1"))).cost, null, "no Python line when none");
    assert.equal(T.stopAllWords(T.stopAllPlan(rows().filter((r) => r.id === "t1"))).title, "Stop 1 running task?");
});

test("stop all words: none queued or some, one Python reset or two, one task or several", () => {
    const py = (id, over) => row({ id, kind: "python", stopCost: "may-reset-python", ...over });
    const words = (...rs) => T.stopAllWords(T.stopAllPlan(rs));
    const one = "1 of them may reset Python: its run's Python names are lost.";
    const two = "2 of them may reset Python: their runs' Python names are lost.";
    const waiting = { queuedBehind: "t2" };
    assert.deepEqual(words(py("t2"), row({ id: "t1" })), { title: "Stop 2 running tasks?", cost: one });
    assert.deepEqual(words(py("t2"), py("t3")), { title: "Stop 2 running tasks?", cost: two });
    assert.deepEqual(words(py("t2"), py("t4", waiting)), { title: "Stop 2 tasks?", cost: one });
    assert.deepEqual(words(py("t2"), py("t3"), row({ id: "t4", ...waiting })), { title: "Stop 3 tasks?", cost: two });
    assert.deepEqual(words(py("t4", waiting)), { title: "Stop 1 task?", cost: null });
    assert.deepEqual(words(row(waiting)), { title: "Stop 1 task?", cost: null });
    assert.deepEqual(words(py("t2")), { title: "Stop 1 running task?", cost: "It may reset Python: its run's Python names are lost." });
});

test("stop all: a row that ended between the confirm and the click is skipped; one that started after is never added", () => {
    const p = T.stopAllPlan(rows());
    const later = rows().map((r) => (r.id === "t5" ? { ...r, status: "done", end: { ms: NOW, code: 0 } } : r));
    later.push(row({ id: "t99" }));
    assert.deepEqual(T.stillRunning(p, later).map((t) => t.id), ["t1", "t2", "t8"]);
});

test("stop all label: \"Stop all\" with nothing filtered, else how many of the shown rows its plan stops", () => {
    const label = (rs, filtered) => T.stopAllLabel(T.stopAllPlan(rs).tasks.length, filtered);
    assert.equal(label(rows(), false), "Stop all");
    assert.equal(label([], false), "Stop all");
    assert.equal(label(rows(), true), "Stop 4 shown");
    assert.equal(label(T.filterTasks(rows(), { statuses: new Set(), text: "rsync" }), true), "Stop 1 shown");
    assert.equal(label(rows().filter((r) => r.status !== "running"), true), "Stop shown");
});

// --- the nav's count, and other runtimes ---

test("task count: sums background.running over the feed's runtime only; another runtime's work is said, not counted", () => {
    const idx = new Map([
        ["laptop:a", { id: { runtime: "laptop", hash: "a" }, background: { running: 2, waiting: 1 } }],
        ["laptop:b", { id: { runtime: "laptop", hash: "b" } }],
        ["lab-box:c", { id: { runtime: "lab-box", hash: "c" }, background: { running: 5, waiting: 0 } }],
    ]);
    assert.equal(T.runningTaskCount(idx, "laptop"), 2);
    assert.equal(T.anyBackground(idx, "laptop"), true);
    assert.equal(T.otherRuntimeTasks(idx, "laptop"), true);
    assert.equal(T.anyBackground(new Map([["laptop:b", idx.get("laptop:b")]]), "laptop"), false);
    assert.equal(T.anyBackground(new Map([["lab-box:c", idx.get("lab-box:c")]]), "laptop"), false, "another runtime's work draws no button");
    assert.equal(T.runtimeOfKey("a:b:c"), "a:b", "split on the LAST ':'");
});

test("task fixture: a summary at the 120-character cap ends in its ellipsis", () => {
    assert.equal(SUMMARY_AT_CAP.length, 120);
    assert.ok(SUMMARY_AT_CAP.endsWith("…"));
});

// --- the tasks pill's words, and a task's detail (docs/spec/CHAT_PAGE.md, "The tasks pill and a task's detail") ---

test("tasks pill: one task, N tasks, one result waiting, N results waiting; running beats waiting; neither draws no pill", () => {
    const w = (running, waiting) => T.tasksPillWords({ running, waiting });
    assert.deepEqual(w(1, 0), { text: "1 task", running: true });
    assert.deepEqual(w(3, 0), { text: "3 tasks", running: true });
    assert.deepEqual(w(0, 1), { text: "1 result waiting", running: false });
    assert.deepEqual(w(0, 2), { text: "2 results waiting", running: false });
    assert.deepEqual(w(2, 5), { text: "2 tasks", running: true }, "running beats waiting");
    assert.deepEqual(w(1, 5), { text: "1 task", running: true });
    assert.equal(w(0, 0), null);
    assert.equal(T.tasksPillWords(undefined), null, "a session that reports no background has no pill");
    assert.equal(T.tasksPillWords(null), null);
    assert.equal(w(-1, NaN), null, "a count that is not a positive number reads as 0");
    assert.equal(w(Infinity, 0), null, "an infinite running count reads as 0, never 'Infinity tasks'");
    assert.equal(w(0, Infinity), null, "an infinite waiting count reads as 0, never 'Infinity results waiting'");
    assert.deepEqual(w(Infinity, 2), { text: "2 results waiting", running: false }, "an infinite running count falls through to the waiting one");
    assert.deepEqual(w(NaN, 3), { text: "3 results waiting", running: false });
});

const { JSDOM } = await import("jsdom");
const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
globalThis.window = dom.window; globalThis.document = dom.window.document; globalThis.Node = dom.window.Node;
globalThis.chrome = { storage: { sync: {}, local: {}, session: {} }, runtime: { sendMessage: (_m, cb) => cb?.({ error: "no worker in this test" }) } };
// preact through require, as every hook-using test does: tsx loads src's `preact/hooks` as CommonJS, and a second copy of preact would never run its effects.
const nodeRequire = (await import("node:module")).createRequire(import.meta.url);
const { h, render } = nodeRequire("preact");
const L = await import("../src/chat/task-list.tsx");
const root = () => document.getElementById("root");
const mount = (vnode) => { render(null, root()); render(vnode, root()); return root(); };
const rowView = (rowOver, props = {}) => mount(h("ul", null, h(L.TaskRowView, { row: row(rowOver), now: NOW, onToggle() {}, open: true, ...props })));
const detail = (el) => el.querySelector(".task-detail");
const labels = (el) => [...detail(el).querySelectorAll("dt")].map((d) => d.textContent);
const outBox = (el) => detail(el).querySelector(".task-out");

test("tasks pill: draws the words and the dot while running, no dot while only waiting, nothing with neither, and a click opens", () => {
    let opened = 0;
    let el = mount(h(L.TasksPill, { running: 3, waiting: 1, onOpen: () => opened++ }));
    const b = el.querySelector("button.tasks-pill");
    assert.equal(b.querySelector(".tp-pill-text").textContent, "3 tasks");
    assert.ok(b.querySelector(".dot"), "the status dot");
    b.click();
    assert.equal(opened, 1);
    el = mount(h(L.TasksPill, { running: 0, waiting: 2, onOpen() {} }));
    assert.equal(el.querySelector(".tp-pill-text").textContent, "2 results waiting");
    sameNode(el.querySelector(".dot"), null);
    el = mount(h(L.TasksPill, { running: 0, waiting: 0, onOpen() {} }));
    sameNode(el.querySelector("button"), null);
});

test("task detail: no onToggle means no disclosure and no detail, even when open is passed", () => {
    const el = mount(h("ul", null, h(L.TaskRowView, { row: row(), now: NOW, open: true, output: { kind: "text", text: "x" } })));
    sameNode(el.querySelector(".task-disc"), null);
    sameNode(detail(el), null);
});

test("task detail: the toggle says show/hide in the tip and aria-expanded, and calls onToggle", () => {
    let n = 0;
    let el = rowView({}, { open: false, onToggle: () => n++ });
    let b = el.querySelector("button.task-disc");
    assert.equal(b.getAttribute("aria-expanded"), "false");
    assert.equal(b.getAttribute("aria-label"), "Show this task's output");
    assert.equal(b.querySelector(".tt-pop, [role=tooltip]")?.textContent ?? "Show this task's output", "Show this task's output");
    sameNode(detail(el), null, "closed: no detail");
    b.click();
    assert.equal(n, 1);
    el = rowView({});
    b = el.querySelector("button.task-disc");
    assert.equal(b.getAttribute("aria-expanded"), "true");
    assert.equal(b.getAttribute("aria-label"), "Hide this task's output");
    assert.ok(detail(el));
});

test("task detail: a running task says Elapsed and If stopped; an ended one says Ran for, with no If stopped, and never a label Stop", () => {
    let el = rowView({ status: "running" }, { output: { kind: "loading" } });
    assert.deepEqual(labels(el), ["Task", "Started", "Elapsed", "Run", "Note", "If stopped"]);
    const dd = (el, label) => { const t = [...detail(el).querySelectorAll("dt")].find((d) => d.textContent === label); return t.nextElementSibling.textContent; };
    assert.equal(dd(el, "If stopped"), T.STOP_COST_WORDS["kills-process"]);
    assert.equal(dd(el, "Note"), T.LIFETIME_WORDS.background);
    assert.equal(dd(el, "Run"), "r1, step 2");
    assert.equal(dd(el, "Task"), "t1 · ml.sh");
    assert.ok(!labels(rowView({ status: "running", lifetime: "overran" })).includes("Note"), "a task that only took long has no note");
    assert.ok(labels(rowView({ status: "running", lifetime: "survives" })).includes("Note"));
    el = rowView({ status: "done", end: { ms: NOW - 400, code: null } }, { output: { kind: "loading" } });
    assert.deepEqual(labels(el), ["Task", "Started", "Ran for", "Run", "Note"], "no exit code when the code is null");
    for (const status of ["running", "done", "failed", "cancelled", "orphaned"]) {
        assert.ok(!labels(rowView({ status, end: status === "running" ? undefined : { ms: NOW, code: 1 } })).includes("Stop"), status);
    }
});

test("task detail: Exit code only when ended with a code (0 included); Result not read yet only when waiting", () => {
    assert.deepEqual(labels(rowView({ status: "done", end: { ms: NOW, code: 0 } })), ["Task", "Started", "Ran for", "Run", "Note", "Exit code"]);
    const dd = [...detail(rowView({ status: "failed", end: { ms: NOW, code: 2 } })).querySelectorAll("dt")].find((d) => d.textContent === "Exit code");
    assert.equal(dd.nextElementSibling.textContent, "2");
    assert.ok(!labels(rowView({ status: "running" })).includes("Exit code"));
    sameNode(detail(rowView({ waiting: false })).querySelector(".task-waiting"), null);
    assert.equal(detail(rowView({ status: "done", end: { ms: NOW, code: 0 }, waiting: true })).querySelector(".task-waiting").textContent, "Result not read yet");
});

test("task detail: every output state says something, both error strings included, and no state draws an empty box", () => {
    const say = (output) => outBox(rowView({}, { output })).textContent;
    assert.equal(detail(rowView({}, { output: { kind: "loading" } })).querySelector(".task-detail-h").textContent, "Output");
    assert.equal(say({ kind: "loading" }), "Reading output…");
    assert.equal(say(undefined), "Reading output…", "no output given reads as loading");
    assert.equal(say({ kind: "error", retrying: true }), "Could not read the output; trying again.");
    assert.equal(say({ kind: "error", retrying: false }), "Could not read the output.");
    assert.equal(say({ kind: "absent", sentence: "No output yet." }), "No output yet.");
    const text = "line 1\n  indented\nline 3\n";
    const box = outBox(rowView({}, { output: { kind: "text", text } }));
    assert.equal(box.querySelector("pre").textContent, text, "drawn as typed");
});

test("task detail: output, an absent sentence and the owner's words are text nodes, never markup or a link", () => {
    // No http(s) address here: in the output one IS a link (task-output.test.mjs); markup and every other scheme never are.
    const hostile = "<b>x</b> [a](javascript:alert(1)) <img src=x onerror=alert(1)>";
    for (const output of [{ kind: "text", text: hostile }, { kind: "absent", sentence: hostile }]) {
        const el = rowView({}, { output });
        const box = outBox(el);
        assert.equal(box.textContent, hostile);
        sameNode(box.querySelector("b, a, img"), null);
        sameNode(detail(el).querySelector("b, a, img"), null);
    }
    const el = rowView({ owner: { session: KEYS.waiting, run: "<i>r</i>", step: null, gone: false, title: "<b>t</b>" } });
    sameNode(detail(el).querySelector("i, b"), null);
    assert.ok(detail(el).textContent.includes("<i>r</i>"));
});

// --- the drawn row: two lines, the tip, the buttons ---

test("task row: what it runs, then kind and state; the id, run and step are not on the row", () => {
    const el = rowView({ summary: "npm run build", waiting: true }, { open: false, onStop() {} });
    assert.equal(el.querySelector(".task-sum").textContent, "npm run build");
    assert.equal(el.querySelector(".task-words").textContent, "Shell · running for 1s · result not read yet");
    assert.ok(!el.querySelector("li").textContent.includes("run r1"));
    assert.deepEqual([...el.querySelectorAll("button")].map((b) => b.classList.contains("task-stop") ? "stop" : "disc"), ["stop", "disc"], "Stop before the chevron, for the keyboard too");
    assert.equal(el.querySelector(".task-stop").getAttribute("aria-label"), "Stop ml.sh");
    sameNode(el.querySelector("[title]"), null);
});

test("task row: the tip holds what the row leaves out, outside text as text", async () => {
    const { cursorTip } = await import("../src/sidebar/ui-kit.tsx");
    const hostile = "[a](http://e) <b>x</b>";
    const el = rowView({ summary: hostile }, { open: false });
    el.querySelector(".task-sum").dispatchEvent(new window.Event("pointermove", { bubbles: true }));
    const tip = document.createElement("div");
    render(cursorTip.value.node, tip);
    assert.equal(tip.querySelector(".task-tip-sum").textContent, hostile);
    sameNode(tip.querySelector("a, b"), null);
    assert.match(tip.textContent, /Task t1 · Shell · run r1, step 2/);
    assert.match(tip.textContent, /Started /);
    render(null, tip);
    cursorTip.value = null;
});

// --- the open detail's poll, one row open at a time, and the pill's wiring ---

const { mock } = await import("node:test");
const { act } = nodeRequire("preact/test-utils");
const SV = await import("../src/sidebar/services.ts");
const { fixtureTaskService } = await import("../src/chat/task-fixture.ts");
const SS = await import("../src/chat/session-summary.tsx");
const baseServices = SV.services();
let hiddenNow = false;
Object.defineProperty(document, "hidden", { configurable: true, get: () => hiddenNow });
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
const tick = async (ms) => { mock.timers.tick(ms); await flush(); };
const summaryOf = (key = KEYS.waiting, over = {}) => ({ id: { runtime: key.slice(0, key.lastIndexOf(":")), hash: key.slice(key.lastIndexOf(":") + 1) }, kind: "agent", status: "idle", title: "t", createdTs: 0, lastTs: 0, pendingApprovals: 0, saved: true, ...over });

/** The tasks tab over a fixture feed with tails, timers faked; `end` stops them. */
async function openTab(fixtureRows, { tail = true } = {}) {
    mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const fx = fixtureTaskService("laptop", fixtureRows, () => NOW);
    SV.installServices({ ...baseServices, tasks: fx.list, cancelTask: fx.cancel, taskTail: tail ? fx.tail : null, tasksRuntime: "laptop" });
    hiddenNow = false;
    await act(async () => { render(null, root()); render(h(L.TasksTab, { s: summaryOf() }), root()); });
    await flush();
    const end = () => { render(null, root()); mock.timers.reset(); SV.installServices(baseServices); hiddenNow = false; };
    return { fx, el: root(), end, toggles: () => [...root().querySelectorAll("button.task-disc")], click: async (b) => { await act(async () => { b.click(); }); await flush(); } };
}
const R = (id, over = {}) => row({ id, ...over });

test("task detail poll: asks at once and every second while open, visible and running; closing stops it, and a second click closes", async () => {
    const t = await openTab([R("t1")]);
    try {
        assert.equal(t.fx.tailCalls.length, 0, "nothing is asked while no detail is open");
        t.fx.outputs.t1 = { text: "line one" };
        await t.click(t.toggles()[0]);
        assert.equal(t.fx.tailCalls.length, 1, "asked now");
        assert.deepEqual(t.fx.tailCalls[0], { session: KEYS.waiting, run: "r1", id: "t1" }, "the row's own triple");
        assert.equal(outBox(t.el).textContent, "line one");
        await tick(1000); assert.equal(t.fx.tailCalls.length, 2);
        await tick(1000); assert.equal(t.fx.tailCalls.length, 3);
        await t.click(t.toggles()[0]);
        sameNode(t.el.querySelector(".task-detail"), null, "a second click closes it");
        await tick(5000); assert.equal(t.fx.tailCalls.length, 3, "closed: no more asks");
    } finally { t.end(); }
});

test("task detail poll: nothing is asked while the document is hidden, and asking resumes when it is shown", async () => {
    const t = await openTab([R("t1")]);
    try {
        t.fx.outputs.t1 = { text: "x" };
        await t.click(t.toggles()[0]);
        const n = t.fx.tailCalls.length;
        hiddenNow = true; document.dispatchEvent(new window.Event("visibilitychange")); await flush();
        await tick(5000); assert.equal(t.fx.tailCalls.length, n, "hidden: not asked");
        hiddenNow = false; document.dispatchEvent(new window.Event("visibilitychange")); await flush();
        assert.equal(t.fx.tailCalls.length, n + 1, "shown: asked at once");
        await tick(1000); assert.equal(t.fx.tailCalls.length, n + 2, "and every second again");
    } finally { t.end(); }
});

test("task detail poll: an answer that says only `same` leaves what is drawn as it is, and the next full answer replaces it", async () => {
    const t = await openTab([R("t1")]);
    try {
        t.fx.outputs.t1 = { text: "line one" };
        await t.click(t.toggles()[0]);
        const box = outBox(t.el);
        t.fx.outputs.t1 = { same: true };
        await tick(1000);
        assert.equal(t.fx.tailCalls.length, 2, "control: the second read was made");
        sameNode(outBox(t.el), box, "the same box stands");
        assert.equal(box.textContent, "line one");
        t.fx.outputs.t1 = { text: "line two" };
        await tick(1000);
        assert.equal(outBox(t.el).textContent, "line two");
    } finally { t.end(); }
});

// --- a read still in flight when a newer one has started ---

test("task detail poll: an older read answering after a newer one does not overwrite it, and schedules no read of its own", async () => {
    mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const fx = fixtureTaskService("laptop", [R("t1")], () => NOW);
    const pending = [];
    const calls = [];
    const taskTail = (session, run, id) => { calls.push(id); return new Promise((res) => pending.push(res)); };
    SV.installServices({ ...baseServices, tasks: fx.list, cancelTask: fx.cancel, taskTail, tasksRuntime: "laptop" });
    hiddenNow = false;
    try {
        await act(async () => { render(null, root()); render(h(L.TasksTab, { s: summaryOf() }), root()); });
        await flush();
        await act(async () => { root().querySelector("button.task-disc").click(); }); await flush();
        assert.equal(calls.length, 1, "read 1 is in flight");
        hiddenNow = true; document.dispatchEvent(new window.Event("visibilitychange")); await flush();
        hiddenNow = false; document.dispatchEvent(new window.Event("visibilitychange")); await flush();
        assert.equal(calls.length, 2, "showing the document started read 2 while read 1 was still unanswered");
        await act(async () => { pending[1]({ text: "NEWER" }); }); await flush();
        assert.equal(outBox(root()).textContent, "NEWER", "control: the newer read is drawn");
        await act(async () => { pending[0]({ text: "OLDER" }); }); await flush();
        assert.equal(outBox(root()).textContent, "NEWER", "the older read did not overwrite it");
        await tick(1000);
        assert.equal(calls.length, 3, "exactly one next read is scheduled, by the newer read");
    } finally { render(null, root()); mock.timers.reset(); SV.installServices(baseServices); hiddenNow = false; }
});

test("task detail poll: when the task ends one last read gives the stored result, then no more", async () => {
    const t = await openTab([R("t1")]);
    try {
        t.fx.outputs.t1 = { text: "going" };
        await t.click(t.toggles()[0]);
        t.fx.rows[0].status = "done"; t.fx.rows[0].end = { ms: NOW, code: 0 };
        t.fx.outputs.t1 = { text: "the stored result" };
        const before = t.fx.tailCalls.length;
        await tick(2000);   // the list asks again and sees it ended
        await tick(100);
        assert.equal(outBox(t.el).textContent, "the stored result");
        const after = t.fx.tailCalls.length;
        assert.ok(after > before, "a last read was made");
        await tick(10_000); assert.equal(t.fx.tailCalls.length, after, "an ended task is not asked again");
    } finally { t.end(); }
});

test("task detail poll: a failed read says so, retrying only while a next read is scheduled; absent says the executor's sentence", async () => {
    const t = await openTab([R("t1"), R("t2", { status: "done", end: { ms: NOW, code: 0 } })]);
    try {
        t.fx.failTail = true;
        await t.click(t.toggles()[0]);
        assert.equal(outBox(t.el).textContent, "Could not read the output; trying again.", "running and visible: a next read is scheduled");
        t.fx.failTail = false; t.fx.outputs.t1 = { text: null, absent: "No output yet." };
        await tick(1000);
        assert.equal(outBox(t.el).textContent, "No output yet.");
        await t.click(t.toggles()[0]);   // close it
        t.fx.failTail = true;
        await t.click(t.toggles()[1]);
        assert.equal(outBox(t.el).textContent, "Could not read the output.", "an ended task has no next read");
    } finally { t.end(); }
});

test("task detail: one row open at a time, and a surface without taskTail draws no disclosure at all", async () => {
    const t = await openTab([R("t1"), R("t2")]);
    try {
        await t.click(t.toggles()[0]);
        assert.equal(t.el.querySelectorAll(".task-detail").length, 1);
        await t.click(t.toggles()[1]);
        assert.equal(t.el.querySelectorAll(".task-detail").length, 1, "opening another closes the first");
        assert.equal(t.el.querySelector(".task-detail").closest("li").dataset.task, "t2");
    } finally { t.end(); }
    const none = await openTab([R("t1")], { tail: false });
    try { assert.equal(none.toggles().length, 0); assert.equal(none.el.querySelectorAll("li.task-row").length, 1, "control: the row is drawn"); } finally { none.end(); }
});

test("task detail: a running output box follows its newest line unless the person scrolled up", async () => {
    const t = await openTab([R("t1")]);
    try {
        t.fx.outputs.t1 = { text: "a\nb" };
        await t.click(t.toggles()[0]);
        const box = () => outBox(t.el);
        // jsdom has no layout: give the box one, as the browser would.
        let top = 0; const geo = { scrollHeight: 100, clientHeight: 40 };
        const wire = (el) => { Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => geo.scrollHeight }); Object.defineProperty(el, "clientHeight", { configurable: true, get: () => geo.clientHeight });
            Object.defineProperty(el, "scrollTop", { configurable: true, get: () => top, set: (v) => { top = v; } }); };
        wire(box());
        t.fx.outputs.t1 = { text: "a\nb\nc" }; geo.scrollHeight = 120;
        await tick(1000);
        assert.equal(top, 120, "pinned: follows the newest line");
        top = 10; box().dispatchEvent(new window.Event("scroll"));
        t.fx.outputs.t1 = { text: "a\nb\nc\nd" }; geo.scrollHeight = 140;
        await tick(1000);
        assert.equal(top, 10, "scrolled up: left where the person put it");
    } finally { t.end(); }
});

test("tasks pill (session): drawn only with background counts and only with a tasks member; a click opens this session's overlay on Tasks", async () => {
    const key = KEYS.waiting;
    const withTasks = { ...baseServices, tasks: async () => ({ rows: [], at: 0 }) };
    const draw = (s, svc) => { SV.installServices(svc); return mount(h(SS.SessionTasksPill, { s })); };
    try {
        sameNode(draw(summaryOf(key), withTasks).querySelector("button"), null, "no background: no pill");
        sameNode(draw(summaryOf(key, { background: { running: 0, waiting: 0, noTab: true } }), withTasks).querySelector("button"), null, "background with neither count: no pill");
        sameNode(draw(summaryOf(key, { background: { running: 2, waiting: 0 } }), { ...baseServices, tasks: null }).querySelector("button"), null, "no tasks member: no pill");
        assert.equal(showsPill(summaryOf(key, { background: { running: 2, waiting: 0 } }), { ...baseServices, tasks: null }), false);
        const el = draw(summaryOf(key, { background: { running: 2, waiting: 1 } }), withTasks);
        assert.equal(el.querySelector(".tp-pill-text").textContent, "2 tasks", "this session's own running count");
        SS.summaryFor.value = null; SS.summaryTab.value = "summary";
        el.querySelector("button").click();
        assert.equal(SS.summaryFor.value, key);
        assert.equal(SS.summaryTab.value, "tasks");
    } finally { SV.installServices(baseServices); SS.summaryFor.value = null; SS.summaryTab.value = "summary"; }
    function showsPill(s, svc) { SV.installServices(svc); return SS.showsTasksPill(s); }
});

// --- a host built with no readings carries no tasks member ---

test("hostServices given a store and a platform and no readings has tasks, cancelTask, taskTail and tasksRuntime null", async () => {
    const { hostServices } = await import("../src/chat/host-services.ts");
    const platform = { kind: "web", prefs: { get: () => undefined, set() {} }, openImage() {}, saveFile() {}, copyText: async () => true };
    const svc = hostServices({ index: { value: new Map() } }, platform);
    assert.equal(svc.tasks, null);
    assert.equal(svc.cancelTask, null);
    assert.equal(svc.taskTail, null);
    assert.equal(svc.tasksRuntime, null);
});

// --- a queued row: waiting behind another task, nothing of it run ---

const queued = (over = {}) => ({ id: "t4", kind: "python", queuedBehind: "t3", stopCost: "may-reset-python", ...over });

test("queued row rules: the status names the task it waits for, the dot is a still ring, and Stop loses nothing", () => {
    const r = row(queued());
    assert.equal(T.queuedBehind(r), "t3");
    assert.equal(words(r), "queued behind t3");
    assert.deepEqual(T.taskDot(r), { status: "pending", hollow: true, tip: "Queued behind t3: nothing of it has run." });
    assert.equal(T.stopWords(r), "Nothing of it has run, so nothing is lost.");
    assert.equal(T.stopAllPlan([r]).pythonResets, 0);
    assert.equal(T.stopAllPlan([r]).tasks.length, 1, "Stop all still stops it");
    // Only a running row is queued: a stray field on any other status changes nothing.
    for (const status of ["done", "failed", "cancelled", "orphaned"]) assert.equal(T.queuedBehind(row(queued({ status }))), null, status);
});

test("queued row drawn: no elapsed time and no pulsing dot, Stop offered with its own words", () => {
    let stopped = 0;
    const el = mount(h("ul", null, h(L.TaskRowView, { row: row(queued()), now: NOW, onStop: () => stopped++ })));
    assert.equal(el.querySelector(".task-status").textContent, "queued behind t3");
    sameNode(el.querySelector(".task-elapsed"), null);
    assert.equal(el.querySelector(".dot").className, "dot pending hollow");
    const b = el.querySelector("button.task-stop");
    assert.equal(b.getAttribute("aria-description"), "Nothing of it has run, so nothing is lost.");
    b.click();
    assert.equal(stopped, 1);
});

test("a row's id is drawn as text in its detail", () => {
    const el = rowView(queued({ id: "<b>t4</b>" }));
    const dt = [...detail(el).querySelectorAll("dt")].find((d) => d.textContent === "Task");
    assert.equal(dt.nextElementSibling.textContent, "<b>t4</b> · python_exec");
    sameNode(el.querySelector("b"), null);
});

test("queued row detail: says Queued and Behind, no Elapsed or Note, and no output box of a running call", () => {
    const el = rowView(queued(), { output: { kind: "text", text: "stale" } });
    assert.deepEqual(labels(el), ["Task", "Queued", "Behind", "Run", "If stopped"]);
    assert.equal(outBox(el).textContent, "Nothing of it has run yet.");
});

test("queued row in the list: its output is not asked for until it starts, and Stop asks no confirm", async () => {
    const t = await openTab([R("t4", queued())]);
    try {
        await t.click(t.toggles()[0]);
        await tick(3000);
        assert.equal(t.fx.tailCalls.length, 0);
        delete t.fx.rows[0].queuedBehind;
        await tick(L.TASK_POLL_MS);
        assert.ok(t.fx.tailCalls.length > 0, "started: its output is read");
        assert.match(t.el.querySelector(".task-status").textContent, /^running for \d+s$/);
        assert.ok(t.el.querySelector(".task-elapsed"));
    } finally { t.end(); }
    const u = await openTab([R("t4", queued())]);
    try {
        await u.click(u.el.querySelector("button.task-stop"));
        assert.equal(u.fx.calls.length, 1, "stopped at once, though a running Python task would ask first");
    } finally { u.end(); }
});

// --- a row shown queued that has started since the last poll: the runtime answers `owed`, and the list asks ---

globalThis.ShadowRoot = dom.window.ShadowRoot;   // the dialog asks which tree it was opened in
const dialog = () => document.querySelector(".chat-dialog");
const button = (within, text) => [...within.querySelectorAll("button")].find((b) => b.textContent === text);
/** The rows' cell starts in the runtime, after the list drew them queued. */
const startUnseen = (fx, ...ids) => { fx.rows = fx.rows.map((r) => (ids.includes(r.id) ? { ...r, queuedBehind: undefined } : r)); };

test("stop all plan: a Python task shown queued is marked ifQueued, and no other", () => {
    const p = T.stopAllPlan([row(queued()), row({ id: "t2", kind: "python", stopCost: "may-reset-python" }), row({ id: "t1" })]);
    assert.deepEqual(p.tasks.map((t) => [t.id, t.ifQueued]), [["t4", true], ["t2", undefined], ["t1", undefined]]);
});

test("single Stop answered owed opens the confirm, and confirming sends a plain Stop", async () => {
    const t = await openTab([R("t4", queued())]);
    try {
        startUnseen(t.fx, "t4");
        await t.click(t.el.querySelector("button.task-stop"));
        assert.deepEqual(t.fx.calls.map((c) => c.ifQueued), [true]);
        assert.equal(t.fx.rows[0].status, "running", "nothing was stopped");
        assert.equal(dialog().querySelector("h2").textContent, "Stop this Python task?");
        assert.notEqual(t.el.querySelector(".task-status").textContent, T.NOT_CONFIRMED);
        await t.click(button(dialog(), "Stop"));
        assert.equal(t.fx.calls.length, 2);
        assert.ok(!("ifQueued" in t.fx.calls[1]));
        assert.equal(t.fx.rows[0].status, "cancelled");
        sameNode(dialog(), null);
    } finally { t.end(); }
});

/** The tasks page over a fixture feed, timers faked. */
async function openPage(fixtureRows) {
    mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const fx = fixtureTaskService("laptop", fixtureRows, () => NOW);
    SV.installServices({ ...baseServices, tasks: fx.list, cancelTask: fx.cancel, tasksRuntime: "laptop" });
    hiddenNow = false;
    await act(async () => { render(null, root()); render(h(L.TasksPage, { store: { index: { value: new Map() } } }), root()); });
    await flush();
    const end = () => { render(null, root()); mock.timers.reset(); SV.installServices(baseServices); };
    return { fx, el: root(), end, click: async (b) => { await act(async () => { b.click(); }); await flush(); } };
}

test("stop all with one owed asks again about that one only, and reports it neither stopped nor unconfirmed", async () => {
    const t = await openPage([R("t4", queued()), R("t5", queued({ id: "t5" })), R("t1"), R("t9")]);
    try {
        t.fx.unconfirmed.add("t9");
        await t.click(t.el.querySelector("button.task-stop-all"));
        startUnseen(t.fx, "t4");
        await t.click(button(dialog(), "Stop"));
        assert.deepEqual(t.fx.calls.map((c) => [c.id, c.ifQueued]).sort(), [["t1", undefined], ["t4", true], ["t5", true], ["t9", undefined]]);
        const status = () => Object.fromEntries(t.fx.rows.map((r) => [r.id, r.status]));
        assert.deepEqual(status(), { t4: "running", t5: "cancelled", t1: "cancelled", t9: "orphaned" });
        const report = () => t.el.querySelector(".task-report")?.textContent;
        assert.equal(report(), `1 ${T.NOT_CONFIRMED}`);
        assert.equal(dialog().querySelector("h2").textContent, "Stop 1 running task?");
        assert.equal(dialog().querySelector("p").textContent, "It may reset Python: its run's Python names are lost.");
        await t.click(button(dialog(), "Stop"));
        assert.deepEqual(t.fx.calls.slice(4), [{ session: KEYS.waiting, run: "r1", id: "t4" }]);
        assert.equal(status().t4, "cancelled");
        assert.equal(report(), `1 ${T.NOT_CONFIRMED}`, "the first stop's unconfirmed one is still reported");
    } finally { t.end(); }
});

test("closing the follow-up leaves the started tasks running", async () => {
    const t = await openPage([R("t4", queued()), R("t5", queued({ id: "t5" }))]);
    try {
        await t.click(t.el.querySelector("button.task-stop-all"));
        startUnseen(t.fx, "t4", "t5");
        await t.click(button(dialog(), "Stop"));
        assert.equal(dialog().querySelector("h2").textContent, "Stop 2 running tasks?");
        assert.equal(dialog().querySelector("p").textContent, "2 of them may reset Python: their runs' Python names are lost.");
        await t.click(button(dialog(), "Cancel"));
        sameNode(dialog(), null);
        assert.deepEqual(t.fx.rows.map((r) => r.status), ["running", "running"]);
        assert.equal(t.fx.calls.length, 2);
        sameNode(t.el.querySelector(".task-report"), null);
    } finally { t.end(); }
});

test("the extension's client sends ifQueued only when asked, passes owed through, and reads an older worker's answer as before", async () => {
    const { cancelTask } = await import("../src/sidebar/task-feed-client.ts");
    const was = globalThis.chrome.runtime.sendMessage, seen = [];
    let data;
    globalThis.chrome.runtime.sendMessage = (m, cb) => { seen.push(m.payload); cb({ data }); };
    try {
        data = { confirmed: true };
        assert.deepEqual(await cancelTask("local:h", "h", "t1"), { confirmed: true });
        assert.deepEqual(await cancelTask("local:h", "h", "t1", { ifQueued: true }), { confirmed: true }, "no owed from an older worker");
        data = { confirmed: false, owed: "may-reset-python" };
        assert.deepEqual(await cancelTask("local:h", "h", "t1", { ifQueued: true }), data);
        assert.deepEqual(seen.map((p) => p.ifQueued), [undefined, true, true]);
        assert.ok(!("ifQueued" in seen[0]));
    } finally { globalThis.chrome.runtime.sendMessage = was; }
});

// --- the drawn list: the queued row's name, and the chips' counts as rows change ---

const chipText = (el) => [...el.querySelectorAll(".task-filter")].map((b) => `${b.textContent}${b.getAttribute("aria-pressed") === "true" ? " on" : ""}`);
const statusOf = (el, id) => el.querySelector(`[data-task="${id}"] .task-status`).textContent;

test("the page names what a queued row waits for, from the whole feed, a filtered-out holder included", async () => {
    const t = await openPage([R("t3", { kind: "python", summary: "train <b>the</b> model" }), R("t4", queued())]);
    try {
        assert.equal(statusOf(t.el, "t4"), "Waiting for “train <b>the</b> model”");
        sameNode(t.el.querySelector(".task-status b"), null);
        assert.deepEqual(chipText(t.el), ["All on", "Running 1", "Waiting 1"]);
        await t.click(button(t.el, "Waiting 1"));
        assert.equal(t.el.querySelectorAll("li.task-row").length, 1);
        assert.equal(statusOf(t.el, "t4"), "Waiting for “train <b>the</b> model”");
    } finally { t.end(); }
});

test("the page counts a stop answered unconfirmed at once, and a selected chip that reaches zero stays to be turned off", async () => {
    const t = await openPage([R("t1"), R("t2", { status: "done", end: { ms: NOW, code: 0 } })]);
    try {
        t.fx.unconfirmed.add("t1");
        t.fx.cancel = async () => ({ confirmed: false });
        SV.installServices({ ...SV.services(), cancelTask: t.fx.cancel });
        await t.click(button(t.el, "Running 1"));
        await t.click(t.el.querySelector("button.task-stop"));
        assert.equal(t.fx.rows[0].status, "running", "the feed still says running");
        assert.deepEqual(chipText(t.el), ["All", "Running 0 on", "Done 1", "Not confirmed stopped 1"]);
        assert.equal(t.el.querySelectorAll("li.task-row").length, 0);
        assert.equal(t.el.querySelector("button.task-stop-all").disabled, true);
        await t.click(button(t.el, "All"));
        assert.equal(t.el.querySelectorAll("li.task-row").length, 2);
        assert.deepEqual(chipText(t.el), ["All on", "Done 1", "Not confirmed stopped 1"]);
    } finally { t.end(); }
});

test("Stop all sends a second stop to a task whose first came back unconfirmed, and says whether that one was confirmed", async () => {
    const t = await openPage([R("t1"), R("t2", { status: "done", end: { ms: NOW, code: 0 } })]);
    try {
        let confirm = false, sent = 0;
        const real = t.fx.cancel;
        SV.installServices({ ...SV.services(), cancelTask: async (...a) => { sent++; return confirm ? real(...a) : { confirmed: false }; } });
        const all = () => t.el.querySelector("button.task-stop-all");
        const statusOf1 = () => t.el.querySelector('[data-task="t1"] .task-status').textContent;
        const report = () => t.el.querySelector(".task-report")?.textContent;
        await t.click(t.el.querySelector("button.task-stop"));
        assert.equal(sent, 1);
        assert.equal(statusOf1(), T.NOT_CONFIRMED);
        assert.deepEqual(chipText(t.el), ["All on", "Done 1", "Not confirmed stopped 1"], "it stays counted there");
        await t.click(all());
        assert.equal(dialog().querySelector("h2").textContent, "Stop 1 running task?");
        await t.click(button(dialog(), "Stop"));
        assert.equal(sent, 2, "the second stop is sent");
        assert.equal(report(), `1 ${T.NOT_CONFIRMED}`);
        assert.equal(statusOf1(), T.NOT_CONFIRMED, "not confirmed again: the row says the same");
        confirm = true;
        await t.click(all());
        await t.click(button(dialog(), "Stop"));
        assert.equal(sent, 3);
        assert.match(statusOf1(), /^cancelled/, "confirmed: the row says so");
        assert.equal(report(), undefined, "and no report is left");
        assert.equal(all().disabled, true, "nothing is left to stop");
    } finally { t.end(); }
});

// --- the filter chips' dots ---

test("filter chips: each takes the dot of the rows it counts, every filter name", () => {
    const all = ["running", "waiting", "done", "failed", "cancelled", "orphaned"];
    assert.deepEqual(all, ["running", "waiting", ...T.TASK_STATUSES.filter((s) => s !== "running")], "every filter name is enumerated");
    for (const name of all) {
        const r = name === "waiting" ? row({ queuedBehind: "t7" }) : row({ status: name });
        const mine = T.taskDot(r), chip = T.chipDot(name);
        assert.deepEqual([chip.status, !!chip.warn, !!chip.hollow], [mine.status, !!mine.warn, !!mine.hollow], name);
    }
});

// --- selecting rows ---
// docs/spec/CHAT_PAGE.md, "Selecting rows".

const NAV = await import("../src/chat/nav.tsx");
const FG = await import("../src/sidebar/transcript/file-goto.ts");
const { LONG_PRESS_MS } = await import("../src/chat/pin-reorder.ts");
const { signal } = nodeRequire("@preact/signals");
const MOD = FG.isMacPlatform() ? { metaKey: true } : { ctrlKey: true };
const running = () => [R("t1", { summary: "alpha" }), R("t2", { summary: "beta" }), R("t3", { summary: "gamma", queuedBehind: "t2" }),
    R("t4", { summary: "delta" }), R("t9", { summary: "ended", status: "done", end: { ms: NOW, code: 0 } })];

/** The tasks page over a fixture feed, timers faked; `end` puts everything back. */
async function openTasks(fixtureRows = running(), { cancel = true, again } = {}) {
    if (!again) mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const fx = again ?? fixtureTaskService("laptop", fixtureRows, () => NOW);
    SV.installServices({ ...baseServices, tasks: fx.list, cancelTask: cancel ? fx.cancel : null, taskTail: fx.tail, tasksRuntime: "laptop" });
    hiddenNow = false;
    await act(async () => { render(null, root()); render(h(L.TasksPage, { store: { index: signal(new Map()) } }), root()); });
    await flush();
    const send = async (el, e) => { await act(async () => { el.dispatchEvent(e); }); await flush(); return e; };
    const q = (s) => document.querySelector(s);
    const li = (id) => q(`.task-row[data-task="${id}"]`);
    const p = {
        fx, li, q,
        click: (el, init = {}) => send(el, new window.MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, ...init })),
        mod: (el) => p.click(el, MOD),
        key: (el, k, init = {}) => send(el, new window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init })),
        // jsdom has no `onpointerdown`, so Preact listens under the cased name; send both, only one of which is heard.
        pointer: async (el, type, init = {}) => { for (const t of [type.toLowerCase(), type]) await send(el, Object.assign(new window.Event(t, { bubbles: true, cancelable: true }), { pointerType: "touch", clientX: 0, clientY: 0, ...init })); },
        sum: (id) => li(id).querySelector(".task-sum"),
        stop: (id) => li(id).querySelector(".task-stop"),
        selected: () => [...document.querySelectorAll(".task-row.task-selected")].map((r) => r.dataset.task),
        button: () => q(".task-stop-all").textContent,
        chip: (word) => [...document.querySelectorAll(".task-filter")].find((b) => b.textContent.startsWith(word)),
        search: async (text) => { const i = q(".task-find"); i.value = text; await send(i, new window.Event("input", { bubbles: true })); },
        title: () => q("#task-all-h")?.textContent ?? null,
        confirm: () => p.click(q(".chat-dialog .btn.destructive")),
        calls: () => fx.calls.map((c) => c.id),
        end: () => { render(null, root()); mock.timers.reset(); SV.installServices(baseServices); NAV.mainView.value = null; },
    };
    return p;
}

test("selecting: a modified click selects and deselects, a plain click selects nothing, and on Stop or the arrow it presses neither", async () => {
    const p = await openTasks();
    try {
        await p.click(p.sum("t1"));
        assert.deepEqual(p.selected(), [], "a plain click");
        await p.mod(p.sum("t1"));
        assert.deepEqual(p.selected(), ["t1"]);
        await p.mod(p.sum("t1"));
        assert.deepEqual(p.selected(), [], "and takes it out again");
        const e = await p.mod(p.stop("t2"));
        assert.equal(e.defaultPrevented, true);
        assert.deepEqual([p.selected(), p.calls()], [["t2"], []], "Stop was not pressed");
        await p.mod(p.li("t1").querySelector(".task-disc"));
        assert.deepEqual(p.selected(), ["t1", "t2"]);
        sameNode(p.q(".task-detail"), null, "the arrow was not pressed");
        await p.click(p.li("t1").querySelector(".task-disc"));
        assert.ok(p.q(".task-detail"), "control: a plain click opens it");
        await p.mod(p.q(".task-detail .task-out"));
        assert.deepEqual(p.selected(), ["t1", "t2"], "inside the open detail is not a selection");
        await p.click(p.stop("t4"));
        assert.deepEqual(p.calls(), ["t4"], "a plain click on Stop keeps its meaning");
    } finally { p.end(); }
});

test("selecting: a long press selects and the click after it does nothing; a finger that moves or lifts early, a mouse and the open detail select nothing", async () => {
    const p = await openTasks();
    const hold = async (el, init) => { await p.pointer(el, "PointerDown", init); await tick(LONG_PRESS_MS); await p.pointer(el, "PointerUp", init); };
    try {
        await p.pointer(p.sum("t1"), "PointerDown");
        await p.pointer(p.sum("t1"), "PointerMove", { clientY: 30 });
        await tick(LONG_PRESS_MS);
        assert.deepEqual(p.selected(), [], "a scroll");
        await p.pointer(p.sum("t1"), "PointerDown");
        await p.pointer(p.sum("t1"), "PointerUp");
        await tick(LONG_PRESS_MS);
        assert.deepEqual(p.selected(), [], "a tap");
        await hold(p.sum("t1"), { pointerType: "mouse" });
        assert.deepEqual(p.selected(), [], "a mouse held down");
        await hold(p.stop("t2"));
        assert.deepEqual(p.selected(), ["t2"]);
        const menu = await p.key(p.sum("t2"), "Shift");
        assert.equal(menu.defaultPrevented, false);
        await hold(p.stop("t1"));
        const e = await p.click(p.stop("t1"));
        assert.equal(e.defaultPrevented, true);
        assert.deepEqual([p.selected(), p.calls()], [["t1", "t2"], []], "the click that follows presses nothing");
        await p.pointer(p.stop("t4"), "PointerDown");
        await p.pointer(p.stop("t4"), "PointerUp");
        await p.click(p.stop("t4"));
        assert.deepEqual(p.calls(), ["t4"], "the next tap is a tap");
        await p.click(p.li("t3").querySelector(".task-disc"));
        await hold(p.q(".task-detail .task-out"));
        assert.deepEqual(p.selected(), ["t1", "t2"], "a long press in the open detail");
    } finally { p.end(); }
});

test("selecting: an ended row cannot be selected in any way, and a surface that cannot stop selects nothing", async () => {
    const p = await openTasks();
    try {
        const e = await p.mod(p.sum("t9"));
        assert.equal(e.defaultPrevented, false, "a modified click does nothing special there");
        await p.pointer(p.sum("t9"), "PointerDown");
        await tick(LONG_PRESS_MS);
        const k = await p.key(p.li("t9").querySelector(".task-disc"), "Enter", MOD);
        assert.equal(k.defaultPrevented, false);
        assert.deepEqual([p.selected(), p.button()], [[], "Stop all"]);
    } finally { p.end(); }
    const none = await openTasks(running(), { cancel: false });
    try {
        await none.mod(none.sum("t1"));
        assert.deepEqual(none.selected(), []);
    } finally { none.end(); }
});

test("selecting: two of four selected are what the button and the confirm name and what is stopped; one has the singular words", async () => {
    const p = await openTasks([...running().slice(0, 3), R("t4", { kind: "python", stopCost: "may-reset-python" })]);
    try {
        await p.mod(p.sum("t2"));
        await p.mod(p.sum("t4"));
        assert.equal(p.button(), "Stop 2 selected");
        await p.click(p.q(".task-stop-all"));
        assert.equal(p.title(), "Stop 2 selected tasks?");
        assert.match(p.q("#task-all-p").textContent, /^1 of them may reset Python/, "counted over the selected rows");
        await p.confirm();
        assert.deepEqual(p.calls(), ["t2", "t4"]);
        assert.deepEqual([p.selected(), p.button()], [[], "Stop all"], "the confirmed stop clears the selection");
        await p.mod(p.sum("t1"));
        assert.equal(p.button(), "Stop 1 selected");
        await p.click(p.q(".task-stop-all"));
        assert.equal(p.title(), "Stop 1 selected task?");
        sameNode(p.q("#task-all-p"), null, "no Python line when none selected may reset it");
    } finally { p.end(); }
});

test("selecting: a selected row hidden by a filter or by the search leaves the selection for good, and is not stopped", async () => {
    const p = await openTasks();
    try {
        await p.mod(p.sum("t1"));
        await p.mod(p.sum("t3"));
        await p.click(p.chip("Waiting"));
        assert.equal(p.button(), "Stop 1 selected", "the selection wins over \"Stop 1 shown\"");
        await p.click(p.chip("All"));
        assert.deepEqual([p.selected(), p.button()], [["t3"], "Stop 1 selected"], "t1 did not come back selected");
        await p.mod(p.sum("t2"));
        await p.search("beta");
        assert.equal(p.button(), "Stop 1 selected");
        await p.search("");
        assert.deepEqual(p.selected(), ["t2"], "nor did t3");
        await p.click(p.q(".task-stop-all"));
        await p.confirm();
        assert.deepEqual(p.calls(), ["t2"]);
    } finally { p.end(); }
});

test("selecting: a selected task that ends leaves the count, and with none left the button reads \"Stop all\"", async () => {
    const p = await openTasks();
    try {
        await p.mod(p.sum("t1"));
        await p.mod(p.sum("t2"));
        p.fx.rows[0].status = "done";
        await tick(2000);
        assert.equal(p.button(), "Stop 1 selected");
        p.fx.rows[1].status = "done";
        await tick(2000);
        assert.equal(p.button(), "Stop all");
        p.fx.rows[1].status = "running";
        await tick(2000);
        assert.deepEqual(p.selected(), [], "a row that left does not come back selected");
    } finally { p.end(); }
});

test("selecting: a task that ends between the confirm and the click is skipped, and one that starts then is not stopped", async () => {
    const p = await openTasks();
    try {
        await p.mod(p.sum("t1"));
        await p.mod(p.sum("t2"));
        await p.click(p.q(".task-stop-all"));
        p.fx.rows[0].status = "done";
        p.fx.rows.push(R("t5", { summary: "new" }));
        await tick(2000);
        assert.equal(p.title(), "Stop 2 selected tasks?", "the confirm holds what was selected when it opened");
        await p.confirm();
        assert.deepEqual(p.calls(), ["t2"]);
        sameNode(p.q(".task-report"), null, "nothing is reported for the one that ended");
    } finally { p.end(); }
});

test("selecting: Escape clears the selection and leaves the page; in the confirm it closes only the confirm; the next one closes the page", async () => {
    const p = await openTasks();
    try {
        NAV.mainView.value = "tasks";
        await p.mod(p.sum("t1"));
        await p.click(p.q(".task-stop-all"));
        await p.key(document.activeElement, "Escape");
        sameNode(p.q(".chat-dialog"), null);
        assert.deepEqual([p.selected(), NAV.mainView.value], [["t1"], "tasks"], "the selection is kept");
        await p.key(document.body, "Escape");
        assert.deepEqual([p.selected(), NAV.mainView.value], [[], "tasks"]);
        await p.key(document.body, "Escape");
        assert.equal(NAV.mainView.value, null);
    } finally { p.end(); }
});

test("selecting: the selection lives in the page only: the page mounted again starts with none", async () => {
    const p = await openTasks();
    try {
        await p.mod(p.sum("t1"));
        const again = await openTasks(undefined, { again: p.fx });
        assert.ok(again.li("t1"));
        assert.deepEqual([again.selected(), again.button()], [[], "Stop all"]);
    } finally { p.end(); }
});

test("selecting: Ctrl or Cmd+Enter on a row's button selects and presses nothing, and the row says \"Selected\"", async () => {
    const p = await openTasks();
    try {
        assert.equal((await p.key(p.stop("t1"), "Enter")).defaultPrevented, false, "a plain Enter is the button's");
        const e = await p.key(p.stop("t1"), "Enter", MOD);
        assert.equal(e.defaultPrevented, true, "so no click follows");
        assert.deepEqual([p.selected(), p.calls()], [["t1"], []]);
        assert.equal(p.li("t1").querySelector(".task-sel-word").textContent, "Selected");
        sameNode(p.li("t2").querySelector(".task-sel-word"), null);
        await p.key(p.stop("t1"), "Enter", { ...MOD, repeat: true });
        assert.deepEqual(p.selected(), ["t1"], "a held key does not flicker it");
        await p.key(p.li("t1").querySelector(".task-disc"), "Enter", MOD);
        assert.deepEqual(p.selected(), []);
    } finally { p.end(); }
});

test("selecting: the Stop all tooltip says how, by platform and pointer", () => {
    assert.equal(T.selectHint(false, false), "Ctrl click tasks to stop only those.");
    assert.equal(T.selectHint(true, false), "Cmd click tasks to stop only those.");
    assert.equal(T.selectHint(true, true), "Long press tasks to stop only those.");
});

// A finger's tap: the pointer events a touch screen sends, then the click that ends them.
const tapOn = async (p, el, pointerType = "touch") => {
    await p.pointer(el, "PointerDown", { pointerType });
    await p.pointer(el, "PointerUp", { pointerType });
    return p.click(el);
};

test("selecting by tap: with none selected a tap selects nothing; once one is, a tap selects and a second one takes it out, until the last is gone", async () => {
    const p = await openTasks();
    try {
        await tapOn(p, p.sum("t1"));
        assert.deepEqual(p.selected(), [], "none selected: a tap selects nothing");
        await p.mod(p.sum("t1"));
        await tapOn(p, p.sum("t2"));
        assert.deepEqual(p.selected(), ["t1", "t2"]);
        await tapOn(p, p.sum("t2"));
        assert.deepEqual(p.selected(), ["t1"], "a second tap takes it out");
        await tapOn(p, p.sum("t9"));
        assert.deepEqual(p.selected(), ["t1"], "nothing to stop there");
        await tapOn(p, p.sum("t2"), "mouse");
        assert.deepEqual(p.selected(), ["t1"], "a mouse click never selects");
        await tapOn(p, p.sum("t1"));
        assert.deepEqual(p.selected(), [], "the last one");
        await tapOn(p, p.sum("t2"));
        assert.deepEqual(p.selected(), [], "so the next tap selects nothing");
    } finally { p.end(); }
});

test("selecting by tap: a tap on a row's button or in its open detail does what it did and leaves the selection", async () => {
    const p = await openTasks();
    try {
        await p.mod(p.sum("t1"));
        await tapOn(p, p.li("t2").querySelector(".task-disc"));
        assert.ok(p.q(".task-detail"), "the arrow opened the detail");
        await tapOn(p, p.q(".task-detail .task-out"));
        await tapOn(p, p.stop("t4"));
        assert.deepEqual([p.selected(), p.calls()], [["t1"], ["t4"]]);
    } finally { p.end(); }
});

test("selecting by tap: the click that follows a long press does not take the row out again", async () => {
    const p = await openTasks();
    try {
        await p.mod(p.sum("t1"));
        await p.pointer(p.sum("t2"), "PointerDown");
        await tick(LONG_PRESS_MS);
        await p.pointer(p.sum("t2"), "PointerUp");
        await p.click(p.sum("t2"));
        assert.deepEqual(p.selected(), ["t1", "t2"]);
    } finally { p.end(); }
});

test("selecting: Clear is there only while a row is selected; it empties the selection, stops nothing and focuses Stop all", async () => {
    const p = await openTasks();
    try {
        sameNode(p.q(".task-clear"), null, "none selected");
        await p.mod(p.sum("t1"));
        await p.mod(p.sum("t2"));
        assert.equal(p.q(".task-clear").textContent, "Clear");
        await p.click(p.q(".task-clear"));
        assert.deepEqual([p.selected(), p.calls(), p.button()], [[], [], "Stop all"]);
        sameNode(document.activeElement, p.q(".task-stop-all"));
        sameNode(p.q(".task-clear"), null);
    } finally { p.end(); }
});
