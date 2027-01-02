// shell-viewer-said.test.mjs — the page shell tells its app when what it draws over the frame, its image viewer and its corner menu, opens and closes.
//
// guards: src/sidebar/shell.ts showCornerMenu
// guards: src/sidebar/shell.ts hideCornerMenu
// guards: src/sidebar/shell.ts showLightbox
// guards: src/sidebar/shell.ts hideLightbox
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import esbuild from "esbuild";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const PNG = "data:image/png;base64,AA==";
let win, root, port, posts;

/** The shell's content script in a page, its corner card mounted and its app connected. jsdom gives a frame in a shadow root no window, so a stand-in takes what the shell posts. */
before(async () => {
    const code = esbuild.buildSync({
        entryPoints: [fileURLToPath(new URL("../src/sidebar/shell.ts", import.meta.url))], bundle: true, platform: "browser",
        format: "iife", write: false, target: "es2020", define: { __EXEC_DEFAULT_WORLD__: '"page"' },
    }).outputFiles[0].text;
    win = new JSDOM("<!doctype html><body><p>page</p></body>", { url: "https://site.example/", runScripts: "outside-only", pretendToBeVisual: true }).window;
    win.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    win.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    const roots = [], attach = win.Element.prototype.attachShadow;
    win.Element.prototype.attachShadow = function (o) { const r = attach.call(this, o); roots.push(r); return r; };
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
    await wait(50);
    root = roots.find((r) => r.host.id === "ml-sb-card");
    assert.ok(root?.querySelector("iframe"), "control: the corner card is mounted");
    say({ type: "ML_HOST_HELLO", nonce: "n1" }, { id: "ext", url: "chrome-extension://ext/sidebar.html" });
    port = frameWin.sent.find((p) => p.m?.__mlHostPort === "n1")?.transfer?.[0];
    assert.ok(port, "control: the shell offered its app a port");
    posts = [];
    port.onmessage = (e) => posts.push(e.data);
    port.postMessage({ __mlPortAck: "n1" });
    await wait(20);
});
after(() => win.close());

/** What the app heard since the last look about one thing the shell draws over it, in order. The shell's answer is a
 *  second timer after the app's own message: after a stall longer than 20 ms it is still queued when the first wait
 *  ends, and a 0 ms timer set then runs behind it. */
const said = async (key = "__mlLightboxOpen") => { await wait(20); await wait(0); return posts.splice(0).filter((m) => key in m).map((m) => m[key]); };
const viewer = () => root.querySelector("#ml-lightbox");

// --- the viewer over the frame ---

test("ENUMERATED: the shell says once that its image viewer opened and once that it closed, by a click, by its button and by Escape", async () => {
    const ways = {
        click: () => viewer().click(),
        button: () => viewer().querySelector("button").click(),
        Escape: () => win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape" })),
    };
    await said();
    for (const [how, close] of Object.entries(ways)) {
        port.postMessage({ __mlLightbox: PNG });
        assert.deepEqual(await said(), [true], `${how}: opened`);
        assert.ok(viewer(), `${how}: the viewer is drawn`);
        close();
        assert.ok(!viewer(), `${how}: the viewer is gone`);
        assert.deepEqual(await said(), [false], `${how}: closed`);
    }
    win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape" }));
    assert.deepEqual(await said(), [], "with no viewer open nothing is said");
});

// --- the corner menu over the card ---

test("ENUMERATED: the shell says once that its corner menu opened and once that it closed, however it is closed", async () => {
    const OPEN = "__mlCornerMenuOpen", menu = () => root.querySelector("#ml-sb-card-menu");
    const ways = {
        "a press on the page": () => win.document.body.dispatchEvent(new win.MouseEvent("pointerdown", { bubbles: true, composed: true })),
        Escape: () => win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape" })),
        "the page losing the focus": () => win.dispatchEvent(new win.Event("blur")),
        "one of its items": () => menu().querySelector("button").click(),
        "the card's own word": () => port.postMessage({ __mlSidebarCornerMenuDismiss: true }),
    };
    await said(OPEN);
    for (const [how, close] of Object.entries(ways)) {
        port.postMessage({ __mlSidebarCornerMenu: { x: 5, y: 5, hash: "shv", live: false } });
        assert.deepEqual(await said(OPEN), [true], `${how}: opened`);
        assert.ok(menu(), `${how}: the menu is drawn`);
        close();
        assert.deepEqual(await said(OPEN), [false], `${how}: closed`);
        assert.ok(!menu(), `${how}: the menu is gone`);
    }
    win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape" }));
    assert.deepEqual(await said(OPEN), [], "with no menu open nothing is said");
});
