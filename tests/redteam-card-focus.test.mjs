// redteam-card-focus.test.mjs — what a page, a script in the corner card, or the agent's own typing must NOT get from
// the card's focus and keys (src/sidebar/card/card-acted.ts, src/sidebar/person-field.ts, src/sidebar/card-focus-gate.ts,
// src/sidebar/card/card-answers.tsx, src/sidebar/shell.ts, src/sidebar/card/hud-card.tsx): a key meant for the page
// answering the approval; the agent's input counted as the person acting in the card or using the page's field; a
// page's scripted focus and forged typing taken for the person's typing, so the card cannot come to the keyboard.
//
// The two properties: a card that takes the focus answers a key only after the person has acted in it, and a card does
// not take the focus from a field the person is typing in. Acting in the card is a trusted pointer press in it, Tab
// pressed in it, or the command shortcut (ML_OPEN_COMPOSER -> __mlSidebarComposer "key"); no other key does. The act is
// forgotten when the card loses the focus and at each new approval; Escape needs only the answers' hold. Keys and clicks
// the worker sends count neither as acting nor as the person using a field. A field that cannot be classified, a frame
// and an editable element count as the person's.
//
// Rows: A the card's keys (the built app, dist/sidebar-app.js, in the corner card's surface).
//   A1 a key on a card nobody has acted in answers nothing (Enter, Space, the keep key), and after a trusted press in it
//      Enter answers once.
//   A2 a script's own events (untrusted pointerdown, Tab, Enter, Escape, the keep key) are neither an act nor a key,
//      before or after the person acted.
//   A3 of the keys only Tab acts: a letter, Shift, a modified Tab and a repeat leave the next Enter unanswered; Tab
//      makes it answer.
//   A4 the card losing the focus forgets the act, and the focus coming back does not bring it back.
//   A5a each new approval starts over: the next gate of the run.
//   A5b each new approval starts over: the second nested ask inside one step.
//   A6 the command shortcut brings the person to the card and answers nothing itself; Enter then answers. Under the
//      worker's hold the shortcut acts nothing and is not kept after the hold ends.
//   A7 the worker's hold on the card: a press or Tab in it while held is no act, and none is kept after the hold ends;
//      a fresh press then answers.
//   A8 Escape needs only the answers' hold: once it is over Escape refuses on a card nobody acted in, while Enter
//      still answers nothing there.
//   A9 the files-edit ask card (a model's delete of an attached file): a key on it answers nothing until the person
//      acted in it; after a trusted press in it Enter answers that ask once.
//   A10 each next files-edit ask starts over: the second nested ask inside one step.
//   A11 Escape needs only the answers' hold on a files-edit ask card: it refuses on one nobody acted in, while Enter
//      still answers nothing there.
// B the person's field (the built content.js and sidebar-shell.js on a page, the app's host port played by the row).
//   B1 the person typing in a text field keeps the focus when the card asks for it, and the end of the approval moves
//      no focus.
//   B2 the person's press that moves the focus into a field makes it theirs before the first letter.
//   B3 a frame, an editable element, an input of a kind not known here and a custom element count as the person's.
//   B4 a page's scripted focus with forged events is no person's typing: the card's ask is followed.
//   B5 a button, a link and a checkbox are no field: the card's ask is followed after the person used one.
//   B6 the worker's trusted events in a field under its hold are not the person's, so the card may still ask once the
//      hold ends; and the hold's word to the card is sent at its start and lifted at its end.
//   B7 two holds in one tab send the word once and lift it once; a port from a frame (a content script) or another
//      extension, or the worker's under another name, sends it nothing and holds nothing.
//   B8 the person's own Steer still takes the focus from a field they used.
//   B9 the focus ask for a files-edit ask card names that ask: the shell keeps the focus in a field the person is
//      typing in.
//
// Not a row here, and why: a key pressed in the page reaches the card only when its frame has the focus (the browser
// moves the focus; tests/e2e/card-focus.spec.mjs); a page's look-alike host message (__mlSidebarComposer "key",
// __mlCardInputHeld) does not reach the card on a web page, where the host's messages come over the shell's private
// port (parent-channel.ts; tests/review-look.test.mjs).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import { JSDOM } from "jsdom";
import { T, ui, STEP, GRANTS, shAsk, keydown, until, approval, turns, fire } from "./trusted-window-ui-harness.mjs";
import { sameNode } from "./same-node.mjs";

const require = createRequire(import.meta.url);
const { closeSidebarWorlds, FakeMessageChannel, FakeMessageEvent } = require("./helpers");
const { agentStart, agentStep, actInCard, untilUnheld } = require("./sidebar-helpers");
after(closeSidebarWorlds);

const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const APPROVALS = (u) => u.toHost("approval").map((m) => [m.hash, m.seq, m.decision, !!m.persist]);
const OVER = { ...STEP, pending: false, awaitingApproval: false, approved: true, result: "ok" };
const FILES_ID = `a${"1".repeat(24)}`;
const FILES_FACTS = { op: "delete", path: "attached/f1/2026-12-quarterly-report.xlsx", exists: true, size: 2483200, attachedAt: "2026-12-14T09:12:00Z", referenced: true };
const filesAsk = (id = FILES_ID, state = "pending") => ({ id, kind: "files-edit", facts: FILES_FACTS, state, raisedAt: 1000 });

// --- A: a card that took the focus answers a key only once the person acted in it ---

/** The card with one run of the person's waiting at a gate, its answers open, nothing posted yet. */
async function waiting(step = STEP) {
    const u = await ui({ card: true });
    await u.w.dispatch(agentStart("g1", "do it"));
    await u.w.dispatch({ kind: "agent-person", id: "g1", ts: Date.now(), save: false, session: { hash: "g1", turn: 0 } });
    await u.w.dispatch(agentStep("g1", 1, step));
    await u.w.flush();
    await untilUnheld(u.doc);
    assert.ok(u.$(".card-app .appr-btn"), "control: the card's answers are drawn");
    u.doc.activeElement?.blur?.();   // no control of the card has the focus: the key goes to the card's own window
    u.posted.length = 0;
    return u;
}

/** A person's key on the card, with no control focused. */
const press = async (u, key, init = {}) => { keydown(u.win, u.doc.body, key, init); await u.w.flush(); };

/** A person's pointer pressed in the card, on `el` (by default the card's own text). */
const pressIn = async (u, el = u.$(".card-app .card-body") ?? u.$(".card-app") ?? u.doc.body) => {
    assert.ok(el, "the card is drawn");
    fire(el, new u.win.MouseEvent("pointerdown", { bubbles: true, cancelable: true, detail: 1 }));
    await u.w.flush();
};

test("A1: a key on a card nobody has acted in answers nothing; after a trusted press in it Enter answers once", T, async () => {
    const u = await waiting({ ...STEP, ...GRANTS });
    for (const [key, how] of [["Enter", {}], [" ", {}], ["k", { metaKey: true }], ["k", { ctrlKey: true }]]) {
        await press(u, key, how);
        assert.equal(u.toHost("approval").length, 0, `${JSON.stringify(key)} answered a card nobody has acted in`);
    }
    await actInCard(u.win);
    await press(u, "Enter");
    assert.deepEqual(APPROVALS(u), [["g1", 0, true, false]], "control: the person's press, then Enter, answers once");
    u.win.close();
});

test("A2: a script's own events are neither an act nor a key, before or after the person acted", T, async () => {
    const u = await waiting({ ...STEP, ...GRANTS });
    const body = u.$(".card-app .card-body");
    body.dispatchEvent(new u.win.MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    body.dispatchEvent(new u.win.KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    await press(u, "Enter");
    assert.equal(u.toHost("approval").length, 0, "a script's pointerdown and Tab acted, and Enter answered");
    const forged = (key, init = {}) => u.doc.body.dispatchEvent(new u.win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
    forged("Enter"); forged("Escape"); forged("k", { metaKey: true });
    await u.w.flush();
    assert.equal(u.toHost("approval").length, 0, "a script's key answered the approval");
    await pressIn(u);
    forged("Enter"); forged("Escape"); forged("k", { metaKey: true });
    await u.w.flush();
    assert.equal(u.toHost("approval").length, 0, "a script's key answered the approval after the person acted");
    await press(u, "Enter");
    assert.deepEqual(APPROVALS(u), [["g1", 0, true, false]], "control: the person's own Enter answers once the person acted");
    u.win.close();
});

test("A3: of the keys only Tab acts: a letter, Shift, a modified Tab and a repeat leave the next Enter unanswered; Tab makes it answer", T, async () => {
    const u = await waiting();
    for (const [key, init] of [["a", {}], ["Shift", {}], ["Tab", { ctrlKey: true }], ["Tab", { altKey: true }], ["Tab", { metaKey: true }], ["Enter", { repeat: true }]]) {
        await press(u, key, init);
        await press(u, "Enter");
        assert.equal(u.toHost("approval").length, 0, `${JSON.stringify(key)} acted, and the next Enter answered`);
    }
    await press(u, "Tab");
    await press(u, "Enter");
    assert.deepEqual(APPROVALS(u), [["g1", 0, true, false]], "control: Tab acted, and Enter answered once");
    u.win.close();
});

test("A4: the card losing the focus forgets the act, and the focus coming back does not bring it back", T, async () => {
    const u = await waiting();
    await pressIn(u);
    u.win.dispatchEvent(new u.win.Event("blur"));
    await press(u, "Enter");
    assert.equal(u.toHost("approval").length, 0, "the act survived the card losing the focus");
    u.win.dispatchEvent(new u.win.Event("focus"));
    await press(u, "Enter");
    assert.equal(u.toHost("approval").length, 0, "the focus coming back brought the act back");
    await pressIn(u);
    await press(u, "Enter");
    assert.deepEqual(APPROVALS(u), [["g1", 0, true, false]], "control: a fresh press in the card, then Enter, answers once");
    u.win.close();
});

test("A5a: each new approval starts over: the next gate of the run", T, async () => {
    const u = await waiting();
    await pressIn(u);
    await press(u, "Enter");
    await until(() => approval(u), "the answer to the first approval");
    assert.deepEqual(APPROVALS(u), [["g1", 0, true, false]]);
    u.posted.length = 0;
    await u.w.dispatch(agentStep("g1", 1, { ...OVER, seq: 0 }));
    await u.w.dispatch(agentStep("g1", 2, { ...STEP, seq: 1 }));
    await u.w.flush();
    await untilUnheld(u.doc);
    assert.ok(u.$(".card-app .appr-btn"), "control: the card draws the next approval's answers");
    await press(u, "Enter");
    assert.equal(u.toHost("approval").length, 0, "the act for the first approval answered the next one");
    await pressIn(u);
    await press(u, "Enter");
    assert.deepEqual(APPROVALS(u), [["g1", 1, true, false]], "control: a fresh press, then Enter, answers the next approval once");
    u.win.close();
});

test("A5b: each new approval starts over: the second nested ask inside one step", T, async () => {
    const u = await ui({ card: true });
    const ask = (n, state) => shAsk({ id: `a${String(n).repeat(24)}`, state });
    const step = async (...asks) => { await u.w.dispatch(agentStep("n1", 1, { seq: 1, tool: "exec", arguments: { js: "x" }, pending: true, asks })); await u.w.flush(); };
    await u.w.dispatch(agentStart("n1", "do it"));
    await u.w.dispatch({ kind: "agent-person", id: "n1", ts: Date.now(), save: false, session: { hash: "n1", turn: 0 } });
    await step(ask(1, "pending"));
    await untilUnheld(u.doc);
    u.doc.activeElement?.blur?.();
    u.posted.length = 0;
    await pressIn(u);
    await press(u, "Enter");
    const first = await until(() => approval(u), "the answer to the first ask");
    assert.deepEqual([first.hash, first.seq, first.decision], ["n1", 1, true], "control: the press, then Enter, answered the first ask");
    u.posted.length = 0;
    await step(ask(1, "approved"), ask(2, "pending"));
    await untilUnheld(u.doc);
    await press(u, "Enter");
    assert.equal(u.toHost("approval").length, 0, "the act for the first ask answered the second ask of the same step");
    await pressIn(u);
    await press(u, "Enter");
    assert.deepEqual(u.toHost("approval").map((m) => [m.hash, m.seq, m.decision]), [["n1", 1, true]], "control: a fresh press, then Enter, answers the second ask once");
    u.win.close();
});

test("A6: the command shortcut brings the person to the card and answers nothing; Enter then answers; under the worker's hold it acts nothing", T, async () => {
    const u = await waiting();
    await u.w.raw({ __mlSidebarComposer: "key" });
    await u.w.flush();
    assert.equal(u.toHost("approval").length, 0, "the shortcut answered the approval");
    assert.ok(u.posted.some((m) => m.__mlSidebarCardFocus === true), "the shortcut did not bring the person to the card");
    await press(u, "Enter");
    assert.deepEqual(APPROVALS(u), [["g1", 0, true, false]], "Enter after the shortcut did not answer once");
    u.win.close();
    const h = await waiting();
    await h.w.raw({ __mlCardInputHeld: true });
    await h.w.flush();
    await h.w.raw({ __mlSidebarComposer: "key" });
    await h.w.flush();
    await press(h, "Enter");
    assert.equal(h.toHost("approval").length, 0, "Enter answered under the hold");
    await h.w.raw({ __mlCardInputHeld: false });
    await h.w.flush();
    await press(h, "Enter");
    assert.equal(h.toHost("approval").length, 0, "the shortcut under the hold acted, and the act was kept after the hold");
    await pressIn(h);
    await press(h, "Enter");
    assert.deepEqual(APPROVALS(h), [["g1", 0, true, false]], "control: a fresh press once the hold is over, then Enter, answers once");
    h.win.close();
});

test("A7: the worker's hold on the card: a press or Tab in it while held is no act, and none is kept after the hold ends", T, async () => {
    const u = await waiting();
    await u.w.raw({ __mlCardInputHeld: true });
    await u.w.flush();
    await pressIn(u);
    await press(u, "Tab");
    await press(u, "Enter");
    assert.equal(u.toHost("approval").length, 0, "a press or Tab under the hold acted, or Enter answered under it");
    await u.w.raw({ __mlCardInputHeld: false });
    await u.w.flush();
    await press(u, "Enter");
    assert.equal(u.toHost("approval").length, 0, "the press under the hold was kept after it ended");
    await pressIn(u);
    await press(u, "Enter");
    assert.deepEqual(APPROVALS(u), [["g1", 0, true, false]], "control: a fresh press once the hold is over, then Enter, answers once");
    u.win.close();
});

test("A8: Escape needs only the answers' hold: it refuses on a card nobody acted in, while Enter still answers nothing there", T, async () => {
    const u = await waiting();
    await press(u, "Enter");
    assert.equal(u.toHost("approval").length, 0, "Enter answered a card nobody acted in");
    await press(u, "Escape");
    await until(() => approval(u), "Escape's answer");
    assert.deepEqual(APPROVALS(u), [["g1", 0, false, false]], "Escape refuses once the hold is over, with no act needed");
    u.win.close();
});

/** The corner card showing a run whose running step carries these files-edit asks, nothing posted yet. */
async function filesWaiting(...asks) {
    const u = await ui({ card: true });
    await u.w.dispatch(agentStart("f1", "do it"));
    await u.w.dispatch({ kind: "agent-person", id: "f1", ts: Date.now(), save: false, session: { hash: "f1", turn: 0 } });
    const step = async (...as) => {
        await u.w.dispatch(agentStep("f1", 1, { seq: 1, tool: "exec", arguments: { js: "x" }, pending: true, asks: as }));
        await u.w.flush();
    };
    await step(...asks);
    await untilUnheld(u.doc);
    const card = u.$(".card-app .astep-approve.ask");
    assert.ok(card && card.querySelector(".appr-btn"), "control: the files-edit ask card's answers are drawn");
    assert.ok(/delete/.test(card.textContent), "control: the card is the delete card");
    u.doc.activeElement?.blur?.();   // no control of the card has the focus: the key goes to the card's own window
    u.posted.length = 0;
    return { u, step };
}

test("A9: a files-edit ask card in the corner card: a key on it answers nothing until the person acted in it; after a trusted press in it Enter answers that ask once", T, async () => {
    const { u } = await filesWaiting(filesAsk());
    for (const [key, how] of [["Enter", {}], [" ", {}], ["k", { metaKey: true }]]) {
        await press(u, key, how);
        assert.equal(u.toHost("approval").length, 0, `${JSON.stringify(key)} answered a files-edit ask card nobody has acted in`);
    }
    await pressIn(u);
    await press(u, "Enter");
    assert.deepEqual(u.toHost("approval").map((m) => [m.hash, m.seq, m.decision, m.ask]), [["f1", 1, true, FILES_ID]], "control: the person's press, then Enter, answers the files-edit ask once");
    u.win.close();
});

test("A10: each next files-edit ask starts over: the second nested ask inside one step", T, async () => {
    const second = `a${"2".repeat(24)}`;
    const { u, step } = await filesWaiting(filesAsk());
    await pressIn(u);
    await press(u, "Enter");
    const first = await until(() => approval(u), "the answer to the first files-edit ask");
    assert.deepEqual([first.hash, first.seq, first.decision, first.ask], ["f1", 1, true, FILES_ID], "control: the press, then Enter, answered the first files-edit ask");
    u.posted.length = 0;
    await step(filesAsk(FILES_ID, "approved"), filesAsk(second, "pending"));
    await untilUnheld(u.doc);
    await press(u, "Enter");
    assert.equal(u.toHost("approval").length, 0, "the act for the first files-edit ask answered the second one of the same step");
    await pressIn(u);
    await press(u, "Enter");
    assert.deepEqual(u.toHost("approval").map((m) => [m.hash, m.seq, m.decision, m.ask]), [["f1", 1, true, second]], "control: a fresh press, then Enter, answers the second files-edit ask once");
    u.win.close();
});

test("A11: Escape needs only the answers' hold on a files-edit ask card: it refuses on one nobody acted in, while Enter still answers nothing there", T, async () => {
    const { u } = await filesWaiting(filesAsk());
    await press(u, "Enter");
    assert.equal(u.toHost("approval").length, 0, "Enter answered a files-edit ask card nobody acted in");
    await press(u, "Escape");
    await until(() => approval(u), "Escape's answer");
    assert.deepEqual(u.toHost("approval").map((m) => [m.hash, m.seq, m.decision, m.ask]), [["f1", 1, false, FILES_ID]], "Escape refuses the files-edit ask once the hold is over, with no act needed");
    u.win.close();
});

// --- B: a card does not take the focus from a field the person is typing in ---

const HOLD = "ml-card-focus-hold";
const WORKER = { id: "test" };   // this extension, no tab: what the browser stamps on a port from the worker

/**
 * The BUILT content.js and sidebar-shell.js on a page, with the card's frame open and its app's port taken. The same
 * harness as tests/card-focus-hold.test.mjs, with the native focus of an iframe counted.
 */
async function shell() {
    const dom = new JSDOM("<!doctype html><html><head></head><body><input id=f><input id=g></body></html>", { url: "https://allowed.example/", runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window, listeners = [], connects = [], offered = [], toApp = [], page = [], posts = [];
    let focused = 0, frame = null;
    Object.defineProperty(w.HTMLIFrameElement.prototype, "contentWindow", { configurable: true,
        get() { return { postMessage: (m, _o, ports) => { if (m?.__mlHostPort) offered.push(ports[0]); } }; } });
    const focusFrame = w.HTMLElement.prototype.focus;
    w.HTMLIFrameElement.prototype.focus = function () { focused++; frame = this; focusFrame.call(this); };
    w.chrome = {
        runtime: {
            id: "test", getURL: (p) => `chrome-extension://test/${p}`, lastError: undefined,
            sendMessage: (m, cb) => { const a = m?.type === "CONTENT_READY" ? { open: true, adopt: [] } : undefined; if (cb) queueMicrotask(() => cb(a)); return Promise.resolve(a); },
            onMessage: { addListener: (f) => listeners.push(f) }, onConnect: { addListener: (f) => connects.push(f) },
            connect: () => ({ onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {}, disconnect() {} }),
        },
        storage: {
            sync: { get: (d, cb) => { const r = { ...d, debugMode: "devtools", agentHudInDevtools: true }; if (cb) cb(r); return Promise.resolve(r); }, set: () => Promise.resolve() },
            local: { get: (d, cb) => { if (cb) cb(d || {}); return Promise.resolve(d || {}); }, set: () => Promise.resolve(), remove: () => Promise.resolve() },
            onChanged: { addListener() {} },
        },
        dom: { openOrClosedShadowRoot: () => null },
    };
    w.MessageChannel = FakeMessageChannel;
    w.MessageEvent = FakeMessageEvent;
    if (!w.matchMedia) w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    w.addEventListener("message", (e) => posts.push(e.data));
    w.eval(fs.readFileSync(new URL("../dist/content.js", import.meta.url), "utf8"));
    w.eval(fs.readFileSync(new URL("../dist/sidebar-shell.js", import.meta.url), "utf8"));
    const pagePort = { postMessage: (m) => page.push(m), onmessage: null, close() {} };
    const handOff = new w.Event("ml-page-port");
    Object.defineProperty(handOff, "ports", { value: [pagePort] });
    w.dispatchEvent(handOff);
    await turns(20);
    for (const f of listeners) f({ type: "ML_OPEN_COMPOSER" }, WORKER, () => {});
    await turns();
    for (const f of listeners) f({ type: "ML_HOST_HELLO", nonce: "n1" }, { id: "test", url: "chrome-extension://test/sidebar.html" }, () => {});
    await turns();
    const app = offered.at(-1);
    app.onmessage = (m) => toApp.push(m.data);
    app.postMessage({ __mlPortAck: "n1" });
    await turns();
    toApp.length = page.length = posts.length = 0;
    return {
        w, toApp, page, posts, pagePort,
        /** A port `sender` opens to this tab; `answered` is what the shell posted on it. */
        connect(sender = WORKER, name = HOLD) {
            const gone = [], answered = [];
            const port = { name, sender, onMessage: { addListener() {} }, onDisconnect: { addListener: (f) => gone.push(f) }, postMessage: (m) => answered.push(plain(m)), disconnect() {} };
            for (const f of connects) f(port);
            return { answered, end: () => { for (const f of gone) f(port); } };
        },
        /** The app asks for the focus: "approval" is the card's own ask, `true` a person's Steer. Returns how often the frame took it. */
        ask: async (why = "approval", seq = 1, of) => { const was = focused; app.postMessage({ __mlSidebarCardFocus: why, ...(why === "approval" ? { of: of ?? `h1:${seq}` } : {}) }); await turns(); return focused - was; },
        /** Focuses the page's own field `id`. */
        inField: (id) => { w.document.getElementById(id).focus(); assert.equal(w.document.activeElement.id, id); },
        /** What has the page's focus: a field's id, or the card's host. */
        at: () => w.document.activeElement?.id || w.document.activeElement?.localName,
        /** The card's approval ended; `used` is whether the card saw a key or the pointer while it waited. */
        ended: async (used = false, own = false) => { app.postMessage({ __mlSidebarCardDone: { used, own } }); await turns(); },
        close: () => w.close(),
    };
}

/** The words the shell sent the card about the worker's hold on it. */
const heldWords = (s) => plain(s.toApp.filter((m) => typeof m.__mlCardInputHeld === "boolean").map((m) => m.__mlCardInputHeld));

test("B1: the person typing in a text field keeps the focus when the card asks for it, and the end of the approval moves no focus", T, async () => {
    const s = await shell();
    const f = s.w.document.getElementById("f");
    s.inField("f");
    fire(f, new s.w.KeyboardEvent("keydown", { key: "a", bubbles: true }));
    assert.equal(await s.ask(), 0, "the card took the focus from the field the person is typing in");
    assert.equal(await s.ask("approval", 2), 0, "a second ask took it");
    assert.equal(s.at(), "f", "the focus left the field");
    await s.ended();
    assert.equal(s.at(), "f", "the end of the approval moved the focus");
    s.close();
});

test("B2: the person's press that moves the focus into a field makes it theirs before the first letter", T, async () => {
    const s = await shell();
    const f = s.w.document.getElementById("f");
    fire(f, new s.w.MouseEvent("pointerdown", { bubbles: true, cancelable: true, detail: 1 }));
    s.inField("f");
    fire(f, new s.w.FocusEvent("focusin", { bubbles: true }));
    assert.equal(await s.ask(), 0, "the card took the focus from the field the person's press went into");
    s.close();
});

const SHAPES = {
    "a frame": (doc) => { const el = doc.createElement("iframe"); el.setAttribute("tabindex", "0"); return el; },
    "an editable element": (doc) => { const el = doc.createElement("div"); el.setAttribute("contenteditable", "true"); el.setAttribute("tabindex", "0"); return el; },
    "an input of a kind not known here": (doc) => { const el = doc.createElement("input"); el.setAttribute("type", "later"); return el; },
    "a custom element": (doc) => { const el = doc.createElement("x-editor"); el.setAttribute("tabindex", "0"); return el; },
};
for (const [what, make] of Object.entries(SHAPES))
    test(`B3: ${what} counts as the person's field: the card's ask does not take the focus from it`, T, async () => {
        const s = await shell();
        const doc = s.w.document, el = make(doc);
        el.id = "shape";
        doc.body.appendChild(el);
        el.focus();
        sameNode(doc.activeElement, el, "control: the element has the focus");
        if (what !== "a frame") fire(el, new s.w.KeyboardEvent("keydown", { key: "a", bubbles: true }));   // a frame is theirs with no event at all
        assert.equal(await s.ask(), 0, `the card took the focus from ${what}`);
        s.close();
    });

test("B4: a page's scripted focus and forged events are no person's typing: the card's ask is followed", T, async () => {
    const s = await shell();
    const f = s.w.document.getElementById("f");
    s.inField("f");
    for (const ev of [new s.w.MouseEvent("pointerdown", { bubbles: true }), new s.w.FocusEvent("focusin", { bubbles: true }),
        new s.w.KeyboardEvent("keydown", { key: "a", bubbles: true }), new s.w.Event("input", { bubbles: true }),
        new s.w.KeyboardEvent("keyup", { key: "a", bubbles: true }), new s.w.MouseEvent("pointerup", { bubbles: true })])
        f.dispatchEvent(ev);
    await turns();
    assert.equal(await s.ask(), 1, "the page's forged events held the card off the field");
    s.close();
});

const NON_FIELDS = {
    "a button": (doc) => { const el = doc.createElement("button"); el.textContent = "b"; return el; },
    "a link": (doc) => { const el = doc.createElement("a"); el.href = "https://allowed.example/x"; el.textContent = "x"; return el; },
    "a checkbox": (doc) => { const el = doc.createElement("input"); el.setAttribute("type", "checkbox"); return el; },
};
for (const [what, make] of Object.entries(NON_FIELDS))
    test(`B5: ${what} is no field: the card's ask is followed after the person used it`, T, async () => {
        const s = await shell();
        const doc = s.w.document, el = make(doc);
        el.id = "nf";
        doc.body.appendChild(el);
        el.focus();
        sameNode(doc.activeElement, el, "control: it has the focus");
        fire(el, new s.w.KeyboardEvent("keydown", { key: "a", bubbles: true }));
        assert.equal(await s.ask(), 1, `the card did not take the focus from ${what}`);
        s.close();
    });

test("B6: the worker's trusted events in a field under its hold are not the person's, so the card may still ask; the hold's word to the card is sent at its start and lifted at its end", T, async () => {
    const s = await shell();
    const f = s.w.document.getElementById("f");
    s.inField("f");
    assert.deepEqual(heldWords(s), [], "control: no word before the hold");
    const h = s.connect();
    assert.deepEqual(h.answered, [{ held: true }], "control: the shell answered the hold");
    await turns();
    assert.deepEqual(heldWords(s), [true], "the card was not told the worker holds its input");
    for (const ev of [new s.w.MouseEvent("pointerdown", { bubbles: true }), new s.w.KeyboardEvent("keydown", { key: "a", bubbles: true }),
        new s.w.Event("input", { bubbles: true }), new s.w.KeyboardEvent("keyup", { key: "a", bubbles: true }), new s.w.MouseEvent("pointerup", { bubbles: true })])
        fire(f, ev);
    await turns();
    h.end();
    await turns();
    assert.deepEqual(heldWords(s), [true, false], "the hold's end did not lift the word");
    assert.equal(await s.ask(), 1, "the worker's typing in the field was taken for the person's, and the card could not ask");
    s.close();
});

test("B7: two holds in one tab send the word once and lift it once; only the worker's port with the hold's name says it", T, async () => {
    const s = await shell();
    const a = s.connect(), b = s.connect();
    await turns();
    assert.deepEqual(heldWords(s), [true], "a second hold sent the word again");
    a.end();
    await turns();
    assert.deepEqual(heldWords(s), [true], "the first hold to end lifted the word while the other held");
    b.end();
    await turns();
    assert.deepEqual(heldWords(s), [true, false], "the last hold's end did not lift the word");
    s.close();
    for (const [what, sender, name] of [["a frame (a content script)", { id: "test", tab: { id: 9 } }], ["another extension", { id: "other" }], ["the worker under another name", WORKER, "other"]]) {
        const t = await shell();
        const port = t.connect(sender, name);
        await turns();
        assert.deepEqual(port.answered, [], `the shell answered a port from ${what}`);
        assert.deepEqual(heldWords(t), [], `a port from ${what} told the card its input is held`);
        assert.equal(await t.ask(), 1, `a port from ${what} held the card`);
        t.close();
    }
});

test("B8: the person's own Steer still takes the focus from a field they used", T, async () => {
    const s = await shell();
    const f = s.w.document.getElementById("f");
    s.inField("f");
    fire(f, new s.w.KeyboardEvent("keydown", { key: "a", bubbles: true }));
    assert.equal(await s.ask(true), 1, "the person's own request for the card was refused");
    assert.equal(s.at(), "ml-sb-card");
    s.close();
});

test("B9: the focus ask for a files-edit ask card names that ask: the shell keeps the focus in a field the person is typing in", T, async () => {
    const s = await shell();
    const f = s.w.document.getElementById("f");
    s.inField("f");
    fire(f, new s.w.KeyboardEvent("keydown", { key: "a", bubbles: true }));
    assert.equal(await s.ask("approval", 1, `h1:1#${FILES_ID}`), 0, "the card took the focus from the field the person is typing in when a files-edit ask asked for it");
    assert.equal(s.at(), "f", "the focus left the field");
    s.close();
});
