// redteam-files-image-viewer.test.mjs — RED TEAM for the chat page's picture view (docs/spec/REPLY_IMAGES.md, slice
// 1; rows 6, 8 and 9 of the brief): the viewer draws a clean raster answer as `img.chat-preview-image` and nothing
// else; an answer over the bounds or not a clean raster data URL never lands in the DOM; an open picture is dropped on
// close and when the file becomes hidden or gone; a late answer for a closed or replaced file, or one hidden or
// deleted since the ask, is discarded. Over the fake host, as file-preview-overlay.test.mjs; `host.send` answers
// `files.image` from the test so the rows do not depend on the fake host knowing the command.
import { test, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";
import { ChatStore } from "../src/chat/chat-store.ts";
import { FakeHost } from "../src/chat/fake-host.ts";
import { SESSION_CONTRACT_VERSION } from "../src/session/session-host.ts";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true, url: "https://chat.test/" });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event, ShadowRoot: dom.window.ShadowRoot, KeyboardEvent: dom.window.KeyboardEvent,
    addEventListener: dom.window.addEventListener.bind(dom.window), removeEventListener: dom.window.removeEventListener.bind(dom.window) });
const { h, render } = createRequire(import.meta.url)("preact");
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const frame = () => new Promise((r) => setTimeout(r, 60));
async function until(done, cap = 400) { for (let i = 0; i < cap && !done(); i++) await flush(1); }

let FilesPanel, filesMode, filesOpen, FilePreviewOverlay, filePreviewOpen, closeFilePreview, openFilePreview, lightboxSrc, IMAGE_SIDE, IMAGE_MAX_BYTES;
before(async () => {
    ({ FilesPanel, filesMode, filesOpen } = await import("../src/chat/files-panel.tsx"));
    ({ FilePreviewOverlay, filePreviewOpen, closeFilePreview, openFilePreview } = await import("../src/chat/file-preview.tsx"));
    ({ lightboxSrc } = await import("../src/chat/platform.ts"));
    // The bounds the page and the server share; the seam's figures until the module that exports them exists.
    try { ({ IMAGE_SIDE, IMAGE_MAX_BYTES } = await import("../src/session/files-image-serve.ts")); }
    catch { IMAGE_SIDE = 2048; IMAGE_MAX_BYTES = 512 * 1024; }
});

/** A clean WebP data URL: magic RIFF....WEBP, a VP8 chunk, two bytes each side. */
function webpUrl(w, h, padTo = 0) {
    const n = Math.max(30, padTo);
    const b = new Uint8Array(n);
    b.set([0x52, 0x49, 0x46, 0x46], 0);
    b.set([0x16, 0, 0, 0], 4);
    b.set([0x57, 0x45, 0x42, 0x50], 8);
    b.set([0x56, 0x50, 0x38, 0x20], 12);
    b.set([0x0a, 0, 0, 0], 16);
    b.set([0x00, 0x00, 0x00, 0x9d, 0x01, 0x2a], 20);
    b[26] = w & 0xff; b[27] = (w >> 8) & 0x7f;
    b[28] = h & 0xff; b[29] = (h >> 8) & 0x7f;
    return `data:image/webp;base64,${Buffer.from(b).toString("base64")}`;
}

const KEY = "r:aaaa0001";
const runtime = { id: "r", name: "r", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, filePreview: true, fileImages: true }, grants: [{ scope: "view" }, { scope: "drive" }] };
const summary = { id: { runtime: "r", hash: "aaaa0001" }, kind: "agent", status: "running", task: "t", createdTs: 1000, lastTs: 1000, pendingApprovals: 0, saved: true };
const file = (name, over = {}) => ({ name, size: 100, mtimeMs: 1795100000000, ...over });
const TREE = () => [
    file("plot.png", { size: 29, preview: {} }),
    file("chart.png", { size: 31, preview: {} }),
    file("notes.txt", { preview: { text: "hello\n" } }),
    file("keys.env", { hidden: true, preview: { text: "SECRET" } }),
];
const ANSWER_A = { image: webpUrl(2, 2), width: 2, height: 2 };
const ANSWER_B = { image: webpUrl(3, 3), width: 3, height: 3 };
const answerOf = (path) => {
    const a = path === "chart.png" ? ANSWER_B : ANSWER_A;
    return { image: a.image, width: a.width, height: a.height, source: { width: a.width, height: a.height, format: "png" }, size: path === "chart.png" ? 31 : 29, mtimeMs: 1795100000000 };
};
const TOO_LARGE = "the picture is too large to show at this size";

let host, store, root, over, imageAsks, imageGate, imageReply;
async function setup(tree) {
    host = new FakeHost({ runtimes: [runtime], sessions: [{ summary }] });
    host.setFiles(KEY, tree);
    imageAsks = [];
    imageGate = null;
    imageReply = (c) => ({ ok: true, data: answerOf(c.path) });
    const realSend = host.send.bind(host);
    host.send = async (cmd, opts) => {
        if (cmd?.type === "files.image") {
            imageAsks.push(cmd);
            if (imageGate) await imageGate;
            return imageReply(cmd);
        }
        return realSend(cmd, opts);
    };
    store = new ChatStore(host);
    store.start();
    await flush();
    store.open(KEY);
    await flush();
    if (root) render(null, root);
    if (over) render(null, over);
    filePreviewOpen.value = null;
    lightboxSrc.value = null;
    document.body.innerHTML = "";
    root = document.createElement("div");
    over = document.createElement("div");
    document.body.append(root, over);
    render(h(FilesPanel, { store, sessionKey: KEY, narrow: false }), root);
    render(h(FilePreviewOverlay, { store }), over);
    await frame();
    await flush();
}
const rowOf = (label) => [...root.querySelectorAll(".fp-row")].find((r) => r.querySelector(".fp-name")?.textContent === label);
const dialog = () => document.querySelector('[role="dialog"]');
const click = async (el) => { assert.ok(el, "no such element"); el.dispatchEvent(new dom.window.Event("click", { bubbles: true })); await flush(); };
const openRow = async (el) => { await click(el); el.dispatchEvent(new dom.window.Event("dblclick", { bubbles: true })); await flush(); };
const img = () => dialog()?.querySelector("img.chat-preview-image");
/** Open a file's row and wait until its picture is drawn, or its answer has replaced the Loading line. */
const openImage = async (name) => { await openRow(rowOf(name)); await until(() => dialog() && !/Loading/.test(dialog().textContent), 600); await flush(4); };
/** Hold every files.image answer from now on; the returned function releases them. */
const holdImages = () => { let open; imageGate = new Promise((r) => { open = r; }); return () => { open(); }; };
/** Whether the dialog holds any element carrying `value` in a URL-bearing attribute, or the page's HTML holds it. */
const urlInDom = (value) => {
    if (!value) return false;
    const probe = value.length > 120 ? value.slice(0, 80) : value;
    for (const el of document.querySelectorAll("*")) for (const a of ["src", "href", "srcset", "data", "poster", "style"]) { const v = el.getAttribute(a); if (v && v.includes(probe)) return true; }
    return document.body.innerHTML.includes(probe);
};

beforeEach(() => { filesOpen.value = false; filesMode.value = "tree"; filePreviewOpen.value = null; lightboxSrc.value = null; });
afterEach(() => { filePreviewOpen.value = null; });

// --- row 6: a clean answer draws one img; nothing else ---

test("RED TEAM (image viewer, row 6): a clean raster answer is drawn as img.chat-preview-image with its own data URL, and the ask carries no size", async () => {
    await setup(TREE());
    await openImage("plot.png");
    const d = dialog();
    assert.ok(d, "the overlay opened for the picture");
    assert.equal(d.getAttribute("aria-label"), "File plot.png");
    const i = img();
    assert.ok(i, "img.chat-preview-image is drawn");
    assert.equal(i.getAttribute("src"), ANSWER_A.image);
    sameNode(d.querySelector("object, embed, iframe"), null, "no element loads a document");
    assert.equal(imageAsks.length, 1, "one picture ask");
    assert.deepEqual(imageAsks[0].session, summary.id);
    assert.equal(imageAsks[0].path, "plot.png");
    assert.deepEqual(Object.keys(imageAsks[0]).sort(), ["path", "session", "type"], "the ask names no size, bound or quality");
});

// --- row 6: hostile answers never reach the DOM ---

test("RED TEAM (image viewer, row 6): an answer over the bounds or not a clean raster data URL is not drawn and never lands in the DOM", async () => {
    assert.ok(Number.isInteger(IMAGE_SIDE) && IMAGE_SIDE > 160, `IMAGE_SIDE: ${IMAGE_SIDE}`);
    assert.ok(Number.isInteger(IMAGE_MAX_BYTES) && IMAGE_MAX_BYTES > 48 * 1024, `IMAGE_MAX_BYTES: ${IMAGE_MAX_BYTES}`);
    const overCap = webpUrl(2, 2, IMAGE_MAX_BYTES + 1);
    const cases = [
        ["an svg+xml data URL", { image: "data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+", width: 2, height: 2 }],
        ["an html data URL", { image: "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==", width: 2, height: 2 }],
        ["an http URL", { image: "https://evil.example/plot.png", width: 2, height: 2 }],
        ["a javascript URL", { image: "javascript:alert(1)", width: 2, height: 2 }],
        ["a quote in the data URL", { image: 'data:image/webp;base64,AA"onerror="alert(1)', width: 2, height: 2 }],
        ["a < in the data URL", { image: "data:image/webp;base64,AA<script>", width: 2, height: 2 }],
        ["whitespace in the base64", { image: "data:image/webp;base64,AA AA", width: 2, height: 2 }],
        ["not base64 at all", { image: "data:image/webp;base64,!!!!", width: 2, height: 2 }],
        ["a webp data URL one byte over the cap", { image: overCap, width: 2, height: 2 }],
        ["a header claiming a side over the bound", { image: webpUrl(IMAGE_SIDE + 1, 2), width: 2, height: 2 }],
        ["a width over the side", { image: ANSWER_A.image, width: IMAGE_SIDE + 1, height: 2 }],
        ["a fractional width", { image: ANSWER_A.image, width: 2.5, height: 2 }],
        ["a zero height", { image: ANSWER_A.image, width: 2, height: 0 }],
        ["no width or height", { image: ANSWER_A.image }],
        ["an empty image", { image: "", width: 2, height: 2 }],
    ];
    for (const [why, bad] of cases) {
        await setup(TREE());
        imageReply = () => ({ ok: true, data: bad });
        await openImage("plot.png");
        assert.equal(imageAsks.length, 1, `${why}: the answer was asked for`);
        assert.ok(dialog(), `${why}: the overlay stays open`);
        sameNode(img(), null, `${why}: no img.chat-preview-image is drawn`);
        assert.equal(urlInDom(bad.image), false, `${why}: the bad URL is not in any attribute or the page`);
        sameNode(dialog().querySelector("object, embed, iframe"), null, `${why}: nothing embeds a document`);
    }
    // Control: the same answer, clean and within bounds, does draw.
    await setup(TREE());
    await openImage("plot.png");
    assert.equal(img()?.getAttribute("src"), ANSWER_A.image, "control: a clean answer draws");
});

// --- row 8: the open picture is dropped on close, hidden, or gone ---

test("RED TEAM (image viewer, row 8): closing drops the picture; a picture hidden or gone in the next listing is dropped and its data URL leaves the page", async () => {
    await setup(TREE());
    await openImage("plot.png");
    assert.equal(img()?.getAttribute("src"), ANSWER_A.image);
    assert.ok(document.body.innerHTML.includes(ANSWER_A.image));
    closeFilePreview();
    await flush(10);
    sameNode(dialog(), null);
    assert.equal(document.body.innerHTML.includes(ANSWER_A.image), false, "closed: the picture's data URL is gone from the page");

    // Hidden in a re-listing while open.
    await openImage("plot.png");
    assert.equal(img()?.getAttribute("src"), ANSWER_A.image);
    host.setFiles(KEY, TREE().map((f) => (f.name === "plot.png" ? { ...f, hidden: true } : f)));
    store.filesChanged(KEY);
    await until(() => /hidden from the model/i.test(dialog()?.textContent ?? ""), 600);
    assert.match(dialog().textContent, /hidden from the model/i);
    sameNode(img(), null, "hidden: the picture is dropped");
    assert.equal(document.body.innerHTML.includes(ANSWER_A.image), false, "hidden: the data URL is gone");

    // Gone in a re-listing while open.
    await setup(TREE());
    await openImage("plot.png");
    assert.equal(img()?.getAttribute("src"), ANSWER_A.image);
    host.setFiles(KEY, TREE().filter((f) => f.name !== "plot.png"));
    store.filesChanged(KEY);
    await until(() => /no longer (listed|there)/i.test(dialog()?.textContent ?? ""), 600);
    assert.match(dialog().textContent, /no longer (listed|there)/i);
    sameNode(img(), null, "gone: the picture is dropped");
    assert.equal(document.body.innerHTML.includes(ANSWER_A.image), false, "gone: the data URL is gone");
});

test("RED TEAM (image viewer, row 8): an answer for a file hidden or deleted since the ask is discarded, and the fixed sentence stays", async () => {
    for (const mode of ["hidden", "deleted"]) {
        await setup(TREE());
        const release = holdImages();
        await openRow(rowOf("plot.png"));
        await until(() => imageAsks.length === 1, 600);
        assert.equal(imageAsks.length, 1, `${mode}: the ask went out`);
        if (mode === "hidden") {
            host.setFiles(KEY, TREE().map((f) => (f.name === "plot.png" ? { ...f, hidden: true } : f)));
            store.filesChanged(KEY);
            await until(() => /hidden from the model/i.test(dialog()?.textContent ?? ""), 600);
        } else {
            host.setFiles(KEY, TREE().filter((f) => f.name !== "plot.png"));
            store.filesChanged(KEY);
            await until(() => /no longer (listed|there)/i.test(dialog()?.textContent ?? ""), 600);
        }
        release();
        await flush(20);
        sameNode(img(), null, `${mode}: the late answer is not drawn`);
        assert.equal(document.body.innerHTML.includes(ANSWER_A.image), false, `${mode}: the data URL never reached the page`);
        assert.match(dialog().textContent, mode === "hidden" ? /hidden from the model/i : /no longer (listed|there)/i, `${mode}: the fixed sentence remains`);
    }
});

test("RED TEAM (image viewer, row 8): an answer that arrives after the overlay closed, or for a file replaced by another open, is not drawn", async () => {
    // Late after close.
    await setup(TREE());
    let release = holdImages();
    await openRow(rowOf("plot.png"));
    await until(() => imageAsks.length === 1, 600);
    closeFilePreview();
    await flush();
    release();
    await flush(20);
    sameNode(dialog(), null);
    assert.equal(document.body.innerHTML.includes(ANSWER_A.image), false, "late answer after close: never drawn");

    // Replaced by another file's open.
    await setup(TREE());
    release = holdImages();
    await openRow(rowOf("plot.png"));
    await until(() => imageAsks.length === 1, 600);
    openFilePreview(KEY, "chart.png", "chart.png");
    await flush();
    await until(() => imageAsks.length === 2, 600);
    assert.equal(imageAsks.length, 2, "the second open asked files.image");
    release();
    await until(() => img()?.getAttribute("src") === ANSWER_B.image, 600);
    await flush(20);
    assert.ok(dialog(), "the overlay stays open for the second file");
    assert.equal(dialog().getAttribute("aria-label"), "File chart.png");
    assert.ok(img(), "the second file's picture is drawn");
    assert.equal(img().getAttribute("src"), ANSWER_B.image, "the second file's picture is drawn");
    assert.equal(document.body.innerHTML.includes(ANSWER_A.image), false, "the first file's picture never replaced the second's");
});

// --- row 9: a refusal's sentence reaches the viewer as text, and the picture is not drawn ---

test("RED TEAM (image viewer, row 9): a refusal shows the runtime's fixed sentence as text, draws no picture, and the sentence holds no path or stored name", async () => {
    await setup(TREE());
    imageReply = () => ({ ok: false, error: { code: "failed", message: TOO_LARGE } });
    await openImage("plot.png");
    sameNode(img(), null, "no picture on a refusal");
    const note = dialog().querySelector(".chat-preview-note");
    assert.ok(note, "the refusal is a note");
    assert.equal(note.textContent, TOO_LARGE);
    assert.equal(note.getAttribute("role"), "alert");
    assert.equal(/\bplot\.png\b|agent\/|aaaa0001|files\.image/.test(note.textContent), false, "the refusal's sentence names no path, no session and no command");
});
