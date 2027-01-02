// start-page.test.mjs — the chat page's start box takes images the way a session's composer does: a "+" and a paste,
// a strip of thumbnails, and an image alone is enough to start. What it sends is read off the fake host's commands.
import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
const require_ = createRequire(import.meta.url);

let attachablePicture, PICTURE_DRAW_MAX_MS, h, render, StartPage, uploadsForDocs, ChatStore, FakeHost, saveDraft, saveDraftImages, loadDraftImages, loadDraftFiles, saveDraftFiles, doc, win;
const IMG = "data:image/png;base64,iVBORw0KGgo=";
const IMG2 = "data:image/png;base64,iVBORw0KGgoAAAAB";
const flush = async (ms = 120) => { await new Promise((r) => setTimeout(r, ms)); };

before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://chat.test/" });
    win = dom.window;
    for (const k of ["localStorage", "window", "document", "Node", "FileReader", "Event", "HTMLElement"]) {
        Object.defineProperty(globalThis, k, { value: win[k] ?? dom.window[k], configurable: true, writable: true });
    }
    doc = win.document;
    ({ h, render } = require_("preact"));
    ({ StartPage, uploadsForDocs } = await import("../src/chat/start-page.tsx"));
    ({ attachablePicture, PICTURE_DRAW_MAX_MS } = await import("../src/sidebar/transcript/picture-attach.ts"));
    ({ ChatStore } = await import("../src/chat/chat-store.ts"));
    ({ FakeHost } = await import("../src/chat/fake-host.ts"));
    ({ saveDraft, saveDraftImages, loadDraftImages, loadDraftFiles, saveDraftFiles } = await import("../src/sidebar/drafts.ts"));
    // jsdom's File has no arrayBuffer(); a browser's does, and the page reads files through it.
    if (!win.File.prototype.arrayBuffer) win.File.prototype.arrayBuffer = function () { return new Promise((res) => { const r = new win.FileReader(); r.onload = () => res(r.result); r.readAsArrayBuffer(this); }); };
});

const runtime = (caps = {}) => ({ id: "laptop", name: "laptop", kind: "browser", online: true, contractVersion: 1,
    capabilities: { chat: true, agent: true, tabs: true, ...caps }, grants: [{ scope: "view" }, { scope: "drive" }, { scope: "approve" }, { scope: "screen" }] });

let store, fake, started;
/** Mount the page on a store over a fake host; `started` collects the keys it reports. */
async function mount(initialKind = "agent", caps = {}) {
    fake = new FakeHost({ runtimes: [runtime(caps)] });
    store = new ChatStore(fake);
    store.start();
    await flush();
    const host = doc.getElementById("root");
    render(null, host);
    render(h(StartPage, { store, narrow: true, initialKind, onStarted: (k) => started.push(k) }), host);
    await flush();
    return host;
}
const box = (host) => host.querySelector("textarea");
const type = async (host, text) => { const t = box(host); t.value = text; t.dispatchEvent(new win.Event("input", { bubbles: true })); await flush(); };
/** Paste `items` ({ kind, type, file }) into the box; returns whether the page took the event over. */
const paste = async (host, items) => {
    const e = new win.Event("paste", { bubbles: true, cancelable: true });
    e.clipboardData = { items };
    box(host).dispatchEvent(e);
    await flush();
    return e.defaultPrevented;
};
const imageFile = (name = "a.png") => new win.File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], name, { type: "image/png" });
const send = (host) => host.querySelector(".chat-start-send");
const startCommands = () => fake.commands.filter((c) => c.type === "agent.start" || c.type === "chat.start");

beforeEach(() => {
    render(null, doc.getElementById("root"));   // a row that failed leaves its page up, still saving
    win.localStorage.clear();
    saveDraftImages("start", []);
    saveDraftFiles("start", []);
    started = [];
});

// --- attaching and starting ---

test("an attached image goes out on agent.start with the task", async () => {
    const host = await mount("agent");
    await type(host, "look at this");
    await paste(host, [{ kind: "file", type: "image/png", getAsFile: imageFile }]);
    assert.equal(host.querySelectorAll(".cthumb img").length, 1, "the strip shows it");
    send(host).click();
    await flush();
    const [c] = startCommands();
    assert.equal(c.type, "agent.start");
    assert.equal(c.task, "look at this");
    assert.equal(c.images.length, 1);
    assert.match(c.images[0], /^data:image\/png/);
});

test("an attached image goes out on chat.start with the message", async () => {
    const host = await mount("chat");
    await type(host, "what is this");
    await paste(host, [{ kind: "file", type: "image/png", getAsFile: imageFile }]);
    send(host).click();
    await flush();
    const [c] = startCommands();
    assert.equal(c.type, "chat.start");
    assert.equal(c.images.length, 1);
});

test("with no image the command carries no images key at all", async () => {
    const host = await mount("agent");
    await type(host, "just words");
    send(host).click();
    await flush();
    assert.equal("images" in startCommands()[0], false);
});

// --- an image alone ---

test("an image with no text is enough to start, and a box with neither is not", async () => {
    saveDraftImages("start", []);
    const host = await mount("agent");
    assert.equal(send(host).disabled, true, "nothing to send");
    await paste(host, [{ kind: "file", type: "image/png", getAsFile: imageFile }]);
    assert.equal(send(host).disabled, false, "the image alone is ready");
    send(host).click();
    await flush();
    assert.equal(startCommands()[0].task, "");
    assert.equal(startCommands()[0].images.length, 1);
});

// --- what is left after a start ---

test("a successful start empties the images and the draft", async () => {
    const host = await mount("agent");
    await type(host, "go");
    saveDraft("start", "go");
    await paste(host, [{ kind: "file", type: "image/png", getAsFile: imageFile }]);
    send(host).click();
    await flush();
    assert.equal(started.length, 1);
    assert.deepEqual(loadDraftImages("start"), []);
    assert.equal(host.querySelectorAll(".cthumb img").length, 0);
});

test("a refused start keeps the text and the images, to try again", async () => {
    const host = await mount("agent");
    fake.handlers["agent.start"] = () => ({ ok: false, error: { code: "forbidden", message: "no" } });
    await type(host, "go");
    await paste(host, [{ kind: "file", type: "image/png", getAsFile: imageFile }]);
    send(host).click();
    await flush();
    assert.equal(started.length, 0);
    assert.equal(host.querySelectorAll(".cthumb img").length, 1, "still attached");
    assert.equal(box(host).value, "go");
    assert.equal(loadDraftImages("start").length, 1);
    delete fake.handlers["agent.start"];
});

// --- removing, and the draft ---

test("the × on a thumbnail removes that image", async () => {
    saveDraftImages("start", [IMG, IMG2]);
    const host = await mount("agent");
    assert.equal(host.querySelectorAll(".cthumb img").length, 2);
    host.querySelectorAll(".cthumb-x")[0].click();
    await flush();
    assert.deepEqual(loadDraftImages("start"), [IMG2]);
});

test("past eight images the strip says so and marks the ones over, the start waits, and removing one lets it go", async () => {
    saveDraftImages("start", Array.from({ length: 9 }, (_, i) => (i % 2 ? IMG2 : IMG)));
    const host = await mount("agent");
    await type(host, "compare these");
    assert.equal(host.querySelector(".cthumbs-why")?.textContent, "a message takes up to 8 images; remove 1");
    assert.deepEqual([...host.querySelectorAll(".cthumb")].map((t) => t.classList.contains("over")), [false, false, false, false, false, false, false, false, true]);
    assert.equal(send(host).disabled, true, "nothing goes with fewer images than were attached");
    host.querySelectorAll(".cthumb-x")[8].click();
    await flush();
    sameNode(host.querySelector(".cthumbs-why"), null);
    assert.equal(send(host).disabled, false);
});

test("images held for the start draft are back when the page is mounted again", async () => {
    saveDraftImages("start", [IMG]);
    const host = await mount("agent");
    assert.equal(host.querySelector(".cthumb img").getAttribute("src"), IMG);
    assert.equal(send(host).disabled, false);
});

// --- seeing an attached image full size ---

test("clicking a thumbnail opens that image full size and keeps it attached", async () => {
    const { installServices, services } = await import("../src/sidebar/services.ts");
    const before = services(), opened = [];
    installServices({ ...before, openLightbox: (src) => opened.push(src) });
    try {
        saveDraftImages("start", [IMG, IMG2]);
        const host = await mount("agent");
        host.querySelectorAll(".cthumb img")[1].click();
        await flush();
        assert.deepEqual(opened, [IMG2]);
        assert.deepEqual(loadDraftImages("start"), [IMG, IMG2]);
    } finally { installServices(before); }
});

// --- paste ---

test("pasting something that is not an image is left to paste its text", async () => {
    const host = await mount("agent");
    const took = await paste(host, [{ kind: "string", type: "text/plain", getAsFile: () => null }]);
    assert.equal(took, false, "not prevented");
    assert.equal(host.querySelectorAll(".cthumb").length, 0);
});

// --- THE UPGRADE: a draft the old code saved ---

test("upgrade: a text-only start draft, as the old code saved it, loads with no images and no error", async () => {
    // The old page wrote only `wml-draft:start`; there was no images entry of any kind.
    win.localStorage.setItem("wml-draft:start", JSON.stringify("an old half-typed task"));
    const host = await mount("agent");
    assert.equal(box(host).value, "an old half-typed task");
    assert.equal(host.querySelectorAll(".cthumb").length, 0);
    assert.equal(send(host).disabled, false);
    send(host).click();
    await flush();
    assert.equal("images" in startCommands()[0], false);
});

// --- attaching text files (docs/spec/FILE_ATTACHMENTS.md, slice 1) ---

const CAN = { attachFiles: true };
const textFile = (name, text, type = "text/plain") => new win.File([new TextEncoder().encode(text)], name, { type });
const pasteFiles = (host, ...files) => paste(host, files.map((f) => ({ kind: "file", type: f.type, getAsFile: () => f })));
const pills = (host) => [...host.querySelectorAll(".cfiles .file-pill")];
/** The reason a pill gives for refusing its file (a refused pill shows it in place of its summary), or null. */
const why = (pill) => (pill.classList.contains("refused") ? pill.querySelector(".el-pill-txt").textContent : null);

test("a pasted text file shows as a pill with its summary, and goes out on agent.start in files with the task", async () => {
    const host = await mount("agent", CAN);
    await type(host, "why did it fail?");
    const took = await pasteFiles(host, textFile("server.log", "boot ok\nfatal: disk\n"));
    assert.equal(took, true, "the page takes the file over from paste");
    assert.equal(pills(host).length, 1);
    assert.equal(pills(host)[0].querySelector(".el-pill-txt").textContent, "server.log · text, 2 lines");
    assert.equal(why(pills(host)[0]), null);
    send(host).click();
    await flush();
    const [c] = startCommands();
    assert.equal(c.type, "agent.start");
    assert.equal(c.task, "why did it fail?", "the words are untouched: the runtime frames the message");
    assert.deepEqual(c.files, [{ name: "server.log", type: "text/plain", text: "boot ok\nfatal: disk\n" }]);
    assert.equal(pills(host).length, 0, "a started run empties the box");
    assert.deepEqual(loadDraftFiles("start"), []);
});

test("on chat.start the same, and a file alone is enough to start", async () => {
    const host = await mount("chat", CAN);
    assert.equal(send(host).disabled, true);
    await pasteFiles(host, textFile("notes.md", "# hi", "text/markdown"));
    assert.equal(send(host).disabled, false, "a file alone is a message");
    send(host).click();
    await flush();
    const [c] = startCommands();
    assert.equal(c.type, "chat.start");
    assert.equal(c.text, "");
    assert.deepEqual(c.files, [{ name: "notes.md", type: "text/markdown", text: "# hi" }]);
});

test("the + picker and a drop take text files too: the input offers them, a drop attaches", async () => {
    const host = await mount("chat", CAN);
    const input = host.querySelector('input[type="file"]');
    assert.match(input.getAttribute("accept"), /image\/\*/);
    assert.match(input.getAttribute("accept"), /\.log/);
    const drop = new win.Event("drop", { bubbles: true, cancelable: true });
    drop.dataTransfer = { files: [textFile("a.txt", "dropped")], types: ["Files"] };
    host.querySelector(".chat-start-box").dispatchEvent(drop);
    await flush();
    assert.equal(drop.defaultPrevented, true);
    assert.equal(pills(host).length, 1);
    const over = new win.Event("dragover", { bubbles: true, cancelable: true });
    over.dataTransfer = { types: ["text/plain"] };
    host.querySelector(".chat-start-box").dispatchEvent(over);
    assert.equal(over.defaultPrevented, false, "text dragged in keeps the browser's own behaviour");
});

test("a runtime that does not list attachFiles is never sent the field: the file is refused beside its chip, the picker offers images only", async () => {
    const host = await mount("chat", {});
    assert.equal(host.querySelector('input[type="file"]').getAttribute("accept"), "image/*");
    await type(host, "hello");
    await pasteFiles(host, textFile("server.log", "x"));
    assert.equal(pills(host).length, 1);
    assert.match(why(pills(host)[0]), /does not take files yet/);
    send(host).click();
    await flush();
    assert.equal("files" in startCommands()[0], false, "an older runtime would drop it silently, so it is not sent");
});

test("a file that is not text is refused by name next to its chip and is not sent; a PDF gets its own sentence", async () => {
    const host = await mount("chat", CAN);
    await type(host, "look");
    await pasteFiles(host,
        new win.File([new Uint8Array([0xff, 0xfe, 0x00, 0x80])], "x.bin", { type: "application/octet-stream" }),
        new win.File([new TextEncoder().encode("%PDF-1.7")], "report.pdf", { type: "application/pdf" }),
        textFile("ok.txt", "fine"));
    assert.deepEqual(pills(host).map(why), ["x.bin is not a text file", "report.pdf is a PDF, which this runtime does not read", null]);
    send(host).click();
    await flush();
    assert.deepEqual(startCommands()[0].files, [{ name: "ok.txt", type: "text/plain", text: "fine" }], "only what was accepted");
});

test("a runtime that reads PDFs takes one as its bytes on a chat, offers .pdf in the picker, and refuses it on a run", async () => {
    const PDF_CAN = { ...CAN, attachPdf: true };
    const pdf = () => new win.File([new TextEncoder().encode("%PDF-1.7\n")], "paper.pdf", { type: "application/pdf" });
    const chat = await mount("chat", PDF_CAN);
    assert.match(chat.querySelector('input[type="file"]').getAttribute("accept"), /application\/pdf,\.pdf/);
    await pasteFiles(chat, pdf());
    assert.deepEqual(pills(chat).map(why), [null]);
    assert.match(pills(chat)[0].textContent, /paper\.pdf · PDF, 9 B/);
    send(chat).click();
    await flush();
    assert.deepEqual(startCommands().at(-1).files, [{ name: "paper.pdf", type: "application/pdf", data: "JVBERi0xLjcK" }]);

    const agent = await mount("agent", PDF_CAN);
    await pasteFiles(agent, pdf());
    assert.deepEqual(pills(agent).map(why), [null], "a run takes a PDF when it starts");
    send(agent).click();
    await flush();
    assert.deepEqual(startCommands().at(-1).files, [{ name: "paper.pdf", type: "application/pdf", data: "JVBERi0xLjcK" }], "agent.start carries the PDF, not only the text files");
});

test("a file over the cap is refused on a chat with its size and the limit, and goes to an agent run, which holds it", async () => {
    const big = "x".repeat(210_000);
    const chat = await mount("chat", CAN);
    await pasteFiles(chat, textFile("server.log", big));
    assert.equal(why(pills(chat)[0]), "server.log is too large to send whole: 210 kB; a message takes up to 32 kB of files");
    assert.equal(send(chat).disabled, true, "a refused file alone is not a message");
    const agent = await mount("agent", CAN);
    await pasteFiles(agent, textFile("server.log", big));
    assert.equal(why(pills(agent)[0]), null, "held as a pointer and sent as its outline (sw-attach.ts)");
    send(agent).click();
    await flush();
    assert.deepEqual(startCommands().at(-1).files, [{ name: "server.log", type: "text/plain", text: big }]);
});

test("two files that fit alone but not together: the second is refused, and removing the first frees it", async () => {
    const host = await mount("chat", CAN);
    await pasteFiles(host, textFile("a.txt", "a".repeat(20_000)), textFile("b.txt", "b".repeat(20_000)));
    assert.deepEqual(pills(host).map(why), [null, "b.txt is too large to send whole together with the other files: 20 kB; a message takes up to 32 kB of files"]);
    host.querySelectorAll(".cfiles .el-pill-x")[0].click();
    await flush();
    assert.deepEqual(pills(host).map(why), [null], "b.txt now fits");
});

test("the x on a file pill removes that file", async () => {
    const host = await mount("chat", CAN);
    await pasteFiles(host, textFile("a.txt", "a"), textFile("b.txt", "b"));
    host.querySelectorAll(".cfiles .el-pill-x")[0].click();
    await flush();
    assert.deepEqual(pills(host).map((p) => p.querySelector(".el-pill-txt").textContent), ["b.txt · text, 1 line"]);
    assert.deepEqual(loadDraftFiles("start").map((f) => f.name), ["b.txt"]);
});

test("pending files are a draft: back when the page is mounted again, and a refused start keeps them", async () => {
    saveDraftFiles("start", [{ name: "kept.log", type: "text/plain", text: "from before" }]);
    const host = await mount("chat", CAN);
    assert.equal(pills(host)[0].querySelector(".el-pill-txt").textContent, "kept.log · text, 1 line");
    assert.equal(send(host).disabled, false);
    // A start the runtime refuses leaves the box as it was.
    fake.handlers["chat.start"] = () => ({ ok: false, error: { code: "invalid", message: "no" } });
    send(host).click();
    await flush();
    assert.equal(started.length, 0);
    assert.equal(pills(host).length, 1);
    assert.deepEqual(loadDraftFiles("start").map((f) => f.name), ["kept.log"]);
    delete fake.handlers["chat.start"];
});

test("UPGRADE: with files supported and none attached, the command carries no files key", async () => {
    const host = await mount("chat", CAN);
    await type(host, "just words");
    send(host).click();
    await flush();
    assert.equal("files" in startCommands()[0], false);
});

test("what the runtime makes of a started chat: the model gets the blocks, the transcript keeps the chip", async () => {
    const host = await mount("chat", CAN);
    await type(host, "read it");
    await pasteFiles(host, textFile("a.txt", "hello"));
    send(host).click();
    await flush();
    const chat = fake.history(started[0]).find((e) => e.kind === "chat");
    assert.equal(chat.request.messages[0].content, 'read it\n\n<file name="a.txt" type="text/plain" bytes="5">\nhello\n</file>');
    assert.deepEqual(chat.display, { typed: "read it", context: [{ kind: "file", file: { name: "a.txt", type: "text/plain", bytes: 5, lines: 1 } }] });
});

// --- which doc's chip draws which upload: a progress index counts the sendable docs only ---

const pdfDoc = (name) => ({ name, type: "application/pdf", data: "JVBERi0=" });
const at = (index) => ({ name: `f${index}.pdf`, fraction: 0.5, index });

test("two sendable docs each get the upload at their own index", () => {
    const got = uploadsForDocs([pdfDoc("a.pdf"), pdfDoc("b.pdf")], [null, null], [at(0), at(1)]);
    assert.deepEqual(got.map((p) => p?.index), [0, 1]);
});

test("three sendable docs with a refused one between them: the refused doc has no bar and the later ones are not shifted", () => {
    const docs = [pdfDoc("a.pdf"), pdfDoc("b.pdf"), { name: "x.bin", type: "application/octet-stream", why: "not a text file" }, pdfDoc("c.pdf")];
    const got = uploadsForDocs(docs, [null, null, "not a text file", null], [at(0), at(1), at(2)]);
    assert.deepEqual(got.map((p) => p?.index), [0, 1, undefined, 2]);
});

test("a doc whose upload has not reported yet has no bar, and the others keep theirs", () => {
    const got = uploadsForDocs([pdfDoc("a.pdf"), pdfDoc("b.pdf"), pdfDoc("c.pdf")], [null, null, null], [at(2)]);
    assert.deepEqual(got.map((p) => p?.index), [undefined, undefined, 2]);
});

// --- the layout: the switch on top, the model in the box, where it runs in the tray ---

const radio = (host, name) => [...host.querySelectorAll('[role="radiogroup"][aria-label="Kind"] [role="radio"]')].find((b) => b.textContent.trim() === name);
const tray = (host) => host.querySelector(".chat-start-tray");

test("switching the kind keeps the draft, and each kind has its own placeholder", async () => {
    const host = await mount("agent");
    await type(host, "half a thought");
    assert.equal(box(host).placeholder, "What should the agent do?");
    radio(host, "Chat").click();
    await flush();
    assert.equal(radio(host, "Chat").getAttribute("aria-checked"), "true");
    assert.equal(box(host).value, "half a thought");
    assert.equal(box(host).placeholder, "What do you want to ask?");
    radio(host, "Agent").click();
    await flush();
    assert.equal(box(host).value, "half a thought");
});

test("a chat with one runtime draws no tray; an agent's page picker is in it", async () => {
    const host = await mount("chat");
    assert.ok(tray(host) === null);
    radio(host, "Agent").click();
    await flush();
    assert.ok(tray(host).querySelector('button[aria-label^="Where it runs"]'), "the page picker is in the tray");
});

test("where only one kind can be started there is no switch", async () => {
    const host = await mount("agent", { chat: false });
    assert.ok(host.querySelector('[role="radiogroup"]') === null);
});

test("the model button is in the box beside send, and opens the model list from the keyboard", async () => {
    const host = await mount("agent");
    const model = host.querySelector('.chat-start-box button[aria-label^="Model:"]');
    assert.equal(model.getAttribute("aria-haspopup"), "listbox");
    assert.ok(model.nextElementSibling === send(host));
    model.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await flush();
    assert.equal(model.getAttribute("aria-expanded"), "true");
    assert.ok(doc.querySelector('[role="listbox"][aria-label="Model"] [role="option"]'));
});

test("the page button opens the page picker; 'No tab' picked there puts no line of text under it", async () => {
    const host = await mount("agent", { detached: true });
    tray(host).querySelector('button[aria-label^="Where it runs"]').click();
    await flush();
    const list = doc.querySelector('[role="listbox"][aria-label="Where it runs"]');
    assert.ok(list);
    [...list.querySelectorAll('[role="option"]')].find((o) => o.querySelector(".tp-title").textContent === "No tab").click();
    await flush();
    assert.equal(tray(host).textContent.trim(), "No tab");
    assert.ok(host.querySelector('[data-field="no-tab"]') === null);
});

// --- THE UPGRADE: the last-used page choice the old page stored ---

for (const [what, stored] of [["without a time", { tabId: 15, url: "https://shop.example/cart" }], ["with its time", { tabId: 15, url: "https://shop.example/cart", pickedAt: 1795000000000 }]]) {
    test(`upgrade: a page choice the old page stored ${what} is still the one offered, and the run goes there`, async () => {
        const { installViewPrefs, TARGET_KEY } = await import("../src/chat/view-mode.tsx");
        installViewPrefs({ get: (k) => (k === TARGET_KEY ? { laptop: stored } : undefined), set: () => {} });
        try {
            const host = await mount("agent");
            assert.equal(tray(host).querySelector('button[aria-label^="Where it runs"]').getAttribute("aria-label"), "Where it runs: Your cart");
            await type(host, "check out");
            send(host).click();
            await flush();
            assert.deepEqual(startCommands()[0].target, { kind: "tab", tabId: 15 });
        } finally { installViewPrefs({ get: () => undefined, set: () => {} }); }
    });
}

// --- "No tab": what the info button beside the picker says ---

for (const [detachedResume, end] of [[true, "to a tab or approve a page it asks to open."], [false, "to a tab."]]) {
    test(`'No tab' picked ${detachedResume ? "on a runtime with" : "on a runtime without"} detachedResume: the info button says what such a run can do`, async () => {
        const { noTabTip } = await import("../src/chat/tab-picker.tsx");
        const { lastTargets } = await import("../src/chat/view-mode.tsx");
        lastTargets.value = {};   // the other row remembered "No tab"
        for (const said of ["It cannot read or act on a page", "Shell commands (ml.sh) follow the same rules as on a tab."]) assert.ok(noTabTip(detachedResume).includes(said), said);
        assert.ok(noTabTip(detachedResume).endsWith(`until you bring the session ${end}`), noTabTip(detachedResume));
        const host = await mount("agent", { detached: true, detachedResume });
        const info = () => tray(host).querySelector('button[aria-label="What a run with no tab can do"]');
        assert.ok(info() === null, "a tab is picked");
        tray(host).querySelector('button[aria-label^="Where it runs"]').click();
        await flush();
        const row = [...doc.querySelectorAll('[role="listbox"][aria-label="Where it runs"] [role="option"]')].find((o) => o.querySelector(".tp-title").textContent === "No tab");
        assert.equal(row.getAttribute("aria-description"), noTabTip(detachedResume));
        row.click();
        await flush();
        assert.equal(info().getAttribute("aria-description"), noTabTip(detachedResume));
    });
}

// --- pictures outside the four drawn formats ---

const dataUrl = (type, bytes) => `data:${type};base64,${Buffer.from(bytes, "latin1").toString("base64")}`;
const DRAWN = "data:image/png;base64,iVBORw0KGgoDRAWN";
const UNDRAWN = "this browser cannot draw it.";
const TOO_LARGE = "it is too large as a picture.";
const OVER = 16_000_000;
const SOURCES = {
    svg: dataUrl("image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"/>'),
    avif: dataUrl("image/avif", "\0\0\0 ftypavif\0\0\0\0"),
    bmp: dataUrl("image/bmp", "BM\x3a\0\0\0\0\0\0\0\x36\0\0\0"),
    "a BMP declared a PNG": dataUrl("image/png", "BM\x3a\0\0\0\0\0\0\0\x36\0\0\0"),
};

/** A raster that decodes everything to a 40 by 30 picture and encodes `out`; `log` collects the canvas and what was drawn. */
const fakeRaster = ({ out = DRAWN, fails = false, context = true, log = [] } = {}) => ({
    decode: async () => { if (fails) throw new Error("no"); return { source: "SOURCE", width: 40, height: 30, close: () => log.push("closed") }; },
    canvas: (w, h) => { log.push(`canvas ${w}x${h}`); return { width: w, height: h, getContext: () => (context ? { drawImage: (src, x, y) => log.push(`draw ${src} ${x},${y}`) } : null) }; },
    encode: async () => out,
});
const untouched = { decode: async () => assert.fail("decoded"), canvas: () => assert.fail("drew"), encode: async () => assert.fail("encoded") };

test("a PNG, JPEG, GIF or WebP is attached as it is", async () => {
    for (const url of [
        dataUrl("image/png", "\x89PNG\r\n\x1a\n\0\0\0\rIHDR"),
        dataUrl("image/jpeg", "\xff\xd8\xff\xe0\0\x10JFIF\0\x01"),
        dataUrl("image/gif", "GIF89a\x01\0\x01\0\0\0"),
        dataUrl("image/webp", "RIFF\x1a\0\0\0WEBPVP8 "),
    ]) assert.deepEqual(await attachablePicture(url, "a", untouched), { url });
});

test("an SVG, AVIF, BMP or wrongly declared picture is drawn at its natural size and attached as a PNG", async () => {
    for (const [kind, url] of Object.entries(SOURCES)) {
        const log = [];
        assert.deepEqual(await attachablePicture(url, kind, fakeRaster({ log })), { url: DRAWN }, kind);
        assert.deepEqual(log, ["canvas 40x30", "draw SOURCE 0,0", "closed"], kind);
    }
});

test("a picture that does not decode is left out with its sentence", async () => {
    assert.deepEqual(await attachablePicture(SOURCES.svg, "a.svg", fakeRaster({ fails: true })), { why: `a.svg was left out: ${UNDRAWN}` });
});

test("a canvas that gives no PNG, or no context, leaves the picture out", async () => {
    for (const raster of [fakeRaster({ out: "data:," }), fakeRaster({ context: false })])
        assert.deepEqual(await attachablePicture(SOURCES.svg, "a.svg", raster), { why: `a.svg was left out: ${UNDRAWN}` });
});

test("a drawn PNG over the size limit is left out as too large", async () => {
    const out = `data:image/png;base64,iVBORw0KGgo${"A".repeat(OVER)}A`;
    assert.deepEqual(await attachablePicture(SOURCES.bmp, "a.bmp", fakeRaster({ out })), { why: `a.bmp was left out: ${TOO_LARGE}` });
});

test("an original over the size limit is left out as too large, undecoded", async () => {
    const url = `data:image/png;base64,iVBORw0KGgo${"A".repeat(OVER)}A`;
    assert.deepEqual(await attachablePicture(url, "big.png", untouched), { why: `big.png was left out: ${TOO_LARGE}` });
});

/** Stand in for the browser's image and canvas, which jsdom has not: a source holding "broken" fails, one holding "slow"
 *  loads only at `release()`. Returns the undo. */
function fakeDrawing() {
    const proto = win.HTMLCanvasElement.prototype, { getContext, toDataURL } = proto, Real = globalThis.Image;
    proto.getContext = () => ({ drawImage() {} });
    proto.toDataURL = () => DRAWN;
    const slow = [];
    globalThis.Image = class {
        naturalWidth = 4;
        naturalHeight = 3;
        set src(url) {
            const body = Buffer.from(url.slice(url.indexOf(",") + 1), "base64").toString();
            if (body.includes("slow")) slow.push(() => this.onload());
            else setTimeout(() => (body.includes("broken") ? this.onerror() : this.onload()), 0);
        }
    };
    const undo = () => { Object.assign(proto, { getContext, toDataURL }); globalThis.Image = Real; };
    undo.release = () => slow.splice(0).forEach((load) => load());
    return undo;
}
/** Yield until `cond` holds, or for four seconds: the assertion after it says what was there. */
const until = async (cond) => { for (let i = 0; i < 400 && !cond(); i++) await flush(10); };
const svgFile = (name, body) => new win.File([`<svg>${body}</svg>`], name, { type: "image/svg+xml" });
const pasted = (file) => ({ kind: "file", type: file.type, getAsFile: () => file });
const thumbs = (host) => [...host.querySelectorAll(".cthumb img")].map((i) => i.getAttribute("src"));
const spinners = (host) => host.querySelectorAll(".cthumb-load").length;
const PNG_SENT = "data:image/png;base64,iVBORw0KGgo=";

test("pictures keep the order they were given in, behind a slow first one, and no spinner is left", async () => {
    const undo = fakeDrawing();
    try {
        for (const pastes of [[[svgFile("s.svg", "slow"), imageFile()]], [[svgFile("s.svg", "slow")], [imageFile()]]]) {
            saveDraftImages("start", []);
            const host = await mount("chat");
            for (const files of pastes) {
                const e = new win.Event("paste", { bubbles: true, cancelable: true });
                e.clipboardData = { items: files.map(pasted) };
                box(host).dispatchEvent(e);
            }
            await until(() => spinners(host) === 2);
            await flush(60);
            assert.equal(spinners(host), 2, "control: the second waits behind the first");
            undo.release();
            await until(() => thumbs(host).length === 2);
            assert.deepEqual(thumbs(host), [DRAWN, PNG_SENT]);
            assert.equal(spinners(host), 0);
            send(host).click();
            await flush();
            assert.deepEqual(startCommands().at(-1).images, [DRAWN, PNG_SENT]);
        }
    } finally { undo(); }
});

test("a picture that is left out says so, can be dismissed, and is neither sent nor in the way of a send", async () => {
    const undo = fakeDrawing();
    try {
        const host = await mount("chat");
        await type(host, "go");
        await paste(host, [pasted(svgFile("no.svg", "broken")), pasted(imageFile())]);
        const pill = () => host.querySelector(".file-pill.refused");
        assert.equal(pill().querySelector(".el-pill-txt").textContent, `no.svg was left out: ${UNDRAWN}`);
        assert.equal(spinners(host), 0);
        assert.deepEqual(thumbs(host), [PNG_SENT]);
        send(host).click();
        await flush();
        const [c] = startCommands();
        assert.deepEqual(c.images, [PNG_SENT]);
        assert.equal("files" in c, false);
        await paste(host, [pasted(svgFile("no.svg", "broken"))]);
        pill().querySelector(".el-pill-x").click();
        await flush();
        sameNode(pill(), null);
    } finally { undo(); }
});

test("a picture the reader cannot read leaves no spinner", async () => {
    const Real = globalThis.FileReader;
    globalThis.FileReader = class { readAsDataURL() { setTimeout(() => this.onerror(), 0); } };
    try {
        const host = await mount("chat");
        await paste(host, [pasted(imageFile())]);
        assert.equal(spinners(host), 0);
        assert.deepEqual(thumbs(host), []);
    } finally { globalThis.FileReader = Real; }
});

// --- pictures an older build stored in a draft ---

/** What the older build wrote to the draft store for an attached SVG: the file's own data URL. */
const storedSvg = (body) => dataUrl("image/svg+xml", `<svg>${body}</svg>`);

test("UPGRADE: a stored SVG between two PNGs is shown, sent and kept as a PNG, in its place", async () => {
    const undo = fakeDrawing();
    try {
        const svg = storedSvg("slow");
        saveDraftImages("start", [IMG, svg, IMG2]);
        const host = await mount("chat");
        undo.release();
        await until(() => thumbs(host).length === 3 && loadDraftImages("start")[1] === DRAWN);
        assert.deepEqual(thumbs(host), [IMG, DRAWN, IMG2]);
        assert.equal(spinners(host), 0);
        assert.deepEqual(loadDraftImages("start"), [IMG, DRAWN, IMG2]);
        send(host).click();
        await flush();
        assert.deepEqual(startCommands()[0].images, [IMG, DRAWN, IMG2]);
    } finally { undo(); }
});

test("UPGRADE: while a stored SVG is drawn it is counted and nothing starts, and the draft keeps all three", async () => {
    const undo = fakeDrawing();
    try {
        const svg = storedSvg("slow");
        saveDraftImages("start", [IMG, svg, IMG2]);
        fake = new FakeHost({ runtimes: [runtime()] });
        store = new ChatStore(fake);
        store.start();
        await flush();
        const host = doc.getElementById("root");
        render(null, host);
        render(h(StartPage, { store, narrow: true, initialKind: "chat", onStarted: (k) => started.push(k) }), host);
        await until(() => spinners(host) === 1);
        await flush(60);
        assert.deepEqual(thumbs(host), [IMG, IMG2]);
        assert.equal(spinners(host), 1);
        assert.deepEqual(loadDraftImages("start"), [IMG, svg, IMG2]);
        // The person leaves: nothing is lost.
        render(null, host);
        undo.release();
        await flush(60);
        assert.deepEqual(loadDraftImages("start"), [IMG, svg, IMG2]);
        // Back again, one of the shown pictures is removed while the SVG is still being drawn: nothing starts until it is.
        render(h(StartPage, { store, narrow: true, initialKind: "chat", onStarted: (k) => started.push(k) }), host);
        await until(() => spinners(host) === 1);
        host.querySelectorAll(".cthumb-x")[1].click();
        await until(() => loadDraftImages("start").length === 2);
        assert.deepEqual(loadDraftImages("start"), [IMG, svg]);
        send(host).click();
        await flush();
        assert.deepEqual(startCommands(), []);
        undo.release();
        await until(() => loadDraftImages("start")[1] === DRAWN);
        assert.deepEqual(thumbs(host), [IMG, DRAWN]);
        send(host).click();
        await until(() => startCommands().length && thumbs(host).length === 0);
        assert.deepEqual(startCommands()[0].images, [IMG, DRAWN]);
        assert.deepEqual(loadDraftImages("start"), []);
    } finally { undo(); }
});

test("UPGRADE: a stored SVG that cannot be drawn is left out with its sentence, and leaves the draft", async () => {
    const undo = fakeDrawing();
    try {
        saveDraftImages("start", [IMG, storedSvg("broken"), IMG2]);
        const host = await mount("chat");
        await until(() => host.querySelector(".file-pill.refused") && loadDraftImages("start").length === 2);
        assert.deepEqual(thumbs(host), [IMG, IMG2]);
        assert.equal(spinners(host), 0);
        assert.equal(host.querySelector(".file-pill.refused .el-pill-txt").textContent, `A picture was left out: ${UNDRAWN}`);
        assert.deepEqual(loadDraftImages("start"), [IMG, IMG2]);
        send(host).click();
        await flush();
        assert.deepEqual(startCommands()[0].images, [IMG, IMG2]);
    } finally { undo(); }
});

test("UPGRADE: a draft of only PNGs is drawn at once and decodes nothing", async () => {
    const Real = globalThis.Image;
    let decoded = 0;
    globalThis.Image = class { constructor() { decoded++; } };
    try {
        saveDraftImages("start", [IMG, IMG2]);
        fake = new FakeHost({ runtimes: [runtime()] });
        store = new ChatStore(fake);
        store.start();
        await flush();
        const host = doc.getElementById("root");
        render(null, host);
        render(h(StartPage, { store, narrow: true, initialKind: "chat", onStarted: () => {} }), host);
        assert.deepEqual(thumbs(host), [IMG, IMG2], "in the first render");
        assert.equal(spinners(host), 0);
        await flush();
        assert.equal(decoded, 0);
    } finally { globalThis.Image = Real; }
});

// --- a start waits for what is still being read or drawn ---

const PREPARING = "Still preparing what you attached.";
const preparing = (host) => [...host.querySelectorAll('[role="status"]')].map((e) => e.textContent).filter((t) => t === PREPARING);
const enter = async (host) => { box(host).dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); await flush(); };

for (const what of ["picture", "text file"]) {
    test(`while a ${what} is still being read, Enter and the button start nothing and keep the text; then they start it`, async () => {
        const undo = fakeDrawing();
        try {
            const host = await mount("chat", { attachFiles: true });
            await type(host, "look at this");
            let read;
            const slowFile = () => {
                const f = new win.File(["a\n"], "slow.txt", { type: "text/plain" });
                Object.defineProperty(f, "arrayBuffer", { value: () => new Promise((res) => { read = () => res(new TextEncoder().encode("a\n").buffer); }) });
                return f;
            };
            await paste(host, [pasted(what === "picture" ? svgFile("s.svg", "slow") : slowFile())]);
            assert.deepEqual(preparing(host), [PREPARING]);
            assert.equal(send(host).disabled, true);
            send(host).click();
            await enter(host);
            assert.deepEqual(startCommands(), [], "nothing went");
            assert.equal(box(host).value, "look at this");
            if (what === "picture") undo.release(); else read();
            await until(() => !send(host).disabled);
            assert.deepEqual(preparing(host), []);
            assert.deepEqual(startCommands(), [], "and nothing started by itself");
            await enter(host);
            const [c] = startCommands();
            assert.equal(c.text, "look at this");
            assert.equal((c.images ?? c.files).length, 1);
        } finally { undo(); }
    });
}

for (const stuck of ["decode", "encode"]) {
    test(`a picture whose ${stuck} never ends is left out after the limit, and not before`, async (t) => {
        t.mock.timers.enable({ apis: ["setTimeout"] });
        const never = new Promise(() => {});
        const raster = {
            decode: () => (stuck === "decode" ? never : Promise.resolve({ source: {}, width: 1, height: 1, close() {} })),
            canvas: () => ({ getContext: () => ({ drawImage() {} }) }),
            encode: () => never,
        };
        let got;
        void attachablePicture("data:image/svg+xml;base64,PHN2Zy8+", "a.svg", raster).then((a) => { got = a; });
        const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
        await settle();
        t.mock.timers.tick(PICTURE_DRAW_MAX_MS - 1);
        await settle();
        assert.equal(got, undefined);
        t.mock.timers.tick(1);
        await settle();
        assert.deepEqual(got, { why: "a.svg was left out: this browser cannot draw it." });
    });
}
