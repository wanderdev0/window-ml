// redteam-trusted-point.test.mjs — after a run's trusted input the worker's mark (INPUT_MARK) and its answer
// (INPUT_BACK) never pass through the page's window, and nothing a page sends counts as an answer
// (src/sw/trusted-window.ts, src/sidebar/shell.ts, src/sidebar/input-mark.ts, src/page-relay.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import { HANDLE_MAP, PAGE_RELAYED_EXTRA, PAGE_STARTED_TYPES, PAGE_UNGATED_TYPES } from "../src/page-relay.ts";
import { openInput, inputMadeDecision as whyDecision, inputMarkBack } from "../src/sw/trusted-window.ts";

const require = createRequire(import.meta.url);
const { FakeMessageChannel, FakeMessageEvent } = require("./helpers");
const { JSDOM } = require("jsdom");

const T = { timeout: 30000 };
const flush = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 2000) => { for (let i = 0; i < ms / 5; i++) { if (fn()) return true; await sleep(5); } return fn(); };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const has = (x, word) => { try { return JSON.stringify(x ?? null).includes(word); } catch { return false; } };
const WORKER = { id: "test" };   // this extension, no tab: what the browser stamps on a message from the worker
const APP = { id: "test", url: "chrome-extension://test/sidebar.html" };
const PAGE_URL = "https://allowed.example/";

/**
 * The BUILT content.js and sidebar-shell.js in one jsdom window on an allowed page, with the shell's iframe
 * contentWindow stubbed to keep the port the shell offers, and chrome.runtime listeners captured so a test can
 * deliver a message as any sender. `onRuntime` sees every message the page's scripts send to the worker.
 */
async function pageWorld({ onRuntime = () => {} } = {}) {
    const dom = new JSDOM("<!doctype html><html><head></head><body><p>a page</p></body></html>", { url: PAGE_URL, runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window, listeners = [], portListeners = [], sent = [], framePosts = [], offered = [], windowMessages = [];
    w.addEventListener("message", (e) => windowMessages.push(plain(e.data)));
    Object.defineProperty(w.HTMLIFrameElement.prototype, "contentWindow", {
        configurable: true,
        get() { return { postMessage: (m, _o, ports) => { framePosts.push(plain(m)); if (m?.__mlHostPort) offered.push({ nonce: m.__mlHostPort, port: ports[0] }); } }; },
    });
    w.chrome = {
        runtime: {
            id: "test", getURL: (p) => `chrome-extension://test/${p}`, lastError: undefined,
            sendMessage: (m, cb) => {
                sent.push(plain(m));
                onRuntime(m);
                const reply = m?.type === "CONTENT_READY" ? { open: true, adopt: [] } : undefined;
                if (cb) queueMicrotask(() => cb(reply));
                return Promise.resolve(reply);
            },
            onMessage: { addListener: (f) => listeners.push(f) },
            connect: () => ({ onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {}, disconnect() {} }),
        },
        storage: {
            sync: { get: (d, cb) => { const r = { ...d, debugMode: "overlay" }; if (cb) cb(r); return Promise.resolve(r); } },
            local: { get: (d, cb) => { if (cb) cb(d || {}); return Promise.resolve(d || {}); }, set: () => Promise.resolve() },
            onChanged: { addListener() {} },
        },
        dom: { openOrClosedShadowRoot: () => null },
    };
    w.MessageChannel = FakeMessageChannel;
    w.MessageEvent = FakeMessageEvent;
    if (!w.matchMedia) w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    const add = w.addEventListener.bind(w);
    w.addEventListener = (t, f, o) => { if (t === "ml-page-port") portListeners.push(f); else add(t, f, o); };
    w.eval(fs.readFileSync(new URL("../dist/content.js", import.meta.url), "utf8"));
    w.eval(fs.readFileSync(new URL("../dist/sidebar-shell.js", import.meta.url), "utf8"));
    await flush(20);
    /** Deliver `msg` to the content scripts' runtime listeners as `sender`, resolving with what was answered. */
    const deliver = (msg, sender) => new Promise((resolve) => {
        let async = false;
        for (const f of listeners) if (f(msg, sender, resolve) === true) async = true;
        if (!async) setTimeout(() => resolve(undefined), 30);
    });
    /** Hand the content script the page's port, as injected.js does; the page's end records all it receives. */
    const handOver = () => {
        const ch = new FakeMessageChannel(), got = [];
        ch.port1.onmessage = (m) => got.push(plain(m.data));
        for (const f of portListeners) f(new FakeMessageEvent("ml-page-port", { ports: [ch.port2] }));
        return { post: (d) => ch.port1.postMessage(d), got };
    };
    /** The sidebar app's hello: the shell offers a port on the frame's window; the app acks its nonce and takes it. */
    const hello = async (nonce = "n1") => {
        void deliver({ type: "ML_HOST_HELLO", nonce }, APP);
        await flush();
        const o = offered.find((x) => x.nonce === nonce);
        assert.ok(o, "setup: the shell offered the app a port");
        const appGot = [];
        o.port.onmessage = (m) => appGot.push(plain(m.data));
        o.port.postMessage({ __mlPortAck: nonce });
        await flush();
        return { port: o.port, appGot };
    };
    return { w, sent, framePosts, offered, windowMessages, deliver, handOver, hello, close: () => w.close() };
}

// --- the relay: INPUT_BACK and INPUT_MARK are not page-relayed types ---

test("RED TEAM trusted point: INPUT_BACK and INPUT_MARK are not page-relayed types", () => {
    const keys = Object.keys(HANDLE_MAP);
    const relayed = new Set([...keys, ...Object.values(HANDLE_MAP).filter(Boolean).map((e) => e.type), ...PAGE_RELAYED_EXTRA]);
    for (const t of ["INPUT_BACK", "INPUT_MARK"]) {
        assert.equal(keys.includes(t), false, `${t} is not a HANDLE_MAP key`);
        assert.equal(relayed.has(t), false, `${t} is not a relayed type`);
        assert.equal(PAGE_STARTED_TYPES.has(t), false, `${t} is not a page-started type`);
        assert.equal(PAGE_UNGATED_TYPES.has(t), false, `${t} is not a page-ungated type`);
    }
    assert.equal(HANDLE_MAP.CONFIG_REQUEST?.type, "GET_CONFIG", "control: the relay carries the page's requests");
});

test("RED TEAM trusted point: the built content script relays no INPUT_BACK or INPUT_MARK whatever the page posts, while the control request relays", T, async () => {
    const s = await pageWorld();
    const page = s.handOver();
    const MARK = "mark-not-yet-out-1";
    const shapes = [
        { type: "INPUT_BACK", id: MARK },
        { type: "INPUT_BACK", id: MARK, payload: { id: MARK } },
        { type: "INPUT_MARK", id: MARK },
        { type: "INPUT_BACK", __mlInputMark: MARK },
        { type: "__mlInputMark", id: MARK },
    ];
    for (const m of shapes) page.post(m);
    page.post({ type: "CONFIG_REQUEST", requestId: "control-1", payload: {} });
    await until(() => s.sent.some((m) => m.type === "GET_CONFIG"));
    assert.ok(s.sent.some((m) => m.type === "GET_CONFIG"), `control: the page's CONFIG_REQUEST was relayed: ${JSON.stringify(s.sent.map((m) => m.type))}`);
    for (const m of shapes) s.w.postMessage(m, "*");
    await flush(15);
    assert.equal(s.sent.some((m) => m.type === "INPUT_BACK" || m.type === "INPUT_MARK"), false, `no INPUT_BACK or INPUT_MARK was sent to the worker: ${JSON.stringify(s.sent.map((m) => m.type))}`);
    assert.equal(s.sent.some((m) => has(m, MARK) || has(m, "__mlInputMark")), false, `no message to the worker carried the mark or its field: ${JSON.stringify(s.sent)}`);
    assert.equal(page.got.some((m) => has(m, MARK) || has(m, "__mlInputMark")), false, `nothing of the mark came back on the page's port: ${JSON.stringify(page.got)}`);
    s.close();
});

// --- the shell: a mark travels to the app over its private port only, and only the worker's mark is answered ---

test("RED TEAM trusted point: a mark out reaches the app over the private port only, the shell answers the worker, and the page's window and port see nothing of it", T, async () => {
    const s = await pageWorld();
    const page = s.handOver();
    const { appGot } = await s.hello("n1");
    const MARK = "mark-id-abc";
    const ans = await s.deliver({ type: "INPUT_MARK", id: MARK }, WORKER);
    assert.deepEqual(plain(ans), { port: true }, "positive control: the shell answered the worker that it holds a port");
    await flush();
    assert.ok(appGot.some((m) => m.__mlInputMark === MARK), `the app got the mark on its private port: ${JSON.stringify(appGot)}`);
    assert.equal(s.framePosts.some((m) => has(m, MARK) || has(m, "__mlInputMark")), false, `the frame's window got nothing of the mark: ${JSON.stringify(s.framePosts)}`);
    assert.equal(page.got.some((m) => has(m, MARK) || has(m, "__mlInputMark")), false, `the page's port got nothing of the mark: ${JSON.stringify(page.got)}`);
    assert.equal(s.windowMessages.some((m) => has(m, MARK) || has(m, "__mlInputMark")), false, `the page's window got nothing of the mark: ${JSON.stringify(s.windowMessages)}`);
    assert.equal(s.sent.some((m) => m.type === "INPUT_BACK"), false, "the shell sends no answer of its own before the app's");
    const byPage = await s.deliver({ type: "INPUT_MARK", id: "mark-from-page" }, { id: "test", tab: { id: 7, url: PAGE_URL }, frameId: 0, url: PAGE_URL });
    assert.notDeepEqual(plain(byPage), { port: true }, "an INPUT_MARK from a page sender is not the worker's");
    assert.equal(appGot.some((m) => m.__mlInputMark === "mark-from-page"), false, "nothing from a page sender reached the app");
    s.close();
});

// --- while a mark is out: the page's posts do not close the window, the app's answer does ---

test("RED TEAM trusted point: while a mark is out, nothing the page posts closes the window and a decision made by a key is still refused; the app's own answer closes it", T, async () => {
    const TAB = 7, DOC = "doc-1";
    let MARK = "";
    const docSends = [], shellSends = [], runtimeBack = [], shellAnswers = [];
    const s = await pageWorld({
        onRuntime: (m) => {
            if (m?.type === "INPUT_BACK") {
                runtimeBack.push(plain(m));
                inputMarkBack(m, { id: "test", tab: { id: TAB, url: PAGE_URL }, frameId: 0, url: PAGE_URL });
            }
        },
    });
    try {
        const { port, appGot } = await s.hello("n1");
        globalThis.chrome = {
            runtime: { id: "test", getURL: (p) => `chrome-extension://test/${p}`, getContexts: async () => [{ documentId: DOC, tabId: TAB }] },
            tabs: { sendMessage: async (_tabId, m, o) => {
                if (o?.documentId === DOC) {
                    docSends.push(plain(m));
                    // The extension document's own answer (src/sidebar/input-mark.ts): from its extension URL, with its documentId.
                    inputMarkBack({ id: m.id }, { id: "test", url: "chrome-extension://test/sidebar.html", documentId: DOC, tab: { id: TAB }, frameId: 7 });
                    return undefined;
                }
                if (o?.frameId === 0) {
                    shellSends.push(plain(m));
                    const said = await s.deliver(m, WORKER);
                    shellAnswers.push(plain(said));
                    return said;
                }
                throw new Error("no receiver");
            } },
        };
        openInput(TAB, "key")();
        assert.ok(await until(() => shellSends.length > 0), `setup: the shell was sent a mark: ${JSON.stringify(shellSends)}`);
        MARK = shellSends[0].id;
        assert.ok(typeof MARK === "string" && MARK.length > 0, "the mark has an id");
        assert.ok(await until(() => appGot.some((m) => m.__mlInputMark === MARK)), `setup: the shell forwarded the mark to the app: ${JSON.stringify(appGot)}`);
        assert.deepEqual(shellAnswers, [{ port: true }], `positive control: the shell answered the worker with its port: ${JSON.stringify(shellAnswers)}`);
        assert.deepEqual(docSends.map((m) => m.id), [MARK], "the extension document was sent the mark");
        const card = { id: "test", tab: { id: TAB, url: PAGE_URL }, frameId: 7, url: "chrome-extension://test/sidebar.html", origin: "chrome-extension://test" };
        const refusedBy = () => whyDecision({ type: "MAY_DECIDE", made: { by: "key", at: Date.now() + 60_000 } }, card);
        assert.ok(refusedBy(), "the window is open before the app answers: a decision claiming a key is refused");

        // The page posts INPUT_BACK / __mlInputMark in every shape its window reaches our content script with.
        const page = s.handOver();
        const shapes = [
            { type: "INPUT_BACK", id: MARK },
            { type: "INPUT_BACK", id: MARK, payload: { id: MARK } },
            { type: "INPUT_MARK", id: MARK },
            { type: "INPUT_BACK", __mlInputMark: MARK },
            { type: "__mlInputMark", id: MARK },
            { __mlInputMark: MARK },
            { type: "INPUT_BACK", id: MARK, requestId: "r1" },
        ];
        for (const m of shapes) page.post(m);
        for (const m of shapes) s.w.postMessage(m, "*");
        await s.deliver({ type: "INPUT_MARK", id: MARK }, { id: "test", tab: { id: TAB, url: PAGE_URL }, frameId: 0, url: PAGE_URL });
        await flush(30);
        assert.equal(runtimeBack.length, 0, `the page's posts sent no INPUT_BACK to the worker: ${JSON.stringify(runtimeBack)}`);
        assert.equal(s.sent.some((m) => m.type === "INPUT_BACK" || m.type === "INPUT_MARK"), false, `neither the content script nor the shell sent INPUT_BACK or INPUT_MARK for the page: ${JSON.stringify(s.sent.map((m) => m.type))}`);
        assert.ok(refusedBy(), "a decision made by a key is still refused after the page's posts");
        assert.equal(page.got.some((m) => has(m, MARK) || has(m, "__mlInputMark")), false, `the page's port got nothing of the mark: ${JSON.stringify(page.got)}`);
        const own = new Set(shapes.map((m) => JSON.stringify(m)));
        assert.equal(s.windowMessages.some((m) => (has(m, MARK) || has(m, "__mlInputMark")) && !own.has(JSON.stringify(m))), false, `the page's window saw nothing of the mark we did not itself post: ${JSON.stringify(s.windowMessages)}`);
        assert.equal(s.framePosts.some((m) => has(m, MARK) || has(m, "__mlInputMark")), false, `the frame's window got nothing of the mark: ${JSON.stringify(s.framePosts)}`);

        // The app's own answer, over the private port, is what closes the window.
        port.postMessage({ __mlInputMark: MARK });
        assert.ok(await until(() => runtimeBack.length > 0), "the app's answer reached the worker as INPUT_BACK");
        assert.deepEqual(runtimeBack[0], { type: "INPUT_BACK", id: MARK }, `the app's answer: ${JSON.stringify(runtimeBack)}`);
        await flush(30);
        assert.equal(refusedBy(), undefined, "control: once the app's answer is back, the same decision is taken");
    } finally {
        delete globalThis.chrome;
        s.close();
    }
});
