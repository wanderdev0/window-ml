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
const { ChatStore, WAIT_SILENT_MS } = await import("../src/chat/chat-store.ts");
const { hostServices } = await import("../src/chat/host-services.ts");
const { installServices, services } = await import("../src/sidebar/services.ts");
const { ChatApp } = await import("../src/chat/chat-app.tsx");
const { openSession, mainView } = await import("../src/chat/nav.tsx");
const { fixtureTaskService } = await import("../src/chat/task-fixture.ts");
const { sessionMap, view } = await import("../src/sidebar/store.ts");
const { markdown } = await import("../src/sidebar/format.ts");
const { linkTipFor } = await import("../src/sidebar/links.ts");
const { parseViewAddress, parseAddress } = await import("../src/link-address.ts");
const { SESSION_CONTRACT_VERSION } = await import("../src/session/session-host.ts");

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
/** the open subscription's listener, and what `boot({ silent })` has kept from it */
let listener, kept;
/** the chat page over a fake runtime, opened at `hash` */
async function boot({ hash = "#/tasks", events = twoTurns(HASH), rows = [], latency = 0, ring, archived, extra = [], silent } = {}) {
    sessionMap.clear(); view.value = { name: "list" }; mainView.value = null;
    host = new FakeHost({ runtimes: [{ id: RT, name: "This browser", kind: "browser", online: true, contractVersion: 1, capabilities: { persistence: true }, grants: [{ scope: "view" }, { scope: "drive" }, { scope: "control" }] }],
        sessions: [{ summary: summary(HASH), events }, { summary: summary(OTHER), events: twoTurns(OTHER) }, ...extra], ...(archived ? { archived } : {}) });
    host.ringLimit = ring;
    // `silent` keeps messages from the page until `release()`: "backfilled" alone, or "all" of them.
    const subscribe = host.events.bind(host);
    kept = [];
    host.events = (id, fn, o) => {
        listener = fn;
        return subscribe(id, (m) => { if (silent === "all" || (silent === "backfilled" && m.type === "backfilled")) kept.push(() => fn(m)); else fn(m); }, o);
    };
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
const release = () => kept.splice(0).forEach((f) => f());
/** Hold back the page's long timers (the ceiling on loading, the end of a wait) so a test passes them by hand. */
function longTimers(t) {
    const set = globalThis.setTimeout, clear = globalThis.clearTimeout, live = new Map();
    let n = 0;
    globalThis.setTimeout = (fn, ms, ...args) => { if (!(ms >= 4000)) return set(fn, ms, ...args); const id = { long: ++n }; live.set(id, { fn, ms }); return id; };
    globalThis.clearTimeout = (id) => (id?.long ? void live.delete(id) : clear(id));
    t.after(() => { globalThis.setTimeout = set; globalThis.clearTimeout = clear; });
    return {
        /** run every held timer of `ms` or less */
        pass: (ms) => { for (const [id, x] of [...live]) if (x.ms <= ms && live.delete(id)) x.fn(); },
        count: (ms) => [...live.values()].filter((x) => x.ms === ms).length,
    };
}
const chat = () => document.querySelector(".chat-transcript");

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

test("step address: on touch, with no row selected, a tap on a summary opens its step", async () => {
    const running = (id) => ({ ...task(id, { step: 3 }), status: "running", end: undefined });
    await boot({ rows: [running("t1"), running("t2")] });
    await until(() => rowButton("t2"), "the rows");
    for (const t of ["pointerdown", "pointerDown", "pointerup", "pointerUp"]) rowButton("t2").dispatchEvent(Object.assign(new window.Event(t, { bubbles: true }), { pointerType: "touch", clientX: 0, clientY: 0 }));
    rowButton("t2").dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    await until(() => scrolled.includes(3), "the jump");
    assert.equal(location.hash, BASE);
});

test("step address: in a one-pane window, the back button of a step opened from the tasks page returns to the tasks page", async (t) => {
    const match = globalThis.matchMedia;
    globalThis.matchMedia = w.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
    t.after(() => { globalThis.matchMedia = w.matchMedia = match; });
    // Opened at the list: the page forgets any entry an earlier row left it believing it had pushed.
    await boot({ hash: "", rows: [task("t1", { step: 3 })] });
    await quiet();   // the router reads the list's address, before the address changes
    go("#/tasks");
    await until(() => rowButton("t1"), "the tasks page");
    rowButton("t1").click();
    await until(() => scrolled.includes(3), "the jump");
    document.querySelector('button.chat-sheet-back[aria-label="Back to sessions"]').click();
    await until(() => rowButton("t1"), "the tasks page again");
    assert.equal(location.hash, "#/tasks");
});

test("step address: a summary in a session's own tasks tab opens the session at that step", async () => {
    await boot({ hash: `${BASE}/summary/tasks`, rows: [task("t1", { step: 3 })] });
    await until(() => document.querySelector(".sum-tasks .task-row"), "the tab's row");
    await until(() => rowButton("t1"), "a summary that can be pressed");
    rowButton("t1").click();
    await until(() => scrolled.includes(3), "the jump");
    assert.equal(location.hash, BASE);
    sameNode(document.querySelector(".sum-tasks"), null);
});

// --- a step address a model writes ---

test("step address: a model's link naming a step draws no link, only its words", () => {
    const draw = (to) => {
        const el = document.createElement("div");
        // The product's resolver, and the wider one a surface resolving view addresses would use.
        el.innerHTML = markdown(`see [the step](window-ml:${to}) now`, { addr: (a) => linkTipFor(a) ?? (parseAddress(a) || parseViewAddress(a) ? "tip" : null) });
        return el;
    };
    // An address the link form holds is drawn as its label.
    const bare = draw("s/laptop/step/4");
    assert.equal(bare.textContent.trim(), "see the step now");
    sameNode(bare.querySelector("a, button, [data-addr]"), null);
    // A real session key has a ':' (or %3A), which the link form does not hold: it stays as written, like every session address.
    for (const key of ["laptop:3f9a0c21", "laptop%3A3f9a0c21"]) {
        const el = draw(`s/${key}/step/4`);
        assert.equal(el.textContent.trim(), `see [the step](window-ml:s/${key}/step/4) now`);
        sameNode(el.querySelector("a, button, [data-addr]"), null);
    }
    assert.ok(draw("tasks").querySelector("[data-addr]"), "the resolver does draw an address it takes");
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

// --- the end of the wait ---

test("step address: after a reset, a jump waits for the new history, and never calls the step gone", async () => {
    await boot({ hash: BASE });
    await until(drawn, "the chat");
    const session = { runtime: RT, hash: HASH };
    listener({ type: "reset", session, epoch: "e2" });
    go(`${BASE}/step/4`);
    await quiet();
    assert.deepEqual([notices(), scrolled], [[], []], "waiting");
    let cursor = 0;
    for (const event of [...twoTurns(HASH), { ...call(HASH, 4, { step: 2 }), session: { hash: HASH, turn: 1 } }]) listener({ type: "event", v: SESSION_CONTRACT_VERSION, session, epoch: "e2", cursor: ++cursor, event });
    listener({ type: "backfilled", session, epoch: "e2", cursor, truncated: false, from: 0 });
    await until(() => scrolled.includes(4), "the jump");
    assert.deepEqual(notices(), []);
});

test("step address: with no `backfilled` ever, the limit says the step is gone, and nothing jumps when it does arrive", async (t) => {
    const timers = longTimers(t);
    await boot({ hash: `${BASE}/step/4`, silent: "backfilled" });
    await until(() => view.value.hash === KEY && sessionMap.has(KEY), "the events");
    timers.pass(4000);   // the ceiling on loading: drawn without `backfilled`
    await until(drawn, "the chat");
    await quiet();
    assert.deepEqual([notices(), scrolled], [[], []], "still waiting before the limit");
    timers.pass(WAIT_SILENT_MS);
    await until(() => notices().includes(GONE), "the notice");
    host.emit(KEY, { ...call(HASH, 4, { step: 2 }), session: { hash: HASH, turn: 1 } });
    release();
    await until(() => stepRow(4), "the step arrives");
    await quiet();
    assert.deepEqual(scrolled, []);
});

test("step address: with nothing drawn at the limit, the notice is said and the transcript that arrives later is not moved", async (t) => {
    const timers = longTimers(t);
    const jumps = [];
    const seen = (e) => jumps.push(e);
    document.addEventListener("ml-step-jump", seen);
    t.after(() => document.removeEventListener("ml-step-jump", seen));
    await boot({ hash: `${BASE}/step/2`, silent: "all" });
    await until(() => view.value.hash === KEY, "the address is read");
    await sleep(30);
    timers.pass(WAIT_SILENT_MS);
    await until(() => notices().includes(GONE), "the notice");
    release();
    await until(drawn, "the chat");
    await quiet();
    assert.deepEqual([scrolled, jumps.length], [[], 0]);
});

test("step address: a jump that has happened is not made again when the limit passes", async (t) => {
    const timers = longTimers(t);
    const jumps = [];
    const seen = (e) => jumps.push(e);
    document.addEventListener("ml-step-jump", seen);
    t.after(() => document.removeEventListener("ml-step-jump", seen));
    await boot({ hash: `${BASE}/step/2` });
    await until(() => scrolled.includes(2), "the jump");
    timers.pass(WAIT_SILENT_MS);
    await quiet();
    assert.equal(jumps.length, 1);
});

/** From here, a new subscription to the session gets everything but `backfilled`. */
function withholdBackfilled() {
    const subscribe = host.events;
    host.events = (id, fn, o) => subscribe(id, (m) => { if (m.type !== "backfilled") fn(m); }, o);
}
/** leave the open session for the other one, so coming back subscribes again */
async function leave() {
    go("#/tasks");
    openSession(`${RT}:${OTHER}`);
    await until(() => view.value.hash === `${RT}:${OTHER}` && drawn(), "another session");
}

test("step address: a step the page already holds is gone to without waiting for `backfilled`", async (t) => {
    await boot({ hash: BASE });
    await until(drawn, "the chat");
    await leave();
    withholdBackfilled();
    longTimers(t);   // the limit is held, and this row never passes it
    scrolled.length = 0;
    go(`${BASE}/step/2`);
    await until(() => scrolled.includes(2), "the jump, with the limit never passed");
    assert.equal(store.backfilled.value, null, "`backfilled` was withheld");
    assert.deepEqual(notices(), []);
});

test("step address: at the limit with the transcript drawn, a step on an earlier page is paged back to", async (t) => {
    await boot({ hash: BASE, events: long(HASH, 90), ring: 8 });
    await until(drawn, "the chat");
    await until(() => store.earlier.value.get(KEY)?.more, "older pages");
    await leave();
    withholdBackfilled();
    const timers = longTimers(t);
    scrolled.length = 0;
    go(`${BASE}/step/3`);
    await until(() => view.value.hash === KEY && drawn(), "back");
    await quiet();
    assert.ok(!sessionMap.get(KEY).steps.some((st) => st.seq === 3), "not held");
    assert.deepEqual([notices(), scrolled], [[], []], "waiting");
    timers.pass(WAIT_SILENT_MS);
    await until(() => scrolled.includes(3) || notices().length, "the jump");
    assert.deepEqual(notices(), []);
    assert.ok(stepRow(3).classList.contains("open"));
});

for (const [what, act] of [
    ["wheels", (el) => el.dispatchEvent(new window.Event("wheel", { bubbles: true }))],
    ["drags with a finger", (el) => el.dispatchEvent(Object.assign(new window.Event("touchmove", { bubbles: true }), { touches: [{ clientY: 40 }] }))],
    ["presses a scroll key", (el) => el.dispatchEvent(new window.KeyboardEvent("keydown", { key: "PageUp", bubbles: true }))],
    ["presses on the scrollbar", (el) => { for (const t of ["pointerdown", "pointerDown"]) el.dispatchEvent(Object.assign(new window.Event(t, { bubbles: true }), { clientY: 1 })); }],
]) test(`step address: a person who ${what} before the jump is not moved`, async (t) => {
    const timers = longTimers(t);
    await boot({ hash: `${BASE}/step/4`, silent: "backfilled" });
    await until(() => view.value.hash === KEY && sessionMap.has(KEY) && chat(), "the pane");
    await sleep(20);
    act(chat());
    host.emit(KEY, { ...call(HASH, 4, { step: 2 }), session: { hash: HASH, turn: 1 } });
    release();
    await until(() => store.loaded.value.has(KEY), "loaded");
    await until(() => stepRow(4), "the step is drawn");
    timers.pass(WAIT_SILENT_MS);
    await quiet();
    assert.deepEqual([scrolled, notices()], [[], []]);
});

test("step address: a page that never lands is given up at the limit, leaving no subscription or timer", async (t) => {
    await boot({ hash: BASE });
    const timers = longTimers(t);
    let subscribed = 0;
    const state = new Map([[KEY, { loading: true, more: true }]]);
    const stub = (landsAtOnce) => ({
        earlier: {
            value: state, peek: () => state,
            subscribe(fn) { subscribed++; fn(state); if (landsAtOnce) fn(new Map()); return () => { subscribed--; }; },
        },
        loadEarlier: async () => {},
    });
    const ask = (s) => hostServices(s, { kind: "web", prefs: { get: () => undefined, set() {} } }, {}).loadEarlier(KEY);
    let answer;
    void ask(stub(false)).then((r) => { answer = r; });
    await sleep(10);
    assert.deepEqual([answer, subscribed, timers.count(WAIT_SILENT_MS)], [undefined, 1, 1], "waiting");
    timers.pass(WAIT_SILENT_MS);
    await sleep(10);
    assert.deepEqual([answer, subscribed, timers.count(WAIT_SILENT_MS)], [{ more: false }, 0, 0]);
    // One that lands takes its timer with it.
    assert.deepEqual(await ask(stub(true)), { more: true });
    await sleep(10);
    assert.deepEqual([subscribed, timers.count(WAIT_SILENT_MS)], [0, 0]);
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
