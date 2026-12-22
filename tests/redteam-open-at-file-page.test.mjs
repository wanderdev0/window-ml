// redteam-open-at-file-page.test.mjs — the chat page's side of opening at a file: the `{ type: "file", hash, path }`
// frame a worker sends on the page's `ml-sessions` port reaches the files panel only through `LocalHost.onOpenFile`
// (set by the extension's chat entry alone), a host that does not opt in drops it with no panel, no preview, no error,
// and the panel's go-to never previews a hidden file, sends no filePreview command for one and shows no file content
// outside the open overlay (row o and row f).
//
// Written against 40b1a12f, where `LocalHost` has no `onOpenFile` field and ignores `file` frames: the controls (a
// LocalHost with `onOpenFile = requestFileGoTo` sets the go-to, and the mounted panel opens at the file) are red until
// the feature is built. The panel's behaviour on `requestFileGoTo` holds today and is pinned here as the security
// property the frame must inherit.
//
// Limits of row (o), as the builder stated them: HubHost and FakeHost have no frame path and no test seam to inject
// one, so "a hub or the web build never sends a file frame" is covered by there being no path, not by a driven row;
// the chat-ext entry that sets `onOpenFile` is exercised end-to-end by the builder with the built extension.
import { test, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";
import { ChatStore } from "../src/chat/chat-store.ts";
import { FakeHost } from "../src/chat/fake-host.ts";
import { LocalHost } from "../src/chat/local-host.ts";
import { SESSION_CONTRACT_VERSION } from "../src/session/session-host.ts";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true, url: "https://chat.test/" });
Object.assign(globalThis, {
    window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node, Event: dom.window.Event, ShadowRoot: dom.window.ShadowRoot, KeyboardEvent: dom.window.KeyboardEvent,
    addEventListener: dom.window.addEventListener.bind(dom.window), removeEventListener: dom.window.removeEventListener.bind(dom.window),
});
const { h, render } = createRequire(import.meta.url)("preact");
const T = { timeout: 10000 };
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const frame = () => new Promise((r) => setTimeout(r, 60));
async function until(done, cap = 600) { for (let i = 0; i < cap && !done(); i++) await flush(1); }

let FilesPanel, filesMode, filesOpen, FilePreviewOverlay, filePreviewOpen, closeFilePreview, requestFileGoTo, fileGoTo;
before(async () => {
    ({ FilesPanel, filesMode, filesOpen } = await import("../src/chat/files-panel.tsx"));
    ({ FilePreviewOverlay, filePreviewOpen, closeFilePreview } = await import("../src/chat/file-preview.tsx"));
    ({ requestFileGoTo, fileGoTo } = await import("../src/sidebar/transcript/file-goto.ts"));
});

const KEY = "r:aaaa0001";
const HASH = "aaaa0001";
const PATH = "agent/a.txt";
const runtime = { id: "r", name: "r", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, filePreview: true }, grants: [{ scope: "view" }, { scope: "drive" }] };
const summary = { id: { runtime: "r", hash: HASH }, kind: "agent", status: "running", task: "t", createdTs: 1000, lastTs: 1000, pendingApprovals: 0, saved: true };
const RUNTIME = { id: "local", name: "This browser", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, capabilities: {}, grants: [{ scope: "view" }, { scope: "drive" }, { scope: "approve" }, { scope: "screen" }] };
const LOCAL_SUMMARY = { id: { runtime: "local", hash: HASH }, kind: "agent", status: "running", task: "t", createdTs: 1000, lastTs: 1000, pendingApprovals: 0, saved: true };
const file = (name, over = {}) => ({ name, size: 100, mtimeMs: 1795100000000, ...over });
const dir = (name, children, over = {}) => ({ name, children, ...over });
const TREE = () => [
    dir("agent", [
        file("keys.env", { hidden: true, preview: { text: "SECRET-KEY-VALUE" } }),
        file("shown.txt", { preview: { text: "hello shown" } }),
        file("twin", { preview: { text: "one" } }), file("twin", { preview: { text: "two" } }),
    ]),
    dir("other", []),
];

/** A connected pair of ports, as local-host.test.mjs: cloned and delivered asynchronously, disconnect fires the other end. */
function portPair() {
    const ends = [{ on: [], off: [] }, { on: [], off: [] }];
    let open = true;
    const end = (me, other) => ({
        postMessage: (m) => {
            if (!open) throw new Error("Attempting to use a disconnected port object");
            const copy = structuredClone(m);
            queueMicrotask(() => { if (open) for (const h of other.on) h(copy); });
        },
        onMessage: { addListener: (fn) => me.on.push(fn) },
        onDisconnect: { addListener: (fn) => me.off.push(fn) },
        disconnect: () => { if (!open) return; open = false; for (const h of other.off) h(); },
    });
    return { client: end(ends[0], ends[1]), server: end(ends[1], ends[0]) };
}

/** A LocalHost over a port pair whose worker end the test holds, with what the page posted to its worker. */
function localHost() {
    const pair = portPair();
    const sent = [];
    pair.server.onMessage.addListener((m) => sent.push(m));
    const host = new LocalHost(() => pair.client);
    const store = new ChatStore(host);
    store.start();
    return { host, store, pair, sent };
}
const serveRuntime = async (pair) => { pair.server.postMessage({ type: "runtime", runtime: RUNTIME }); await flush(); };
const sendFile = (pair, msg) => pair.server.postMessage(msg);

let host, store, root, over;
async function setup(tree = TREE()) {
    host = new FakeHost({ runtimes: [runtime], sessions: [{ summary }] });
    host.setFiles(KEY, tree);
    store = new ChatStore(host);
    store.start();
    await flush();
    store.open(KEY);
    await flush();
    if (root) render(null, root);
    if (over) render(null, over);
    document.body.innerHTML = "";
    root = document.createElement("div");
    over = document.createElement("div");
    document.body.append(root, over);
    render(h(FilesPanel, { store, sessionKey: KEY, narrow: false }), root);
    render(h(FilePreviewOverlay, { store }), over);
    await frame();
    await flush();
}
const listed = () => host.commands.filter((c) => c.type === "files.list" && c.limit !== 1).map((c) => `${c.path}${c.cursor ? "@" + c.cursor : ""}`);
const marked = () => [...root.querySelectorAll(".fp-target")];
const sayings = () => root.querySelector(".fp-path-err")?.textContent;
const previews = () => host.commands.filter((c) => c.type === "files.preview");
const dialog = () => document.querySelector('[role="dialog"]');

beforeEach(() => { filesOpen.value = false; filesMode.value = "tree"; filePreviewOpen.value = null; fileGoTo.value = null; });
afterEach(() => { filePreviewOpen.value = null; fileGoTo.value = null; });

// --- the frame reaches the page only through an opt-in host (row o) ---

test("a LocalHost without onOpenFile drops a file frame: no go-to, nothing thrown, nothing posted back, its index still served", T, async () => {
    const { host: h, store: s, pair, sent } = localHost();
    await serveRuntime(pair);
    assert.equal(s.status.value.state, "online");
    pair.server.postMessage({ type: "index", update: { type: "snapshot", runtime: "local", sessions: [LOCAL_SUMMARY] } });
    await flush();
    assert.equal(s.index.value.has(`local:${HASH}`), true, "fixture: the index is served");
    assert.equal(h.onOpenFile ?? null, null, "the field defaults to unset");
    const before = sent.length;
    sendFile(pair, { type: "file", hash: HASH, path: PATH });
    await flush();
    assert.equal(fileGoTo.value, null, "an unopted host drops the frame");
    assert.equal(sent.length, before, "nothing is posted back");
    assert.equal(s.status.value.state, "online", "no disconnect, no error");
    pair.server.postMessage({ type: "index", update: { type: "upsert", session: { ...LOCAL_SUMMARY, id: { runtime: "local", hash: "bbbb0002" } } } });
    await flush();
    assert.equal(s.index.value.has("local:bbbb0002"), true, "the host still serves its index after the dropped frame");
    h.dispose(); s.dispose();
    // The web build's host has no such seam either.
    const fake = new FakeHost({ runtimes: [], sessions: [] });
    assert.equal(fake.onOpenFile ?? null, null, "a fake host has no onOpenFile");
});

test("a LocalHost with onOpenFile set hands the bare hash and path to it, and drops a malformed frame", T, async () => {
    const { host: h, pair, sent } = localHost();
    await serveRuntime(pair);
    h.onOpenFile = requestFileGoTo;
    sendFile(pair, { type: "file", hash: HASH, path: PATH });
    await flush();
    assert.equal(fileGoTo.value?.hash, HASH, "control: the frame reaches the go-to");
    assert.equal(fileGoTo.value?.path, PATH);
    assert.equal(typeof fileGoTo.value?.n, "number");
    const before = sent.length;
    fileGoTo.value = null;
    for (const bad of [
        { type: "file", hash: "", path: PATH }, { type: "file", hash: HASH, path: "" }, { type: "file", hash: 7, path: PATH },
        { type: "file", hash: HASH }, { type: "file", path: PATH }, { type: "file", hash: null, path: PATH },
        { type: "file", hash: HASH, path: ["agent/a.txt"] }, { type: "file" },
    ]) {
        sendFile(pair, bad);
        await flush();
        assert.equal(fileGoTo.value, null, `a malformed frame was dropped: ${JSON.stringify(bad)}`);
    }
    assert.equal(sent.length, before, "the frames posted no command back");
    h.dispose();
});

test("the same frame on the port opens the mounted panel at the file, with no command posted back from the host", T, async () => {
    await setup();
    const { host: h, pair, sent } = localHost();
    await serveRuntime(pair);
    h.onOpenFile = requestFileGoTo;
    const before = sent.length;
    sendFile(pair, { type: "file", hash: HASH, path: "agent/shown.txt" });
    await until(() => marked().length > 0 && dialog());
    assert.ok(marked().length > 0, "control: the panel marked the row through the frame");
    assert.equal(marked()[0].querySelector(".fp-name").textContent, "shown.txt", "the panel opened the folder and marked the row");
    assert.equal(dialog()?.getAttribute("aria-label"), "File shown.txt", "the preview opened for a visible listed file");
    await flush();
    assert.deepEqual(sent.slice(before).filter((m) => m.type === "cmd"), [], "the frame itself sent no command");
    h.dispose();
});

test("an unopted host's frame opens no panel, no preview and shows no error", T, async () => {
    await setup();
    const { host: h, pair, sent } = localHost();
    await serveRuntime(pair);
    const before = sent.length;
    sendFile(pair, { type: "file", hash: HASH, path: "agent/shown.txt" });
    await flush(12); await frame();
    assert.deepEqual(listed(), [""], "the panel stayed at the root");
    assert.equal(marked().length, 0);
    assert.equal(sayings(), undefined, "no error text");
    assert.equal(dialog(), null);
    assert.equal(previews().length, 0);
    assert.equal(sent.length, before, "nothing posted back");
    h.dispose();
});

// --- the panel's go-to of a hidden, missing, shared or visible file (row f) ---

test("a go-to of a hidden file marks its row with no note and never previews it or asks for its content", T, async () => {
    await setup();
    requestFileGoTo(HASH, "agent/keys.env");
    await until(() => marked().length > 0);
    await flush(12);
    assert.equal(marked().length, 1);
    assert.equal(marked()[0].querySelector(".fp-name").textContent, "keys.env");
    assert.ok(marked()[0].querySelector(".fp-hidden"), "its hidden mark");
    assert.equal(sayings(), undefined, "no note for a listed hidden file");
    assert.equal(dialog(), null, "no preview opened");
    assert.equal(filePreviewOpen.value, null);
    assert.equal(previews().length, 0, "no filePreview command was sent for the hidden file");
    assert.equal(host.commands.every((c) => c.type === "files.list"), true, "only read listings, no other command");
    assert.equal(document.body.innerHTML.includes("SECRET-KEY-VALUE"), false, "the hidden file's content came nowhere near the page");
    assert.equal(JSON.stringify(host.commands).includes("keys.env"), false, "the hidden file's name reached no command");
});

test("a go-to of a missing file, of two entries sharing a name, and of a visible file: the same panel rules as a person's click", T, async () => {
    await setup();
    requestFileGoTo(HASH, "agent/gone.txt");
    await until(() => sayings());
    assert.equal(sayings(), "No file named gone.txt is listed here.");
    assert.equal(marked().length, 0);
    assert.equal(dialog(), null);
    assert.equal(previews().length, 0);

    fileGoTo.value = null;
    requestFileGoTo(HASH, "agent/twin");
    await until(() => sayings() === "Two files share the name twin; open the folder to choose.");
    assert.equal(sayings(), "Two files share the name twin; open the folder to choose.");
    assert.equal(marked().length, 0);
    assert.equal(dialog(), null);
    assert.equal(previews().length, 0);

    fileGoTo.value = null;
    requestFileGoTo(HASH, "agent/shown.txt");
    await until(() => marked().length > 0 && dialog() && !/Loading/.test(dialog().textContent));
    assert.equal(marked()[0].querySelector(".fp-name").textContent, "shown.txt");
    assert.equal(dialog()?.getAttribute("aria-label"), "File shown.txt");
    assert.equal(previews().length, 1, "one preview command, for the visible file");
    assert.equal(previews()[0].path, "agent/shown.txt");
    assert.match(dialog().textContent, /hello shown/, "the content is drawn in the open overlay");
    closeFilePreview();
    await flush();
    assert.equal(document.body.innerHTML.includes("hello shown"), false, "and nowhere once the overlay closes");
    assert.equal(JSON.stringify(store.index.value).includes("hello shown"), false, "no session index row holds file content");
    for (const c of host.commands) assert.ok(["files.list", "files.preview", "files.thumbnail"].includes(c.type), `a go-to ran ${c.type}`);
});
