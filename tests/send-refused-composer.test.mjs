// send-refused-composer.test.mjs — a chat page send answered `ok: false` (a run that changed tabs under it) leaves the
// session composer holding what was typed, pasted and attached, so a second Send sends all of it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import "./stub-css.mjs";

const require = createRequire(import.meta.url);
const dom = new JSDOM("<!doctype html><body><div id='root'></div></body>", { pretendToBeVisual: true, url: "https://extension.test/" });
const win = dom.window;
Object.assign(globalThis, { window: win, document: win.document, Node: win.Node, HTMLElement: win.HTMLElement, getComputedStyle: win.getComputedStyle, Event: win.Event, localStorage: win.localStorage });
globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
globalThis.cancelAnimationFrame = (i) => clearTimeout(i);
win.matchMedia = globalThis.matchMedia = () => ({ matches: false, media: "", addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
globalThis.ResizeObserver = win.ResizeObserver = globalThis.IntersectionObserver = win.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
globalThis.chrome = { storage: { sync: {}, local: {}, session: {} }, runtime: { sendMessage: (_m, cb) => cb?.({ error: "no worker in this test" }) } };

const { h, render } = require("preact");
const services = await import("../src/sidebar/services.ts");
const ext = (await import("../src/sidebar/services-ext.ts")).extensionServices;
const drafts = await import("../src/sidebar/drafts.ts");
const { Composer } = await import("../src/sidebar/transcript/composer.tsx");

const settle = () => new Promise((r) => setTimeout(r, 30));
const SENTENCE = "This session changed tabs while your message was being sent, so the message was not sent. Send it again.";
const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const FILES = [{ name: "notes.txt", type: "text/plain", text: "line one\n" }, { name: "report.pdf", type: "application/pdf", data: Buffer.from("%PDF-1.7").toString("base64") }];

test("a send refused because the run changed tabs puts the text, the image and the files back, and Send sends them all again", async () => {
    const sends = [];
    services.installServices({
        ...ext, acceptsFiles: () => true, acceptsPdf: () => true, stillLive: () => false,
        sendToSession: async (_key, text, images, files) => { sends.push(structuredClone({ text, images, files })); return sends.length === 1 ? { ok: false, error: SENTENCE } : { ok: true }; },
    });
    const key = "local:aaaa0001";
    drafts.saveDraft(key, "read these");
    drafts.saveDraftImages(key, [PIXEL]);
    drafts.saveDraftFiles(key, [FILES[0]]);
    const root = document.getElementById("root");
    const s = { hash: key, kind: "agent", status: "done", model: "m", tag: "session", createdTs: 0, lastTs: 0, config: {}, turns: [] };
    render(h(Composer, { s }), root);
    await settle();
    // The PDF goes in through the file input, as a person attaches it.
    const input = root.querySelector('input[type="file"]');
    Object.defineProperty(input, "files", { configurable: true, value: [new win.File(["%PDF-1.7"], "report.pdf", { type: "application/pdf" })] });
    input.dispatchEvent(new win.Event("change", { bubbles: true }));
    await settle();
    const press = async () => { root.querySelector('button[aria-label="Send"]').click(); await settle(); await settle(); };
    await press();
    assert.equal(sends.length, 1);
    assert.deepEqual({ text: sends[0].text, images: sends[0].images.length, files: sends[0].files.map((f) => f.name) }, { text: "read these", images: 1, files: ["notes.txt", "report.pdf"] }, "control: the first send carried all of it");
    assert.equal(root.querySelector("textarea, input.cinput").value, "read these", "the text is back in the box");
    await press();
    assert.deepEqual(sends[1], sends[0], "the second Send sends the same text, image and files");
    render(null, root);
});
