// card-focus-hold.test.mjs — while the worker sends a trusted click or type, an approval card that appears does not take the keyboard from the page: the worker's hold, and what the shell and the card do under it. And when a card that took it gives it back.
//
// The worker's half runs the built bundle in node:vm (`wireRun`) with a row playing the tab. The shell's half is the BUILT
// content.js and sidebar-shell.js in jsdom, the card's the BUILT sidebar-app.js. A real page, card and keyboard:
// tests/e2e/trusted-typing.spec.mjs (the hold) and tests/e2e/focus-restore.spec.mjs (the give-back).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import tsMorphCommon from "@ts-morph/common";
import { wireRun, SITE } from "./ml-wire-harness.mjs";
import { T, ui, STEP, GRANTS, gated, shAsk, approval, keydown, turns, until } from "./trusted-window-ui-harness.mjs";

const require = createRequire(import.meta.url);
const { closeSidebarWorlds, FakeMessageChannel, FakeMessageEvent, loadBackground } = require("./helpers");
const { agentStart, agentStep, agentResult, actInCard } = require("./sidebar-helpers");
const { JSDOM } = require("jsdom");
const { ts } = tsMorphCommon;

after(closeSidebarWorlds);

const HOLD = "ml-card-focus-hold";
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));

// --- the worker: the hold is answered before the first event, and ends after the last ---

const TYPE = { name: "type", args: { selector: "@focus", text: "ab" } };
const TYPE_CANVAS = { name: "type", args: { selector: "canvas", text: "ab" } };
const CLICK = { name: "click", args: { selector: "canvas" } };
const SEALED_CLICK = { name: "click", args: { selector: "#h >>> button" } };
const SEALED_TYPE = { name: "type", args: { selector: "#h >>> input", text: "ab" } };
/** What the page answers each call with: that it needs the debugger. */
const REPLY = new Map([[TYPE, { result: "", cdpType: {} }], [TYPE_CANVAS, { result: "", cdpType: { x: 50, y: 60 } }], [CLICK, { result: "", cdpClick: { x: 50, y: 60 } }],
    [SEALED_CLICK, { result: "", cdpShadowClick: { selector: "#h >>> button", index: 0 } }], [SEALED_TYPE, { result: "", cdpType: { selector: "#h >>> input", index: 0 } }]]);

/**
 * A person's run that makes `call`, in a tab whose shell is played by `tab(port, order)`.
 * `order` is what crossed the port and what input was sent, in one order. `focus(n)` is the n-th read of where the keyboard
 * goes: "page" or "own" (the extension's UI). `onKey(n, bg)` runs as the n-th key goes down.
 */
async function run(call, tab, { focus = () => "page", onKey, fail, stopped } = {}) {
    const order = [], heads = new Map();
    let reads = 0, keys = 0, world = null;
    const cmd = async (method, params) => {
        if (method.startsWith("Input.")) {
            order.push(params.type);
            if (params.type === "keyDown") await onKey?.(++keys, world);
            if (fail?.(params)) throw new Error("the tab went away");
            return {};
        }
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F1" } } };
        if (method === "Page.createIsolatedWorld") return { executionContextId: 77 };
        if (method === "Runtime.evaluate") return { result: { objectId: "document" } };
        if (method === "DOM.getDocument") return { root: { nodeId: 1 } };
        if (method === "DOM.querySelectorAll") return { nodeIds: params.nodeId === 1 ? [2] : [4] };
        if (method === "DOM.resolveNode") return { object: { objectId: "sealed" } };
        if (method === "Runtime.callFunctionOn") {
            if (params.functionDeclaration.startsWith("function (hops")) return { result: { value: { x: 50, y: 60, hit: true } } };
            if (params.objectId === "sealed") return { result: { value: { line: "<button>", cx: 70, cy: 80, w: 9, h: 9 } } };
            const id = `el${heads.size}`;
            heads.set(id, params.arguments?.[0]?.value ? "page" : focus(reads++));
            return { result: { objectId: id } };
        }
        if (method === "DOM.describeNode" && params.nodeId) return { node: params.nodeId === 2 ? { shadowRoots: [{ nodeId: 3 }] } : { children: [] } };
        if (method === "DOM.describeNode") return { node: heads.get(params.objectId) === "own" ? { nodeName: "DIV", backendNodeId: 5, attributes: ["id", "ml-sb-card"] } : { nodeName: "CANVAS", backendNodeId: 1 } };
        return {};
    };
    const r = await wireRun(async () => {}, {
        calls: [call], configExtra: { autoApproveReadonly: false, ocrModel: "" }, onDebuggerCommand: cmd, stopped,
        beforeModel: (n, bg) => {
            world = bg;
            bg.tabConnect.answer = tab && ((port) => {
                if (port.name !== HOLD) { port.drop(); return; }
                order.push("hold");
                port.ended = () => order.push("release");
                tab(port, order);
            });
        },
        pageAnswer: (msg) => {
            const p = msg.payload;
            return p.finish || p.renderOnly || p.precheck || p.readonlyTry || p.name !== call.name ? { result: "" } : REPLY.get(call);
        },
    });
    const log = plain(await r.bg.context.__mlRunLog.all()).filter((e) => e.kind === "card-focus-hold");
    return { order, log, ports: r.bg.tabPorts.filter((p) => p.name === HOLD), last: r.toolResults.at(-1), bg: r.bg };
}
/** A shell that answers the hold. */
const answers = (port, order) => { order.push("held"); port.say({ held: true }); };
/** The input events a call sends, in order. */
const MOUSE = ["mouseMoved", "mousePressed", "mouseReleased"], KEYS = ["keyDown", "keyUp", "keyDown", "keyUp"];

for (const [what, call, events] of [
    ["a type at the focus", TYPE, KEYS], ["a type into a canvas, its click included", TYPE_CANVAS, [...MOUSE, ...KEYS]], ["a click on a canvas", CLICK, MOUSE],
    ["a click in a sealed root", SEALED_CLICK, MOUSE], ["a type in a sealed root, its click included", SEALED_TYPE, [...MOUSE, ...KEYS]]])
    test(`${what}: one hold is answered before the first event and released after the last`, T, async () => {
        const r = await run(call, answers);
        assert.deepEqual(r.order, ["hold", "held", ...events, "release"]);
        assert.deepEqual([r.ports[0].tabId, r.ports[0].frameId], [SITE.id, 0], "the hold goes to the top frame of the run's tab");
        assert.deepEqual(r.log, [], "a hold that was answered leaves no record");
    });

test("no event is sent while the shell has not answered the hold", T, async () => {
    let early = null;
    const r = await run(TYPE, (port, order) => { setTimeout(() => { early = [...order]; answers(port, order); }, 60); });
    assert.deepEqual(early, ["hold"]);
    assert.deepEqual(r.order, ["hold", "held", ...KEYS, "release"]);
});

test("a tab with no shell is typed into at once, and the run's log says there was none", T, async () => {
    const r = await run(TYPE, null);
    assert.deepEqual(r.order, KEYS);
    assert.deepEqual(r.log.map((e) => e.reason), ["no-shell"]);
});

test("a shell that does not answer in time: the call goes on under the check of the focus, the hold still ends, and the run's log says it was late", T, async () => {
    const r = await run(TYPE, () => {});
    assert.deepEqual(r.order, ["hold", ...KEYS, "release"]);
    assert.deepEqual(r.log.map((e) => e.reason), ["no-answer"]);
});

test("a held shell relaxes nothing: typing still stops when the extension's own UI holds the focus, and the hold ends", T, async () => {
    const r = await run(TYPE, answers, { focus: (n) => (n < 1 ? "page" : "own") });
    assert.deepEqual(r.order, ["hold", "held", "keyDown", "keyUp", "release"]);
    assert.equal(r.last, "The focus left the page after 1 character, so typing stopped there.");
    const none = await run(TYPE, answers, { focus: () => "own" });
    assert.deepEqual(none.order, ["hold", "held", "release"]);
    assert.equal(none.last, "The focus is not in the page, so nothing was typed.");
});

for (const fails of [false, true])
    test(`a click no run made (CDP_CLICK)${fails ? " that the debugger refuses" : ""}: one hold is answered before the first event and released after the last`, T, async () => {
        const order = [];
        const bg = loadBackground({ config: { chatUrl: "http://host/api/chat/completions", apiKey: "", model: "default-model", apiFormat: "openai", cdp: true },
            onDebuggerCommand: (method, params) => { if (method !== "Input.dispatchMouseEvent") return; order.push(params.type); if (fails && params.type === "mousePressed") throw new Error("the tab went away"); } });
        bg.tabConnect.answer = (port) => { order.push("hold"); port.ended = () => order.push("release"); setTimeout(() => answers(port, order), 20); };
        const res = await bg.send({ type: "CDP_CLICK", payload: { x: 50, y: 60, tabId: 9 } }, {});
        assert.equal("ok" in res, !fails);
        assert.deepEqual(order, ["hold", "held", ...(fails ? MOUSE.slice(0, 2) : MOUSE), "release"]);
        assert.deepEqual(bg.tabPorts.map((p) => [p.name, p.tabId, p.frameId]), [[HOLD, 9, 0]]);
    });

test("the hold ends when the dispatch fails", T, async () => {
    const r = await run(TYPE, answers, { fail: (p) => p.type === "keyUp" });
    assert.deepEqual(r.order, ["hold", "held", "keyDown", "keyUp", "release"]);
});

test("the hold ends when the person stops the run between two characters", T, async () => {
    let cut = false;
    const r = await run(TYPE, answers, { stopped: () => cut, onKey: async (n, bg) => { if (n === 1) { cut = true; await bg.send({ type: "CANCEL_RUN", payload: { runId: bg.context.__mlRunStateForTest().controllers[0] } }, { id: "test" }); } } });
    assert.equal(r.order.at(-1), "release");
    assert.equal(r.order.filter((x) => x === "keyDown").length, 1, "control: the stop cut the typing");
});

// --- the shell: the card's unprompted ask does nothing while held ---

const WORKER = { id: "test" };   // this extension, no tab: what the browser stamps on a port from the worker

/** The BUILT content.js and sidebar-shell.js on a page, with the card's frame open and its app's port taken. */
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
        ask: async (why = "approval", seq = 1) => { const was = focused; app.postMessage({ __mlSidebarCardFocus: why, ...(why === "approval" ? { of: `h1:${seq}` } : {}) }); await turns(); return focused - was; },
        told: () => toApp.filter((m) => m.__mlCardFocusFree).length,
        /** Focuses the page's own field `id`, as a click in the page does. */
        inField: (id) => { w.document.getElementById(id).focus(); assert.equal(w.document.activeElement.id, id); },
        /** What has the page's focus: a field's id, or the card's host. */
        at: () => w.document.activeElement?.id || w.document.activeElement?.localName,
        /** A person clicks into the card: the browser focuses its frame, and nothing asks for it. */
        press: () => { focusFrame.call(frame); assert.equal(w.document.activeElement.id, "ml-sb-card"); },
        /** The card's own answer to its approval. */
        answer: async (seq = 1) => { app.postMessage({ __mlSidebarApp: "approval", hash: "h1", seq, decision: true }); await turns(); },
        /** The card's approval ended; `used` is whether the card saw a key or the pointer while it waited. */
        ended: async (used = false, own = false) => { app.postMessage({ __mlSidebarCardDone: { used, own } }); await turns(); },
        close: () => w.close(),
    };
}

test("the card's ask for the focus is not followed between the hold and its release; the app is then told once that it may ask", T, async () => {
    const s = await shell();
    assert.equal(await s.ask(), 1, "control: with no hold the ask is followed");
    const h = s.connect();
    assert.deepEqual(h.answered, [{ held: true }]);
    assert.deepEqual([await s.ask(), await s.ask()], [0, 0]);
    assert.equal(s.told(), 0);
    h.end();
    await turns();
    assert.equal(s.told(), 1);
    assert.equal(await s.ask(), 1);
    s.close();
});

test("two holds in one tab: the first to end does not lift the other", T, async () => {
    const s = await shell();
    const a = s.connect(), b = s.connect();
    a.end();
    assert.equal(await s.ask(), 0);
    b.end();
    await turns();
    assert.deepEqual([s.told(), await s.ask()], [1, 1]);
    s.close();
});

test("a hold under which nothing asked ends without a word to the app", T, async () => {
    const s = await shell();
    s.connect().end();
    await turns();
    assert.equal(s.told(), 0);
    s.close();
});

test("a person's Steer still takes the keyboard to the card while held", T, async () => {
    const s = await shell();
    s.connect();
    assert.equal(await s.ask(true), 1);
    s.close();
});

for (const [what, sender, name] of [["a frame or a content script (a sender with a tab)", { id: "test", tab: { id: 9 } }], ["another extension", { id: "other" }], ["the worker under another name", WORKER, "other"]])
    test(`a port from ${what} holds nothing and is not answered`, T, async () => {
        const s = await shell();
        assert.deepEqual(s.connect(sender, name).answered, []);
        assert.equal(await s.ask(), 1);
        s.close();
    });

test("a page neither holds, releases nor hears of a hold: its messages change nothing, and a hold and its end send it nothing", T, async () => {
    const s = await shell();
    const say = async () => {
        for (const m of [{ held: true }, { held: false }, { type: HOLD }, { [HOLD]: true }, { __mlCardFocusFree: true }]) { s.w.postMessage(m, "*"); s.pagePort.onmessage?.({ data: m }); }
        await turns();
        s.posts.length = 0;
    };
    await say();
    assert.equal(await s.ask(), 1, "a page's message held the card");
    s.page.length = 0;
    const h = s.connect();
    await say();
    assert.equal(await s.ask(), 0, "a page's message released the hold");
    h.end();
    await turns();
    assert.deepEqual([s.page, s.posts], [[], []]);
    s.close();
});

// --- the shell: the focus the card took goes back once, when its approval ends ---

const CARD = "ml-sb-card";   // the card's host, which has the page's focus while the card's frame does

/** A shell whose card took the focus from the field `f`. */
async function borrowed() {
    const s = await shell();
    s.inField("f");
    await s.ask();
    assert.equal(s.at(), CARD, "control: the card took the focus");
    return s;
}

test("the focus goes back to the page's field after the card's own answer", T, async () => {
    const s = await borrowed();
    await s.answer();
    assert.equal(s.at(), "f");
    s.close();
});

test("the focus goes back when the approval ended elsewhere and nobody was at the card", T, async () => {
    const s = await borrowed();
    await s.ended();
    assert.equal(s.at(), "f");
    s.close();
});

test("the focus stays in the card when the approval ended elsewhere while a person was at the card, and the field is forgotten", T, async () => {
    const s = await borrowed();
    await s.ended(true);
    assert.equal(s.at(), CARD);
    await s.answer();
    assert.equal(s.at(), CARD, "a later answer went to the field of an approval that is over");
    s.close();
});

for (const [what, end] of [["the card's own answer", (s) => s.answer()], ["an answer from elsewhere", (s) => s.ended()]]) {
    test(`${what} moves no focus that has left the card since`, T, async () => {
        const s = await borrowed();
        s.inField("g");
        await end(s);
        assert.equal(s.at(), "g");
        s.close();
    });

    test(`${what} while a run types or clicks moves no focus, then or later`, T, async () => {
        const s = await borrowed();
        const h = s.connect();
        await end(s);
        assert.equal(s.at(), CARD);
        h.end();
        await turns();
        await end(s);
        assert.equal(s.at(), CARD, "the field was kept past its approval");
        s.close();
    });

    test(`${what} when the field is gone moves no focus, and the next approval remembers its own field`, T, async () => {
        const s = await borrowed();
        s.w.document.getElementById("f").remove();
        await end(s);
        assert.equal(s.at(), CARD);
        s.inField("g");
        await s.ask();
        assert.equal(s.at(), CARD);
        await end(s);
        assert.equal(s.at(), "g");
        s.close();
    });

    test(`${what} gives the focus back once per borrow`, T, async () => {
        const s = await borrowed();
        await end(s);
        assert.equal(s.at(), "f");
        s.press();
        await end(s);
        assert.equal(s.at(), CARD);
        s.close();
    });
}

test("an approval that asks while another field has the focus gives it back to that field, whatever an earlier one took", T, async () => {
    const s = await borrowed();
    s.inField("g");
    await s.ask();
    await s.answer();
    assert.equal(s.at(), "g");
    s.close();
});

test("an approval that asks while no field has the focus gives nothing back, whatever an earlier one took", T, async () => {
    const s = await borrowed();
    s.inField("g");
    s.w.document.getElementById("g").blur();
    await s.ask();
    await s.answer();
    assert.equal(s.at(), CARD);
    s.close();
});

test("a second approval that asks while the card has the focus gives it back to the field the first took it from", T, async () => {
    const s = await borrowed();
    s.press();
    await s.ask();
    await s.answer();
    assert.equal(s.at(), "f");
    s.close();
});

test("a card a person went to by Steer keeps the focus when an approval ends elsewhere, and gives it back after its own answer", T, async () => {
    for (const [end, at] of [["ended", CARD], ["answer", "f"]]) {
        const s = await shell();
        s.inField("f");
        await s.ask(true);
        await s.ask();
        await s[end]();
        assert.equal(s.at(), at, end);
        s.close();
    }
});

test("an answer that waits before it is sent: the focus goes back at the card's own report, and the late answer moves nothing", T, async () => {
    const s = await borrowed();
    await s.ended(true, true);
    assert.equal(s.at(), "f", "the report did not give it back");
    s.inField("g");
    await s.ask("approval", 2);
    await s.answer(1);
    assert.equal(s.at(), CARD, "the late answer took the focus from the next approval");
    await s.answer(2);
    assert.equal(s.at(), "g");
    s.close();
});

test("a late answer to an earlier approval moves nothing when the next one asked while the card had the focus", T, async () => {
    const s = await borrowed();
    await s.ask("approval", 2);
    await s.answer(1);
    assert.equal(s.at(), CARD);
    await s.answer(2);
    assert.equal(s.at(), "f");
    s.close();
});

test("a card a person went to by Steer gives the focus back at once after an answer to an approval that never asked for it", T, async () => {
    const s = await shell();
    s.inField("f");
    await s.ask(true);
    await s.answer();
    assert.equal(s.at(), "f");
    s.close();
});

test("a page that posts a look-alike of the card's report moves no focus, and makes the shell neither remember nor forget a field", T, async () => {
    for (const own of [true, false]) for (const used of [true, false]) {
        const s = await borrowed();
        const say = async () => { for (const m of [{ __mlSidebarCardDone: { used, own } }, { __mlSidebarCardFocus: "approval", of: "h1:2" }]) { s.w.postMessage(m, "*"); s.pagePort.onmessage?.({ data: m }); } await turns(); };
        await say();
        assert.equal(s.at(), CARD);
        await s.answer();
        assert.equal(s.at(), "f", "the field was forgotten, or another approval was named");
        s.press();
        s.inField("g");
        await say();
        assert.equal(s.at(), "g");
        s.press();
        await s.ended();
        assert.equal(s.at(), CARD, "a field was remembered");
        s.close();
    }
});

// --- the card: it asks again only for an approval that still waits ---

/** The corner card with a person's run waiting at a gate, its first ask seen. */
async function waiting() {
    const u = await ui({ card: true });
    await u.w.dispatch(agentStart("g1", "do it"));
    await u.w.dispatch({ kind: "agent-person", id: "g1", ts: Date.now(), save: false, session: { hash: "g1", turn: 0 } });
    await u.w.dispatch(agentStep("g1", 1, STEP));
    await u.w.flush();
    const asks = () => plain(u.posted.filter((m) => m.__mlSidebarCardFocus).map((m) => m.__mlSidebarCardFocus));
    assert.deepEqual(asks(), ["approval"], "the card's own ask says what it is for");
    u.posted.length = 0;
    return { u, asks, free: async () => { await u.w.raw({ __mlCardFocusFree: true }); await u.w.flush(); } };
}

test("told that it may ask, the card asks again while its approval waits, and Enter there still answers once", T, async () => {
    const { u, asks, free } = await waiting();
    await free();
    assert.deepEqual(asks(), ["approval"]);
    await actInCard(u.win);
    keydown(u.win, u.doc.body, "Enter");
    await until(() => approval(u), "the approval");
    assert.equal(u.toHost("approval").length, 1);
    u.win.close();
});

test("told that it may ask, the card does not ask for an approval answered elsewhere", T, async () => {
    const { u, asks, free } = await waiting();
    await u.w.dispatch(agentStep("g1", 1, { ...STEP, pending: false, awaitingApproval: false, approved: true, result: "ok" }));
    await u.w.flush();
    await free();
    assert.deepEqual(asks(), []);
    u.win.close();
});

test("told that it may ask, the card of a run a site started does not", T, async () => {
    const u = await gated({ card: true });   // no `agent-person` mark: the run is not known to be the person's
    await u.w.raw({ __mlCardFocusFree: true });
    await u.w.flush();
    assert.deepEqual(u.posted.filter((m) => m.__mlSidebarCardFocus), []);
    u.win.close();
});

// --- the card: it says when its approval ended, and whether a person was at it ---

const OVER = { ...STEP, pending: false, awaitingApproval: false, approved: true, result: "ok" };
const dones = (u) => plain(u.posted.filter((m) => m.__mlSidebarCardDone).map((m) => m.__mlSidebarCardDone));

test("the card says once that its approval ended elsewhere, and nothing while it waits", T, async () => {
    const { u, free } = await waiting();
    await free();
    assert.deepEqual(dones(u), [], "it said so while the approval waits");
    await u.w.dispatch(agentStep("g1", 1, OVER));
    await u.w.flush();
    assert.deepEqual(dones(u), [{ used: false, own: false }]);
    u.win.close();
});

for (const [what, type] of [["a key", "keydown"], ["a press", "pointerdown"], ["a move of the pointer", "pointermove"], ["the wheel", "wheel"]])
    test(`${what} in the card while the approval waits counts as a person at it, and not for the next approval`, T, async () => {
        const { u } = await waiting();
        u.doc.body.dispatchEvent(Object.assign(new u.win.Event(type, { bubbles: true }), { key: "a" }));
        await u.w.dispatch(agentStep("g1", 1, OVER));
        await u.w.flush();
        assert.deepEqual(dones(u), [{ used: true, own: false }]);
        u.posted.length = 0;
        await u.w.dispatch(agentStep("g1", 2, { ...STEP, seq: 2 }));
        await u.w.flush();
        await u.w.dispatch(agentStep("g1", 2, { ...OVER, seq: 2 }));
        await u.w.flush();
        assert.deepEqual(dones(u), [{ used: false, own: false }]);
        u.win.close();
    });

/** The card of two runs a person started, `g1` and `g2`, each waiting at step number `seqs`; `show(n)` presses the tab of the n-th. */
async function twoWaiting(seqs, { person2 = true, pick = true } = {}) {
    const u = await ui({ card: true });
    for (const [i, h] of ["g1", "g2"].entries()) {
        await u.w.dispatch(agentStart(h, `task ${h}`));
        if (i === 0 || person2) await u.w.dispatch({ kind: "agent-person", id: h, ts: Date.now(), save: false, session: { hash: h, turn: 0 } });
        await u.w.dispatch(agentStep(h, 1, { ...STEP, ...GRANTS, seq: seqs[i] }));
    }
    await u.w.flush();
    const show = async (n) => {
        const tab = u.doc.querySelectorAll(".card-tabs .card-tab")[n];
        tab.dispatchEvent(new u.win.Event("pointerdown", { bubbles: true }));
        tab.click();
        await u.w.flush();
        assert.ok(u.doc.querySelectorAll(".card-tabs .card-tab")[n].classList.contains("on"), "control: the tab shows its run");
    };
    const over = async (h, seq) => { await u.w.dispatch(agentStep(h, 1, { ...OVER, seq })); await u.w.flush(); };
    if (pick) await show(0);
    u.posted.length = 0;
    return { u, show, over };
}

const CARD_KEYS = [["Enter", {}, true, false], ["Escape", {}, false, false], ["k", { metaKey: true }, true, true]];

/** Presses `key` on the card with no control focused, and reads that one answer went out: `[hash, seq, decision, persist]`. */
async function pressed(u, key, how, want, person2) {
    u.posted.length = 0;
    u.doc.activeElement?.blur?.();
    await actInCard(u.win);
    keydown(u.win, u.doc.body, key, how);
    await until(() => approval(u), `the answer to ${key}`);
    assert.deepEqual(u.toHost("approval").map((m) => [m.hash, m.seq, m.decision, !!m.persist]), [want], `${key}, second run ${person2 ? "the person's" : "a site's"}`);
}

for (const [what, seqs] of [["at the same step number", [0, 0]], ["at different step numbers", [0, 3]]]) {
    test(`a person who goes from one waiting approval to another ends neither, ${what}; the end of the one shown counts them as at the card`, T, async () => {
        const { u, show, over } = await twoWaiting(seqs);
        await show(1);
        assert.deepEqual(dones(u), [], "it said an approval is over that still waits");
        await over("g2", seqs[1]);
        assert.deepEqual(dones(u), [{ used: true, own: false }]);
        u.win.close();
    });

    test(`a key on the card answers the approval that is shown, after a switch by a tab between two runs ${what}`, T, async () => {
        for (const [key, how, decision, persist] of CARD_KEYS) for (const person2 of [true, false]) {
            const { u, show } = await twoWaiting(seqs, { person2 });
            for (const [n, hash] of [[1, "g2"], [0, "g1"]]) {
                await show(n);
                await pressed(u, key, how, [hash, seqs[n], decision, persist], person2);
                if (n === 1) await u.w.dispatch(agentStep("g2", 1, { ...STEP, ...GRANTS, seq: seqs[1] + 1 }));   // its next approval waits
                await u.w.flush();
            }
            u.win.close();
        }
    });

    test(`a key on the card answers the approval that is shown, when the card goes to the other run by itself, ${what}`, T, async () => {
        for (const [key, how, decision, persist] of CARD_KEYS) for (const person2 of [true, false]) {
            const { u, over } = await twoWaiting(seqs, { person2, pick: false });
            const first = [...u.doc.querySelectorAll(".card-tabs .card-tab")].findIndex((t) => t.classList.contains("on"));
            assert.ok(first >= 0, "control: one of them is shown");
            await u.w.dispatch(agentResult(["g1", "g2"][first], "done", 1));
            await over(["g1", "g2"][first], seqs[first]);
            const n = [...u.doc.querySelectorAll(".card-tabs .card-tab")].findIndex((t) => t.classList.contains("on"));
            assert.equal(n, 1 - first, "control: the card went to the other");
            await pressed(u, key, how, [["g1", "g2"][n], seqs[n], decision, persist], person2);
            u.win.close();
        }
    });
}

test("the card says that an approval ended although another waits: answered elsewhere, and on the card", T, async () => {
    for (const used of [false, true]) {
        const { u, over } = await twoWaiting([0, 0], { pick: false });
        const first = [...u.doc.querySelectorAll(".card-tabs .card-tab")].findIndex((t) => t.classList.contains("on"));
        if (used) { await actInCard(u.win); keydown(u.win, u.doc.body, "Enter"); await until(() => approval(u), "the answer"); await u.w.flush(); }
        else await over(["g1", "g2"][first], 0);
        assert.deepEqual(dones(u), [{ used, own: used }]);
        u.win.close();
    }
});

for (const [tool, args] of [["fetch_url", { url: "https://a.test/x" }], ["navigate", { url: "https://a.test/x" }]])
    for (const prompt of ["accepted", "refused", "left open"])
        test(`${tool}, Chrome's prompt ${prompt}: the card reports its own answer before the prompt is over, and the next approval waits as usual`, T, async () => {
            const { u } = await waiting();
            let asked = 0, over = null;
            u.win.chrome.permissions = { ...u.win.chrome.permissions, request: () => { asked++; return new Promise((r) => { over = r; }); } };
            const gate = { ...STEP, tool, arguments: args };
            await u.w.dispatch(agentStep("g1", 1, OVER));
            await u.w.dispatch(agentStep("g1", 2, { ...gate, seq: 2 }));
            await u.w.flush();
            u.posted.length = 0;
            await actInCard(u.win);
            keydown(u.win, u.doc.body, "Enter");
            await until(() => asked, "Chrome's prompt");
            await u.w.flush();
            assert.deepEqual([dones(u), u.toHost("approval").length], [[{ used: true, own: true }], 0]);
            await u.w.dispatch({ kind: "agent-start", id: "g2", ts: Date.now(), save: false, session: { hash: "g2", turn: 0 }, task: "second" });
            await u.w.dispatch({ kind: "agent-person", id: "g2", ts: Date.now(), save: false, session: { hash: "g2", turn: 0 } });
            await u.w.dispatch(agentStep("g2", 1, STEP));
            await u.w.flush();
            if (prompt !== "left open") {
                over(prompt === "accepted");
                await until(() => approval(u), "the answer");
                assert.deepEqual(u.toHost("approval").map((m) => [m.hash, m.seq, m.decision]), [["g1", 2, true]]);
                await u.w.flush();
            }
            assert.equal(dones(u).length, 1, "a report was made for the approval that still waits");
            u.win.close();
        });

test("each ask inside one step is an approval of its own: the card says that the first is over when the second waits", T, async () => {
    const u = await ui({ card: true }), ask = (n, state) => shAsk({ id: `a${String(n).repeat(24)}`, state });
    const step = async (...asks) => { await u.w.dispatch(agentStep("n1", 1, { seq: 1, tool: "exec", arguments: { js: "x" }, pending: true, asks })); await u.w.flush(); };
    await u.w.dispatch(agentStart("n1", "do it"));
    await u.w.dispatch({ kind: "agent-person", id: "n1", ts: Date.now(), save: false, session: { hash: "n1", turn: 0 } });
    await step(ask(1, "pending"));
    assert.deepEqual(dones(u), [], "control: the first waits");
    await step(ask(1, "approved"), ask(2, "pending"));
    assert.deepEqual(dones(u), [{ used: false, own: false }]);
    await actInCard(u.win);
    keydown(u.win, u.doc.body, "Enter");
    await until(() => approval(u), "the answer");
    assert.deepEqual(u.toHost("approval").map((m) => m.ask), [`a${"2".repeat(24)}`]);
    await u.w.flush();
    assert.deepEqual(dones(u).at(-1), { used: true, own: true });
    // Each names itself as its answer does, by the key the worker resolves.
    assert.deepEqual(u.posted.filter((m) => m.__mlSidebarCardFocus).map((m) => m.of), [1, 2].map((n) => `n1:1#a${String(n).repeat(24)}`));
    u.win.close();
});

test("the card says that an approval is over when it goes to a run a site started, whose approval takes no focus", T, async () => {
    const { u, show } = await twoWaiting([0, 0], { person2: false });
    await show(1);
    assert.deepEqual(dones(u), [{ used: true, own: false }]);
    u.win.close();
});

test("the card reports its own answer to a site's run too, since the person may have gone to the card by Steer", T, async () => {
    const u = await gated({ card: true });
    await actInCard(u.win);
    keydown(u.win, u.doc.body, "Enter");
    await until(() => approval(u), "the answer");
    await u.w.flush();
    assert.deepEqual(dones(u), [{ used: false, own: true }]);
    u.win.close();
});

test("the card of a run a site started says nothing of its approval's end", T, async () => {
    const u = await gated({ card: true });
    await u.w.dispatch(agentStep("g1", 1, OVER));
    await u.w.flush();
    assert.deepEqual(dones(u), []);
    u.win.close();
});

// --- what in our UI takes the focus, and what makes it ---

/**
 * Every place under src/sidebar that moves the focus (a `.focus()` call, an `autofocus`, the app's `__mlSidebarCardFocus`
 * post), counted by file. Each is made by a person's press, key or menu choice, except the card's ask for an approval
 * (card/hud-card.tsx's post), which the hold covers. `shell.ts` counts one that gives the focus BACK to the page's element.
 *
 * A new place fails the row: say here what makes it, and if nothing a person did, bring it under the hold.
 * What a source scan cannot tell: whether the code around a counted call still runs only after a person's event, a
 * focus moved by a helper that takes the element's method under another name, and what the browser focuses by itself (a
 * dialog's `showModal`, a label's click).
 */
const FOCUSERS = {
    "app-host.ts": 1,                      // the chat page's picture viewer, opened by a press; no tab of a run's
    "app.tsx": 1,                          // Steer, from the card's menu
    "card/card-answers.tsx": 1,            // the command shortcut, which brings a person to a waiting approval
    "card/card-bring.tsx": 1,              // the search box of the list a press opened
    "card/card-composer.tsx": 2,           // the composer and its model list, opened by the hotkey, a menu or a press
    "card/hud-card.tsx": 5,                // the ask for an approval (held), and the note and steer boxes a press opened
    "card/rule-deck.tsx": 1,               // the deck, when a press in it disabled the button that had the focus
    "clipboard.ts": 1,                     // a press on Copy, in a browser without the clipboard API
    "cm-editor.ts": 1,                     // the code editor's own handle, called by what opened it
    "code/code-template-preview.tsx": 2,   // a template's preview: into it when a key opened it, back to its box when it closes with the focus inside
    "dialog.tsx": 1,                       // a dialog a press opened
    "export/print-frame.ts": 1,            // the print frame, from a press on export
    "print.ts": 1,                         // the print window, from a press on export
    "resource/fold-badges.tsx": 1,         // Escape in a badge's list, back to its chip
    "seg.tsx": 1,                          // an arrow, Home or End pressed in a segmented choice, to the option it moves to
    "settings/manifests-section.tsx": 1,   // the text box of the add form, from a press on its Edit
    "settings/secrets-section.tsx": 1,     // the value box of a form a press opened
    "shell.ts": 6,                         // the ask above, the composer and "Add to current run" (hotkey, menus), and the page's element given back
    "toast.tsx": 1,                        // a press on the note's x, back to what had the focus before it
    "transcript/render-panel.tsx": 2,      // the find box, by its key, and Escape in it
};

test("each place in the sidebar and card that moves the focus is a known one", T, () => {
    const root = new URL("../src/sidebar/", import.meta.url), found = {};
    for (const f of fs.readdirSync(root, { recursive: true }).map(String).sort()) {
        if (!/\.tsx?$/.test(f) || /\.gen\.ts$/.test(f)) continue;
        const src = ts.createSourceFile(f, fs.readFileSync(new URL(f, root), "utf8"), ts.ScriptTarget.Latest, true, f.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
        const named = (n) => n && (ts.isIdentifier(n) || ts.isStringLiteralLike(n)) ? n.text : "";
        const visit = (n) => {
            const callee = ts.isCallExpression(n) ? n.expression : null;
            const focus = callee && ((ts.isPropertyAccessExpression(callee) && callee.name.text === "focus") || (ts.isElementAccessExpression(callee) && named(callee.argumentExpression) === "focus"));
            const auto = (ts.isJsxAttribute(n) || ts.isPropertyAssignment(n)) && /^auto-?focus$/i.test(named(n.name));
            const post = ts.isPropertyAssignment(n) && named(n.name) === "__mlSidebarCardFocus";
            if (focus || auto || post) found[f] = (found[f] ?? 0) + 1;
            ts.forEachChild(n, visit);
        };
        visit(src);
    }
    assert.deepEqual(found, FOCUSERS);
});
