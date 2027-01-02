// chat-waiting.test.mjs — an opened session whose runtime has sent nothing says so (session-waiting.tsx, ChatStore.waiting):
// "Loading…", then that it is waiting, then that the runtime has not answered, with a Retry that only subscribes again.

import { test } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event });
const { h, render } = createRequire(import.meta.url)("preact");

const { ChatStore, WAIT_SLOW_MS, WAIT_SILENT_MS } = await import("../src/chat/chat-store.ts");
const { SessionWaiting, WAIT_NAME_MAX } = await import("../src/chat/session-waiting.tsx");
const { sessionMap } = await import("../src/sidebar/store.ts");
const { forgetSessionReduced } = await import("../src/sidebar/debug-reducer.ts");
const { decidedSteps, stepKey, askKey } = await import("../src/sidebar/ui-kit.tsx");
const { SESSION_CONTRACT_VERSION } = await import("../src/session/session-host.ts");

const KEY = "laptop:aaaa0001";
const ID = { runtime: "laptop", hash: "aaaa0001" };
const rt = { id: "laptop", name: "Work laptop", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, grants: [{ scope: "control" }], capabilities: { chat: true } };
const agentStart = { kind: "agent", id: "aaaa0001", ts: 1000, save: true, session: { hash: "aaaa0001", turn: 0 }, task: "t", model: "m", maxSteps: 10, config: null };

/** A host that answers nothing on its own: every subscription is held for the test to speak through, and every command is counted. */
function quietHost() {
    const subs = [], sent = [];
    return {
        subs, sent,
        status: (fn) => { fn({ state: "online" }); return () => {}; },
        runtimes: (fn) => { fn([rt]); return () => {}; },
        sessions: () => () => {},
        events: (id, listener, opts) => { const s = { id, listener, opts, off: false }; subs.push(s); return () => { s.off = true; }; },
        send: async (c) => { sent.push(c.type); return { ok: false, error: { code: "unsupported", message: "no" } }; },
    };
}
const backfilled = { type: "backfilled", session: ID, epoch: "e1", cursor: 0, truncated: false, from: 0 };
const ticks = async () => { for (let i = 0; i < 6; i++) await null; };

const clocked = new WeakSet();
/** a fresh store over a quiet host, the clock mocked (once per test) */
function world(t, opts) {
    if (!clocked.has(t)) { clocked.add(t); t.mock.timers.enable({ apis: ["setTimeout"] }); }
    sessionMap.clear();
    forgetSessionReduced(KEY);   // events a row before this one left waiting for a start
    const host = quietHost();
    const store = new ChatStore(host, opts);
    store.start();
    t.after(() => store.dispose());
    return { host, store };
}

// --- the store: how long a session has heard nothing ---

test("waiting: a fresh subscription that hears nothing is `slow` at WAIT_SLOW_MS and `silent` at WAIT_SILENT_MS, not a moment before", (t) => {
    const { store } = world(t);
    store.open(KEY);
    assert.equal(store.waiting.value.get(KEY), undefined, "just opened");
    t.mock.timers.tick(WAIT_SLOW_MS - 1);
    assert.equal(store.waiting.value.get(KEY), undefined);
    t.mock.timers.tick(1);
    assert.equal(store.waiting.value.get(KEY), "slow");
    t.mock.timers.tick(WAIT_SILENT_MS - WAIT_SLOW_MS - 1);
    assert.equal(store.waiting.value.get(KEY), "slow");
    t.mock.timers.tick(1);
    assert.equal(store.waiting.value.get(KEY), "silent");
    assert.equal(WAIT_SLOW_MS, 4000);
    assert.equal(WAIT_SILENT_MS, 15000);
});

test("waiting: anything the subscription hears clears it, an empty `backfilled` too, and it does not come back", (t) => {
    const { host, store } = world(t);
    store.open(KEY);
    t.mock.timers.tick(WAIT_SLOW_MS);
    assert.equal(store.waiting.value.get(KEY), "slow");
    host.subs[0].listener(backfilled);
    assert.equal(store.waiting.value.has(KEY), false, "an empty session's `backfilled` is an answer");
    assert.equal(store.loaded.value.has(KEY), true);
    t.mock.timers.tick(WAIT_SILENT_MS);
    assert.equal(store.waiting.value.has(KEY), false, "the 15 s timer was stopped");

    const two = world(t);
    two.store.open(KEY);
    two.host.subs[0].listener({ type: "event", v: SESSION_CONTRACT_VERSION, session: ID, epoch: "e1", cursor: 1, event: agentStart });
    t.mock.timers.tick(WAIT_SILENT_MS);
    assert.equal(two.store.waiting.value.has(KEY), false, "an event before the first timer: never waiting");
});

test("waiting: closing the session, or opening another, takes it back and stops its timers", (t) => {
    const { store } = world(t);
    store.open(KEY);
    t.mock.timers.tick(WAIT_SLOW_MS);
    store.open("laptop:aaaa0002");
    assert.equal(store.waiting.value.has(KEY), false);
    t.mock.timers.tick(WAIT_SILENT_MS);
    assert.equal(store.waiting.value.has(KEY), false, "the old session's 15 s timer did not fire");
    assert.equal(store.waiting.value.get("laptop:aaaa0002"), "silent", "the new one waits on its own clock");
    store.close();
    assert.equal(store.waiting.value.size, 0);
});

test("waiting: closing a session and opening the SAME one again stops the old timers: the reopened one waits on its own clock", (t) => {
    const { store } = world(t);
    store.open(KEY);
    t.mock.timers.tick(WAIT_SLOW_MS - 1000);
    store.close();
    store.open(KEY);
    t.mock.timers.tick(1000);
    assert.equal(store.waiting.value.get(KEY), undefined, "the first open's 4 s timer did not fire on the reopened session");
    t.mock.timers.tick(WAIT_SILENT_MS - WAIT_SLOW_MS);
    assert.equal(store.waiting.value.get(KEY), "slow", "nor its 15 s one: the reopened session is slow on its own clock, not silent");
    t.mock.timers.tick(WAIT_SLOW_MS - 1000 - 1);
    assert.equal(store.waiting.value.get(KEY), "slow");
    t.mock.timers.tick(1);
    assert.equal(store.waiting.value.get(KEY), "silent", "silent WAIT_SILENT_MS after the reopen");
});

test("waiting: Retry subscribes this session again and does nothing else: no command, the old subscription released", (t) => {
    const { host, store } = world(t);
    store.open(KEY);
    t.mock.timers.tick(WAIT_SILENT_MS);
    assert.equal(store.waiting.value.get(KEY), "silent");
    const before = [...host.sent];
    store.retry(KEY);
    assert.deepEqual(host.sent, before, "a Retry sends no command: nothing that starts, resumes or reaches a run");
    assert.equal(host.subs.length, 2, "one new subscription");
    assert.equal(host.subs[0].off, true, "the old one released");
    assert.deepEqual(host.subs[1].id, ID, "for this session");
    assert.equal(host.subs[1].opts, undefined, "from the start: nothing had arrived to resume from");
    assert.equal(store.waiting.value.has(KEY), false, "asking again starts the wait over");
    t.mock.timers.tick(WAIT_SLOW_MS);
    assert.equal(store.waiting.value.get(KEY), "slow");
    store.retry("laptop:aaaa0002");
    assert.equal(host.subs.length, 2, "a Retry for a session that is not open does nothing");
});

test("waiting: a session the phone holds a copy of draws from the copy and never waits, however long the runtime is silent", async (t) => {
    const copy = { v: 1, key: KEY, feed: { epoch: "e1", cursors: [1] }, events: [{ pos: 1, event: agentStart }], earlier: null, truncated: false };
    const cache = { load: async (k) => (k === KEY ? copy : null), save: async () => {}, drop: async () => {}, clear: async () => {} };
    const { host, store } = world(t, { cache });
    store.open(KEY);
    await ticks();
    assert.ok(host.subs[0]?.opts?.since, "it resumed from the copy");
    t.mock.timers.tick(WAIT_SILENT_MS * 2);
    assert.equal(store.waiting.value.has(KEY), false);

    const empty = { load: async () => null, save: async () => {}, drop: async () => {}, clear: async () => {} };
    const two = world(t, { cache: empty });
    two.store.open(KEY);
    await ticks();
    t.mock.timers.tick(WAIT_SLOW_MS);
    assert.equal(two.store.waiting.value.get(KEY), "slow", "with no copy, the phone waits like any other page");
});

// --- what the page shows ---

const mount = (vnode) => { const root = document.createElement("div"); document.body.appendChild(root); render(vnode, root); return root; };
const head = (root) => root.querySelector(".chat-wait-head")?.textContent;

test("waiting, shown: Loading…, then waiting for the runtime by name, then that it has not answered, with Retry", () => {
    assert.equal(mount(h(SessionWaiting, { wait: undefined, name: "Work laptop", onRetry: () => {} })).textContent, "Loading…");
    const slow = mount(h(SessionWaiting, { wait: "slow", name: "Work laptop", onRetry: () => {} }));
    assert.equal(head(slow), "Waiting for Work laptop…");
    assert.equal(slow.querySelector(".chat-wait-note").textContent, "Nothing has arrived from it yet. This fills in as soon as it answers.");
    sameNode(slow.querySelector("button"), null, "nothing to press yet");
    let n = 0;
    const silent = mount(h(SessionWaiting, { wait: "silent", name: "Work laptop", onRetry: () => { n++; } }));
    assert.equal(head(silent), "Work laptop hasn't answered.");
    const b = silent.querySelector("button");
    assert.equal(b.textContent, "Retry");
    b.click();
    assert.equal(n, 1);
    for (const r of [slow, silent]) assert.equal(r.querySelector(".chat-wait").getAttribute("role"), "status", "read out, not alarmed");
});

test("waiting, shown: with no runtime name, a fixed phrase", () => {
    for (const name of [undefined, null, "", "   "]) {
        assert.equal(head(mount(h(SessionWaiting, { wait: "slow", name, onRetry: () => {} }))), "Waiting for this session's runtime…");
        assert.equal(head(mount(h(SessionWaiting, { wait: "silent", name, onRetry: () => {} }))), "This session's runtime hasn't answered.");
    }
});

test("waiting, shown: a hostile runtime name is inert text, bounded, and cannot reorder the words around it", () => {
    const name = `<img src=x onerror="globalThis.hit=1"><b>bold</b>‮⁦evil${"A".repeat(500)}`;
    for (const wait of ["slow", "silent"]) {
        const root = mount(h(SessionWaiting, { wait, name, onRetry: () => {} }));
        sameNode(root.querySelector("img, b"), null, "markup in the name is text");
        const bdi = root.querySelector("bdi.chat-wait-name");
        assert.ok(bdi, "the name sits in its own bidi isolate");
        assert.equal(bdi.children.length, 0, "a text node, nothing else");
        assert.equal([...bdi.textContent].length, WAIT_NAME_MAX + 1, "cut to WAIT_NAME_MAX characters and an ellipsis");
        assert.ok(bdi.textContent.endsWith("…"));
        assert.ok(bdi.textContent.startsWith("<img src=x"), "shown as written, not dropped");
        const words = head(root).replace(bdi.textContent, "");
        assert.equal(words, wait === "slow" ? "Waiting for …" : " hasn't answered.", "the words around it are outside the isolate");
        sameNode(root.querySelector("[title], [data-tip]"), null, "the name is not put in a tooltip");
    }
    assert.equal(globalThis.hit, undefined);
});

test("waiting, shown: the name is cut by whole characters, never inside one, and a name of exactly WAIT_NAME_MAX is not cut", () => {
    const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    const astral = "\u{1F600}".repeat(60);
    const cut = mount(h(SessionWaiting, { wait: "slow", name: astral, onRetry: () => {} })).querySelector("bdi").textContent;
    assert.equal([...cut].length, WAIT_NAME_MAX + 1, "WAIT_NAME_MAX characters and the ellipsis");
    assert.equal(cut, "\u{1F600}".repeat(WAIT_NAME_MAX) + "…");
    assert.equal(loneSurrogate.test(cut), false, "no half of a character");
    const exact = "B".repeat(WAIT_NAME_MAX);
    assert.equal(mount(h(SessionWaiting, { wait: "silent", name: exact, onRetry: () => {} })).querySelector("bdi").textContent, exact, "exactly WAIT_NAME_MAX: as written, no ellipsis");
});

// --- a history that arrives without forming a session: a result whose turn never reached the runtime's index ---

const ev = (cursor, event) => ({ type: "event", v: SESSION_CONTRACT_VERSION, session: ID, epoch: "e1", cursor, event });
const orphanResult = { kind: "chat-result", id: "c1", ts: 2000, save: true, session: { hash: "aaaa0001", turn: 0 }, content: "the first answer", model: "m" };
const reset = { type: "reset", session: ID, epoch: "e1" };

test("empty: reset, a result with no turn, then `backfilled` marks the session empty, not loading, and nothing waits", (t) => {
    const { host, store } = world(t);
    store.open(KEY);
    const l = host.subs[0].listener;
    l(reset);
    l(ev(1, orphanResult));
    l({ ...backfilled, cursor: 1 });
    assert.equal(sessionMap.has(KEY), false, "the result formed no session");
    assert.equal(store.loaded.value.has(KEY), true);
    assert.equal(store.empty.value.has(KEY), true, "the history is in and there is nothing to draw");
    t.mock.timers.tick(WAIT_SILENT_MS);
    assert.equal(store.waiting.value.has(KEY), false);
    assert.equal(store.empty.value.has(KEY), true, "it stays until something forms the session");
});

test("empty: a later event that forms the session clears it, and a session that formed is never empty", (t) => {
    const { host, store } = world(t);
    store.open(KEY);
    const l = host.subs[0].listener;
    l(ev(1, orphanResult));
    l({ ...backfilled, cursor: 1 });
    assert.equal(store.empty.value.has(KEY), true);
    l(ev(2, { ...agentStart, ts: 3000 }));
    assert.equal(sessionMap.has(KEY), true);
    assert.equal(store.empty.value.has(KEY), false, "the line is never stuck once there is a session");

    const two = world(t);
    two.store.open(KEY);
    two.host.subs[0].listener(ev(1, agentStart));
    two.host.subs[0].listener({ ...backfilled, cursor: 1 });
    assert.equal(two.store.empty.value.has(KEY), false);
});

test("empty: a live event after `backfilled` that forms nothing leaves the session empty", (t) => {
    const { host, store } = world(t);
    store.open(KEY);
    const l = host.subs[0].listener;
    l(ev(1, orphanResult));
    l({ ...backfilled, cursor: 1 });
    l(ev(2, { ...orphanResult, id: "c2", ts: 2500 }));
    assert.equal(sessionMap.has(KEY), false, "a second orphan result forms no session either");
    assert.equal(store.empty.value.has(KEY), true, "only an event that forms the session clears the mark");
});

test("empty: a reset or the session going takes it back", (t) => {
    const { host, store } = world(t);
    store.open(KEY);
    const l = host.subs[0].listener;
    l(ev(1, orphanResult));
    l({ ...backfilled, cursor: 1 });
    l(reset);
    assert.equal(store.empty.value.has(KEY), false, "a reset starts the history over");
    l(ev(1, orphanResult));
    l({ ...backfilled, cursor: 1 });
    l({ type: "gone", session: ID });
    assert.equal(store.empty.value.has(KEY), false);
});

test("empty, shown: the session pane says its start was not recorded instead of Loading…, and draws the transcript once one forms", async (t) => {
    const { SessionPane } = await import("../src/chat/chat-app.tsx");
    const { host, store } = world(t);
    store.open(KEY);
    const l = host.subs[0].listener;
    l(ev(1, orphanResult));
    l({ ...backfilled, cursor: 1 });
    const root = mount(h(SessionPane, { store, sessionKey: KEY, narrow: false }));
    await ticks();
    const text = root.querySelector(".chat-transcript").textContent;
    assert.match(text, /This session's start was not recorded, so there is nothing to show\./);
    assert.doesNotMatch(text, /Loading…/);
    l(ev(2, { ...agentStart, ts: 3000 }));
    render(h(SessionPane, { store, sessionKey: KEY, narrow: false }), root);
    await ticks();
    assert.doesNotMatch(root.querySelector(".chat-transcript").textContent, /not recorded/, "the line goes once the session forms");
});

// --- a session whose first event did not come ---

for (const [name, answer, more] of [
    ["the runtime cannot be reached", { ok: false, error: { code: "unavailable", message: "Work laptop is offline" } }, true],
    ["the history ends without a start", { ok: true, data: { session: ID, epoch: "e1", events: [], from: 5, more: false, truncated: true } }, false],
]) {
    test(`a tail with no start, shown: ${name}, and the pane says which`, async (t) => {
        const { SessionPane } = await import("../src/chat/chat-app.tsx");
        const { host, store } = world(t);
        host.send = async () => answer;
        store.open(KEY);
        host.subs[0].listener(ev(1, { kind: "agent-step", id: "aaaa0001", ts: 1001, save: true, session: { hash: "aaaa0001", turn: 6 }, step: 6, seq: 6, tool: "exec", arguments: { js: "1" }, result: "r6" }));
        host.subs[0].listener({ ...backfilled, cursor: 1, from: 5 });
        for (let i = 0; i < 10; i++) await ticks();
        const root = mount(h(SessionPane, { store, sessionKey: KEY, narrow: false }));
        await ticks();
        const pane = root.querySelector(".chat-transcript");
        assert.doesNotMatch(pane.textContent, /Loading/);
        if (more) {
            assert.match(pane.textContent, /Earlier events could not be loaded: Work laptop is offline/);
            assert.equal(pane.querySelector(".chat-earlier-retry").textContent, "Try again");
            assert.doesNotMatch(pane.textContent, /not recorded/, "the start is not lost, only out of reach");
        } else assert.match(pane.textContent, /This session's start was not recorded, so there is nothing to show\./);
    });
}

// --- a `reset` on a session that is on screen: the old transcript stays until the new one is all here, then one swap ---

const stp = (seq, over = {}) => ({ kind: "agent-step", id: "aaaa0001", ts: 1000 + seq, save: true, session: { hash: "aaaa0001", turn: seq }, step: seq, seq, tool: "exec", arguments: { js: "1" }, result: `r${seq}`, ...over });
const say = (at, text) => ({ kind: "agent-say", id: "aaaa0001", ts: 1000 + at + 0.5, save: true, session: { hash: "aaaa0001", turn: at }, text });
const evp = (epoch, cursor, event, pos) => ({ type: "event", v: SESSION_CONTRACT_VERSION, session: ID, epoch, cursor, event, ...(pos === undefined ? {} : { pos }) });
const resetTo = (epoch) => ({ type: "reset", session: ID, epoch });
const done = (epoch, over = {}) => ({ type: "backfilled", session: ID, epoch, cursor: 99, truncated: false, from: 0, ...over });
const reduced = () => JSON.stringify(sessionMap.get(KEY));
const seqs = () => sessionMap.get(KEY)?.steps.map((s) => s.seq);
const OLD = [agentStart, stp(1), stp(2), say(2, "old words"), stp(3)];

/** an open session on screen holding `events` under epoch e1 */
function onScreen(t, events = OLD, opts) {
    const w = world(t, opts);
    w.store.open(KEY);
    w.l = w.host.subs[0].listener;
    events.forEach((e, i) => w.l(evp("e1", i + 1, e, i)));
    w.l(done("e1"));
    return w;
}
/** what a store that never held anything reduces those events to */
function direct(t, events) {
    const w = world(t);
    w.store.open(KEY);
    events.forEach((e, i) => w.host.subs[0].listener(evp("e2", i + 1, e, i)));
    w.host.subs[0].listener(done("e2"));
    const out = reduced();
    w.store.dispose();
    return out;
}
// A new history that is shorter, without step 2, with one new step and one say.
const NEW = [agentStart, stp(1), say(1, "new words"), stp(3, { result: "changed" }), stp(4)];

test("reset on screen: the old transcript stays, untouched, until `backfilled`; the swap is what a direct rebuild gives", (t) => {
    const want = direct(t, NEW);
    const { store, l } = onScreen(t);
    const old = sessionMap.get(KEY), was = reduced();
    l(resetTo("e2"));
    NEW.forEach((e, i) => {
        l(evp("e2", i + 1, e, i));
        assert.equal(sessionMap.get(KEY), old, "the same reduced session is drawn");
        assert.equal(reduced(), was, "nothing of the new history is in it yet");
        assert.equal(store.loaded.value.has(KEY), true, "so the pane never goes back to Loading…");
    });
    l(done("e2"));
    assert.equal(reduced(), want);
    assert.deepEqual(seqs(), [1, 3, 4], "the removed step is gone and none is doubled");
    assert.deepEqual(sessionMap.get(KEY).says.map((s) => s.text), ["new words"]);
    // And the feed is the new history's: a live event is appended to it.
    l(evp("e2", 50, stp(5), 5));
    assert.deepEqual(seqs(), [1, 3, 4, 5]);
});

test("reset on screen: live events between `reset` and `backfilled` are applied in order at the swap, an approval's answer too", (t) => {
    const asking = stp(4, { pending: true, awaitingApproval: true, result: undefined });
    const events = [...OLD, asking];
    const { store, l } = onScreen(t, events);
    l(resetTo("e2"));
    events.forEach((e, i) => l(evp("e2", i + 1, e, i)));
    // Raised and answered while the history was still coming.
    l(evp("e2", 20, stp(4, { approval: "approved", result: "ran" }), 6));
    l(evp("e2", 21, say(4, "and then"), 7));
    l(evp("e2", 22, stp(5, { pending: true, awaitingApproval: true, result: undefined }), 8));
    l(done("e2"));
    const s = sessionMap.get(KEY);
    assert.deepEqual(seqs(), [1, 2, 3, 4, 5]);
    assert.equal(s.steps[3].result, "ran");
    assert.equal(!!s.steps[3].awaitingApproval, false);
    assert.equal(s.steps[4].awaitingApproval, true);
    assert.deepEqual(s.says.map((x) => x.text), ["old words", "and then"]);
    store.dispose();
});

test("reset on screen: an answer the runtime did not take is forgotten at the swap, so its controls come back; one it took is kept", (t) => {
    const nested = (id, state = "pending") => ({ id, kind: "sh", state, facts: {} });
    const wait = (seq, o = {}) => stp(seq, { pending: true, awaitingApproval: true, result: undefined, ...o });
    const events = [agentStart, wait(1), wait(2), wait(3, { awaitingApproval: undefined, asks: [nested("a1"), nested("a2")] })];
    const { l } = onScreen(t, events);
    const mine = [stepKey(KEY, 1), stepKey(KEY, 2), askKey(KEY, 3, "a1"), askKey(KEY, 3, "a2")], other = stepKey("laptop:aaaa0002", 1);
    decidedSteps.clear();
    for (const k of [...mine, other]) decidedSteps.add(k);
    l(resetTo("e2"));
    // The new history: the answers to step 2 and to a2 arrived, those to step 1 and to a1 did not.
    [agentStart, wait(1), stp(2, { approval: "approved", result: "ran" }), wait(3, { awaitingApproval: undefined, asks: [nested("a1"), nested("a2", "approved")] })]
        .forEach((e, i) => l(evp("e2", i + 1, e, i)));
    assert.deepEqual([...decidedSteps], [...mine, other], "nothing is forgotten while the history is still coming");
    l(done("e2"));
    assert.deepEqual([...decidedSteps].sort(), [mine[1], mine[3], other].sort());
    decidedSteps.clear();
});

test("reset on screen: a second `reset` drops what the first one sent", (t) => {
    const want = direct(t, NEW);
    const { l } = onScreen(t);
    l(resetTo("e2"));
    l(evp("e2", 1, agentStart, 0));
    l(evp("e2", 2, stp(9), 1));
    l(resetTo("e3"));
    NEW.forEach((e, i) => l(evp("e3", i + 1, e, i)));
    l(done("e3"));
    assert.equal(reduced(), want);
});

test("reset on screen: a subscription made again mid-rebuild, from the feed's position, keeps what was held", (t) => {
    const want = direct(t, NEW);
    const { host, store, l } = onScreen(t);
    l(resetTo("e2"));
    NEW.slice(0, 3).forEach((e, i) => l(evp("e2", i + 1, e, i)));
    store.retry(KEY);
    assert.deepEqual(host.subs[1].opts, { since: { epoch: "e2", cursor: 3 } });
    NEW.slice(3).forEach((e, i) => host.subs[1].listener(evp("e2", i + 4, e, i + 3)));
    host.subs[1].listener(done("e2", { from: undefined }));
    assert.equal(reduced(), want);
});

test("reset on screen: `gone` mid-rebuild removes the session and nothing held comes back", (t) => {
    const { store, l } = onScreen(t);
    l(resetTo("e2"));
    l(evp("e2", 1, agentStart, 0));
    l({ type: "gone", session: ID });
    assert.equal(sessionMap.has(KEY), false);
    t.mock.timers.tick(WAIT_SILENT_MS * 2);
    assert.equal(sessionMap.has(KEY), false, "no ceiling is left to draw it again");
    assert.equal(store.openKey.value, null);
});

test("reset on screen: leaving mid-rebuild drops both histories, and the next open starts fresh with no turn doubled", (t) => {
    const want = direct(t, NEW);
    const { host, store, l } = onScreen(t);
    l(resetTo("e2"));
    l(evp("e2", 1, agentStart, 0));
    store.close();
    t.mock.timers.tick(WAIT_SILENT_MS * 2);
    assert.equal(sessionMap.has(KEY), false);
    store.open(KEY);
    assert.equal(host.subs[1].opts, undefined, "not a resume: there is no transcript to add to");
    NEW.forEach((e, i) => host.subs[1].listener(evp("e2", i + 1, e, i)));
    host.subs[1].listener(done("e2"));
    assert.equal(reduced(), want);
});

test("reset on screen: no `backfilled` swaps after a silence of the loading ceiling, and later events apply as they come", (t) => {
    const { l } = onScreen(t);
    l(resetTo("e2"));
    l(evp("e2", 1, agentStart, 0));
    l(evp("e2", 2, stp(7), 1));
    t.mock.timers.tick(WAIT_SLOW_MS - 1);
    assert.deepEqual(seqs(), [1, 2, 3]);
    t.mock.timers.tick(1);
    assert.deepEqual(seqs(), [7]);
    l(evp("e2", 3, stp(8), 2));
    assert.deepEqual(seqs(), [7, 8]);
});

test("reset on screen: events that never stop and no `backfilled` swap at the silent bound all the same", (t) => {
    const { l } = onScreen(t);
    l(resetTo("e2"));
    l(evp("e2", 1, agentStart, 0));
    let n = 1;
    for (let at = 0; at + 1000 < WAIT_SILENT_MS; at += 1000) {
        t.mock.timers.tick(1000);
        l(evp("e2", ++n, stp(10 + n), n));
        assert.deepEqual(seqs(), [1, 2, 3], `held at ${at + 1000} ms`);
    }
    t.mock.timers.tick(1000);
    assert.equal(seqs()[0], 12, "the new history is drawn");
});

test("reset on screen: a `reset` with nothing after it keeps what is shown, however long, and so does a history lost before any of it came", (t) => {
    const { store, l } = onScreen(t);
    const was = reduced();
    l(resetTo("e2"));
    t.mock.timers.tick(WAIT_SILENT_MS * 2);
    assert.equal(reduced(), was);
    l(done("e3", { truncated: true }));
    assert.equal(reduced(), was);
    assert.equal(store.truncated.value.has(KEY), true);
    l(evp("e3", 1, stp(4), 4));
    assert.deepEqual(seqs(), [1, 2, 3, 4], "and the live events after it are appended");
});

test("reset on screen: nothing pages back while the history is being replaced, and the paging state is the new history's after it", async (t) => {
    const w = world(t);
    w.store.open(KEY);
    const l = w.host.subs[0].listener;
    l(evp("e1", 1, agentStart, 0));
    l(evp("e1", 2, stp(5), 5));
    l(done("e1", { from: 5 }));
    assert.equal(w.store.earlier.value.get(KEY)?.from, 5);
    l(resetTo("e2"));
    l(evp("e2", 1, agentStart, 0));
    const sent = w.host.sent.length;
    await w.store.loadEarlier(KEY);
    assert.equal(w.host.sent.length, sent, "no page is asked for at a position in the old history");
    l(evp("e2", 2, stp(8), 8));
    l(done("e2", { from: 8 }));
    assert.equal(w.store.earlier.value.get(KEY)?.from, 8);
    assert.deepEqual(seqs(), [8]);
});

test("reset on screen: the phone's copy is never the old history with the new position, and after the swap it is only the new", async (t) => {
    const saved = [];
    const cache = { load: async () => null, save: async (s) => { saved.push(structuredClone(s)); }, drop: async () => {}, clear: async () => {} };
    const w = world(t, { cache });
    w.store.open(KEY);
    await ticks();
    const l = w.host.subs[0].listener;
    OLD.forEach((e, i) => l(evp("e1", i + 1, e, i)));
    l(done("e1"));
    l(resetTo("e2"));   // with the old history's save still pending
    l(evp("e2", 1, agentStart, 0));
    t.mock.timers.tick(1000);
    assert.equal(saved.length, 0);
    l(evp("e2", 2, stp(8), 1));
    l(done("e2"));
    t.mock.timers.tick(1000);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].feed.epoch, "e2");
    assert.deepEqual(saved[0].events.map((x) => x.event.seq ?? x.event.kind), ["agent", 8]);
});

test("reset before anything is on screen: as ever, not loaded until `backfilled`, and events apply as they come", (t) => {
    const { host, store } = world(t);
    store.open(KEY);
    const l = host.subs[0].listener;
    l(resetTo("e2"));
    l(evp("e2", 1, agentStart, 0));
    assert.equal(sessionMap.has(KEY), true);
    assert.equal(store.loaded.value.has(KEY), false);
    l(done("e2"));
    assert.equal(store.loaded.value.has(KEY), true);
});
