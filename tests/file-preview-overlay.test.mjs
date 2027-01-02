// file-preview-overlay.test.mjs — the chat page's file overlay (src/chat/file-preview.tsx, over overlay-shell.tsx) opened from the files
// panel: the shell's name, switch, Esc and backdrop; each body state; what may open it; that the bytes it read live only while it is
// open (R14); what the next listing of the file's folder does to it; and a late answer. Over the fake host, as files-panel.test.mjs.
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

let FilesPanel, filesMode, filesOpen, FilePreviewOverlay, filePreviewOpen, closeFilePreview, openFilePreview, Lightbox, lightboxSrc, requestFileGoTo;
before(async () => {
    ({ FilesPanel, filesMode, filesOpen } = await import("../src/chat/files-panel.tsx"));
    ({ FilePreviewOverlay, filePreviewOpen, closeFilePreview, openFilePreview } = await import("../src/chat/file-preview.tsx"));
    ({ Lightbox } = await import("../src/chat/chat-app.tsx"));
    ({ lightboxSrc } = await import("../src/chat/platform.ts"));
    ({ requestFileGoTo } = await import("../src/sidebar/transcript/file-goto.ts"));
});

const KEY = "r:aaaa0001";
const runtime = { id: "r", name: "r", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, filePreview: true }, grants: [{ scope: "view" }, { scope: "drive" }] };
const summary = { id: { runtime: "r", hash: "aaaa0001" }, kind: "agent", status: "running", task: "t", createdTs: 1000, lastTs: 1000, pendingApprovals: 0, saved: true };
const file = (name, over = {}) => ({ name, size: 100, mtimeMs: 1795100000000, ...over });
const MARK = `MARK-${Math.random().toString(36).slice(2)}-${Date.now()}`;
const CSV = `name,qty\n${MARK},1\nb,2\nc,3\n`;
const previews = () => host.commands.filter((c) => c.type === "files.preview");

let host, store, root, over;
async function setup(tree, opts = {}) {
    host = new FakeHost({ runtimes: [opts.runtime ?? runtime], sessions: [{ summary }] });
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
const TREE = () => [
    file("data.csv", { preview: { text: CSV } }),
    file("notes.txt", { preview: { text: `first\nsecond ${MARK}\nthird\n` } }),
    file("blob.bin", { size: 2048, preview: {} }),
    file("big.txt", { size: 900_000, preview: { text: "start of a long file\n", read: 262144, size: 900_000, stopped: true } }),
    file("locked.txt", { preview: { refuse: "This file cannot be shown." } }),
    file("keys.env", { hidden: true, preview: { text: "SECRET" } }),
    file("twin.txt", { preview: { text: "one" } }), file("twin.txt", { preview: { text: "two" } }),
];
const rowOf = (label) => [...root.querySelectorAll(".fp-row")].find((r) => r.querySelector(".fp-name")?.textContent === label);
const dialog = () => document.querySelector('[role="dialog"]');
const click = async (el) => { assert.ok(el, "no such element"); el.dispatchEvent(new dom.window.Event("click", { bubbles: true })); await flush(); };
const esc = async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await flush(); };
/** Open a row or tile the way a person does: a click (which selects), then the double click. */
const openRow = async (el) => { await click(el); el.dispatchEvent(new dom.window.Event("dblclick", { bubbles: true })); await flush(); };
const openFile = async (name) => { await openRow(rowOf(name)); await until(() => dialog() && !/Loading/.test(dialog().textContent)); };

beforeEach(() => { filesOpen.value = false; filesMode.value = "tree"; filePreviewOpen.value = null; lightboxSrc.value = null; });
afterEach(() => { filePreviewOpen.value = null; });

// --- the shell: name at the left, controls at the right, Esc and the backdrop close, the body does not ---

test("the bar has the file's name at the left and the rendered/raw switch then Close at the right", async () => {
    await setup(TREE());
    await openFile("data.csv");
    const d = dialog();
    assert.equal(d.getAttribute("aria-label"), "File data.csv");
    const bar = d.querySelector(".chat-overlay-bar");
    assert.equal(bar.querySelector(".chat-preview-steps + .chat-overlay-name").textContent, "data.csv", "the name follows the steps");
    const ctl = bar.querySelector(".chat-overlay-ctl");
    sameNode(bar.lastElementChild, ctl);
    const kids = [...ctl.children];
    assert.ok(kids[0].classList.contains("chat-preview-seg"), "the switch comes first");
    assert.equal(kids[kids.length - 1].getAttribute("aria-label"), "Close", "Close is last");
});

test("a file with no other to step to has its name at the left of the bar", async () => {
    await setup([file("alone.txt", { preview: { text: "one\n" } })]);
    await openFile("alone.txt");
    assert.equal(dialog().querySelector(".chat-overlay-bar").firstElementChild.textContent, "alone.txt", "the name is the first thing in the bar");
});

test("Esc closes the overlay", async () => {
    await setup(TREE());
    await openFile("notes.txt");
    await esc();
    sameNode(dialog(), null);
    assert.equal(filePreviewOpen.value, null);
});

test("a click on the backdrop closes it, a click in the body or the bar does not", async () => {
    await setup(TREE());
    await openFile("notes.txt");
    await click(dialog().querySelector(".chat-overlay-body"));
    assert.ok(dialog(), "the body keeps it open");
    await click(dialog().querySelector(".chat-overlay-bar"));
    assert.ok(dialog(), "the bar keeps it open");
    await click(dialog());
    sameNode(dialog(), null, "the backdrop closes it");
});

test("the image lightbox still opens on the shell, has Save and Close, and Esc closes it", async () => {
    const saved = [];   // Save fetches the data: URL, which jsdom cannot; the click is checked to not close the dialog
    const box = document.createElement("div");
    document.body.appendChild(box);
    const png = "data:image/png;base64,iVBORw0KGgo=";
    render(h(Lightbox, { platform: { saveFile: (n, b) => saved.push([n, b]) } }), box);
    lightboxSrc.value = png;
    await flush();
    const d = box.querySelector('[role="dialog"]');
    assert.equal(d.getAttribute("aria-label"), "Image");
    sameNode(d.querySelector(".chat-overlay-name"), null, "an image has no name");
    assert.ok(d.querySelector(".chat-lightbox-bar [aria-label='Save this image']"));
    assert.equal(d.querySelector("img").getAttribute("src"), png);
    await click(d.querySelector("[aria-label='Save this image']"));
    assert.ok(box.querySelector('[role="dialog"]'), "Save does not close it");
    await frame();   // the shell's Esc listener is installed after paint
    await esc();
    sameNode(box.querySelector('[role="dialog"]'), null, "Esc closes it");
    lightboxSrc.value = png;
    await flush();
    await click(box.querySelector("[aria-label='Close']"));
    assert.equal(lightboxSrc.value, null, "Close closes it");
    render(null, box);
});

// --- the body: one state per kind of answer ---

test("CSV text draws the grid, and the switch shows the numbered lines and back", async () => {
    await setup(TREE());
    await openFile("data.csv");
    const d = dialog();
    assert.ok(d.querySelector("table.csvr"), "the grid is drawn first");
    sameNode(d.querySelector(".chat-preview-lines"), null);
    const [rendered, raw] = d.querySelectorAll(".chat-seg-opt");
    assert.equal(rendered.getAttribute("aria-checked"), "true");
    await click(raw);
    sameNode(d.querySelector("table.csvr"), null);
    const lines = [...d.querySelectorAll(".chat-preview-lines .cline")].map((l) => l.textContent);
    assert.deepEqual(lines.slice(0, 2), ["1name,qty", `2${MARK},1`]);
    await click(d.querySelectorAll(".chat-seg-opt")[0]);
    assert.ok(d.querySelector("table.csvr"));
});

test("a .txt draws numbered lines and no switch", async () => {
    await setup(TREE());
    await openFile("notes.txt");
    const d = dialog();
    assert.deepEqual([...d.querySelectorAll(".cline")].map((l) => l.textContent), ["1first", `2second ${MARK}`, "3third"]);
    sameNode(d.querySelector(".chat-preview-seg"), null);
    sameNode(d.querySelector("table"), null);
});

test("a binary file says it is not a text file and its size", async () => {
    await setup(TREE());
    await openFile("blob.bin");
    assert.match(dialog().querySelector(".chat-preview-note").textContent, /^Not a text file, 2\.00 KiB$/);
});

test("a read that stopped says the first <read> of <size> in one line, and nothing else about the file", async () => {
    await setup(TREE());
    await openFile("big.txt");
    const notes = dialog().querySelectorAll(".chat-overlay-notice");
    assert.equal(notes.length, 1);
    assert.match(notes[0].textContent, /^Showing the first 256(\.0)? KiB of 8\d\d(\.\d)? KiB$/);
    assert.doesNotMatch(dialog().textContent, /\b(lines|records|rows)\b/i, "no count of the file's lines or records");
});

test("a refusal draws the runtime's sentence as text, and Loading shows while it is asked", async () => {
    await setup(TREE());
    const release = host.holdPreviews();
    await openRow(rowOf("locked.txt"));
    assert.match(dialog().textContent, /Loading/);
    release();
    await until(() => !/Loading/.test(dialog().textContent));
    const note = dialog().querySelector(".chat-preview-note");
    assert.equal(note.textContent, "This file cannot be shown.");
    assert.equal(note.getAttribute("role"), "alert");
});

// --- what opens it ---

test("a double click or Enter on a file row opens it, in the tree, the list and the grid", async () => {
    await setup(TREE());
    rowOf("notes.txt").dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await until(() => dialog());
    assert.ok(dialog(), "Enter in the tree");
    closeFilePreview();
    await flush();
    filesMode.value = "list";
    await frame();
    await openRow([...root.querySelectorAll(".fp-lrow")].find((r) => r.querySelector(".fp-name").textContent === "notes.txt"));
    await until(() => dialog());
    assert.equal(dialog().getAttribute("aria-label"), "File notes.txt", "a list row");
    closeFilePreview();
    await flush();
    filesMode.value = "grid";
    await frame();
    await openRow([...root.querySelectorAll(".fp-tile")].find((r) => r.querySelector(".fp-name").textContent === "data.csv"));
    await until(() => dialog());
    assert.equal(dialog().getAttribute("aria-label"), "File data.csv", "a grid tile");
});

test("a hidden file and a name two files share never call filePreview", async () => {
    await setup(TREE());
    await openRow(rowOf("keys.env"));
    for (const t of [...root.querySelectorAll(".fp-row")].filter((r) => r.querySelector(".fp-name")?.textContent === "twin.txt")) await openRow(t);
    filesMode.value = "grid";
    await frame();
    for (const t of [...root.querySelectorAll(".fp-tile")].filter((r) => ["keys.env", "twin.txt"].includes(r.querySelector(".fp-name").textContent))) await openRow(t);
    await flush();
    sameNode(dialog(), null);
    assert.equal(previews().length, 0);
});

test("a runtime that lists no filePreview has no opener; the runtime refuses a mount path", async () => {
    await setup(TREE(), { runtime: { ...runtime, capabilities: { chat: true, agent: true } } });
    await openRow(rowOf("notes.txt"));
    assert.equal(rowOf("notes.txt").hasAttribute("data-opens"), false);
    sameNode(dialog(), null);
    assert.equal(previews().length, 0);
    // The panel only ever draws the shelf; a mount path is what the runtime refuses.
    await setup(TREE());
    const r = await host.send({ type: "files.preview", session: summary.id, path: "notes.txt", mount: "m" });
    assert.equal(r.ok, false);
});

test("a \"go to\" that finds exactly one file of the name opens its overlay", async () => {
    await setup(TREE());
    requestFileGoTo("aaaa0001", "notes.txt");
    await until(() => dialog(), 600);
    assert.equal(dialog()?.getAttribute("aria-label"), "File notes.txt");
});

// --- R14: the bytes are in memory only, while the overlay is open ---

test("R14: no storage key or value, no indexedDB call and no console line holds the file's text, open or after it closes", async () => {
    const idb = [];
    globalThis.indexedDB = { open: (...a) => { idb.push(a); throw new Error("no idb"); } };
    dom.window.indexedDB = globalThis.indexedDB;
    const logs = [];
    const real = {};
    for (const k of ["log", "info", "warn", "error", "debug"]) { real[k] = console[k]; console[k] = (...a) => logs.push(a.map(String).join(" ")); }
    try {
        await setup(TREE());
        const scan = () => {
            const seen = [];
            for (const st of [dom.window.localStorage, dom.window.sessionStorage]) for (let i = 0; i < st.length; i++) { const k = st.key(i); seen.push(k, st.getItem(k)); }
            return seen.join("\n");
        };
        await openFile("notes.txt");
        assert.match(dialog().textContent, new RegExp(MARK), "the text is on screen while open");
        assert.doesNotMatch(scan(), new RegExp(MARK), "open: storage");
        closeFilePreview();
        await flush();
        assert.doesNotMatch(scan(), new RegExp(MARK), "closed: storage");
        assert.equal(document.body.innerHTML.includes(MARK), false, "closed: the page holds none of it");
        assert.equal(JSON.stringify(idb).includes(MARK), false);
        assert.equal(logs.some((l) => l.includes(MARK)), false, "no console line");
        assert.equal(filePreviewOpen.value, null);
    } finally { for (const k of Object.keys(real)) console[k] = real[k]; delete globalThis.indexedDB; }
});

test("opening another file drops the previous text", async () => {
    await setup(TREE());
    await openFile("notes.txt");
    assert.match(dialog().textContent, new RegExp(MARK));
    openFilePreview(KEY, "blob.bin", "blob.bin");
    await flush(2);
    assert.doesNotMatch(dialog().textContent, new RegExp(MARK), "gone at once, before the next answer");
    await until(() => /Not a text file/.test(dialog().textContent));
});

// --- the next listing ---

test("a re-listing without the file shows the fixed sentence and none of the old text", async () => {
    await setup(TREE());
    await openFile("notes.txt");
    host.setFiles(KEY, TREE().filter((f) => f.name !== "notes.txt"));
    store.filesChanged(KEY);
    await until(() => /no longer listed/.test(dialog()?.textContent ?? ""));
    assert.equal(dialog().querySelector(".chat-preview-note").textContent, "This file is no longer listed.");
    assert.equal(document.body.innerHTML.includes(MARK), false);
});

test("a re-listing that hides the file shows the fixed sentence and none of the old text", async () => {
    await setup(TREE());
    await openFile("notes.txt");
    host.setFiles(KEY, TREE().map((f) => (f.name === "notes.txt" ? { ...f, hidden: true } : f)));
    store.filesChanged(KEY);
    await until(() => /hidden from the model/.test(dialog()?.textContent ?? ""));
    assert.equal(dialog().querySelector(".chat-preview-note").textContent, "This file is hidden from the model now.");
    assert.equal(document.body.innerHTML.includes(MARK), false);
});

test("a re-listing that still shows the file leaves its text", async () => {
    await setup(TREE());
    await openFile("notes.txt");
    host.setFiles(KEY, TREE());
    store.filesChanged(KEY);
    await flush(20);
    assert.match(dialog().textContent, new RegExp(MARK));
});

// --- a late answer ---

test("an answer that arrives after the overlay closed is discarded", async () => {
    await setup(TREE());
    const release = host.holdPreviews();
    await openRow(rowOf("notes.txt"));
    closeFilePreview();
    await flush();
    release();
    await flush(10);
    sameNode(dialog(), null);
    assert.equal(document.body.innerHTML.includes(MARK), false);
    openFilePreview(KEY, "blob.bin", "blob.bin");
    await until(() => /Not a text file/.test(dialog()?.textContent ?? ""));
    assert.equal(document.body.innerHTML.includes(MARK), false);
});

test("an answer for a file replaced by another open is discarded", async () => {
    await setup(TREE());
    const release = host.holdPreviews();
    await openRow(rowOf("notes.txt"));
    openFilePreview(KEY, "blob.bin", "blob.bin");
    await flush();
    release();
    await until(() => /Not a text file/.test(dialog()?.textContent ?? ""));
    await flush(10);
    assert.equal(dialog().getAttribute("aria-label"), "File blob.bin");
    assert.equal(document.body.innerHTML.includes(MARK), false, "the first file's text never replaced the second's answer");
});

test("a tap opens the preview; a mouse click only selects the row", async () => {
    await setup(TREE());
    await click(rowOf("notes.txt"));
    sameNode(dialog(), null, "a mouse click selects");
    assert.equal(rowOf("notes.txt").closest("li").getAttribute("aria-selected"), "true");
    // jsdom has no `onpointerdown`, so Preact listens under the cased name
    for (const t of ["pointerdown", "PointerDown"]) rowOf("notes.txt").dispatchEvent(Object.assign(new dom.window.Event(t, { bubbles: true }), { pointerType: "touch" }));
    rowOf("notes.txt").dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, detail: 1 }));
    await until(() => dialog());
    assert.equal(dialog().getAttribute("aria-label"), "File notes.txt");
});

// --- previous and next: the other previewable files of the same folder, in the order the panel draws them ---

/** Listing order differs from name and from size order, with a folder, a hidden file and a shared name in the way. */
const STEPS = () => [
    file("m.txt", { size: 30, preview: { text: `m ${MARK}\n` } }),
    { name: "sub", children: [file("inner.txt", { preview: { text: "inner" } })] },
    file("z.csv", { size: 10, preview: { text: "a,b\n1,2\n" } }),
    file("keys.env", { hidden: true, preview: { text: "SECRET" } }),
    file("twin.txt", { preview: { text: "one" } }), file("twin.txt", { preview: { text: "two" } }),
    file("a.txt", { size: 20, preview: { text: "a text\n" } }),
];
const shownName = () => dialog()?.querySelector(".chat-overlay-name")?.textContent;
const position = () => dialog()?.querySelector(".chat-preview-pos")?.textContent ?? null;
const stepButton = (label) => dialog()?.querySelector(`.chat-overlay-bar [aria-label="${label} file"]`);
const prevBtn = () => stepButton("Previous");
const nextBtn = () => stepButton("Next");
const at = async (pos, name) => { await until(() => position() === pos && shownName() === name); assert.equal(`${position()} ${shownName()}`, `${pos} ${name}`); };
const key = async (k, over = {}, target = dom.window) => {
    const e = new dom.window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...over });
    target.dispatchEvent(e);
    await flush();
    return e;
};
/** Open a file and wait for its steps to be offered. */
const openStepping = async (name) => { await openFile(name); await until(() => position()); };
const read = () => previews().map((c) => c.path);

test("previous and next walk the tree's listing order, skipping folders, hidden files and shared names, and stop at the ends", async () => {
    await setup(STEPS());
    await openStepping("m.txt");
    await at("1 of 3", "m.txt");
    assert.equal(prevBtn().disabled, true, "nothing before the first");
    assert.equal(nextBtn().disabled, false);
    await click(nextBtn());
    await at("2 of 3", "z.csv");
    assert.equal(prevBtn().disabled, false);
    await click(nextBtn());
    await at("3 of 3", "a.txt");
    assert.equal(nextBtn().disabled, true, "no wrap-around");
    await click(prevBtn());
    await at("2 of 3", "z.csv");
    const bar = dialog().querySelector(".chat-overlay-bar");
    assert.deepEqual([...bar.children].map((c) => c.className), ["chat-preview-steps", "chat-overlay-name", "chat-overlay-ctl"], "at the left, before the name");
});

test("the room of the rendered/raw switch is held on a file that has none, so previous and next do not move", async () => {
    await setup(STEPS());
    await openStepping("m.txt");
    const ctl = () => dialog().querySelector(".chat-overlay-ctl");
    assert.equal(ctl().firstElementChild.getAttribute("aria-hidden"), "true");
    assert.equal(ctl().children.length, 3);
    await click(nextBtn());
    await until(() => ctl().querySelector(".chat-preview-seg"));
    assert.equal(ctl().children.length, 3, "the switch takes the same place");
    sameNode(ctl().querySelector(".chat-preview-segroom"), null);
});

test("the grid steps in listing order; the list steps in its sort, and follows a sort changed while open", async () => {
    await setup(STEPS());
    filesMode.value = "grid";
    await frame();
    await openRow([...root.querySelectorAll(".fp-tile")].find((r) => r.querySelector(".fp-name").textContent === "z.csv"));
    await at("2 of 3", "z.csv");
    closeFilePreview();
    filesMode.value = "list";
    await frame();
    await openRow([...root.querySelectorAll(".fp-lrow")].find((r) => r.querySelector(".fp-name").textContent === "m.txt"));
    await at("2 of 3", "m.txt");   // by name: a.txt, m.txt, z.csv
    const sizeHead = () => root.querySelector(".fp-th-size .fp-sort");
    await click(sizeHead());
    await at("3 of 3", "m.txt");   // by size: z.csv, a.txt, m.txt
    await click(sizeHead());
    await at("1 of 3", "m.txt");
    await click(nextBtn());
    await at("2 of 3", "a.txt");
});

test("the grid keeps listing order after the list was sorted", async () => {
    await setup(STEPS());
    filesMode.value = "list";
    await frame();
    await click(root.querySelector(".fp-th-size .fp-sort"));   // by size: z.csv, a.txt, m.txt
    await openRow([...root.querySelectorAll(".fp-lrow")].find((r) => r.querySelector(".fp-name").textContent === "z.csv"));
    await at("1 of 3", "z.csv");
    closeFilePreview();
    filesMode.value = "grid";
    await frame();
    await openRow([...root.querySelectorAll(".fp-tile")].find((r) => r.querySelector(".fp-name").textContent === "z.csv"));
    await at("2 of 3", "z.csv");
});

test("Left and Right step; a held modifier, a handled event, a field and the rendered/raw switch keep the arrows", async () => {
    await setup(STEPS());
    await openStepping("z.csv");
    const stays = async (what, over, target) => {
        await key("ArrowRight", over, target);
        await flush(10);
        assert.equal(shownName(), "z.csv", what);
        assert.deepEqual(read(), ["z.csv"], what);
    };
    for (const m of ["altKey", "ctrlKey", "metaKey", "shiftKey"]) await stays(m, { [m]: true });
    const handled = (e) => e.preventDefault();
    dom.window.document.addEventListener("keydown", handled, true);
    await stays("defaultPrevented", {}, document.body);
    dom.window.document.removeEventListener("keydown", handled, true);
    for (const tag of ["input", "textarea", "select", "div"]) {
        const el = document.createElement(tag);
        if (tag === "div") el.setAttribute("contenteditable", "true");
        document.body.append(el);
        await stays(tag, {}, el);
        el.remove();
    }
    await stays("the radio group", {}, dialog().querySelector('.chat-seg-opt[role="radio"]'));
    const e = await key("ArrowRight");
    assert.equal(e.defaultPrevented, true);
    await at("3 of 3", "a.txt");
    await key("ArrowRight");
    await flush(10);
    assert.equal(shownName(), "a.txt", "the end does not wrap");
    await key("ArrowLeft");
    await at("2 of 3", "z.csv");
});

test("with a row behind focused, the arrows are the overlay's and the selection stays", async () => {
    await setup(STEPS());
    filesMode.value = "grid";
    await frame();
    const tile = [...root.querySelectorAll(".fp-tile")].find((r) => r.querySelector(".fp-name").textContent === "m.txt");
    await openRow(tile);
    await at("1 of 3", "m.txt");
    const selected = () => [...root.querySelectorAll('.fp-tilewrap[aria-selected="true"] .fp-name')].map((n) => n.textContent);
    await key("ArrowRight", {}, tile);
    await at("2 of 3", "z.csv");
    assert.deepEqual(selected(), ["m.txt"]);
    closeFilePreview();
});

test("one request per file opened, none for a neighbour", async () => {
    await setup(STEPS());
    await openStepping("m.txt");
    await flush(10);
    assert.deepEqual(read(), ["m.txt"]);
    await click(nextBtn());
    await at("2 of 3", "z.csv");
    await key("ArrowRight");
    await at("3 of 3", "a.txt");
    await until(() => read().length === 3 && !/Loading/.test(dialog().textContent));
    await flush(10);
    assert.deepEqual(read(), ["m.txt", "z.csv", "a.txt"]);
});

test("a late answer for the file stepped away from is not drawn", async () => {
    await setup(STEPS());
    // m.txt's answer is held back until after z.csv's has been drawn
    const real = store.filePreview.bind(store);
    let release;
    store.filePreview = (k, p) => (p === "m.txt" ? new Promise((done) => { const r = real(k, p); release = () => r.then(done); }) : real(k, p));
    await openRow(rowOf("m.txt"));
    await at("1 of 3", "m.txt");
    await click(nextBtn());
    await until(() => dialog().querySelector("table.csvr"));
    await release();
    await flush(10);
    assert.equal(shownName(), "z.csv");
    assert.ok(dialog().querySelector("table.csvr"), "z.csv is still drawn");
    assert.equal(document.body.innerHTML.includes(MARK), false);
});

test("a neighbour the next listing drops or hides is no longer a step", async () => {
    await setup(STEPS());
    await openStepping("m.txt");
    await at("1 of 3", "m.txt");
    host.setFiles(KEY, STEPS().filter((f) => f.name !== "z.csv"));
    store.filesChanged(KEY);
    await at("1 of 2", "m.txt");
    host.setFiles(KEY, STEPS().map((f) => (f.name === "a.txt" ? { ...f, hidden: true } : f)));
    store.filesChanged(KEY);
    await at("1 of 2", "m.txt");
    await until(() => !rowOf("a.txt")?.hasAttribute("data-opens"));
    await click(nextBtn());
    await at("2 of 2", "z.csv");
    assert.equal(read().includes("a.txt"), false);
});

test("the open file gone: the sentence, no steps, and the arrows do nothing", async () => {
    await setup(STEPS());
    await openStepping("m.txt");
    host.setFiles(KEY, STEPS().filter((f) => f.name !== "m.txt"));
    store.filesChanged(KEY);
    await until(() => /no longer listed/.test(dialog()?.textContent ?? ""));
    sameNode(nextBtn(), null);
    assert.equal(position(), null);
    await key("ArrowRight");
    assert.deepEqual(read(), ["m.txt"]);
});

test("a folder with one previewable file, or an open with no listing of its folder, draws no steps", async () => {
    await setup([file("only.txt", { preview: { text: "x" } }), { name: "sub", children: [file("inner.txt", { preview: { text: "i" } }), file("other.txt", { preview: { text: "o" } })] }]);
    await openFile("only.txt");
    await flush(60);
    assert.equal(position(), null);
    sameNode(nextBtn(), null);
    sameNode(dialog().querySelector(".chat-preview-segroom"), null);
    openFilePreview(KEY, "sub/inner.txt", "inner.txt");
    await flush(60);
    assert.equal(position(), null, "sub/ was never listed");
});

test("the steps stay in the file's own folder, and another folder's list does not come along", async () => {
    await setup(STEPS().concat({ name: "two", children: [file("p.txt", { preview: { text: "p" } }), file("q.txt", { preview: { text: "q" } })] }));
    await openStepping("m.txt");
    closeFilePreview();
    await click(rowOf("two").querySelector(".tri"));
    await until(() => rowOf("q.txt"));
    await openStepping("q.txt");
    await at("2 of 2", "q.txt");
    openFilePreview(KEY, "a.txt", "a.txt");
    await at("3 of 3", "a.txt");
});

test("a one-file handle folder's file steps among the files the folder around it draws", async () => {
    const one = (handle, name) => ({ name: handle, only: file(name), children: [file(name, { preview: { text: name } })] });
    await setup([{ name: "attached", children: [one("h1", "first.txt"), one("h2", "second.txt")] }]);
    await click(rowOf("attached").querySelector(".tri"));
    await until(() => rowOf("first.txt"));
    await openStepping("first.txt");
    await at("1 of 2", "first.txt");
    await click(nextBtn());
    await at("2 of 2", "second.txt");
    await until(() => read().length === 2);
    assert.deepEqual(read(), ["attached/h1/first.txt", "attached/h2/second.txt"]);
});

test("a one-file handle folder that is itself on show steps its own files, not its neighbours'", async () => {
    const one = (handle, name) => ({ name: handle, only: file(name), children: [file(name, { preview: { text: name } })] });
    await setup([{ name: "attached", children: [one("h1", "first.txt"), one("h2", "second.txt")] }]);
    filesMode.value = "list";
    await frame();
    await click(root.querySelector(".fp-path-edit"));
    const field = root.querySelector(".fp-path-input");
    field.value = "attached/h1";
    field.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    await flush();
    await key("Enter", {}, field);
    const crumb = () => root.querySelector(".fp-crumb[aria-current=location]")?.textContent;
    await until(() => crumb() === "h1");
    assert.equal(crumb(), "h1", "the handle folder is on show");
    await openRow([...root.querySelectorAll(".fp-lrow")].find((r) => r.querySelector(".fp-name").textContent === "first.txt"));
    await until(() => read().length === 1 && !/Loading/.test(dialog().textContent));
    await key("ArrowRight");
    assert.equal(position(), null, "one file, so no steps");
    assert.deepEqual(read(), ["attached/h1/first.txt"]);
});

test("the panel closing drops the steps of a file still open", async () => {
    await setup(STEPS());
    await openStepping("m.txt");
    render(null, root);
    await until(() => position() === null);
    assert.equal(position(), null);
    await key("ArrowRight");
    assert.equal(shownName(), "m.txt", "still open, and the arrow does nothing");
    assert.deepEqual(read(), ["m.txt"]);
});

test("a \"go to\" that opens a file offers its steps", async () => {
    await setup(STEPS());
    requestFileGoTo("aaaa0001", "z.csv");
    await at("2 of 3", "z.csv");
});

test("another session's panel carries no steps over", async () => {
    await setup(STEPS());
    await openStepping("m.txt");
    render(h(FilesPanel, { store, sessionKey: "r:bbbb0002", narrow: false }), root);
    await until(() => position() === null);
    assert.equal(position(), null);
    await key("ArrowRight");
    assert.deepEqual(read(), ["m.txt"]);
    openFilePreview("r:bbbb0002", "m.txt", "m.txt");
    await flush(60);
    assert.equal(position(), null, "nothing of the first session's list");
});

test("a held arrow key is consumed and takes no step", async () => {
    await setup(STEPS());
    await openStepping("m.txt");
    const e = await key("ArrowRight", { repeat: true });
    await flush(20);
    assert.equal(e.defaultPrevented, true, "still the overlay's key");
    assert.equal(shownName(), "m.txt");
    assert.deepEqual(read(), ["m.txt"]);
});

test("focus in something in the body that scrolls sideways keeps the arrows; elsewhere in the body they step", async () => {
    await setup(STEPS());
    await openStepping("m.txt");
    const body = () => dialog().querySelector(".chat-overlay-body");
    const inner = () => body().querySelector(".cline");
    const box = body().querySelector("pre");
    const size = (el, scroll, client) => Object.defineProperties(el, { scrollWidth: { configurable: true, value: scroll }, clientWidth: { configurable: true, value: client } });
    box.style.overflowX = "auto";
    size(box, 900, 300);
    for (const target of [box, inner()]) {
        const e = await key("ArrowRight", {}, target);
        await flush(20);
        assert.equal(e.defaultPrevented, false);
        assert.equal(shownName(), "m.txt");
    }
    size(box, 300, 300);   // it fits: nothing to scroll
    await key("ArrowRight", {}, inner());
    await at("2 of 3", "z.csv");
});

test("a folder with pages not read says so after the total, stops at the last listed file and reads no page", async () => {
    await setup([]);
    host.filesPageSize = 2;
    host.setFiles(KEY, ["a.txt", "b.txt", "c.txt"].map((n) => file(n, { preview: { text: n } })));
    store.filesChanged(KEY);
    await until(() => rowOf("b.txt"));
    await openStepping("a.txt");
    await at("1 of 2+", "a.txt");
    await click(nextBtn());
    await at("2 of 2+", "b.txt");
    assert.equal(nextBtn().disabled, true);
    await key("ArrowRight");
    await flush(20);
    assert.equal(shownName(), "b.txt");
    const pages = () => host.commands.filter((c) => c.type === "files.list" && c.cursor);
    assert.equal(pages().length, 0, "the folder is not paged for the person");
    await click(root.querySelector(".fp-more"));
    await at("2 of 3", "b.txt");
});

// --- the viewer's ⋮: a rename's answer and the re-listing, in either order ---

const WRITER = { ...runtime, capabilities: { ...runtime.capabilities, manageFiles: true, readFiles: true }, grants: [...runtime.grants, { scope: "admin" }] };
/** Open `agent/a.txt`, rename it to `z.txt` from the viewer's `⋮`, and return every state the overlay passed through. */
async function renameFromViewer(changedAfter) {
    await setup([{ name: "agent", children: [file("a.txt", { preview: { text: "body\n" } })] }, { name: "other", children: [file("o.txt")] }], { runtime: WRITER });
    if (changedAfter) { const say = host.filesChanged.bind(host); host.filesChanged = (...a) => setTimeout(() => say(...a), 80); }
    // the answer is held until the listing that follows the change has settled
    else { const send = host.send.bind(host); host.send = async (c, o) => { const r = await send(c, o); if (c.type === "files.rename") await new Promise((done) => setTimeout(done, 80)); return r; }; }
    await click(rowOf("agent").querySelector(".tri"));
    await until(() => rowOf("a.txt"));
    await openFile("a.txt");
    const seen = [], off = filePreviewOpen.subscribe((o) => seen.push(o));
    await until(() => dialog().querySelector(".chat-overlay-more button"));
    await click(dialog().querySelector(".chat-overlay-more button"));
    await click([...dialog().querySelectorAll(".chat-menu-item")].find((i) => i.textContent === "Rename…"));
    const field = dialog().querySelector(".fdlg-rename-input");
    field.value = "z.txt";
    field.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    await flush();
    field.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await until(() => shownName() === "z.txt");
    // another folder's listing settles while the old one of `agent/` is still held
    await click(rowOf("other").querySelector(".tri"));
    await new Promise((r) => setTimeout(r, 250));
    await flush();
    off();
    return seen;
}

for (const [order, changedAfter] of [["before", false], ["after", true]]) {
    test(`a rename from the viewer never says the file is gone, with the re-listing ${order} the answer`, async () => {
        const seen = await renameFromViewer(changedAfter);
        assert.deepEqual(seen.filter((o) => o?.gone).map((o) => o.path), []);
        assert.equal(filePreviewOpen.value.path, "agent/z.txt");
    });
}


/** Type `z.txt` into the viewer's rename field of `a.txt` and press Enter, with `onRename` answering the command. */
async function startRename(onRename) {
    await setup([{ name: "agent", children: [file("a.txt", { preview: { text: "body\n" } }), file("b.txt", { preview: { text: "other\n" } })] }], { runtime: WRITER });
    const send = host.send.bind(host);
    host.send = (c, o) => c.type === "files.rename" ? onRename(() => send(c, o), c, send) : send(c, o);
    await click(rowOf("agent").querySelector(".tri"));
    await until(() => rowOf("a.txt"));
    await openFile("a.txt");
    await until(() => dialog().querySelector(".chat-overlay-more button"));
    await click(dialog().querySelector(".chat-overlay-more button"));
    await click([...dialog().querySelectorAll(".chat-menu-item")].find((i) => i.textContent === "Rename…"));
    const field = dialog().querySelector(".fdlg-rename-input");
    field.value = "z.txt";
    field.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    await flush();
    field.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await flush();
}

test("a rename answered after the person stepped to another file leaves that file open", async () => {
    let answer;
    const held = new Promise((done) => { answer = done; });
    await startRename(async (run) => { await held; return run(); });
    await click(dialog().querySelector("[aria-label='Next file']"));
    await until(() => shownName() === "b.txt");
    answer();
    await new Promise((r) => setTimeout(r, 50));
    await flush();
    assert.equal(filePreviewOpen.value.path, "agent/b.txt");
});

test("a refused rename of a file the listing dropped meanwhile says the file is no longer listed", async () => {
    await startRename(async (_run, c, send) => {
        const r = await send({ type: "files.delete", session: c.session, path: c.from });
        assert.equal(r.ok, true);
        await until(() => !rowOf("a.txt"));   // the listing that follows has settled, here and in the viewer
        await new Promise((done) => setTimeout(done, 50));
        assert.equal(filePreviewOpen.value.gone, undefined, "not judged while the rename is out");
        return { ok: false, error: { code: "not-found", message: "no such file" } };
    });
    await until(() => filePreviewOpen.value?.gone);
    assert.deepEqual([filePreviewOpen.value.path, filePreviewOpen.value.gone], ["agent/a.txt", "gone"]);
});
