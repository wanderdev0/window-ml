// chip-opens-file.test.mjs — a sent file's chip opens the file viewer on the chat page (src/chat/open-attached.ts, host-services.ts `fileOpener`, user-text.tsx `FilePill`): which chips are buttons, which file opens, what is asked and when, and where focus goes on close. Over the fake host, as file-preview-overlay.test.mjs.
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";
import { RangedReader } from "../src/session/ranged-reader.ts";
import { filesListServer } from "../src/session/files-list-serve.ts";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true, url: "https://chat.test/" });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event, ShadowRoot: dom.window.ShadowRoot, KeyboardEvent: dom.window.KeyboardEvent,
    addEventListener: dom.window.addEventListener.bind(dom.window), removeEventListener: dom.window.removeEventListener.bind(dom.window) });
globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
globalThis.cancelAnimationFrame = (i) => clearTimeout(i);
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {}, key: () => null, length: 0 };
const { h, render } = createRequire(import.meta.url)("preact");

/** Wait for a condition, by polling it. */
async function until(cond, what = "the condition") {
    for (let i = 0; i < 2000; i++) { if (cond()) return; await new Promise((r) => setTimeout(r, 1)); }
    assert.fail(`never: ${what}`);
}
/** Let every queued answer and redraw run, for a row that asserts that nothing followed. */
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };

let ChatStore, FakeHost, VERSION, hostServices, webPlatform, services, S, U, P;
before(async () => {
    ({ ChatStore } = await import("../src/chat/chat-store.ts"));
    ({ FakeHost } = await import("../src/chat/fake-host.ts"));
    ({ SESSION_CONTRACT_VERSION: VERSION } = await import("../src/session/session-host.ts"));
    ({ hostServices } = await import("../src/chat/host-services.ts"));
    ({ webPlatform } = await import("../src/chat/platform.ts"));
    services = await import("../src/sidebar/services.ts");
    S = await import("../src/sidebar/store.ts");
    U = await import("../src/sidebar/transcript/user-text.tsx");
    P = await import("../src/chat/file-preview.tsx");
});

const KEY = "r:aaaa0001", OTHER = "r:bbbb0002";
const summary = (hash) => ({ id: { runtime: "r", hash }, kind: "agent", status: "done", task: "t", createdTs: 1000, lastTs: 1000, pendingApprovals: 0, saved: true });
const attached = (name, text, over = {}) => ({ name, size: text.length, mtimeMs: 1795100000000, preview: { text }, ...over });
/** `attached/` as the runtime keeps it: one handle folder to a file. */
const TREE = (folders) => [{ name: "attached", readonly: true, children: Object.entries(folders).map(([id, file]) => ({ name: id, readonly: true, children: file ? [file] : [] })) }];
const FOLDERS = { a000001: attached("a.txt", "the first\n"), a000002: attached("a.txt", "the second\n"), a000003: attached("keys.env", "SECRET\n", { hidden: true }) };
const entry = (id, name = "a.txt") => ({ kind: "file", file: { name, type: "text/plain", bytes: 10, lines: 1, ...(id ? { id } : {}) } });

let host, store, root, over;
/** The page's services over a fake host, the viewer mounted unless `viewer` is false, and one message's chips drawn. */
async function setup(context, { viewer = true, preview = true, attachments } = {}) {
    const runtime = { id: "r", name: "r", kind: "browser", online: true, contractVersion: VERSION, capabilities: { chat: true, agent: true, ...(preview ? { filePreview: true } : {}) }, grants: [{ scope: "view" }, { scope: "drive" }] };
    host = new FakeHost({ runtimes: [runtime], sessions: [{ summary: summary("aaaa0001") }, { summary: summary("bbbb0002") }] });
    host.setFiles(KEY, TREE(FOLDERS));
    store = new ChatStore(host);
    store.start();
    await until(() => store.runtimes.value.length, "the runtime");
    const svc = hostServices(store, webPlatform);
    services.installServices(attachments ? { ...svc, sessionAttachments: () => attachments } : svc);
    S.view.value = { name: "detail", hash: KEY };
    root = document.createElement("div");
    over = document.createElement("div");
    document.body.append(root, over);
    if (viewer) { render(h(P.FilePreviewOverlay, { store }), over); await until(() => P.fileViewers.value === 1, "the viewer mounted"); }
    render(h(U.SentContext, { context, session: KEY }), root);
    await settle();
}
afterEach(() => {
    P.closeFilePreview();
    render(null, root);
    render(null, over);
    document.body.innerHTML = "";
});

const chips = () => [...root.querySelectorAll(".file-pill")];
const button = (i = 0) => chips()[i]?.querySelector("button.file-pill-open") ?? null;
const listings = () => host.commands.filter((c) => c.type === "files.list" && c.path.startsWith("attached"));
const dialog = () => document.querySelector('[role="dialog"]');
const notices = () => store.notices.value.map((n) => n.text);
const text = () => dialog()?.querySelector(".chat-overlay-body")?.textContent ?? "";
/** Hold every listing of `attached/` until the returned function is called. */
function holdListings() {
    let release;
    const gate = new Promise((r) => { release = r; });
    const send = host.send.bind(host);
    host.send = async (c, o) => { if (c.type === "files.list" && c.path.startsWith("attached")) await gate; return send(c, o); };
    return async () => { release(); await settle(); };
}

// --- which chips are buttons, and what drawing them asks ---

test("a file with an id is a button named Open and its name, and drawing it asks the runtime nothing about it", async () => {
    await setup([entry("a000001")]);
    assert.equal(button().getAttribute("type"), "button");
    assert.equal(button().getAttribute("aria-label"), "Open a.txt");
    assert.equal(button().textContent, chips()[0].querySelector(".el-pill-txt").textContent);
    assert.equal(listings().length, 0);
});

/** The chip as it was before any chip opened: no button, the same classes, the icon, the text and the info icon. */
const assertPlain = (chip) => {
    assert.equal(chip.className, "el-pill file-pill");
    sameNode(chip.querySelector("button"), null);
    assert.deepEqual([...chip.children].map((c) => c.className), ["el-pill-ic", "el-pill-txt", "file-pill-info"]);
};

test("a file with no id has no button", async () => {
    await setup([entry(undefined)]);
    assertPlain(chips()[0]);
});

test("a deleted file has no button", async () => {
    await setup([entry("a000001"), entry("a000002")], { attachments: { held: [], deleted: [{ id: "a000001", name: "a.txt", size: 10, turn: 1, at: 1798207380000, by: "person" }] } });
    assert.ok(chips()[0].classList.contains("deleted"));
    sameNode(chips()[0].querySelector("button"), null);
    assert.ok(button(1), "the held one beside it opens");
});

test("a runtime that says no filePreview gives no button", async () => {
    await setup([entry("a000001")], { preview: false });
    assertPlain(chips()[0]);
});

test("a page with no viewer mounted gives no button", async () => {
    await setup([entry("a000001")], { viewer: false });
    assertPlain(chips()[0]);
});

test("the sidebar's services, which have no file opener, draw today's chip", async () => {
    await setup([entry("a000001")]);
    const { fileOpener: _none, ...without } = services.services();
    services.installServices(without);
    render(null, root);
    render(h(U.SentContext, { context: [entry("a000001")], session: KEY }), root);
    await settle();
    assertPlain(chips()[0]);
    const ext = (await import("../src/sidebar/services-ext.ts")).extensionServices;
    assert.equal("fileOpener" in ext, false);
});

test("a name holding markup is text, in the chip and in the button's name", async () => {
    const name = "<img src=x onerror=alert(1)>**x**.txt";
    await setup([entry("a000001", name)]);
    sameNode(root.querySelector("img, strong"), null);
    assert.equal(button().getAttribute("aria-label"), `Open ${name}`);
    assert.ok(button().textContent.startsWith(name));
});

test("a direction override in a name is shown as a mark in the button's name", async () => {
    await setup([entry("a000001", "a‮txt.exe")]);
    assert.equal(button().getAttribute("aria-label").includes("‮"), false);
});

// --- the runtime's own answer for `attached/<id>`, which the press reads ---

test("the real listing of a handle folder is that one file, hidden where a rule hides it, and not-found where there is none", async () => {
    const source = { attached: async () => [{ handle: "a000001", name: "a.txt", key: "k", bytes: 10, sha256: "s", attachedMs: 5000, turn: 1 }], deleted: async () => [], secretForms: async () => [], blob: async () => { throw new Error("a listing reads no bytes"); } };
    const serve = (hidden) => {
        const reader = new RangedReader({ source, hidden, now: () => 1 });
        return filesListServer({ open: () => reader.openChannel("files"), attachedCount: async () => 1 });
    };
    const list = (path, hidden = () => false) => serve(hidden).list("s1", path, { detail: true });
    assert.deepEqual((await list("attached/a000001")).ok.entries.map((e) => [e.name, e.kind, e.hidden]), [["a.txt", "file", false]]);
    assert.deepEqual((await list("attached/a000001", (_s, p) => p.endsWith("/a.txt"))).ok.entries.map((e) => [e.name, e.hidden]), [["a.txt", true]]);
    assert.equal((await list("attached/a999999")).fail, "not-found");
});

// --- what a press opens ---

test("a press opens the file under the chip's own id, of two with the same name, from one listing", async () => {
    await setup([entry("a000001"), entry("a000002")]);
    button(1).click();
    await until(() => /the second/.test(text()), "the second file");
    assert.deepEqual(listings().map((c) => c.path), ["attached/a000002"]);
    assert.equal(P.filePreviewOpen.value.path, "attached/a000002/a.txt");
    assert.equal(P.previewSteps.value, null, "no previous or next");
    assert.deepEqual(notices(), []);
});

test("the info icon opens nothing and is not inside the button", async () => {
    await setup([entry("a000001")]);
    const info = chips()[0].querySelector(".file-pill-info");
    sameNode(info.closest("button"), null);
    info.click();
    await settle();
    assert.equal(listings().length, 0);
    sameNode(dialog(), null);
});

test("no file there: the notice says it is no longer listed, and nothing opens", async () => {
    await setup([entry("a999999"), entry("a000004")]);
    host.setFiles(KEY, TREE({ ...FOLDERS, a000004: null }));
    for (const i of [0, 1]) {
        store.notices.value = [];
        button(i).click();
        await until(() => notices().length, "a notice");
        assert.deepEqual(notices(), [P.GONE_SENTENCE.gone]);
        sameNode(dialog(), null);
    }
});

test("a hidden file: the notice says it is hidden, and nothing opens", async () => {
    await setup([entry("a000003", "keys.env")]);
    button().click();
    await until(() => notices().length, "a notice");
    assert.deepEqual(notices(), [P.GONE_SENTENCE.hidden]);
    sameNode(dialog(), null);
});

test("a listing that fails shows the page's usual notice for it", async () => {
    await setup([entry("a000001")]);
    host.handlers["files.list"] = () => ({ ok: false, error: { code: "unavailable", message: "the session's files could not be read" } });
    button().click();
    await until(() => notices().length, "a notice");
    assert.match(notices()[0], /: the session's files could not be read$/);
    assert.equal(store.notices.value[0].tone, "error");
    sameNode(dialog(), null);
});

// --- presses that overlap, and leaving while one is asked ---

test("a second press while the first is asked asks nothing more", async () => {
    await setup([entry("a000001")]);
    const release = holdListings();
    button().click();
    button().click();
    await release();
    await until(() => dialog(), "the viewer");
    assert.equal(listings().length, 1);
});

test("a press on another chip leaves the first one's answer unused", async () => {
    await setup([entry("a000001"), entry("a000002"), entry("a999999")]);
    const release = holdListings();
    button(2).click();
    button(1).click();
    await release();
    await until(() => dialog(), "the viewer");
    assert.equal(P.filePreviewOpen.value.path, "attached/a000002/a.txt");
    assert.deepEqual(notices(), []);
});

test("an answer after the person went to another session opens and says nothing, even back again", async () => {
    await setup([entry("a000001"), entry("a999999")]);
    const release = holdListings();
    button(0).click();
    S.view.value = { name: "detail", hash: OTHER };
    S.view.value = { name: "detail", hash: KEY };
    await release();
    sameNode(dialog(), null);
    assert.deepEqual(notices(), []);
});

test("an answer after another file was opened does not replace it", async () => {
    await setup([entry("a000001")]);
    const release = holdListings();
    button().click();
    P.openFilePreview(KEY, "attached/a000002/a.txt", "a.txt");
    await release();
    assert.equal(P.filePreviewOpen.value.path, "attached/a000002/a.txt");
});

test("an answer after the chip left the page opens nothing", async () => {
    await setup([entry("a000001")]);
    const release = holdListings();
    button().click();
    render(null, root);
    await release();
    sameNode(dialog(), null);
});

// --- closing ---

test("closing puts focus back on the chip, also after a step to another file", async () => {
    await setup([entry("a000001")]);
    const chip = button();
    chip.focus();
    chip.click();
    await until(() => dialog(), "the viewer");
    P.openFilePreview(KEY, "attached/a000002/a.txt", "a.txt");
    await settle();
    const close = dialog().querySelector('[aria-label="Close"]');
    close.focus();
    close.click();
    await until(() => !dialog(), "closed");
    sameNode(document.activeElement, chip);
});

test("a file opened with no control named moves no focus on close, whatever a chip opened before", async () => {
    await setup([entry("a000001")]);
    const chip = button();
    chip.click();
    await until(() => dialog(), "the viewer");
    P.closeFilePreview();
    chip.blur();
    P.openFilePreview(KEY, "attached/a000002/a.txt", "a.txt");
    await until(() => dialog(), "the viewer again");
    P.closeFilePreview();
    sameNode(document.activeElement, document.body);
});

// --- a name with characters that do not show ---

/** A name that reads "report" then the reverse of what follows, with a zero-width space at its end. */
const ODD = "report\u202efdp.exe\u200b", SHOWN = "report⟨U+202E⟩fdp.exe⟨U+200B⟩";
/** Every string a chip says: its text, and the labels of it and what is in it. */
const says = (el) => [el.textContent, ...[...el.querySelectorAll("[aria-label]")].map((e) => e.getAttribute("aria-label"))];
const marksOf = (el) => [...el.querySelectorAll(".el-pill-txt .ctl-mark")].map((m) => m.textContent);

test("a chip marks the hidden characters of its file's name, wherever it says the name", async () => {
    const C = await import("../src/sidebar/transcript/composer.tsx"), { cursorTip } = await import("../src/sidebar/ui-kit.tsx");
    await setup([entry("a000001", ODD), entry("b000001", ODD)], { attachments: { held: [], deleted: [{ id: "b000001", name: ODD, size: 10, turn: 1, at: 1, by: "person" }] } });
    const strip = (docs, reasons) => h(C.FileStrip, { docs, reasons, onRemove() {} });
    const drawn = {
        sent: null, deleted: null,
        waiting: strip([{ name: ODD, type: "text/plain", text: "a\n" }], [null]),
        refused: strip([{ name: ODD, type: "", why: "x" }], [`${ODD} is not a text file`]),
        sending: h(C.UploadStrip, { uploads: [{ send: 1, index: 0, name: ODD, fraction: 0.4 }] }),
    };
    const box = document.body.appendChild(document.createElement("div"));
    for (const [where, strip] of Object.entries(drawn)) {
        render(strip, box);
        const chip = where === "sent" ? chips()[0] : where === "deleted" ? chips()[1] : box.querySelector(".file-pill");
        assert.deepEqual(marksOf(chip), ["⟨U+202E⟩", "⟨U+200B⟩"], where);
        assert.ok(chip.textContent.includes(SHOWN), where);
        for (const s of says(chip)) assert.doesNotMatch(s, /[\u202e\u200b]/, where);
        if (where === "sent") assert.equal(button().getAttribute("aria-label"), `Open ${SHOWN}`);
        if (where === "waiting") assert.equal(chip.querySelector(".el-pill-x").getAttribute("aria-label"), `Remove ${SHOWN}`);
    }
    render(null, box);
    // The deleted chip's tip says the name again, for one too long to draw.
    cursorTip.value = null;
    chips()[1].querySelector(".el-pill-txt").dispatchEvent(Object.assign(new dom.window.Event("pointermove", { bubbles: true }), { clientX: 1, clientY: 1 }));
    assert.equal(cursorTip.value?.text, `${SHOWN} · text, 1 line`);
    cursorTip.value = null;
});

test("a chip whose file has an ordinary name says it as it is, with no mark", async () => {
    await setup([entry("a000001", "naïve 日本 (1).txt")]);
    assert.equal(chips()[0].querySelector(".el-pill-txt").textContent, "naïve 日本 (1).txt · text, 1 line");
    assert.deepEqual(marksOf(chips()[0]), []);
});
