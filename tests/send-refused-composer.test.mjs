// send-refused-composer.test.mjs — a chat page send answered `ok: false` (a run that changed tabs under it, or a Stop that
// took the message back) leaves the session composer holding what was typed, pasted and attached, so a second Send sends
// all of it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import "./stub-css.mjs";

const require = createRequire(import.meta.url);
const dom = new JSDOM("<!doctype html><body><div id='root'></div></body>", { pretendToBeVisual: true, url: "https://extension.test/" });
const win = dom.window;
Object.assign(globalThis, { window: win, document: win.document, Node: win.Node, HTMLElement: win.HTMLElement, getComputedStyle: win.getComputedStyle, Event: win.Event, localStorage: win.localStorage });
// What the whole chat page reads of its window.
Object.assign(globalThis, { location: win.location, history: win.history, innerWidth: win.innerWidth, innerHeight: win.innerHeight });
for (const name of ["addEventListener", "removeEventListener", "dispatchEvent"]) globalThis[name] = win[name].bind(win);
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
const { ChatStore } = await import("../src/chat/chat-store.ts");
const { FakeHost } = await import("../src/chat/fake-host.ts");
const { hostServices } = await import("../src/chat/host-services.ts");
const { webPlatform } = await import("../src/chat/platform.ts");
const { ChatApp } = await import("../src/chat/chat-app.tsx");
const { SESSION_CONTRACT_VERSION } = await import("../src/session/session-host.ts");
const { view } = await import("../src/sidebar/store.ts");

const settle = () => new Promise((r) => setTimeout(r, 30));
const SENTENCE = "This session changed tabs while your message was being sent, so the message was not sent. Send it again.";
const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const FILES = [{ name: "notes.txt", type: "text/plain", text: "line one\n" }, { name: "report.pdf", type: "application/pdf", data: Buffer.from("%PDF-1.7").toString("base64") }];

/** The draft a box opens with: typed text, a pasted image and a text file. */
function saveComposed(key) {
    drafts.saveDraft(key, "read these");
    drafts.saveDraftImages(key, [PIXEL]);
    drafts.saveDraftFiles(key, [FILES[0]]);
}
/** The PDF goes in through the file input, as a person attaches it. */
async function attachPdf(root) {
    const input = root.querySelector('input[type="file"]');
    Object.defineProperty(input, "files", { configurable: true, value: [new win.File(["%PDF-1.7"], "report.pdf", { type: "application/pdf" })] });
    input.dispatchEvent(new win.Event("change", { bubbles: true }));
    await settle();
}

// --- a run that changed tabs under the send ---

test("a send refused because the run changed tabs puts the text, the image and the files back, and Send sends them all again", async () => {
    const sends = [];
    services.installServices({
        ...ext, acceptsFiles: () => true, acceptsPdf: () => true, stillLive: () => false,
        sendToSession: async (_key, text, images, files) => { sends.push(structuredClone({ text, images, files })); return sends.length === 1 ? { ok: false, error: SENTENCE } : { ok: true }; },
    });
    const key = "local:aaaa0001";
    saveComposed(key);
    const root = document.getElementById("root");
    const s = { hash: key, kind: "agent", status: "done", model: "m", tag: "session", createdTs: 0, lastTs: 0, config: {}, turns: [] };
    render(h(Composer, { s }), root);
    await settle();
    await attachPdf(root);
    const press = async () => { root.querySelector('button[aria-label="Send"]').click(); await settle(); await settle(); };
    await press();
    assert.equal(sends.length, 1);
    assert.deepEqual({ text: sends[0].text, images: sends[0].images.length, files: sends[0].files.map((f) => f.name) }, { text: "read these", images: 1, files: ["notes.txt", "report.pdf"] }, "control: the first send carried all of it");
    assert.equal(root.querySelector("textarea, input.cinput").value, "read these", "the text is back in the box");
    await press();
    assert.deepEqual(sends[1], sends[0], "the second Send sends the same text, image and files");
    render(null, root);
});

// --- a Stop that takes back a message on its way ---

for (const [sentence, hash] of [["Your message was not sent: you stopped all runs.", "aaaa0002"], ["Your message was not sent: you stopped this session.", "aaaa0003"]]) {
    test(`the chat page, "${sentence}": the text, the image and the files are back, the sentence is a notice, and Send sends them all again`, async () => {
        const key = `laptop:${hash}`;
        const host = new FakeHost({
            runtimes: [{ id: "laptop", name: "laptop", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, attachFiles: true, attachPdf: true }, grants: [{ scope: "view" }, { scope: "drive" }] }],
            sessions: [{ summary: { id: { runtime: "laptop", hash }, kind: "agent", status: "done", task: "t", createdTs: 1000, lastTs: 1000, pendingApprovals: 0, saved: true, page: { url: "https://site.example/page", tabId: 7 } }, events: [{ kind: "agent", id: hash, ts: 1000, save: true, session: { hash, turn: 0 }, task: "t", model: "m", maxSteps: 10, config: null }] }],
        });
        const sends = [], real = host.send.bind(host);
        host.send = async (command, opts) => {
            if (command.type !== "session.send") return real(command, opts);
            sends.push(structuredClone(command));
            // `conflict` is the code of a turn the runtime refused before hosting it (session-commands.ts, `TurnRefused`).
            return sends.length === 1 ? { ok: false, error: { code: "conflict", message: sentence } } : { ok: true, data: { mode: "turn" } };
        };
        const store = new ChatStore(host);
        services.installServices(hostServices(store, webPlatform));
        saveComposed(key);
        store.start();
        const root = document.getElementById("root");
        render(h(ChatApp, { store, platform: webPlatform }), root);
        await settle();
        view.value = { name: "detail", hash: key };
        for (let i = 0; i < 5; i++) await settle();
        await attachPdf(root.querySelector(".composer"));
        const press = async () => { root.querySelector('.composer button[aria-label="Send"]').click(); await settle(); await settle(); };
        await press();
        assert.equal(sends.length, 1);
        assert.deepEqual({ text: sends[0].text, images: sends[0].images.length, files: sends[0].files.map((f) => f.name) }, { text: "read these", images: 1, files: ["notes.txt", "report.pdf"] }, "control: the first send carried all of it");
        assert.equal(root.querySelector(".composer .cinput").value, "read these", "the text is back in the box");
        assert.equal(root.querySelectorAll(".composer .cthumbs img").length, 1, "the image is back");
        assert.equal(root.querySelectorAll(".composer .cfiles > *").length, 2, "both files are back");
        assert.deepEqual([...root.querySelectorAll(".chat-notice.error > span")].map((e) => e.textContent), [`Not possible right now: ${sentence}`]);
        await press();
        assert.deepEqual(sends[1], sends[0], "the second Send sends the same text, image and files");
        for (const n of store.notices.value) store.dismiss(n.id);
        render(null, root);
        view.value = { name: "list" };
        store.close();
    });
}
