// file-image-view.test.mjs — an image file in the chat page's file overlay (`files.image`, src/chat/file-preview.tsx): what is asked, what is
// drawn, what falls back to the file's start, and the two lines the drawing worker takes in turn (src/session/thumb-host.ts).
import { test, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";
import { ChatStore } from "../src/chat/chat-store.ts";
import { FakeHost } from "../src/chat/fake-host.ts";
import { fakePng } from "../src/chat/fake-png.ts";
import { SESSION_CONTRACT_VERSION } from "../src/session/session-host.ts";
import { createThumbHost } from "../src/session/thumb-host.ts";
import { pictureFit, IMAGE_SIDE, THUMB_SIDE } from "../src/session/files-thumb-serve.ts";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true, url: "https://chat.test/" });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event, ShadowRoot: dom.window.ShadowRoot, KeyboardEvent: dom.window.KeyboardEvent,
    addEventListener: dom.window.addEventListener.bind(dom.window), removeEventListener: dom.window.removeEventListener.bind(dom.window) });
const { h, render } = createRequire(import.meta.url)("preact");
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
async function until(done, what, cap = 400) { for (let i = 0; i < cap; i++) { if (done()) return; await flush(1); } assert.fail(`never happened: ${what}`); }

let FilePreviewOverlay, filePreviewOpen, openFilePreview;
before(async () => { ({ FilePreviewOverlay, filePreviewOpen, openFilePreview } = await import("../src/chat/file-preview.tsx")); });

const KEY = "r:aaaa0001";
const runtime = (over = {}) => ({ id: "r", name: "r", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, filePreview: true, fileThumbnails: true, fileImages: true, ...over }, grants: [{ scope: "view" }, { scope: "drive" }] });
const summary = { id: { runtime: "r", hash: "aaaa0001" }, kind: "agent", status: "running", task: "t", createdTs: 1000, lastTs: 1000, pendingApprovals: 0, saved: true };
let host, store, box;
/** Mount the overlay over a fake host; `answer`, when given, is what `files.image` answers. */
async function setup({ caps, answer } = {}) {
    host = new FakeHost({ runtimes: [runtime(caps)], sessions: [{ summary }] });
    host.setFiles(KEY, [
        { name: "plot.png", size: 18228, mtimeMs: 1795100000000, preview: {} },
        { name: "notes.txt", size: 5, mtimeMs: 1795100000000, preview: { text: "first\n" } },
    ]);
    if (answer) {
        const send = host.send.bind(host);
        host.send = async (c, o) => { if (c.type !== "files.image") return send(c, o); host.commands.push(c); return answer(c); };
    }
    store = new ChatStore(host);
    store.start();
    await flush();
    if (box) render(null, box);
    box = document.createElement("div");
    document.body.replaceChildren(box);
    render(h(FilePreviewOverlay, { store }), box);
    await flush();
}
const asked = (type) => host.commands.filter((c) => c.type === type);
const img = () => box.querySelector("img.chat-preview-image");
const note = () => box.querySelector(".chat-preview-note")?.textContent ?? "";
const settled = () => until(() => box.querySelector('[role="dialog"]') && !/Loading/.test(box.textContent), "the overlay's answer");
const picture = (w, ht, source) => ({ ok: true, data: { image: fakePng(w, ht, [1, 2, 3], [200, 100, 50]), width: w, height: ht, source: { ...source, format: "png" }, size: 18228, mtimeMs: 1 } });

beforeEach(() => { filePreviewOpen.value = null; });
afterEach(() => { filePreviewOpen.value = null; });

// --- what is asked, and what is drawn ---

test("an image file is drawn as the runtime's picture, and its bytes are never asked for", async () => {
    await setup({ answer: () => picture(120, 80, { width: 120, height: 80 }) });
    openFilePreview(KEY, "plot.png", "plot.png");
    await settled();
    assert.ok(img(), "the picture is drawn");
    assert.match(img().getAttribute("src"), /^data:image\/png;base64,/);
    assert.equal(img().getAttribute("alt"), "plot.png");
    assert.deepEqual(asked("files.image").map((c) => Object.keys(c).sort()), [["path", "session", "type"]], "no size is asked for");
    assert.equal(asked("files.preview").length, 0);
    assert.doesNotMatch(box.textContent, /pixels|Not a text file/, "nothing is said of a picture shown whole");
});

test("a picture drawn smaller than its file says both sizes", async () => {
    await setup({ answer: () => picture(200, 100, { width: 6000, height: 3000 }) });
    openFilePreview(KEY, "plot.png", "plot.png");
    await settled();
    assert.match(box.textContent, /Reduced to 200 × 100 pixels\. The file is 6000 × 3000\./);
});

test("a text file asks for no picture, and neither does an image on a runtime that draws none", async () => {
    await setup();
    openFilePreview(KEY, "notes.txt", "notes.txt");
    await settled();
    assert.equal(asked("files.image").length, 0);
    await setup({ caps: { fileImages: undefined } });
    openFilePreview(KEY, "plot.png", "plot.png");
    await settled();
    assert.equal(asked("files.image").length, 0);
    assert.match(note(), /^Not a text file, /);
});

// --- when there is no picture ---

test("text under an image's name is shown as the text it is", async () => {
    await setup({ answer: () => ({ ok: false, error: { code: "unsupported", message: "no thumbnail for this kind of file" } }) });
    host.setFiles(KEY, [{ name: "plot.png", size: 6, mtimeMs: 1, preview: { text: "words\n" } }]);
    openFilePreview(KEY, "plot.png", "plot.png");
    await settled();
    assert.match(box.querySelector(".chat-preview-lines").textContent, /words/);
});

test("any other refusal is the runtime's sentence, and the file's start is not asked for", async () => {
    await setup({ answer: () => ({ ok: false, error: { code: "invalid", message: "too large to preview: 96 megapixels; previews are drawn up to 40" } }) });
    openFilePreview(KEY, "plot.png", "plot.png");
    await settled();
    assert.equal(note(), "too large to preview: 96 megapixels; previews are drawn up to 40");
    assert.equal(asked("files.preview").length, 0);
});

test("a picture the browser cannot decode is replaced by a sentence", async () => {
    await setup({ answer: () => picture(20, 20, { width: 20, height: 20 }) });
    openFilePreview(KEY, "plot.png", "plot.png");
    await settled();
    img().dispatchEvent(new dom.window.Event("error"));
    await until(() => !img(), "the broken picture goes");
    assert.equal(note(), "the image could not be drawn");
});

test("stepping from an image to a text file leaves no picture behind", async () => {
    await setup({ answer: () => picture(20, 20, { width: 20, height: 20 }) });
    openFilePreview(KEY, "plot.png", "plot.png");
    await settled();
    openFilePreview(KEY, "notes.txt", "notes.txt");
    await until(() => /first/.test(box.textContent), "the text file's lines");
    sameNode(img(), null);
});

// --- the drawing: one fixed size a kind, and two lines taken in turn ---

test("each kind is fitted to its own side, and a small picture is never enlarged", () => {
    assert.deepEqual(pictureFit(IMAGE_SIDE * 2, IMAGE_SIDE, "image"), { width: IMAGE_SIDE, height: IMAGE_SIDE / 2 });
    assert.deepEqual(pictureFit(THUMB_SIDE * 2, THUMB_SIDE, "tile"), { width: THUMB_SIDE, height: THUMB_SIDE / 2 });
    assert.deepEqual(pictureFit(300, 200, "image"), { width: 300, height: 200 });
});

test("while both wait, the worker takes a tile and an image in turn, each in its own order", async () => {
    const sent = [], releases = [];
    const drawn = createThumbHost({ kill: () => {}, timeoutMs: 60_000, send: (r) => { sent.push((r.thumb ?? r.image).width); return new Promise((res) => releases.push(() => res({ [r.thumb ? "thumb" : "image"]: { image: "I", width: 1, height: 1 } }))); } });
    const ask = (width, kind) => drawn.draw({ bytes: new ArrayBuffer(4), width, height: 1, kind });
    const all = [ask(1, "tile"), ask(2, "tile"), ask(3, "tile"), ask(11, "image"), ask(12, "image")];
    for (let i = 0; i < all.length; i++) { await until(() => releases.length === i + 1, `draw ${i + 1} is sent`); releases[i](); }
    await Promise.all(all);
    assert.deepEqual(sent, [1, 11, 2, 12, 3]);
});
