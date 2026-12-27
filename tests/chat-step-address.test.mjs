// chat-step-address.test.mjs — from a row of the tasks page to the step that started the task: the step's address
// (`#/s/<runtime:hash>/step/<n>`), the row that writes it, and the one jump the page makes of it (chat-app.tsx).

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import { sameNode } from "./same-node.mjs";
import "./stub-css.mjs";

const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://chat.test/" });
const w = dom.window;
w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
class Observer { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
w.ResizeObserver = Observer;
/** the seq of every step scrolled to, in order */
const scrolled = [];
w.Element.prototype.scrollTo = function () {}; w.Element.prototype.getAnimations = () => [];
w.Element.prototype.scrollIntoView = function () { const row = this.closest("[data-astep-seq]"); if (row) scrolled.push(Number(row.dataset.astepSeq)); };
for (const k of Object.getOwnPropertyNames(w)) if (!(k in globalThis)) { try { globalThis[k] = w[k]; } catch { /* a getter jsdom refuses */ } }
for (const k of ["window", "document", "navigator", "location", "history", "localStorage", "Event", "CustomEvent", "addEventListener", "removeEventListener", "getComputedStyle"]) {
    const v = k === "window" ? w : typeof w[k] === "function" && /Listener|Style/.test(k) ? w[k].bind(w) : w[k];
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
}

const require = createRequire(import.meta.url);
const { h, render } = require("preact");
const { agentStart, agentStep, agentResult } = require("./sidebar-helpers.js");
const { FakeHost } = await import("../src/chat/fake-host.ts");
const { ChatStore } = await import("../src/chat/chat-store.ts");
const { hostServices } = await import("../src/chat/host-services.ts");
const { installServices, services } = await import("../src/sidebar/services.ts");
const { ChatApp } = await import("../src/chat/chat-app.tsx");
const { openSession, mainView } = await import("../src/chat/nav.tsx");
const { fixtureTaskService } = await import("../src/chat/task-fixture.ts");
const { sessionMap, view } = await import("../src/sidebar/store.ts");

const GONE = "That step is no longer in this session's history.";
const RT = "local", HASH = "a1b2c3d4", OTHER = "0ther000";
const KEY = `${RT}:${HASH}`, BASE = `#/s/${encodeURIComponent(KEY)}`;
const root = document.getElementById("root");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(done, what) {
    for (const end = Date.now() + 6000; !done();) { assert.ok(Date.now() < end, `waited for: ${what}`); await sleep(5); }
}
/** long enough for a jump that is going to happen (frames, a settling step, a page of history) to have happened */
const quiet = () => sleep(250);

const summary = (hash, over = {}) => ({ id: { runtime: RT, hash }, kind: "agent", status: "done", title: `T ${hash}`, createdTs: 1, lastTs: 2, pendingApprovals: 0, saved: true, ...over });
const call = (hash, seq, over = {}) => agentStep(hash, over.step ?? seq, { seq, tool: "exec", arguments: { js: `call_${seq}` }, result: `done ${seq}`, ...over });
/** A first turn of steps 1 and 2, then a second whose own first step is stored as seq 3 (the loop counts from 1 again). */
const twoTurns = (hash) => [agentStart(hash, "task"), call(hash, 1), call(hash, 2), agentResult(hash, "first", 2),
    { ...call(hash, 3, { step: 1 }), session: { hash, turn: 1 } }, { ...agentResult(hash, "second", 1), session: { hash, turn: 1 } }];
const long = (hash, n) => [agentStart(hash, "task"), ...Array.from({ length: n }, (_, i) => call(hash, i + 1)), agentResult(hash, "end", n)];
const task = (id, owner) => ({ id, kind: "sh", lifetime: "background", summary: `task ${id}`, status: "done", startedMs: 1, end: { ms: 2, code: 0 }, waiting: false, stopCost: "kills-process",
    owner: { session: KEY, run: "r1", gone: false, title: null, ...owner } });

let host, store;
/** the chat page over a fake runtime, opened at `hash` */
async function boot({ hash = "#/tasks", events = twoTurns(HASH), rows = [], latency = 0, ring, archived, extra = [] } = {}) {
    sessionMap.clear(); view.value = { name: "list" }; mainView.value = null;
    host = new FakeHost({ runtimes: [{ id: RT, name: "This browser", kind: "browser", online: true, contractVersion: 1, capabilities: { persistence: true }, grants: [{ scope: "view" }, { scope: "drive" }, { scope: "control" }] }],
        sessions: [{ summary: summary(HASH), events }, { summary: summary(OTHER), events: twoTurns(OTHER) }, ...extra], ...(archived ? { archived } : {}) });
    host.ringLimit = ring;
    store = new ChatStore(host); store.start();
    await until(() => store.index.value.has(KEY), "the sessions");
    host.latencyMs = latency;
    const platform = { kind: "web", prefs: { get: () => undefined, set() {} }, openImage() {}, saveFile() {}, copyText: async () => true };
    const fx = fixtureTaskService(RT, rows, () => 10);
    installServices({ ...hostServices(store, platform, {}), tasks: fx.list, cancelTask: fx.cancel, taskTail: fx.tail, tasksRuntime: RT });
    history.replaceState(null, "", hash || location.pathname);
    scrolled.length = 0;
    render(h(ChatApp, { store, platform }), root);
}
afterEach(() => { render(null, root); store.dispose(); });

const rowButton = (id) => document.querySelector(`.task-row[data-task="${id}"] button.task-go`);
const stepRow = (seq) => document.querySelector(`[data-astep-seq="${seq}"]`);
const notices = () => [...document.querySelectorAll(".chat-notice")].map((n) => n.textContent.replace("×", ""));
const drawn = () => store.loaded.value.has(view.value.hash) && !!document.querySelector(".chat-transcript [data-astep-seq]");
const go = (hash) => { location.hash = hash; };

// --- a task's row, and the step it opens ---

test("step address: a later turn's task opens the session at its own step, pulsed, and the address is replaced by the session's", async () => {
    await boot({ rows: [task("t1", { step: 3 })] });
    await until(() => rowButton("t1"), "the row");
    rowButton("t1").click();
    await until(() => scrolled.length, "a jump");
    await quiet();
    assert.deepEqual([...new Set(scrolled)], [3]);
    assert.ok(stepRow(3).classList.contains("astep-pulse"), "the existing pulse");
    assert.ok(stepRow(3).classList.contains("open"), "opened, as a citation opens it");
    assert.equal(location.hash, BASE);
});

test("step address: the same row twice jumps twice", async () => {
    await boot({ rows: [task("t1", { step: 3 })] });
    await until(() => rowButton("t1"), "the row");
    rowButton("t1").click();
    await until(() => scrolled.length, "the first jump");
    await quiet();
    go("#/tasks");
    await until(() => rowButton("t1"), "the tasks page again");
    scrolled.length = 0;
    rowButton("t1").click();
    await until(() => scrolled.includes(3), "the second jump");
});

test("step address: a row with no step opens the chat and jumps nowhere", async () => {
    await boot({ rows: [task("t1", { step: null })] });
    await until(() => rowButton("t1"), "the row");
    rowButton("t1").click();
    await until(drawn, "the chat");
    await quiet();
    assert.deepEqual(scrolled, []);
    sameNode(document.querySelector(".astep-pulse"), null);
    assert.equal(location.hash, BASE);
});

test("step address: UPGRADE: a task record from a build that wrote no owner.step opens the chat and jumps nowhere", async () => {
    const old = task("t1", {});
    assert.ok(!("step" in old.owner), "the fixture is the old record");
    await boot({ rows: [old] });
    await until(() => rowButton("t1"), "the row");
    rowButton("t1").click();
    await until(drawn, "the chat");
    await quiet();
    assert.deepEqual(scrolled, []);
    assert.equal(location.hash, BASE);
});

test("step address: a task whose session is not listed has nothing to press", async () => {
    await boot({ rows: [task("t1", { step: 3, session: `${RT}:deadbeef`, gone: true, title: "Gone one" })] });
    await until(() => document.querySelector('.task-row[data-task="t1"]'), "the row");
    sameNode(rowButton("t1"), null);
});

test("step address: while rows are selected, a finger's tap on a summary selects and opens nothing", async () => {
    const running = (id) => ({ ...task(id, { step: 3 }), status: "running", end: undefined });
    await boot({ rows: [running("t1"), running("t2")] });
    await until(() => rowButton("t2"), "the rows");
    rowButton("t1").dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, ctrlKey: true, metaKey: true }));
    await until(() => document.querySelector(".task-row.task-selected"), "one selected");
    for (const t of ["pointerdown", "pointerDown", "pointerup", "pointerUp"]) rowButton("t2").dispatchEvent(Object.assign(new window.Event(t, { bubbles: true }), { pointerType: "touch", clientX: 0, clientY: 0 }));
    rowButton("t2").dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    await quiet();
    assert.equal(location.hash, "#/tasks");
    assert.equal(document.querySelectorAll(".task-row.task-selected").length, 2);
});

// --- the jump, and what it waits for ---

test("step address: a session already open is scrolled, and its address replaced", async () => {
    await boot({ hash: BASE });
    await until(drawn, "the chat");
    await quiet();
    scrolled.length = 0;
    go(`${BASE}/step/2`);
    await until(() => scrolled.includes(2), "the jump");
    assert.equal(location.hash, BASE);
});

test("step address: a cold open waits for the transcript, then jumps", async () => {
    await boot({ hash: `${BASE}/step/2`, latency: 60 });
    assert.deepEqual(scrolled, [], "nothing to scroll yet");
    await until(() => scrolled.includes(2), "the jump");
    assert.equal(location.hash, BASE);
    assert.deepEqual(notices(), []);
});

test("step address: a step older than the first page is paged back to", async () => {
    await boot({ hash: `${BASE}/step/3`, events: long(HASH, 90), ring: 8 });
    sameNode(stepRow(3), null, "not held by the first page");
    await until(() => scrolled.includes(3), "the jump");
    assert.ok(stepRow(3).classList.contains("open"));
    assert.deepEqual(notices(), []);
});

test("step address: a page of history already on its way is waited for, not asked past", async () => {
    await boot({ hash: BASE, events: long(HASH, 90), ring: 8 });
    await until(drawn, "the chat");
    await until(() => store.earlier.value.get(KEY)?.more, "older pages");
    host.latencyMs = 80;
    const from = store.earlier.value.get(KEY).from;
    void store.loadEarlier(KEY);   // as the edge above the transcript does
    await services().loadEarlier(KEY);
    assert.ok(store.earlier.value.get(KEY).from < from, "answered once the page had landed");
    assert.equal(store.earlier.value.get(KEY).loading, false);
});

test("step address: a step that arrived since the session was last open is waited for, not reported gone", async () => {
    await boot({ hash: BASE });
    await until(drawn, "the chat");
    go("#/tasks");
    openSession(`${RT}:${OTHER}`);
    await until(() => view.value.hash === `${RT}:${OTHER}` && drawn(), "another session");
    host.emit(KEY, { ...call(HASH, 4, { step: 2 }), session: { hash: HASH, turn: 1 } });
    host.latencyMs = 300;
    go(`${BASE}/step/4`);
    await until(() => scrolled.includes(4) || notices().length, "the jump");
    assert.deepEqual(notices(), []);
    assert.ok(scrolled.includes(4));
});

test("step address: leaving before the transcript is drawn gives the jump up", async () => {
    await boot({ hash: `${BASE}/step/2`, latency: 120 });
    await until(() => view.value.hash === KEY, "the address is read");
    await sleep(20);
    openSession(`${RT}:${OTHER}`);
    await until(() => view.value.hash === `${RT}:${OTHER}` && drawn(), "another session");
    openSession(KEY);
    await until(() => view.value.hash === KEY && drawn(), "back");
    await quiet();
    assert.deepEqual(scrolled, []);
});

test("step address: a step that is nowhere says so, in words that hold nothing from the address", async () => {
    await boot({ hash: `${BASE}/step/987654` });
    await until(() => notices().length, "the notice");
    assert.deepEqual(notices(), [GONE]);
    assert.deepEqual(scrolled, []);
});

// --- sessions the plain address does something else with ---

/** what the page shows at an address, once it has been still for a while */
async function shown(opts) {
    await boot(opts);
    await sleep(400);
    const main = document.querySelector("main.chat-main");
    const out = { main: main?.textContent ?? null, notices: notices(), hash: location.hash, scrolled: [...scrolled] };
    render(null, root); store.dispose();
    return out;
}
for (const [what, hash, opts] of [
    ["a deleted session", "deadbeef", {}],
    ["an archived session", "a0c41e00", { archived: [{ summary: summary("a0c41e00"), events: twoTurns("a0c41e00") }] }],
    // A covered run's session is listed and its runtime sends none of it: here, a session with no events.
    ["a session whose content is withheld", "c0e00000", { extra: [{ summary: summary("c0e00000"), events: [] }] }],
]) test(`step address: ${what} shows what its plain address shows`, async () => {
    const base = `#/s/${encodeURIComponent(`${RT}:${hash}`)}`;
    const plain = await shown({ ...opts, hash: base });
    const step = await shown({ ...opts, hash: `${base}/step/2` });
    await boot(opts);   // for afterEach
    assert.deepEqual(step, plain);
});
