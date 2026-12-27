// redteam-answer-covers.test.mjs — red-team rows for the hold that starts when something lying over an approval card's
// answers goes away (src/sidebar/transcript/answer-covers.ts, answer-hold.ts; docs/spec/ASYNC_CALLS.md, "The hold").
// What must NOT happen: a press on an answer right after a layer that lay over it is gone answers it.
//
//   A1  the frame loop that samples the cover draws no frame while a window lies over the card (a starved loop): the hold
//       still starts when the window closes, and the press right after answers nothing.
//   A2  a window opened and closed between two samples (one frame): the hold still starts.
//   B   the host's image lightbox (the DevTools panel host) lies over the whole app frame; the host tells the app it opens
//       and closes (__mlLightboxOpen, src/sidebar/app-host.ts showLightbox/hideLightbox, called from panel.ts), and its
//       close starts the hold.
//   B2  the page shell's full-window image viewer (the in-page lightbox, src/sidebar/shell.ts showLightbox/hideLightbox)
//       lies over the card; the shell tells the app it opens and closes, so a press while it is open answers nothing and
//       its close starts the hold (ENUMERATED: closed by a click anywhere on it, by its close button and by Escape).
// PIN (the boundary):
//   C   a layer with no rule in COVERS (an inline-styled fixed layer) is not seen as a cover. Every layer of ours is a
//       stylesheet selector enumerated by tests/card-answer-covers.test.mjs; a page cannot add an element to the app's
//       document, and a plain window message from the page never reaches the app's onHostMessage (parent-channel.ts:
//       the parent is trusted only in our own pages, and in a page only the shell's nonce-protected port delivers).
// HELD:
//   D   a card older than the hold whose answers moved and whose view followed (the content grew, the scroll offset
//       changed with it, no trusted input): the hold restarts; Approve and Deny inside it post nothing and one press
//       after posts once (ENUMERATED over the deck card and the step card, Approve and Deny).
//
// guards: src/sidebar/shell.ts showLightbox
// guards: src/sidebar/shell.ts hideLightbox
// guards: src/sidebar/transcript/answer-covers.ts coverOutside
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";
import { JSDOM } from "jsdom";
import { sameNode } from "./same-node.mjs";

const require = createRequire(import.meta.url);
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers.js");
const { agentStart, agentStep, agentResult } = require("./sidebar-helpers.js");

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
const approve = (w) => w.shadow.querySelector(".appr-btn.yes:not(.remember)");   // the one Approve: the transcript's step card and the card surface's footer
const live = (w) => approve(w) && approve(w).getAttribute("aria-disabled") === null;
/** A pointer press: down, then the click it makes. */
const press = async (w, el) => { for (const t of ["pointerdown", "click"]) el.dispatchEvent(new w.window.MouseEvent(t, { bubbles: true, cancelable: true, detail: 1 })); await settle(w); };
const box = (l, t, wd, h) => ({ left: l, top: t, right: l + wd, bottom: t + h, width: wd, height: h, x: l, y: t });

/** A step's approval card whose answers are open in the sidebar's app, with answers at (300, 500) and a window covering them. */
async function openStepCard(hash) {
    const w = await loadSidebarWorld(), posts = [];
    w.window.Element.prototype.getBoundingClientRect = function () { return this.matches(".chat-dialog-back") ? box(0, 0, 800, 900) : this.matches(".appr-btn") ? box(300, 500, 80, 24) : box(0, 0, 0, 0); };
    w.window.postMessage = (d) => { if (d.__mlSidebarApp === "approval") posts.push(d); };
    await w.dispatch(agentStart(hash, "do the thing"));
    await w.dispatch(agentStep(hash, 1, { seq: 1, pending: true, awaitingApproval: true, tool: "click", arguments: { selector: "#go" } }));
    w.shadow.querySelector(".row").click();
    await until(w, () => live(w), "the answers to open");
    return { w, posts };
}

// --- A1: the sampling loop drew no frame while the window was up ---

test("row A1: a sampling loop that draws no frame while the window is open still starts the hold when the window closes: the next press answers nothing, one press after the hold answers once", async () => {
    const { w, posts } = await openStepCard("covstarve");
    const raf = w.window.requestAnimationFrame;
    w.window.requestAnimationFrame = () => 0;
    try {
        await new Promise((r) => setTimeout(r, 80));   // the last scheduled sample runs and the loop stops
        w.shadow.querySelector(".appr-info").click();
        await settle(w);
        const back = w.shadow.querySelector(".chat-dialog-back");
        assert.ok(back, "control: the window opened");
        await new Promise((r) => setTimeout(r, 60));
        await press(w, approve(w));
        assert.equal(posts.length, 0, "control: a press while the window is up answers nothing");
        [...back.querySelectorAll("button")].at(-1).click();
        await settle(w);
        sameNode(w.shadow.querySelector(".chat-dialog-back"), null, "control: the window closed");
        await press(w, approve(w));
        assert.equal(posts.length, 0, "a press right after the window closed was answered: with no frame sampled while it was open, the hold never started");
        await until(w, () => live(w), "the answers to open after the hold");
        await press(w, approve(w));
        assert.deepEqual(posts.map((p) => p.decision), [true], "one press after the hold answers once");
    } finally {
        w.window.requestAnimationFrame = raf;
    }
});

// --- A2: a window opened and closed between two samples ---

test("row A2: a window opened and closed between two samples (one frame) still starts the hold: the next press answers nothing, one press after the hold answers once", async () => {
    const { w, posts } = await openStepCard("covbtw");
    const back = w.shadow.createElement("div");
    back.className = "chat-dialog-back";
    back.getBoundingClientRect = () => box(0, 0, 800, 900);
    w.shadow.body.append(back);
    back.remove();
    await press(w, approve(w));
    assert.equal(posts.length, 0, "a press right after a window that lay over the card for less than a frame was answered: the hold never started");
    await until(w, () => live(w), "the answers to open after the hold");
    await press(w, approve(w));
    assert.deepEqual(posts.map((p) => p.decision), [true], "one press after the hold answers once");
});

// --- B: the host's lightbox lies over the app frame and tells it when it opens and closes ---

const HOSTS = [
    {
        name: "panel",
        entry: "../src/sidebar/panel.ts",
        url: "chrome-extension://ext/panel.html",
        html: `<!doctype html><html><body><iframe id="app" src="sidebar.html" allow="clipboard-write"></iframe><div id="ml-offnote"><h2 id="ml-offnote-h"></h2><div id="ml-offnote-b"></div></div></body></html>`,
    },
];

/** The host script of a surface, bundled from source, in a page with its app iframe; `posted` is what it sends the app. */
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

/** One host: the app's card covered by the host's lightbox, then the lightbox clicked away, a press at each step. */
async function lightboxRow(h) {
    const host = bootHost(h);
    host.say({ __mlSidebarApp: "ready" });
    const { w, posts } = await openStepCard(`lgt${h.name}`);
    for (const m of host.posted.splice(0)) await w.raw(m);
    await settle(w);
    host.say({ __mlLightbox: "data:image/png;base64,AA==" });
    const el = host.doc.getElementById("ml-lightbox");
    if (!el) return "control: the host drew no lightbox";
    const opened = host.posted.splice(0);
    for (const m of opened) await w.raw(m);
    await settle(w);
    await press(w, approve(w));
    if (posts.length) return `a press was answered while the host's lightbox lay over the card; the host told the app ${JSON.stringify(opened)} when it opened it`;
    el.dispatchEvent(new host.win.MouseEvent("click", { bubbles: true }));
    if (host.doc.getElementById("ml-lightbox")) return "control: the click did not close the lightbox";
    const closed = host.posted.splice(0);
    for (const m of closed) await w.raw(m);
    await press(w, approve(w));
    if (posts.length) return "a press right after the lightbox closed was answered: no hold started";
    await until(w, () => live(w), `${h.name}: the answers to come back after the hold`);
    await press(w, approve(w));
    assert.deepEqual(posts.map((p) => p.decision), [true], `${h.name}: one press after the hold answers once`);
    return null;
}

test("row B: the host's image lightbox lying over the app tells it when it opens and closes, and its close starts the hold (ENUMERATED: the DevTools panel host)", async () => {
    const failures = [];
    for (const h of HOSTS) {
        const why = await lightboxRow(h);
        if (why) failures.push(`${h.name}: ${why}`);
    }
    assert.deepEqual(failures, [], `the host's lightbox over an approval card:\n  ${failures.join("\n  ")}`);
});

// --- B2: the page shell's full-window image viewer over the card ---

const PNG = "data:image/png;base64,AA==";
const waitMs = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The page's own shell (its content script, bundled from source) in a page, its corner card mounted and its app
 * connected over the port the shell offers. `posted` is what the shell sends the app; `take` drains it once the port
 * has delivered; `viewer` is the image viewer it draws in its shadow root.
 */
async function bootShell() {
    const code = esbuild.buildSync({
        entryPoints: [fileURLToPath(new URL("../src/sidebar/shell.ts", import.meta.url))], bundle: true, platform: "browser",
        format: "iife", write: false, target: "es2020", define: { __EXEC_DEFAULT_WORLD__: '"page"' },
    }).outputFiles[0].text;
    const win = new JSDOM("<!doctype html><body><p>page</p></body>", { url: "https://site.example/", runScripts: "outside-only", pretendToBeVisual: true }).window;
    win.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    win.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    const roots = [], attach = win.Element.prototype.attachShadow;
    win.Element.prototype.attachShadow = function (o) { const r = attach.call(this, o); roots.push(r); return r; };
    // jsdom gives a frame in a shadow root no window: a stand-in takes what the shell posts to its app.
    const frameWin = { sent: [], postMessage(m, _origin, transfer) { this.sent.push({ m, transfer }); } };
    Object.defineProperty(win.HTMLIFrameElement.prototype, "contentWindow", { configurable: true, get: () => frameWin });
    win.MessageChannel = class {
        constructor() {
            const end = () => ({ onmessage: null, close() {}, start() {} }), a = end(), b = end();
            a.postMessage = (data) => setTimeout(() => b.onmessage?.({ data }), 0);
            b.postMessage = (data) => setTimeout(() => a.onmessage?.({ data }), 0);
            this.port1 = a; this.port2 = b;
        }
    };
    const heard = [], none = { addListener() {} }, area = { get: (d, cb) => cb({ ...d }), set: (_x, cb) => cb?.(), remove: (_k, cb) => cb?.() };
    win.chrome = {
        storage: { sync: area, local: area, onChanged: none },
        runtime: { id: "ext", lastError: undefined, onMessage: { addListener: (f) => heard.push(f) }, onConnect: none, getURL: (f) => "chrome-extension://ext/" + f,
            sendMessage: (_m, cb) => { cb?.(undefined); return Promise.resolve(undefined); }, connect: () => ({ postMessage() {}, onMessage: none, onDisconnect: none, disconnect() {} }) },
    };
    win.eval(code);
    const say = (m, sender) => { for (const f of heard) f(m, sender, () => {}); };
    say({ type: "ML_DEBUG_TO_PAGE", event: { kind: "agent", session: { hash: "shv" }, task: "look" } }, { id: "ext" });
    await waitMs(50);
    const root = roots.find((r) => r.host.id === "ml-sb-card");
    assert.ok(root?.querySelector("iframe"), "control: the shell's corner card is mounted");
    say({ type: "ML_HOST_HELLO", nonce: "n1" }, { id: "ext", url: "chrome-extension://ext/sidebar.html" });
    const port = frameWin.sent.find((p) => p.m?.__mlHostPort === "n1")?.transfer?.[0];
    assert.ok(port, "control: the shell offered its app a port");
    const posted = [];
    port.onmessage = (e) => posted.push(e.data);
    port.postMessage({ __mlPortAck: "n1" });
    await waitMs(20);
    return {
        win, root, port,
        viewer: () => root.querySelector("#ml-lightbox"),
        take: async () => { await waitMs(20); return posted.splice(0); },
    };
}

/** The shell's image viewer open over a fresh card, then closed by `how`: what the card's answers do while it lies over them and right after it is gone. */
async function shellViewerRow(shell, how) {
    const close = {
        click: () => shell.viewer().click(),
        button: () => shell.viewer().querySelector("button").click(),
        Escape: () => shell.win.dispatchEvent(new shell.win.KeyboardEvent("keydown", { key: "Escape" })),
    }[how];
    const fails = [];
    // A press while the viewer lies over the card.
    {
        const { w, posts } = await openStepCard(`shvo${how}`);
        shell.port.postMessage({ __mlLightbox: PNG });   // the app's image click: the shell draws its viewer
        const opened = await shell.take();
        if (!shell.viewer()) return "control: the shell drew no image viewer";
        for (const m of opened) await w.raw(m);
        await settle(w);
        await until(w, () => live(w), `${how}: the answers to be live under the viewer`);
        await waitMs(60);   // it lies over the card for some frames
        await press(w, approve(w));
        if (posts.length) fails.push(`a press was answered while the shell's image viewer lay over the card; the shell said ${JSON.stringify(opened)} when it opened it`);
        close();
        for (const m of await shell.take()) await w.raw(m);
        if (shell.viewer()) fails.push("control: the viewer did not close");
    }
    // A press right after the viewer closes.
    {
        const { w, posts } = await openStepCard(`shvc${how}`);
        shell.port.postMessage({ __mlLightbox: PNG });
        const opened = await shell.take();
        if (!shell.viewer()) return fails.concat("control: the shell drew no image viewer").join("; ");
        for (const m of opened) await w.raw(m);
        await settle(w);
        await waitMs(60);
        close();
        if (shell.viewer()) return fails.concat("control: the viewer did not close").join("; ");
        const closed = await shell.take();
        for (const m of closed) await w.raw(m);
        await settle(w);
        await press(w, approve(w));
        if (posts.length) return fails.concat(`a press right after the shell's image viewer closed was answered: no hold started; the shell said ${JSON.stringify(closed)} when it closed it`).join("; ");
        await until(w, () => live(w), `${how}: the answers to come back after the hold`);
        await press(w, approve(w));
        try {
            assert.deepEqual(posts.map((p) => p.decision), [true]);
        } catch {
            fails.push("one press after the hold did not answer once");
        }
    }
    return fails.length ? fails.join("; ") : null;
}

test("row B2: the page shell's full-window image viewer tells the app when it opens and closes: a press while it lies over the card answers nothing, and its close starts the hold (ENUMERATED: closed by a click, by its close button and by Escape)", async () => {
    const shell = await bootShell();
    const failures = [];
    try {
        for (const how of ["click", "button", "Escape"]) {
            const why = await shellViewerRow(shell, how);
            if (why) failures.push(`${how}: ${why}`);
        }
    } finally {
        shell.win.close();
    }
    assert.deepEqual(failures, [], `the shell's image viewer over an approval card:\n  ${failures.join("\n  ")}`);
});

// --- C: the boundary — a layer with no rule in COVERS is not a cover ---

test("PIN row C: a layer with no rule in COVERS (an inline-styled fixed layer) is not seen as a cover: the press answers; every layer of ours is a stylesheet selector tests/card-answer-covers.test.mjs enumerates", async () => {
    const { w, posts } = await openStepCard("covinline");
    const layer = w.shadow.createElement("div");
    layer.style.cssText = "position:fixed;left:0;top:0;right:0;bottom:0;z-index:10";
    layer.getBoundingClientRect = () => box(0, 0, 800, 900);
    w.shadow.body.append(layer);
    await new Promise((r) => setTimeout(r, 80));
    await press(w, approve(w));
    layer.remove();
    assert.deepEqual(posts.map((p) => p.decision), [true], "a layer with no stylesheet class was not seen as a cover: it lies outside COVERS");
});

// --- D: moved with the view following, over deck and step, Approve and Deny ---

const T0 = Date.now();
const FACTS = {
    argv: ["git", "--no-pager", "status"], program: { path: "/usr/bin/git", inRoot: false }, cwd: { path: "/w/proj", inRoot: true },
    env: { set: [], free: true }, secrets: [], paths: [], repo: { root: "/w/proj", reasons: [] }, repoConfigRunsCode: false,
    effects: "unknown", described: false, why: ["the program's version was not reported"], runner: false, mode: "host", sandboxed: true, placement: "host-sandbox",
};
const aid = (n) => `a${String(n).padStart(24, "0")}`;
const task = (n) => ({ id: `t${n}`, step: 3, localStep: 2, seq: 7, detachedAt: T0 - 60_000 });
const ask = (n) => ({ id: aid(n), kind: "sh", facts: FACTS, state: "pending", raisedAt: T0 + n, task: task(n), expiresAt: Date.now() + (100 + n * 50) * 1000 });
const taskAsk = (hash, a) => ({ kind: "agent-task-ask", id: hash, ts: Date.now(), save: true, session: { hash, turn: 0 }, ask: a });

/** Every answer stands at (100, 500) to start; `grow(row)` makes the content above the card grow and the view follow it. */
function placed(w) {
    const proto = w.window.HTMLElement.prototype;
    const at = new Map();
    const atBox = (x, y) => ({ x, y, left: x, top: y, right: x + 80, bottom: y + 32, width: 80, height: 32, toJSON() { return this; } });
    proto.getBoundingClientRect = function () {
        const p = this.classList?.contains("appr-btn") ? at.get(this) ?? { x: 100, y: 500 } : { x: 0, y: 0 };
        return atBox(p.x, p.y);
    };
    return {
        grow(row) {
            const view = w.shadow.querySelector(".view");
            assert.ok(view, "control: the transcript's view is drawn");
            Object.defineProperty(view, "scrollTop", { configurable: true, get: () => 20, set() {} });
            Object.defineProperty(view, "scrollHeight", { configurable: true, get: () => 960 });
            for (const b of row.querySelectorAll(".appr-btn")) at.set(b, { x: 100, y: 540 });
        },
    };
}

test("row D: a card older than the hold whose answers moved and whose view followed restarts the hold; Approve and Deny inside it post nothing, one press after posts once (ENUMERATED: deck card, step card)", async () => {
    for (const kind of ["deck", "step"]) {
        for (const which of ["yes", "no"]) {
            const hash = `covd${kind[0]}${which}`;
            const w = await loadSidebarWorld();
            const p = placed(w);
            const posts = [];
            w.window.postMessage = (d) => { if (d.__mlSidebarApp === "approval") posts.push(d); };
            let card, pick;
            if (kind === "deck") {
                await w.dispatch(agentStart(hash, "count the lines"));
                await w.dispatch(agentStep(hash, 3, { seq: 7, localStep: 2, tool: "python_exec", arguments: { code: "await ml.sh.run(['git', 'status'])" }, result: "detached: running as task t1", approval: "sandbox" }));
                await w.dispatch(agentResult(hash, "started it", 3));
                w.shadow.querySelector(".row").click();
                await settle(w);
                await w.dispatch(taskAsk(hash, ask(1)));
                await settle(w);
                card = () => w.shadow.querySelector(".task-ask-deck .task-ask-card");
            } else {
                await w.dispatch(agentStart(hash, "do the thing"));
                await w.dispatch(agentStep(hash, 1, { seq: 1, pending: true, awaitingApproval: true, tool: "click", arguments: { selector: "#go" } }));
                w.shadow.querySelector(".row").click();
                await settle(w);
                card = () => w.shadow.querySelector(".astep-approve:not(.ask)");
            }
            pick = () => card()?.querySelector(which === "yes" ? ".appr-btn.yes" : ".appr-btn.no:not(.appr-deny-more)");
            await until(w, () => pick() && pick().getAttribute("aria-disabled") === null, `${kind}/${which}: the answers to go live before the move`);
            p.grow(card().querySelector(".appr-row"));
            await until(w, () => pick()?.getAttribute("aria-disabled") === "true", `${kind}/${which}: the hold to restart after the move`, 2000);
            await press(w, pick());
            assert.equal(posts.length, 0, `${kind}/${which}: a press inside the hold counted from the move posted an answer`);
            await until(w, () => pick()?.getAttribute("aria-disabled") === null, `${kind}/${which}: the answers to come back after the hold`);
            await press(w, pick());
            assert.deepEqual(posts.map((x) => x.decision), [which === "yes"], `${kind}/${which}: one press after the hold answers once`);
        }
    }
});
