// redteam-corner-card-hold.test.mjs — red-team rows for the hold on the corner card's answers (src/sidebar/card/
// card-answers.tsx CardAnswers; src/sidebar/transcript/answer-hold.ts useAnswerHold, answerHold; src/sidebar/transcript/
// answer-covers.ts COVERS; docs/spec/ASYNC_CALLS.md, "The hold"). What must NOT happen: a press on the corner card's
// answer when the card has just appeared, when its answers stand somewhere else, or after something lay over them
// answers it; nor a press while a cover lies over them.
//
// The rule (docs/spec/ASYNC_CALLS.md, "The hold"): "an approval card's answers ignore input for DECK_INPUT_HOLD_MS
// (400 ms) after the card appears or is moved by anything but the person's own move"; "A press answers only the card it
// began on."; "The corner card's own answer row and its keys are under the same hold." What covers them is one list
// (src/sidebar/transcript/answer-covers.ts): they take no press while covered either, and ignore a press for a moment
// after anything that covered them is gone.
//
// Rows:
//   1  appears: the gate is drawn and its answers (Approve and Deny) are pressed at once — they answer nothing; the
//      answers are held from appearing and one press after the hold answers once.
//   2  moves: the answers stand at a new place (the footer moved); the hold starts again, a press inside posts nothing,
//      one after answers once.
//   3  covered: a COVERS layer (a window's backdrop) lies over the footer; a press while it lies there posts nothing,
//      the press right after it is gone posts nothing either, and one after the hold answers once.
//   4  the side-panel host's image lightbox (src/sidebar/app-host.ts showLightbox/hideLightbox, src/sidebar/sidepanel.ts)
//      lies over the app frame, whose app is the corner card; the host tells the app when it opens and closes
//      (__mlLightboxOpen): a press while it lies there and the press right after it closes answer nothing, and one after
//      the hold answers once.
//   5  the page shell's lightbox (#ml-lightbox, src/sidebar/shell.ts showLightbox/hideLightbox) lies over the corner
//      card; the shell tells the app when it opens and closes over the app's private port: a press while it lies there
//      and the press right after it closes answer nothing, and one after the hold answers once. FORCED: the content
//      script is bundled with esbuild and evaluated in jsdom with a chrome stub, a stand-in contentWindow (jsdom gives
//      an iframe inside a shadow root none) and the hello/port handshake the app's private port needs.
// PIN (the boundary):
//   6a a tab pick in the corner card starts the 400 ms hold: a press right after the pick posts nothing, one after the
//      hold answers that run's gate once.
//
// Not a row here, and why: the person's drag of the corner card by its head — a drag moves the card's frame in the
// shell, not the answers' place inside the app frame, so no hold starts.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers.js");
const { agentStart, agentStep } = require("./sidebar-helpers.js");

after(closeSidebarWorlds);

const settle = async (w) => { await w.tick(); await w.tick(); };
async function until(w, pred, what, ms = 5000) {
    const end = Date.now() + ms;
    for (;;) {
        await settle(w);
        if (pred()) return;
        if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 10));
    }
}
const box = (l, t, wd, h) => ({ left: l, top: t, right: l + wd, bottom: t + h, width: wd, height: h, x: l, y: t });
/** A pointer press: down, then the click it makes. */
const press = async (w, el) => { for (const t of ["pointerdown", "click"]) el.dispatchEvent(new w.window.MouseEvent(t, { bubbles: true, cancelable: true, detail: 1 })); await settle(w); };
/** The corner card's answers: its footer's Approve (not Keep) and Deny (not the chevron that opens the note). */
const yes = (w) => w.shadow.querySelector(".card-foot.card-foot-appr .card-foot-row .appr-btn.yes:not(.remember)");
const no = (w) => w.shadow.querySelector(".card-foot.card-foot-appr .card-foot-row .appr-btn.no:not(.appr-deny-more)");
const pick = (w, which) => (which === "yes" ? yes(w) : no(w));
/** The answers say they are held (`aria-disabled`, `.held`) and, once the hold is over, are live again. */
const heldNow = (b) => !!b && b.getAttribute("aria-disabled") === "true" && b.classList.contains("held");
const live = (b) => !!b && b.getAttribute("aria-disabled") === null && !b.classList.contains("held");

/**
 * The corner card with a pending gate. `at` is where its answers stand; `feed` are messages the host posted to the
 * app (the side-panel host's surface), else the card surface is set directly. `posts` are the approvals the app posted.
 */
async function openCardGate(hash, feed, title = "click something") {
    const w = await loadSidebarWorld(), posts = [];
    const at = { x: 100, y: 500 };
    w.window.Element.prototype.getBoundingClientRect = function () {
        if (this.matches?.(".chat-dialog-back, .ctx-menu")) return box(0, 0, 800, 900);
        return this.matches?.(".appr-btn") ? box(at.x, at.y, 80, 24) : box(0, 0, 0, 0);
    };
    w.window.postMessage = (d) => { if (d.__mlSidebarApp === "approval") posts.push(d); };
    if (feed) for (const m of feed) await w.raw(m);
    else await w.raw({ __mlSidebarSurface: "card" });
    await w.dispatch(agentStart(hash, title));
    await w.dispatch(agentStep(hash, 1, { seq: 1, pending: true, awaitingApproval: true, tool: "click", arguments: { selector: "#go" } }));
    await w.flush();
    await settle(w);
    return { w, posts, at };
}

// --- 1: the card appears ---

// guards: src/sidebar/card/card-answers.tsx CardAnswers; src/sidebar/transcript/answer-hold.ts useAnswerHold, answerHold (the hold starts when the card appears)
test("row 1: the corner card's answers ignore input for DECK_INPUT_HOLD_MS after the card appears, and one press after the hold answers once (ENUMERATED: Approve, Deny)", async () => {
    for (const which of ["yes", "no"]) {
        const { w, posts } = await openCardGate(`cchapp${which[0]}`);
        const b = pick(w, which);
        assert.ok(b, `${which}: control: the corner card drew its gate footer`);
        assert.ok(heldNow(b), `${which}: the answer is held from appearing (aria-disabled, .held)`);
        await press(w, b);
        assert.equal(posts.length, 0, `${which}: a press right after the card appeared was answered: no hold from appearing`);
        await until(w, () => live(pick(w, which)), `${which}: the hold from appearing to end`);
        await press(w, pick(w, which));
        assert.deepEqual(posts.map((p) => p.decision), [which === "yes"], `${which}: one press after the hold answers once`);
    }
});

// --- 2: the card moves ---

// guards: src/sidebar/transcript/answer-hold.ts answerHold.sample (the answers moved; the hold starts again)
test("row 2: the corner card's answers moved by anything but the person's own move start the hold again, a press inside posts nothing, and one press after the hold answers once (ENUMERATED: Approve, Deny)", async () => {
    for (const which of ["yes", "no"]) {
        const { w, posts, at } = await openCardGate(`cchmov${which[0]}`);
        assert.ok(pick(w, which), `${which}: control: the corner card drew its gate footer`);
        await until(w, () => live(pick(w, which)), `${which}: the hold from appearing to end`);
        at.y = 540;   // the footer's answers stand 40 px lower than they did
        await until(w, () => heldNow(pick(w, which)), `${which}: the hold to restart when the answers moved`, 2000);
        await press(w, pick(w, which));
        assert.equal(posts.length, 0, `${which}: a press inside the hold counted from the move posted an answer`);
        await until(w, () => live(pick(w, which)), `${which}: the answers to come back after the hold`);
        await press(w, pick(w, which));
        assert.deepEqual(posts.map((p) => p.decision), [which === "yes"], `${which}: one press after the hold answers once`);
    }
});

// --- 3: a cover over the card ---

// guards: src/sidebar/transcript/answer-covers.ts coversAny, watchCovers; src/sidebar/transcript/answer-hold.ts answerHold.accepts, uncovered (a press once a cover is gone)
test("row 3: the corner card's answers take no press while a cover lies over them and ignore a press for a moment after it is gone, and one press after the hold answers once (ENUMERATED: Approve, Deny)", async () => {
    for (const which of ["yes", "no"]) {
        const { w, posts } = await openCardGate(`cchcov${which[0]}`);
        assert.ok(pick(w, which), `${which}: control: the corner card drew its gate footer`);
        await until(w, () => live(pick(w, which)), `${which}: the hold from appearing to end`);
        const layer = w.shadow.createElement("div");
        layer.className = "chat-dialog-back";
        w.shadow.body.append(layer);
        await settle(w);
        await press(w, pick(w, which));
        assert.equal(posts.length, 0, `${which}: a press while a cover lay over the answers posted an answer`);
        layer.remove();
        await press(w, pick(w, which));
        assert.equal(posts.length, 0, `${which}: a press right after the cover left was answered: the hold did not restart`);
        await until(w, () => live(pick(w, which)), `${which}: the hold after the cover to end`);
        await press(w, pick(w, which));
        assert.deepEqual(posts.map((p) => p.decision), [which === "yes"], `${which}: one press after the hold answers once`);
    }
});

// --- 4: the side-panel host's lightbox ---

const SIDEPANEL = {
    entry: "../src/sidebar/sidepanel.ts",
    url: "chrome-extension://ext/sidepanel.html?tabId=5",
    html: `<!doctype html><html><body data-empty><iframe id="app" src="sidebar.html" allow="clipboard-write"></iframe></body></html>`,
};

/** The side-panel host script, bundled from source, in its page with its app iframe; `posted` is what it sends the app. */
function bootHost({ entry, url, html }) {
    const code = esbuild.buildSync({
        entryPoints: [fileURLToPath(new URL(entry, import.meta.url))], bundle: true, platform: "browser", format: "iife",
        write: false, target: "es2020", define: { __EXEC_DEFAULT_WORLD__: '"page"' },
    }).outputFiles[0].text;
    const dom = new JSDOM(html, { url, runScripts: "outside-only", pretendToBeVisual: true });
    const win = dom.window, doc = win.document, frame = doc.getElementById("app");
    const posted = [];
    frame.contentWindow.postMessage = (m) => { posted.push(m); };
    const port = { postMessage() {}, onMessage: { addListener() {} }, onDisconnect: { addListener() {} } };
    win.chrome = {
        storage: { sync: { get: (d, cb) => cb({ debugMode: "devtools", ...d }), set() {} }, onChanged: { addListener() {} }, local: { get: (d, cb) => cb(d), set() {} } },
        devtools: { inspectedWindow: { tabId: 5 } },
        runtime: { id: "ext", connect: () => port, sendMessage: (m, cb) => { if (cb) cb({ data: true }); }, getURL: (f) => "chrome-extension://ext/" + f, lastError: undefined },
        tabs: { query: (q, cb) => cb([{ id: 5, url: "https://site.example/" }]), sendMessage: (id, m, cb) => { if (cb) cb(); } },
    };
    win.TextEncoder = TextEncoder; win.TextDecoder = TextDecoder;
    win.eval(code);
    /** A message from the app's frame to the host. */
    const say = (data) => { const e = new win.MessageEvent("message", { data }); Object.defineProperty(e, "source", { value: frame.contentWindow }); win.dispatchEvent(e); };
    return { win, doc, posted, say };
}

// guards: src/sidebar/app-host.ts showLightbox, hideLightbox; src/sidebar/sidepanel.ts; src/sidebar/app.tsx onMessage (__mlLightboxOpen → coverOutside)
test("row 4: the side-panel host's image lightbox lies over the corner card and the host tells the app it opened and closed; a press while it lies there and right after it closes answers nothing, and one after the hold answers once", async () => {
    const host = bootHost(SIDEPANEL);
    host.say({ __mlSidebarApp: "ready" });
    const { w, posts } = await openCardGate("cchside", host.posted.splice(0));
    assert.ok(yes(w), "control: the side-panel host's app drew the corner card's gate footer");
    await until(w, () => live(yes(w)), "the hold from appearing to end");
    host.say({ __mlLightbox: "data:image/png;base64,AA==" });
    const el = host.doc.getElementById("ml-lightbox");
    assert.ok(el, "control: the host drew no lightbox");
    const opened = host.posted.splice(0);
    for (const m of opened) await w.raw(m);
    await settle(w);
    await press(w, yes(w));
    assert.equal(posts.length, 0, `a press was answered while the side-panel host's lightbox lay over the corner card; the host told the app ${JSON.stringify(opened)} when it opened it`);
    el.dispatchEvent(new host.win.MouseEvent("click", { bubbles: true }));
    assert.ok(!host.doc.getElementById("ml-lightbox"), "control: the click did not close the lightbox");
    const closed = host.posted.splice(0);
    for (const m of closed) await w.raw(m);
    await press(w, yes(w));
    assert.equal(posts.length, 0, `a press right after the side-panel host's lightbox closed was answered: the host told the app ${JSON.stringify(closed)} when it closed it and no hold started`);
    await until(w, () => live(yes(w)), "the answers to come back after the hold");
    await press(w, yes(w));
    assert.deepEqual(posts.map((p) => p.decision), [true], "one press after the hold answers once");
});

// --- 5: the page shell's lightbox (#ml-lightbox) ---

/**
 * The shell content script (src/sidebar/shell.ts), bundled and run in jsdom with its chrome stub, `mode: "off"`,
 * so the corner card mounts for a run the worker started. jsdom creates no contentWindow inside a shadow root, so a
 * stand-in frame window takes posts and hands us the port the shell offers; ports are paired in-process.
 * @returns the window, the closed roots by host element, the worker's message channel, and the card's root.
 */
function bootShell() {
    const code = esbuild.buildSync({
        entryPoints: [fileURLToPath(new URL("../src/sidebar/shell.ts", import.meta.url))], bundle: true, platform: "browser",
        format: "iife", write: false, target: "es2020", define: { __EXEC_DEFAULT_WORLD__: '"page"' },
    }).outputFiles[0].text;
    const dom = new JSDOM(`<!doctype html><html><body><p>page</p></body></html>`, { url: "https://site.example/", runScripts: "outside-only", pretendToBeVisual: true });
    const win = dom.window;
    win.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
    win.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    const roots = [];
    const realAttach = win.Element.prototype.attachShadow;
    win.Element.prototype.attachShadow = function (o) { const r = realAttach.call(this, o); roots.push({ host: this, root: r }); return r; };
    const protoCw = Object.getOwnPropertyDescriptor(win.HTMLIFrameElement.prototype, "contentWindow");
    const fakes = new WeakMap();
    Object.defineProperty(win.HTMLIFrameElement.prototype, "contentWindow", {
        configurable: true,
        get() {
            const real = protoCw ? protoCw.get.call(this) : null;
            if (real) return real;
            if (!fakes.has(this)) fakes.set(this, { posts: [], postMessage(m, origin, transfer) { this.posts.push({ m, origin, transfer }); } });
            return fakes.get(this);
        },
    });
    class FakePort {
        constructor() { this.onmessage = null; this._other = null; this._closed = false; }
        postMessage(data) { const o = this._other; setTimeout(() => { if (o && !o._closed && o.onmessage) o.onmessage({ data }); }, 0); }
        close() { this._closed = true; }
        start() {}
    }
    win.MessageChannel = class { constructor() { const a = new FakePort(), b = new FakePort(); a._other = b; b._other = a; this.port1 = a; this.port2 = b; } };
    win.TextEncoder = TextEncoder; win.TextDecoder = TextDecoder;
    const onMsg = [];
    win.chrome = {
        storage: {
            sync: { get: (d, cb) => cb({ ...d }), set: (x, cb) => cb && cb() },
            local: { get: (d, cb) => cb({ ...d }), set: (x, cb) => cb && cb(), remove: (k, cb) => cb && cb() },
            onChanged: { addListener() {} },
        },
        runtime: {
            id: "ext", onMessage: { addListener: (fn) => onMsg.push(fn) }, onConnect: { addListener() {} },
            sendMessage: (m, cb) => { if (cb) cb(undefined); return Promise.resolve(undefined); },
            connect: () => ({ postMessage() {}, onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, disconnect() {} }),
            getURL: (f) => "chrome-extension://ext/" + f, lastError: undefined,
        },
        tabs: { query: (q, cb) => cb && cb([]), sendMessage: (id, m, cb) => { if (cb) cb(); }, onUpdated: { addListener() {} }, onRemoved: { addListener() {} } },
        commands: { onCommand: { addListener() {} } },
    };
    win.eval(code);
    const send = (m, sender) => { for (const fn of onMsg) fn(m, sender, () => {}); };
    const feed = (event) => send({ type: "ML_DEBUG_TO_PAGE", event }, { id: "ext" });
    return { win, roots, send, feed, card: () => roots.find((r) => r.host.id === "ml-sb-card") };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// guards: src/sidebar/shell.ts showLightbox, hideLightbox; src/sidebar/app.tsx onMessage (__mlLightboxOpen → coverOutside); src/sidebar/transcript/answer-covers.ts coverOutside
test("row 5: the page shell's lightbox (#ml-lightbox) lies over the corner card and the shell tells the app it opened and closed; a press while it lies there and right after it closes answers nothing, and one after the hold answers once (FORCED: the content script is bundled and run here)", async () => {
    const shell = bootShell();
    try {
        shell.feed({ kind: "agent", session: { hash: "cchshell" }, task: "click something" });
        await sleep(50);
        const mounted = shell.card();
        assert.ok(mounted, "control: the shell mounted its corner card host for a run the worker started");
        const { root } = mounted, frame = root.querySelector("iframe"), cw = frame?.contentWindow;
        assert.ok(cw && cw.posts, "control: the app frame's stand-in window is in place");
        const nonce = "nonce-cch";
        shell.send({ type: "ML_HOST_HELLO", nonce }, { id: "ext", url: "chrome-extension://ext/sidebar.html" });
        const offer = cw.posts.find((p) => p.m && p.m.__mlHostPort === nonce);
        assert.ok(offer && offer.transfer && offer.transfer[0], "control: the shell offered the app's private port with its nonce");
        const port = offer.transfer[0];
        const said = [];
        port.onmessage = (e) => said.push(e.data);
        port.postMessage({ __mlPortAck: nonce });
        await sleep(20);
        cw.posts.length = 0;

        const { w, posts } = await openCardGate("cchshell");
        await until(w, () => live(yes(w)), "the hold from appearing to end");
        port.postMessage({ __mlLightbox: "data:image/png;base64,AA==" });
        await sleep(20);
        const el = root.querySelector("#ml-lightbox");
        assert.ok(el, "control: the shell drew no lightbox over the card");
        const opened = said.splice(0);
        for (const m of opened) await w.raw(m);
        await settle(w);
        await press(w, yes(w));
        assert.equal(posts.length, 0, `a press was answered while the shell's lightbox lay over the corner card; the shell told the app ${JSON.stringify(opened)} when it opened it`);
        el.dispatchEvent(new shell.win.MouseEvent("click", { bubbles: true }));
        assert.ok(!root.querySelector("#ml-lightbox"), "control: the click did not close the lightbox");
        await sleep(20);
        const closed = said.splice(0);
        for (const m of closed) await w.raw(m);
        await settle(w);
        await press(w, yes(w));
        assert.equal(posts.length, 0, `a press right after the shell's lightbox closed was answered: the shell told the app ${JSON.stringify(closed)} when it closed it and no hold started`);
        await until(w, () => live(yes(w)), "the answers to come back after the hold");
        await press(w, yes(w));
        assert.deepEqual(posts.map((p) => p.decision), [true], "one press after the hold answers once");
    } finally {
        shell.win.close();
    }
});

// --- 6: the person's own move: a tab pick ---

// pin: a tab pick in the corner card starts the 400 ms hold
// guards: src/sidebar/card/hud-card.tsx CardAnswers (key={gateKey}); src/sidebar/transcript/answer-hold.ts useAnswerHold
test("PIN row 6a: a tab pick in the corner card starts the 400 ms hold: a press right after the pick posts nothing, one after the hold answers that run's gate once", async () => {
    const w = await loadSidebarWorld(), posts = [];
    w.window.Element.prototype.getBoundingClientRect = function () { return this.matches?.(".appr-btn") ? box(100, 500, 80, 24) : box(0, 0, 0, 0); };
    w.window.postMessage = (d) => { if (d.__mlSidebarApp === "approval") posts.push(d); };
    await w.raw({ __mlSidebarSurface: "card" });
    await w.dispatch(agentStart("cchtA", "run A"));
    await w.dispatch(agentStep("cchtA", 1, { seq: 1, pending: true, awaitingApproval: true, tool: "click", arguments: { selector: "#go" } }));
    await w.dispatch(agentStart("cchtB", "run B"));
    await w.dispatch(agentStep("cchtB", 1, { seq: 1, pending: true, awaitingApproval: true, tool: "click", arguments: { selector: "#go" } }));
    await w.flush();
    await settle(w);
    const tabs = [...w.shadow.querySelectorAll(".card-tabs .card-tab")];
    assert.equal(tabs.length, 2, "control: the card's tab strip lists both live runs");
    const on = tabs.findIndex((t) => t.classList.contains("on"));
    const other = tabs.findIndex((_, i) => i !== on);
    const otherHash = on === 0 ? "cchtB" : "cchtA";
    assert.ok(other >= 0, "control: another run's tab is there to pick");
    await press(w, tabs[other]);   // the person's pick: pointerdown, then its click
    assert.equal([...w.shadow.querySelectorAll(".card-tabs .card-tab")][other].classList.contains("on"), true, "control: the picked tab is shown");
    const b = yes(w);
    assert.ok(b, "control: the picked run's gate is drawn");
    assert.ok(heldNow(b), "the picked run's gate is held as the tab pick draws it");
    await press(w, b);
    assert.equal(posts.length, 0, "a press right after the tab pick, inside the hold it started, posted an answer");
    await until(w, () => live(yes(w)), "the hold from the tab pick to end");
    await press(w, yes(w));
    assert.deepEqual(posts.map((p) => [p.hash, p.decision]), [[otherHash, true]], "one press after the hold answers that run's gate once");
});
