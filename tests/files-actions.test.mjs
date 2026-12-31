// files-actions.test.mjs — the files panel's Rename, Move and Delete (src/chat/files-actions.tsx, docs/spec/FILE_MANAGE.md):
// what a row offers, which command each gesture sends and which send none, over the client store and the fake host.
import { test, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";
import { ChatStore } from "../src/chat/chat-store.ts";
import { FakeHost } from "../src/chat/fake-host.ts";
import { SESSION_CONTRACT_VERSION } from "../src/session/session-host.ts";
import { MANAGE_SENTENCE } from "../src/session/files-manage.ts";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event, ShadowRoot: dom.window.ShadowRoot });
const { h, render, options } = createRequire(import.meta.url)("preact");
// Effects are flushed on the real clock: one scheduled on a mocked timer that is then thrown away would stall every later one.
options.requestAnimationFrame = (run) => realSetTimeout(run, 16);
// The real timer: the rows about the saved note's clock replace the global one, and these waits must still run.
const realSetTimeout = setTimeout;
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => realSetTimeout(r, 0)); };
// An effect runs after paint, which jsdom's `requestAnimationFrame` puts a frame away.
const frame = () => new Promise((r) => realSetTimeout(r, 60));
async function until(done, cap = 500) { for (let i = 0; i < cap && !done(); i++) await flush(1); }

let A, FilesPanel, filesMode;
before(async () => {
    A = await import("../src/chat/files-actions.tsx");
    ({ FilesPanel, filesMode } = await import("../src/chat/files-panel.tsx"));
});

const KEY = "r:aaaa0001", OTHER = "r:bbbb0002";
const runtime = (caps = {}) => ({ id: "r", name: "r", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, manageFiles: true, ...caps }, grants: [{ scope: "view" }, { scope: "drive" }, { scope: "admin" }] });
const summary = (hash) => ({ id: { runtime: "r", hash }, kind: "agent", status: "running", task: "t", createdTs: 1000, lastTs: 1000, pendingApprovals: 0, saved: true });
const file = (name, over = {}) => ({ name, size: 10, mtimeMs: 1795100000000, ...over });
const dir = (name, children, over = {}) => ({ name, children, ...over });
const TREE = () => [
    dir("attached", [dir("3fa91c2", [file("in.txt")])]),
    dir("agent", [
        file("a.txt"), file("b.txt"), file("secret.txt", { hidden: true }),
        file("fake-key.txt", { realName: "real key.txt" }),
        dir("plots", [file("one.png"), file("two.png", { hidden: true }), dir("deep", [file("three.png")])]),
        dir("masked-dir", [], { realName: "real folder" }),
        file("twin", { size: 1 }), file("twin", { size: 2 }),
    ]),
];

let host, store, root;
const panels = [];
async function setup({ tree = TREE(), rt = runtime(), pageSize } = {}) {
    host = new FakeHost({ runtimes: [rt], sessions: [{ summary: summary("aaaa0001") }, { summary: summary("bbbb0002") }] });
    if (pageSize) host.filesPageSize = pageSize;
    host.setFiles(KEY, tree);
    host.setFiles(OTHER, structuredClone(tree));
    store = new ChatStore(host);
    store.start();
    await flush();
    store.open(KEY);
    await flush();
}
async function mount(key = KEY) {
    const el = document.createElement("div");
    document.body.appendChild(el);
    panels.push(el);
    render(h(FilesPanel, { store, sessionKey: key, narrow: false }), el);
    // Two frames: the saved notes are put into their live region after it has mounted.
    await frame(); await frame(); await flush();
    return el;
}
/** A panel over the fake host with `agent/` open. */
async function panel(opts) {
    await setup(opts);
    root = await mount();
    await openFolder("agent");
}
/** Take every panel off the page, so a row that loops over gestures starts each one fresh. */
const unmountAll = () => { for (const p of panels.splice(0)) render(null, p); document.body.innerHTML = ""; };
afterEach(() => { unmountAll(); filesMode.value = "tree"; });

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const rowIn = (el, key) => [...el.querySelectorAll("[data-sel]")].find((r) => r.dataset.sel === key);
const row = (key) => rowIn(root, key);
const sent = () => host.commands.filter((c) => c.type === "files.delete" || c.type === "files.rename").map((c) => (c.type === "files.delete" ? `delete ${c.path}` : `rename ${c.from} > ${c.to}`));
const fire = async (el, type, init = {}) => {
    assert.ok(el, `nothing to ${type}`);
    const e = type.startsWith("key") ? new dom.window.KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }) : new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, ...init });
    el.dispatchEvent(e);
    await frame();
    return e;
};
const click = (el, init) => fire(el, "click", init);
const key = (el, k, init) => fire(el, "keydown", { key: k, ...init });
const type = async (el, value) => { el.value = value; el.dispatchEvent(new dom.window.Event("input", { bubbles: true })); await frame(); };
async function openFolder(path) {
    await click(row(path));
    await fire(row(path), "dblclick");
    await flush();
}
const select = async (...keys) => { for (const [i, k] of keys.entries()) await click(row(k), i ? { ctrlKey: true, metaKey: /Mac/i.test(navigator.platform) } : {}); };
/** The items of a row's ⋮ menu, opened; null when the row has no ⋮. */
async function menuOf(path) {
    const wrap = row(path).closest(".fp-row-wrap, .fp-lrow");
    const button = wrap?.querySelector(".fp-more-btn");
    if (!button) return null;
    await click(button);
    return $$(".fp-menu .chat-menu-item");
}
const item = async (path, label) => click((await menuOf(path)).find((b) => b.textContent === label));
const button = (label) => $$(".chat-dialog button").find((b) => b.textContent === label);
const notes = () => $$(".fp-act-note").map((n) => n.textContent);
const field = () => $(".fdlg-rename-input");

/** A drag's `dataTransfer`, as far as the panel reads it. */
const transfer = (seed = {}) => {
    const data = new Map(Object.entries(seed));
    return { setData: (t, v) => data.set(t, v), getData: (t) => data.get(t) ?? "", get types() { return [...data.keys()]; }, effectAllowed: "none", dropEffect: "none" };
};
const drag = async (el, type, dataTransfer) => {
    assert.ok(el, `nothing to ${type}`);
    const e = new dom.window.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(e, "dataTransfer", { value: dataTransfer });
    el.dispatchEvent(e);
    await frame();
    return e;
};

// --- what a row offers ---

test("the offer table: every condition takes something away", () => {
    const base = { mount: undefined, detail: true, manageFiles: true, path: "agent/a", shared: false, hidden: false };
    const all = { rename: true, move: true, remove: true }, none = { rename: false, move: false, remove: false };
    const cases = [
        [{}, all],
        [{ path: "agent/x/y" }, all],
        [{ hidden: true }, { rename: false, move: false, remove: true }],
        [{ mount: "disk" }, none],
        [{ detail: false }, none],
        [{ manageFiles: false }, none],
        [{ shared: true }, none],
        [{ path: "agent" }, none],
        [{ path: "attached/3fa91c2" }, none],
        [{ path: "attached/3fa91c2/in.txt" }, { rename: false, move: false, remove: true }],
        [{ path: "attached/3fa91c2/in.txt", hidden: true }, { rename: false, move: false, remove: true }],
        [{ path: "attached/3fa91c2/in.txt", mount: "disk" }, none],
        [{ path: "attached/3fa91c2/in.txt", detail: false }, none],
        [{ path: "attached/3fa91c2/in.txt", manageFiles: false }, none],
        [{ path: "attached/3fa91c2/in.txt", shared: true }, none],
        [{ path: "attached" }, none],
        [{ path: "attached/3fa91c2/in.txt/deeper" }, none],
        [{ path: "" }, none],
        [{ path: "agent/../attached/x" }, none],
    ];
    for (const [over, want] of cases) assert.deepEqual(A.rowActions({ ...base, ...over }), want, JSON.stringify(over));
});

test("the row menu has the three items where they apply, and Delete alone of them under attached/", async () => {
    await panel();
    const labels = async (p) => { const m = await menuOf(p); const out = m?.map((b) => b.textContent) ?? null; if (m) await key(document.body, "Escape"); return out; };
    assert.deepEqual(await labels("agent/a.txt"), ["Hide from the model", "Rename…", "Move to…", "Delete…"]);
    assert.deepEqual((await labels("agent/secret.txt")).slice(-1), ["Delete…"]);
    assert.ok(!(await labels("agent/secret.txt")).includes("Rename…"));
    assert.deepEqual(await labels("agent/twin\u00001\u00001795100000000\u00000"), ["Hide from the model"], "a shared name offers none of the three");
    await openFolder("attached");
    assert.deepEqual(await labels("attached/3fa91c2"), ["Hide from the model", "Delete…"], "an attached file, drawn for its handle folder");
});

test("a runtime that manages no files offers nothing, by menu or key", async () => {
    await panel({ rt: runtime({ manageFiles: false }) });
    assert.deepEqual((await menuOf("agent/a.txt")).map((b) => b.textContent), ["Hide from the model"]);
    await key(document.body, "Escape");
    await select("agent/a.txt");
    await key(row("agent/a.txt"), "F2");
    await key(row("agent/a.txt"), "Delete");
    sameNode(field(), null);
    sameNode($(".chat-dialog"), null);
    sameNode($(".fp-seldelete"), null);
});

test("a name with a glob character has a menu with no hide item", async () => {
    await panel({ tree: [dir("agent", [file("a[1].txt"), file("b.txt")])] });
    assert.deepEqual((await menuOf("agent/a[1].txt")).map((b) => b.textContent), ["Rename…", "Move to…", "Delete…"]);
    await key(document.body, "Escape");
    await select("agent/a[1].txt", "agent/b.txt");
    await fire(row("agent/b.txt"), "contextmenu");
    assert.deepEqual($$(".fp-menu .chat-menu-item").map((b) => b.textContent), ["Move to…", "Delete…"], "Hide only when every row offers it");
});

test("several rows: the bar and the menu offer what every one offers", async () => {
    await panel();
    await select("agent/a.txt", "agent/secret.txt");
    assert.ok($(".fp-seldelete"));
    sameNode($(".fp-selmove"), null, "one is hidden");
    await select("agent/a.txt", "agent/twin\u00001\u00001795100000000\u00000");
    sameNode($(".fp-seldelete"), null, "one is shared");
});

// --- delete an attached file ---

const ATTACHED = () => [
    dir("attached", [dir("3fa91c2", [file("in.txt")]), dir("9b20e11", [file("fake.txt", { realName: "quarterly report.txt" })]), dir("c41d7a0", [file("keys.env", { hidden: true })])]),
    dir("agent", [file("a.txt"), file("b.txt")]),
];
const bodyLines = () => $$(".chat-dialog .fdlg-body").map((p) => p.textContent);
const PLACE = "Its place in the conversation will say it was deleted.", STAYS = "Text from it that is already in the conversation stays there.";
/** A panel with `attached/` open over `ATTACHED`, in one view. */
async function attachedPanel(mode = "tree", rt) {
    await setup({ tree: ATTACHED(), ...(rt ? { rt } : {}) });
    filesMode.value = mode;
    root = await mount();
    await openFolder("attached");
}

test("an attached file is deleted from its row in every view, by menu and by key, under its own path", async () => {
    for (const mode of ["tree", "list", "grid"]) {
        unmountAll();
        await attachedPanel(mode);
        const cell = () => row("attached/3fa91c2");
        await fire(cell(), "contextmenu");
        assert.deepEqual($$(".fp-menu .chat-menu-item").map((b) => b.textContent), ["Hide from the model", "Delete…"], mode);
        await click($$(".fp-menu .chat-menu-item").at(-1));
        await until(() => $(".chat-dialog"));
        assert.equal($(".chat-dialog h2").textContent, "Delete in.txt?", "the file's name, not the handle folder's");
        assert.deepEqual(bodyLines(), ["This removes it from the session. It can't be undone.", PLACE, STAYS], mode);
        await click(button("Cancel"));
        await frame(); await flush();
        sameNode(document.activeElement, cell(), "the focus goes back to the row");
        assert.deepEqual(sent(), []);
        await select("attached/3fa91c2");
        await key(cell(), "Delete");
        await until(() => $(".chat-dialog"));
        await click(button("Delete"));
        await until(() => !row("attached/3fa91c2"));
        sameNode(row("attached/3fa91c2") ?? null, null, "the handle folder goes with the file");
        assert.deepEqual(sent(), ["delete attached/3fa91c2/in.txt"], mode);
    }
});

test("an open handle folder offers no Delete in the tree; the file inside it does", async () => {
    await attachedPanel();
    const { requestFileGoTo } = await import("../src/sidebar/transcript/file-goto.ts");
    requestFileGoTo(KEY, "attached/3fa91c2/in.txt");
    await until(() => row("attached/3fa91c2/in.txt"));
    const labels = async (p) => { const m = await menuOf(p); const out = m?.map((b) => b.textContent) ?? []; if (m) await key(document.body, "Escape"); return out; };
    assert.ok(!(await labels("attached/3fa91c2")).includes("Delete…"), "a folder");
    assert.ok((await labels("attached/3fa91c2/in.txt")).includes("Delete…"), "its file");
    assert.ok(!(await labels("attached")).includes("Delete…"), "never attached itself");
});

test("a mixed selection is one dialog and one command a row, and says how many have a place", async () => {
    await attachedPanel();
    await openFolder("agent");
    for (const [keys, lines] of [
        [["attached/3fa91c2", "agent/a.txt"], ["This removes them from the session. It can't be undone.", "1 of them has a place in the conversation, which will say it was deleted.", STAYS]],
        [["attached/3fa91c2", "attached/9b20e11", "agent/a.txt"], ["This removes them from the session. It can't be undone.", "2 of them have a place in the conversation, which will say they were deleted.", "Text from them that is already in the conversation stays there."]],
        [["attached/3fa91c2", "attached/c41d7a0"], ["This removes them from the session. It can't be undone.", "1 of them is hidden from the model.", "Their places in the conversation will say they were deleted.", "Text from them that is already in the conversation stays there."]],
        [["agent/a.txt", "agent/b.txt"], ["This removes them from the session. It can't be undone."]],
    ]) {
        await select(...keys);
        sameNode($(".fp-selmove"), keys.every((k) => k.startsWith("agent/")) ? $(".fp-selmove") : null, "no Move with an attached file among them");
        await click($(".fp-seldelete"));
        await until(() => $(".chat-dialog"));
        assert.deepEqual(bodyLines(), lines, keys.join());
        await click(button("Cancel"));
    }
    await select("attached/9b20e11", "agent/a.txt");
    await click($(".fp-seldelete"));
    await until(() => $(".chat-dialog"));
    await click(button("Delete"));
    await until(() => !$(".chat-dialog"));
    assert.deepEqual(sent().sort(), ["delete agent/a.txt", "delete attached/9b20e11/fake.txt"], "under the shown name");
});

test("a hidden attached file has Delete and no Download, and its dialog says it is hidden", async () => {
    await attachedPanel("tree", reads());
    await item("attached/c41d7a0", "Delete…");
    await until(() => $(".chat-dialog"));
    assert.deepEqual(bodyLines(), ["This removes it from the session. It can't be undone.", "It is hidden from the model.", PLACE, STAYS]);
});

test("nothing under attached/ offers Delete on a runtime that manages no files, or in a hub client's listing", async () => {
    await attachedPanel("tree", runtime({ manageFiles: false }));
    await select("attached/3fa91c2");
    sameNode($(".fp-seldelete"), null);
    await key(row("attached/3fa91c2"), "Delete");
    sameNode($(".chat-dialog"), null);
    unmountAll();
    await setup({ tree: ATTACHED() });
    host.filesDetail = false;
    root = await mount();
    await openFolder("attached");
    await select("attached/3fa91c2");
    sameNode($(".fp-seldelete"), null);
    sameNode(await menuOf("attached/3fa91c2"), null);
});

// --- rename ---

test("F2 renames the one selected row; Enter sends one rename within the folder", async () => {
    await panel();
    await select("agent/a.txt");
    await key(row("agent/a.txt"), "F2");
    assert.equal(field().value, "a.txt");
    await type(field(), "c.txt");
    await key(field(), "Enter");
    assert.deepEqual(sent(), ["rename agent/a.txt > agent/c.txt"]);
    await until(() => row("agent/c.txt"));
    sameNode(field(), null);
});

test("F2 with two rows selected opens no field", async () => {
    await panel();
    await select("agent/a.txt", "agent/b.txt");
    await key(row("agent/b.txt"), "F2");
    sameNode(field(), null);
});

test("an untouched field sends nothing, a masked file's included, which starts with the stored name", async () => {
    await panel();
    for (const [path, starts] of [["agent/a.txt", "a.txt"], ["agent/fake-key.txt", "real key.txt"], ["agent/plots", "plots"]]) {
        await select(path);
        await key(row(path), "F2");
        assert.equal(field().value, starts);
        await key(field(), "Enter");
        sameNode(field(), null);
    }
    assert.deepEqual(sent(), []);
    assert.deepEqual(A.renameTarget({ path: "agent/fake-key.txt", entry: { name: "fake-key.txt", realName: "real key.txt" } }, "fake-key.txt"), "same", "typing the shown name is the same path");
    assert.deepEqual(A.renameTarget({ path: "agent/fake-key.txt", entry: { name: "fake-key.txt", realName: "real key.txt" } }, "real key.txt"), "same", "the stored name, untouched, is no rename");
});

test("a typed name with a slash, or . or .., is sent nowhere", async () => {
    await panel();
    await select("agent/a.txt");
    await key(row("agent/a.txt"), "F2");
    for (const bad of ["plots/a.txt", "..", "."]) {
        await type(field(), bad);
        await key(field(), "Enter");
    }
    assert.deepEqual(sent(), []);
    assert.equal($(".fdlg-rename-err").textContent, A.UNAVAILABLE_SAYS);
});

test("a refused rename says why by the field, which stays open with the text", async () => {
    await panel();
    await select("agent/a.txt");
    await key(row("agent/a.txt"), "F2");
    await type(field(), "b.txt");
    await key(field(), "Enter");
    await until(() => $(".fdlg-rename-err"));
    assert.equal($(".fdlg-rename-err").textContent, "A file or folder named b.txt is already in agent.");
    assert.equal(field().value, "b.txt");
    assert.equal(store.notices.value.length, 0, "no toast beside it");
});

test("a refusal inside an open folder names the folder by its stored path", async () => {
    await panel({ tree: [dir("agent", [dir("masked-dir", [file("c.txt"), file("d.txt")], { realName: "real folder" })])] });
    await openFolder("agent/masked-dir");
    await select("agent/masked-dir/c.txt");
    await key(row("agent/masked-dir/c.txt"), "F2");
    await type(field(), "d.txt");
    await key(field(), "Enter");
    await until(() => $(".fdlg-rename-err"));
    assert.equal($(".fdlg-rename-err").textContent, "A file or folder named d.txt is already in agent/real folder.");
    // The open folder's own stored path answers when its parent's pages no longer hold its row.
    assert.equal(A.storedFolder(new Map([["agent/masked-dir", { entries: [], loading: false, stored: "agent/real folder" }]]), "agent/masked-dir"), "agent/real folder");
});

test("the refusal table: each of the runtime's constants to its sentence, anything else to the last", () => {
    const on = { name: "n", folder: "f" };
    const say = (m, doing = "rename", several = false) => A.refusalSays(m, on, doing, several);
    assert.equal(say(MANAGE_SENTENCE.taken), "A file or folder named n is already in f.");
    assert.equal(say(MANAGE_SENTENCE.noFolder), "There is no folder f in this session's files.");
    assert.equal(say(MANAGE_SENTENCE.hidden), "Show this file before you rename it: the rule that hides it would not follow the new name.");
    assert.equal(say(MANAGE_SENTENCE.name), "A new file or folder name cannot hold a control character, a line separator or a text-direction character.");
    assert.equal(say(MANAGE_SENTENCE.reserved), "That name is reserved.");
    assert.equal(say(MANAGE_SENTENCE.shared), "That name could be read as another file's.");
    assert.equal(say(MANAGE_SENTENCE.changed), "This file or folder was changed while you were renaming it. Try again.");
    assert.equal(say(MANAGE_SENTENCE.missing), "This file or folder is no longer there.");
    assert.equal(say(MANAGE_SENTENCE.inside), "A folder cannot be moved into itself.");
    for (const doing of ["move", "delete"]) assert.equal(say(MANAGE_SENTENCE.changed, doing), "The files changed while this ran. Try again.", doing);
    for (const m of [MANAGE_SENTENCE.unavailable, "some other words"]) {
        assert.equal(say(m, "delete"), "The session's files could not be changed.");
        assert.equal(say(m, "delete", true), "It could not be changed.");
    }
});

/** Take a file from the fake's tree with no `files-changed`: the panel still draws it, and a command on it finds nothing. */
const vanish = (name) => host.setFiles(KEY, TREE().map((n) => (n.name === "agent" ? { ...n, children: n.children.filter((c) => c.name !== name) } : n)));
const alerts = () => $$(".chat-dialog [role=alert]").map((n) => n.textContent);

test("a file that is gone says so, to a rename, a delete and a move", async () => {
    await panel();
    vanish("a.txt");
    await select("agent/a.txt");
    await key(row("agent/a.txt"), "F2");
    await type(field(), "c.txt");
    await key(field(), "Enter");
    await until(() => $(".fdlg-rename-err"));
    assert.equal($(".fdlg-rename-err").textContent, "This file or folder is no longer there.");
    await key(field(), "Escape");
    await key(row("agent/a.txt"), "Delete");
    await click(button("Delete"));
    await until(() => alerts().length);
    assert.deepEqual(alerts(), ["This file or folder is no longer there."]);
    await click(button("Cancel"));
    await item("agent/a.txt", "Move to\u2026");
    await moveTo("agent/plots");
    await until(() => alerts().length);
    assert.deepEqual(alerts(), ["This file or folder is no longer there."]);
});

test("a folder moved into itself says so", async () => {
    await panel();
    await item("agent/plots", "Move to\u2026");
    await moveTo("agent/plots/deep");
    await until(() => alerts().length);
    assert.deepEqual(alerts(), ["A folder cannot be moved into itself."]);
});

test("a lost race reads one way for a rename and another for a move and a delete", async () => {
    await panel();
    const lost = () => ({ ok: false, error: { code: "conflict", message: MANAGE_SENTENCE.changed } });
    host.handlers["files.rename"] = lost;
    host.handlers["files.delete"] = lost;
    await select("agent/a.txt");
    await key(row("agent/a.txt"), "F2");
    await type(field(), "c.txt");
    await key(field(), "Enter");
    await until(() => $(".fdlg-rename-err"));
    assert.equal($(".fdlg-rename-err").textContent, "This file or folder was changed while you were renaming it. Try again.");
    await key(field(), "Escape");
    await item("agent/a.txt", "Move to\u2026");
    await moveTo("agent/plots");
    await until(() => alerts().length);
    assert.deepEqual(alerts(), ["The files changed while this ran. Try again."]);
    await click(button("Cancel"));
    await key(row("agent/a.txt"), "Delete");
    await click(button("Delete"));
    await until(() => alerts().length);
    assert.deepEqual(alerts(), ["The files changed while this ran. Try again."]);
});

test("any other refusal is the general sentence for one row, and names the row among several", async () => {
    await panel();
    const no = () => ({ ok: false, error: { code: "unavailable", message: MANAGE_SENTENCE.unavailable } });
    host.handlers["files.rename"] = no;
    host.handlers["files.delete"] = no;
    const both = ["a.txt: It could not be changed.", "b.txt: It could not be changed."];
    await select("agent/a.txt");
    await key(row("agent/a.txt"), "Delete");
    await click(button("Delete"));
    await until(() => alerts().length);
    assert.deepEqual(alerts(), ["The session's files could not be changed."]);
    await click(button("Cancel"));
    await item("agent/a.txt", "Move to\u2026");
    await moveTo("agent/plots");
    await until(() => alerts().length);
    assert.deepEqual(alerts(), ["The session's files could not be changed."]);
    await click(button("Cancel"));
    await select("agent/a.txt", "agent/b.txt");
    await key(row("agent/b.txt"), "Delete");
    await click(button("Delete"));
    await until(() => alerts().length);
    assert.deepEqual(alerts(), both);
    await click(button("Cancel"));
    await click($(".fp-selmove"));
    await moveTo("agent/plots");
    await until(() => alerts().length);
    assert.deepEqual(alerts(), both);
    await click(button("Cancel"));
    const t = transfer();
    await drag(row("agent/b.txt"), "dragstart", t);
    await drag(row("agent/plots"), "drop", t);
    await until(() => notes().length === 2);
    assert.deepEqual(notes(), both);
});

// --- delete ---

const listOver = (tree, pageSize) => {
    const asked = [];
    return { asked, list: async (path, cursor) => {
        asked.push(`${path}${cursor ? "@" + cursor : ""}`);
        const all = (path ? path.split("/") : []).reduce((level, seg) => level?.find((n) => n.name === seg)?.children, tree);
        if (!all) return { ok: false, error: { code: "not-found", message: "no" } };
        const at = Number(cursor ?? 0);
        return { ok: true, data: { entries: all.slice(at, at + pageSize).map((n) => ({ ...n, kind: n.children ? "dir" : "file", hidden: !!n.hidden })), ...(at + pageSize < all.length ? { next: String(at + pageSize) } : {}) } };
    } };
};
const actRow = (path, over = {}) => ({ path, detail: true, entry: { name: path.split("/").pop(), kind: "file", hidden: false, size: 1, readonly: false, ...over } });

test("the counts follow every page and sub-folder, and leave a selected row to itself", async () => {
    const { list, asked } = listOver(TREE(), 1);
    const rows = [actRow("agent/plots", { kind: "dir" }), actRow("agent/plots/two.png", { hidden: true })];
    assert.deepEqual(await A.countForDelete(rows, list), [{ name: "plots", kind: "dir", files: 2, hidden: 0 }, { name: "two.png", kind: "file", hidden: 1 }]);
    assert.ok(asked.includes("agent/plots@2"), asked.join());
    assert.ok(asked.includes("agent/plots/deep"));
    const nested = await A.countForDelete([actRow("agent/plots", { kind: "dir" }), actRow("agent/plots/deep", { kind: "dir" })], list);
    assert.deepEqual(nested.map((r) => [r.files, r.hidden]), [[2, 1], [1, 0]], "a selected sub-folder is counted by its own row");
    assert.equal(await A.countForDelete([actRow("agent/gone", { kind: "dir" })], list), null);
    assert.equal(await A.countForDelete(rows, list, () => true), null, "stale");
});

test("a row inside a selected folder is not sent as its own command, and one refusal leaves the rest deleted", async () => {
    const asked = [];
    const rows = [actRow("agent/plots", { kind: "dir" }), actRow("agent/plots/two.png"), actRow("agent/a.txt"), actRow("agent/plots-2.txt")];
    const refused = await A.deleteRows(rows, () => "agent", async (p) => { asked.push(p); return p === "agent/a.txt" ? { ok: false, message: MANAGE_SENTENCE.unavailable } : { ok: true }; });
    assert.deepEqual(asked, ["agent/plots", "agent/a.txt", "agent/plots-2.txt"]);
    assert.deepEqual(refused.map((r) => [r.row.path, r.sentence]), [["agent/a.txt", "It could not be changed."]]);
});

test("Delete opens the dialog with the counts and sends nothing until its button is pressed", async () => {
    await panel({ pageSize: 2 });
    // The rows of the page are few; read the rest so both are drawn.
    for (let i = 0; i < 6 && $(".fp-more"); i++) await click($(".fp-more"));
    await select("agent/plots", "agent/a.txt");
    await key(row("agent/a.txt"), "Delete");
    await until(() => $(".chat-dialog"));
    assert.equal($(".chat-dialog h2").textContent, "Delete 2 items?");
    assert.deepEqual($$(".fdlg-body").map((p) => p.textContent), ["This removes them and the 3 files in the folder. It can't be undone.", "1 of them is hidden from the model."]);
    sameNode(document.activeElement, button("Cancel"));
    await key(document.activeElement, "Enter");
    assert.deepEqual(sent(), []);
    await click(button("Delete"));
    await until(() => !$(".chat-dialog"));
    assert.deepEqual(sent().sort(), ["delete agent/a.txt", "delete agent/plots"]);
});

test("Cancel and Escape send nothing", async () => {
    await panel();
    await select("agent/a.txt");
    await key(row("agent/a.txt"), "Delete");
    await click(button("Cancel"));
    sameNode($(".chat-dialog"), null);
    await item("agent/a.txt", "Delete…");
    await key(document.body, "Escape");
    sameNode($(".chat-dialog"), null);
    assert.deepEqual(sent(), []);
});

test("Backspace asks to delete on a Mac and does nothing elsewhere", async () => {
    await panel();
    await select("agent/a.txt");
    const was = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    const on = (platform) => Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform } });
    try {
        on("Linux x86_64");
        await key(row("agent/a.txt"), "Backspace");
        sameNode($(".chat-dialog"), null);
        on("MacIntel");
        await key(row("agent/a.txt"), "Backspace");
        await until(() => $(".chat-dialog"));
        assert.ok($(".chat-dialog"));
    } finally { Object.defineProperty(globalThis, "navigator", was); }
});

test("the keys do nothing from a text field, or under a dialog, a menu or a lightbox", async () => {
    await panel();
    await select("agent/a.txt");
    await click($(".fp-path-edit"));
    for (const k of ["Delete", "F2"]) await key($(".fp-path-input"), k);
    sameNode(field(), null);
    sameNode($(".chat-dialog"), null);
    await key($(".fp-path-input"), "Escape");
    for (const cls of ["chat-dialog", "chat-menu", "chat-lightbox"]) {
        const over = document.body.appendChild(Object.assign(document.createElement("div"), { className: cls }));
        for (const k of ["Delete", "F2"]) await key(row("agent/a.txt"), k);
        over.remove();
        sameNode(field(), null, cls);
        sameNode($(".chat-dialog"), null, cls);
    }
    await key(row("agent/a.txt"), "F2");
    assert.ok(field(), "the control: with nothing over the panel the key works");
});

test("a folder that cannot be counted opens no dialog and says so", async () => {
    await panel();
    await select("agent/plots");
    host.handlers["files.list"] = (c) => (c.path === "agent/plots/deep" ? { ok: false, error: { code: "unavailable", message: "x" } } : undefined);
    await key(row("agent/plots"), "Delete");
    await until(() => notes().length);
    assert.deepEqual(notes(), ["The session's files could not be changed."]);
    sameNode($(".chat-dialog"), null);
});

test("a count whose selection changed meanwhile opens no dialog", async () => {
    await panel();
    await select("agent/plots");
    let release;
    const real = store.listFiles.bind(store);
    store.listFiles = async (k, path, ...rest) => { if (path === "agent/plots") await new Promise((r) => { release = r; }); return real(k, path, ...rest); };
    await key(row("agent/plots"), "Delete");
    await until(() => release);
    await select("agent/a.txt");
    release();
    await flush(30);
    sameNode($(".chat-dialog"), null);
});

test("a partly refused delete keeps the dialog on the refused rows and names them", async () => {
    await panel();
    await select("agent/a.txt", "agent/b.txt");
    host.handlers["files.delete"] = (c) => (c.path === "agent/b.txt" ? { ok: false, error: { code: "conflict", message: MANAGE_SENTENCE.changed } } : undefined);
    await key(row("agent/b.txt"), "Delete");
    await click(button("Delete"));
    await until(() => $(".chat-dialog [role=alert]"));
    assert.equal($(".chat-dialog [role=alert]").textContent, "b.txt: The files changed while this ran. Try again.");
    assert.equal($(".chat-dialog h2").textContent, "Delete b.txt?");
    await until(() => !row("agent/a.txt"));
    sameNode(row("agent/a.txt"), undefined, "what was deleted stays deleted");
});

// --- move ---

test("a masked folder typed by the name it shows is mapped to the name the command resolves", async () => {
    const { list } = listOver([{ name: "agent", children: [{ name: "masked-dir", realName: "real folder", children: [] }] }], 500);
    assert.equal(await A.shownFolder(list, "agent/real folder"), "agent/masked-dir");
    assert.equal(await A.shownFolder(list, "agent/masked-dir"), "agent/masked-dir");
    assert.equal(await A.shownFolder(list, "agent/nope"), null);
    assert.equal(await A.shownFolder(list, ""), "");
});

const moveTo = async (folder) => {
    await until(() => $("#fdlg-mv-in"));
    await type($("#fdlg-mv-in"), folder);
    await click(button("Move"));
};

test("a typed folder name that two folders show moves nothing", async () => {
    await panel({ tree: [dir("agent", [file("a.txt"), dir("m1", [], { realName: "same" }), dir("m2", [], { realName: "same" })])] });
    await item("agent/a.txt", "Move to…");
    await moveTo("agent/same");
    await until(() => $(".chat-dialog [role=alert]") || !$(".chat-dialog"));
    assert.deepEqual(alerts(), ["There is no folder agent/same in this session's files."]);
    assert.deepEqual(sent(), []);
});

test("Move to sends one rename a row, each keeping the name its row shows, and none for a row already there", async () => {
    await panel();
    await openFolder("agent/plots");
    await select("agent/fake-key.txt", "agent/plots/one.png");
    await click($(".fp-selmove"));
    await moveTo("agent/real folder");
    await until(() => !$(".chat-dialog"));
    assert.deepEqual(sent(), ["rename agent/fake-key.txt > agent/masked-dir/real key.txt", "rename agent/plots/one.png > agent/masked-dir/one.png"]);
    await item("agent/a.txt", "Move to…");
    await moveTo("agent/");
    await until(() => !$(".chat-dialog"));
    assert.equal(sent().length, 2);
});

test("the completion offers only agent and what is under it", async () => {
    await panel();
    await item("agent/a.txt", "Move to…");
    const options = () => $$(".fdlg-list [role=option]").map((o) => o.textContent);
    await until(() => options().length);
    assert.deepEqual(options(), ["agent"]);
    await type($("#fdlg-mv-in"), "attached/");
    await flush(20);
    assert.deepEqual(options(), []);
});

test("a folder that does not exist, or is not under agent, moves nothing", async () => {
    await panel();
    await item("agent/a.txt", "Move to…");
    await moveTo("agent/nope");
    await until(() => $(".chat-dialog [role=alert]"));
    assert.equal($(".chat-dialog [role=alert]").textContent, "There is no folder agent/nope in this session's files.");
    await moveTo("attached");
    await until(() => $(".chat-dialog [role=alert]")?.textContent === A.UNAVAILABLE_SAYS);
    assert.deepEqual(sent(), []);
});

test("a move dialog closed while its folder is being looked up moves nothing", async () => {
    await panel();
    await item("agent/a.txt", "Move to…");
    await until(() => $("#fdlg-mv-in"));
    await type($("#fdlg-mv-in"), "agent/plots");
    let release;
    const real = store.listFiles.bind(store);
    store.listFiles = async (...args) => { await new Promise((r) => { const go = release; release = () => { go?.(); r(); }; }); return real(...args); };
    await click(button("Move"));
    await until(() => release);
    await click(button("Cancel"));
    sameNode($(".chat-dialog"), null);
    store.listFiles = real;
    release();
    await flush(30);
    assert.deepEqual(sent(), []);
    assert.deepEqual(notes(), []);
});

test("a partly refused move keeps the moved rows moved and names the rest", async () => {
    await panel({ tree: [dir("agent", [file("a.txt"), file("b.txt"), dir("to", [file("b.txt")])])] });
    await select("agent/a.txt", "agent/b.txt");
    await click($(".fp-selmove"));
    await moveTo("agent/to");
    await until(() => $(".chat-dialog [role=alert]"));
    assert.deepEqual($$(".chat-dialog [role=alert]").map((n) => n.textContent), ["b.txt: A file or folder named b.txt is already in agent/to."]);
    assert.equal($(".chat-dialog h2").textContent, "Move b.txt");
    await until(() => !row("agent/a.txt"));
    sameNode(row("agent/a.txt"), undefined);
});

test("a refused folder keeps the selected row inside it in the dialog, to try again", async () => {
    for (const [command, title, go] of [
        ["files.delete", "Delete 2 items?", async () => { await key(row("agent/a.txt"), "Delete"); await click(button("Delete")); }],
        ["files.rename", "Move 2 items", async () => { await click($(".fp-selmove")); await moveTo("agent/masked-dir"); }],
    ]) {
        unmountAll();
        await panel();
        await openFolder("agent/plots");
        await select("agent/a.txt", "agent/plots", "agent/plots/one.png");
        host.handlers[command] = (c) => ((c.path ?? c.from) === "agent/plots" ? { ok: false, error: { code: "conflict", message: MANAGE_SENTENCE.changed } } : undefined);
        await go();
        await until(() => alerts().length);
        assert.equal($(".chat-dialog h2").textContent, title, command);
        assert.deepEqual(alerts(), ["plots: The files changed while this ran. Try again."], command);
        if (command === "files.delete") assert.deepEqual($$(".fdlg-body").map((p) => p.textContent), ["This removes them and the 2 files in the folder. It can't be undone.", "1 of them is hidden from the model."]);
    }
});

// --- drop to move ---

test("dragging the selection onto a folder renames each row into it", async () => {
    await panel();
    await select("agent/a.txt", "agent/b.txt");
    const t = transfer();
    await drag(row("agent/b.txt"), "dragstart", t);
    const over = await drag(row("agent/plots"), "dragover", t);
    assert.equal(over.defaultPrevented, true);
    assert.ok(row("agent/plots").classList.contains("fp-drop"));
    await drag(row("agent/plots"), "drop", t);
    await drag(row("agent/a.txt") ?? document.body, "dragend", t);
    await until(() => sent().length === 2);
    assert.deepEqual(sent(), ["rename agent/a.txt > agent/plots/a.txt", "rename agent/b.txt > agent/plots/b.txt"]);
    sameNode($(".fp-drop"), null);
});

test("a drop with no drag of this panel under way sends nothing, whatever it carries", async () => {
    await panel();
    const foreign = [transfer({ "text/plain": "agent/a.txt" }), transfer({ "text/uri-list": "https://example.com/agent/a.txt" }), transfer({ Files: "" }), transfer()];
    for (const t of foreign) {
        const over = await drag(row("agent/plots"), "dragover", t);
        assert.equal(over.defaultPrevented, false);
        await drag(row("agent/plots"), "drop", t);
    }
    // After a drag that ended, its own transfer is a stranger's too.
    const t = transfer();
    await drag(row("agent/a.txt"), "dragstart", t);
    await drag(row("agent/a.txt"), "dragend", t);
    await drag(row("agent/plots"), "drop", t);
    // And while a drag is under way, a drop that does not carry its type.
    await drag(row("agent/a.txt"), "dragstart", transfer());
    await drag(row("agent/plots"), "drop", transfer({ "text/plain": "agent/a.txt" }));
    assert.deepEqual(sent(), []);
});

test("another panel's rows, and another session's, move nothing here", async () => {
    await panel();
    for (const key_ of [KEY, OTHER]) {
        const other = await mount(key_);
        await click(rowIn(other, "agent"));
        await fire(rowIn(other, "agent"), "dblclick");
        await flush();
        const t = transfer();
        await drag(rowIn(other, "agent/a.txt"), "dragstart", t);
        const over = await drag(row("agent/plots"), "dragover", t);
        assert.equal(over.defaultPrevented, false, key_);
        await drag(row("agent/plots"), "drop", t);
        await drag(rowIn(other, "agent/a.txt"), "dragend", t);
    }
    assert.deepEqual(sent(), []);
});

test("a drag holding a row that cannot move does not start, and a folder takes neither itself nor what is in it", async () => {
    await panel();
    await select("agent/a.txt", "agent/secret.txt");
    const t = transfer();
    const start = await drag(row("agent/a.txt"), "dragstart", t);
    assert.equal(start.defaultPrevented, true);
    await drag(row("agent/plots"), "drop", t);
    assert.deepEqual(sent(), []);
    const rows = [actRow("agent/plots", { kind: "dir" })];
    for (const target of ["agent/plots", "agent/plots/deep", "agent", "attached", "", "attached/x"]) assert.equal(A.canDrop(rows, target), false, target);
    assert.equal(A.canDrop(rows, "agent/other"), true);
});

// --- while the commands are being sent ---

/** Hold every rename and delete short of the host until `release`. `out` is what was asked for, `done` how many the host has answered. */
function hold() {
    const held = { out: [], done: 0 };
    const gate = new Promise((r) => { held.release = r; });
    const real = store.send.bind(store);
    store.send = async (c, o) => {
        if (c.type !== "files.rename" && c.type !== "files.delete") return real(c, o);
        held.out.push(c);
        await gate;
        const r = await real(c, o);
        held.done++;
        return r;
    };
    return held;
}
/** The host refuses every rename and delete as a lost race. */
const refuseAll = () => { host.handlers["files.rename"] = host.handlers["files.delete"] = () => ({ ok: false, error: { code: "conflict", message: MANAGE_SENTENCE.changed } }); };
const LOST = "The files changed while this ran. Try again.";
/** Each gesture that sends a command: `start` sends it for `agent/a.txt`, `close` closes what it was sent from. */
const GESTURES = {
    delete: { says: LOST, start: async () => { await select("agent/a.txt"); await key(row("agent/a.txt"), "Delete"); await click(button("Delete")); }, close: () => key(document.body, "Escape") },
    move: { says: LOST, start: async () => { await item("agent/a.txt", "Move to…"); await moveTo("agent/plots"); }, close: () => click(button("Cancel")) },
    rename: { says: "This file or folder was changed while you were renaming it. Try again.", start: async () => { await select("agent/a.txt"); await key(row("agent/a.txt"), "F2"); await type(field(), "c.txt"); await key(field(), "Enter"); }, close: () => key(field(), "Escape") },
    drop: { says: LOST, start: async () => { const t = transfer(); await drag(row("agent/a.txt"), "dragstart", t); await drag(row("agent/plots"), "drop", t); } },
};

test("a second confirm before the redraw sends each command once: delete, move, rename", async () => {
    const press = () => new dom.window.MouseEvent("click", { bubbles: true, cancelable: true });
    const enter = () => new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    for (const [name, ready, twice, want] of [
        ["delete", async () => { await select("agent/a.txt"); await key(row("agent/a.txt"), "Delete"); }, () => [button("Delete"), press], "delete agent/a.txt"],
        ["move", async () => { await item("agent/a.txt", "Move to…"); await until(() => $("#fdlg-mv-in")); await type($("#fdlg-mv-in"), "agent/plots"); }, () => [button("Move"), press], "rename agent/a.txt > agent/plots/a.txt"],
        ["rename", async () => { await select("agent/a.txt"); await key(row("agent/a.txt"), "F2"); await type(field(), "c.txt"); }, () => [field(), enter], "rename agent/a.txt > agent/c.txt"],
    ]) {
        unmountAll();
        await panel();
        await ready();
        const held = hold();
        const [el, event] = twice();
        el.dispatchEvent(event());
        el.dispatchEvent(event());
        await until(() => held.out.length);
        held.release();
        await until(() => held.done === held.out.length && !$(".chat-dialog") && !field());
        assert.deepEqual(sent(), [want], name);
    }
});

test("closed while its command is out and then refused: the panel says so and nothing reopens", async () => {
    for (const name of ["delete", "move", "rename"]) {
        const g = GESTURES[name];
        unmountAll();
        await panel();
        refuseAll();
        const held = hold();
        await g.start();
        await until(() => held.out.length);
        await g.close();
        assert.ok(!$(".chat-dialog") && !field(), `${name} closed`);
        held.release();
        await until(() => notes().length || $(".chat-dialog") || field());
        assert.deepEqual(notes(), [g.says], name);
        assert.ok(!$(".chat-dialog") && !field(), `${name} stays closed`);
    }
});

test("another session's panel gets no note from commands the last one sent", async () => {
    for (const [name, g] of Object.entries(GESTURES)) {
        unmountAll();
        await panel();
        refuseAll();
        const held = hold();
        await g.start();
        await until(() => held.out.length);
        render(h(FilesPanel, { store, sessionKey: OTHER, narrow: false }), root);
        await frame();
        held.release();
        await until(() => held.done === held.out.length);
        await frame(); await flush();
        assert.deepEqual(notes(), [], name);
        assert.ok(!$(".chat-dialog") && !field(), name);
    }
});

// --- a name is drawn as marked text ---

const HOSTILE = "a\u202e<img src=x>.txt";
const drawnSafely = (el) => {
    assert.ok(el, "the place is drawn");
    assert.ok(el.querySelector(".ctl-mark"), `the direction character is marked: ${el.innerHTML}`);
    sameNode(el.querySelector("img"), null, "markup stays text");
    assert.ok(!el.textContent.includes("\u202e"), "no raw override");
};

test("a hostile name is marked in the rename field, the delete dialog, the move dialog and a refusal", async () => {
    await panel({ tree: [dir("agent", [file(HOSTILE), file("b.txt"), dir("to", [file(HOSTILE)])])] });
    const path = `agent/${HOSTILE}`;
    const items = await menuOf(path);
    assert.ok(items.every((b) => !b.textContent.includes("img") && !b.querySelector("img")), "the menu draws no name");
    await click(items.find((b) => b.textContent === "Rename…"));
    drawnSafely($(".fdlg-rename .fdlg-marked"));
    await key(field(), "Escape");
    await item(path, "Delete…");
    drawnSafely($(".chat-dialog h2"));
    await click(button("Cancel"));
    await select(path, "agent/b.txt");
    await click($(".fp-selmove"));
    await moveTo("agent/to");
    await until(() => $(".chat-dialog [role=alert]"));
    drawnSafely($(".chat-dialog [role=alert]"));
    sameNode(document.querySelector("img, [title]"), null);
});

test("a hostile name is marked in the panel's note", async () => {
    await panel({ tree: [dir("agent", [file(HOSTILE), file("b.txt"), dir("to", [file(HOSTILE)])])] });
    await select(`agent/${HOSTILE}`, "agent/b.txt");
    const t = transfer();
    await drag(row("agent/b.txt"), "dragstart", t);
    await drag(row("agent/to"), "drop", t);
    await until(() => notes().length);
    drawnSafely($(".fp-act-note"));
});

// --- download: what offers it ---

test("download's offer table: a file, not hidden, listed with detail, its own name, on a runtime that reads files", () => {
    const base = { mount: undefined, detail: true, manageFiles: true, readFiles: true, kind: "file", path: "agent/a", shared: false, hidden: false };
    const yes = (over) => assert.equal(A.rowActions({ ...base, ...over }).download, true, JSON.stringify(over));
    const no = (over) => assert.ok(!A.rowActions({ ...base, ...over }).download, JSON.stringify(over));
    for (const over of [{}, { path: "attached/3fa91c2/in.txt" }, { path: "top.txt" }, { manageFiles: false }]) yes(over);
    for (const over of [{ kind: "dir" }, { hidden: true }, { shared: true }, { mount: "disk" }, { detail: false }, { readFiles: false }]) no(over);
    assert.deepEqual(A.rowActions({ ...base, manageFiles: false }), { rename: false, move: false, remove: false, download: true }, "readFiles without manageFiles");
    assert.deepEqual(A.rowActions({ ...base, readFiles: false }), { rename: true, move: true, remove: true }, "manageFiles without readFiles");
});

const reads = () => runtime({ readFiles: true });
const sentReads = () => host.commands.filter((c) => c.type === "files.read");
/** A menu's labels, or null where the row has no ⋮; the menu is closed again. */
const labelsOf = async (p) => { const m = await menuOf(p); const out = m?.map((b) => b.textContent) ?? null; if (m) await key(document.body, "Escape"); return out; };

test("the row menu has Download on a shown file, a masked one included, and on no folder or hidden file", async () => {
    await panel({ rt: reads() });
    assert.deepEqual(await labelsOf("agent/a.txt"), ["Hide from the model", "Rename…", "Move to…", "Download", "Delete…"]);
    assert.ok((await labelsOf("agent/fake-key.txt")).includes("Download"), "masked");
    for (const p of ["agent/secret.txt", "agent/plots", "agent/twin\u00001\u00001795100000000\u00000"]) assert.ok(!(await labelsOf(p)).includes("Download"), p);
});

test("under attached/ a file offers Hide and Download, and a row with only Download still has its menu", async () => {
    await setup({ rt: reads(), tree: [dir("attached", [dir("3fa91c2", [file("in.txt")]), dir("9b20e11", [file("a[1].txt")])])] });
    host.filesOnly = true;
    root = await mount();
    await openFolder("attached");
    // A one-file handle folder is drawn as its file, under the folder's key.
    assert.deepEqual(await labelsOf("attached/3fa91c2"), ["Hide from the model", "Download", "Delete…"]);
    assert.deepEqual(await labelsOf("attached/9b20e11"), ["Download", "Delete…"], "no rule can hold this name");
    unmountAll();
    await setup({ rt: runtime({ readFiles: true, manageFiles: false }), tree: [dir("attached", [dir("9b20e11", [file("a[1].txt")])])] });
    root = await mount();
    await openFolder("attached");
    assert.deepEqual(await labelsOf("attached/9b20e11"), ["Download"], "a row with only Download still has its menu");
});

test("readFiles and manageFiles are asked apart", async () => {
    await panel({ rt: runtime({ readFiles: true, manageFiles: false }) });
    assert.deepEqual(await labelsOf("agent/a.txt"), ["Hide from the model", "Download"]);
    unmountAll();
    await panel({ rt: runtime({ readFiles: false }) });
    assert.deepEqual(await labelsOf("agent/a.txt"), ["Hide from the model", "Rename…", "Move to…", "Delete…"]);
    await select("agent/a.txt");
    sameNode($(".fp-seldownload"), null);
});

test("a hub client's listing and a mount offer no Download", async () => {
    await setup({ rt: reads() });
    host.filesDetail = false;
    root = await mount();
    await openFolder("agent");
    sameNode(await menuOf("agent/a.txt"), null);
});

test("the bar has Download for exactly one row, and neither the bar nor the menu has it for two", async () => {
    await panel({ rt: reads() });
    await select("agent/a.txt");
    const bar = $$(".fp-selbtn").map((b) => b.getAttribute("aria-label"));
    assert.deepEqual(bar, ["Move to…", "Download", "Delete…", "Clear selection"]);
    await select("agent/a.txt", "agent/b.txt");
    sameNode($(".fp-seldownload"), null);
    await fire(row("agent/b.txt"), "contextmenu");
    assert.ok(!$$(".fp-menu .chat-menu-item").some((b) => b.textContent === "Download"));
});

// The handle folder is OPEN in `dirs`: only the tree draws it as a folder, every other view still draws its one file.
const HANDLE = () => [dir("attached", [dir("3fa91c2", [file("in.txt")])])];

test("an open one-file handle folder offers Download of its file outside the tree, and nothing to download in it", async () => {
    await setup({ rt: reads(), tree: HANDLE() });
    const { FilesTree } = await import("../src/chat/files-panel.tsx");
    const tree = new FilesTree(store, KEY);
    for (const p of ["", "attached", "attached/3fa91c2"]) tree.open(p);
    await until(() => [...tree.dirs.value.values()].every((d) => !d.loading));
    const dirs = tree.dirs.value, can = { manage: true, read: true };
    assert.ok(dirs.has("attached/3fa91c2"), "the handle folder is open");
    assert.equal(A.drawnRow(dirs, "attached/3fa91c2", false).path, "attached/3fa91c2/in.txt");
    assert.equal(A.offerAt(dirs, "attached/3fa91c2", can, undefined, false).download, true, "drawn as its file");
    assert.equal(A.drawnRow(dirs, "attached/3fa91c2", true).path, "attached/3fa91c2");
    assert.ok(!A.offerAt(dirs, "attached/3fa91c2", can, undefined, true).download, "drawn as a folder");
});

test("the panel's Download on an open handle folder follows the view: none in the tree, its file in the list", async () => {
    const { requestFileGoTo } = await import("../src/sidebar/transcript/file-goto.ts");
    await setup({ rt: reads(), tree: HANDLE() });
    root = await mount();
    // Going to the file opens the handle folder; going to the folder itself then puts the views in `attached/`.
    requestFileGoTo(KEY, "attached/3fa91c2/in.txt");
    await until(() => row("attached/3fa91c2/in.txt"));
    assert.ok(row("attached/3fa91c2/in.txt"), "the tree draws the open handle folder as a folder");
    requestFileGoTo(KEY, "attached/3fa91c2");
    await frame(); await flush();
    assert.ok(row("attached/3fa91c2/in.txt"), "and it stays open");
    assert.deepEqual(await labelsOf("attached/3fa91c2"), ["Hide from the model"], "the tree's menu");
    await select("attached/3fa91c2");
    sameNode($(".fp-seldownload"), null, "the tree's bar");

    filesMode.value = "list";
    await frame(); await flush();
    sameNode(row("attached/3fa91c2/in.txt"), undefined, "the list draws the folder's one row");
    assert.ok((await labelsOf("attached/3fa91c2")).includes("Download"), "the list's menu");
    await item("attached/3fa91c2", "Download");
    await until(() => saved.length);
    assert.deepEqual(sentReads().map((c) => c.path), ["attached/3fa91c2/in.txt"]);
    assert.equal(saved[0].name, "in.txt");
});

test("the list's selection bar Download on an open one-file handle folder saves its file", async () => {
    const { requestFileGoTo } = await import("../src/sidebar/transcript/file-goto.ts");
    await setup({ rt: reads(), tree: HANDLE() });
    root = await mount();
    requestFileGoTo(KEY, "attached/3fa91c2/in.txt");
    await until(() => row("attached/3fa91c2/in.txt"));
    requestFileGoTo(KEY, "attached/3fa91c2");
    await frame(); await flush();
    assert.ok(row("attached/3fa91c2/in.txt"), "the handle folder is open in the tree");
    filesMode.value = "list";
    await frame(); await flush();
    await select("attached/3fa91c2");
    assert.ok($(".fp-seldownload"), "the bar offers Download");
    await click($(".fp-seldownload"));
    await until(() => saved.length);
    assert.deepEqual(sentReads().map((c) => c.path), ["attached/3fa91c2/in.txt"]);
    assert.equal(saved[0].name, "in.txt");
});

// --- download: reading and saving ---

/** What the panel saved, through the platform's `saveFile`. */
let saved = [];
let services, installServices, baseServices, READ_SENTENCE;
before(async () => {
    ({ services, installServices } = await import("../src/sidebar/services.ts"));
    ({ READ_SENTENCE } = await import("../src/session/files-read.ts"));
    baseServices = services();
});
beforeEach(() => { saved = []; installServices({ ...baseServices, saveFile: (name, data) => saved.push({ name, data }) }); });
afterEach(() => installServices(baseServices));

const bytesOfSaved = async (i = 0) => Buffer.from(await saved[i].data.arrayBuffer());
const BIG = Uint8Array.from({ length: 512 * 1024 + 4321 }, (_, i) => (i * 31 + (i >> 11)) & 255);
const DOWNLOADS = () => [dir("agent", [file("big.bin", { content: BIG }), file("fail.txt"), file("other.txt")])];
/** Hold every `files.read` short of the host until `release`. */
function holdReads() {
    const held = { out: [] };
    const gate = new Promise((r) => { held.release = r; });
    const real = store.send.bind(store);
    store.send = async (c, o) => {
        if (c.type !== "files.read") return real(c, o);
        held.out.push(c);
        await gate;
        return real(c, o);
    };
    return held;
}
const refuseReads = (message) => { host.handlers["files.read"] = () => ({ ok: false, error: { code: "conflict", message } }); };

test("one click saves the file's bytes under its name, a file past one range included", async () => {
    await panel({ rt: reads(), tree: DOWNLOADS() });
    await item("agent/big.bin", "Download");
    await until(() => saved.length);
    assert.deepEqual(sentReads().map((c) => [c.path, c.offset]), [["agent/big.bin", 0], ["agent/big.bin", 512 * 1024]]);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].name, "big.bin");
    assert.ok((await bytesOfSaved()).equals(Buffer.from(BIG)), "every byte, in order");
    assert.deepEqual(notes(), []);
});

test("the bar's Download reads the selected file, and a handle row reads the file it draws", async () => {
    await setup({ rt: reads(), tree: [dir("attached", [dir("3fa91c2", [file("in.txt")])])] });
    root = await mount();
    await openFolder("attached");
    await select("attached/3fa91c2");
    await click($(".fp-seldownload"));
    await until(() => saved.length);
    assert.deepEqual(sentReads().map((c) => c.path), ["attached/3fa91c2/in.txt"]);
    assert.equal(saved[0].name, "in.txt");
});

test("every failure says the one sentence, never the runtime's own, and saves nothing", async () => {
    for (const fail of [
        () => refuseReads(READ_SENTENCE.changed),
        () => refuseReads(READ_SENTENCE.hidden),
        () => { store.downloadFile = async () => { throw new Error("the port closed"); }; },
    ]) {
        unmountAll();
        await panel({ rt: reads(), tree: DOWNLOADS() });
        fail();
        await item("agent/fail.txt", "Download");
        await until(() => notes().length);
        assert.deepEqual(notes(), [READ_SENTENCE.unavailable]);
        assert.ok(!document.body.textContent.includes(READ_SENTENCE.changed));
        assert.ok(!document.body.textContent.includes("port closed"));
        assert.equal(saved.length, 0);
    }
});

test("a second pick of a file being read sends nothing, after a reopened panel too; another file reads meanwhile", async () => {
    await panel({ rt: reads(), tree: DOWNLOADS() });
    const held = holdReads();
    await item("agent/fail.txt", "Download");
    await item("agent/fail.txt", "Download");
    unmountAll();
    root = await mount();
    await openFolder("agent");
    await item("agent/fail.txt", "Download");
    await item("agent/other.txt", "Download");
    assert.deepEqual(held.out.map((c) => c.path), ["agent/fail.txt", "agent/other.txt"]);
    held.release();
    await until(() => saved.length === 2);
    await frame(); await flush();
    assert.deepEqual(saved.map((s) => s.name).sort(), ["fail.txt", "other.txt"]);
    // Read through, the file may be asked for again.
    await item("agent/fail.txt", "Download");
    await until(() => saved.length === 3);
});

test("a file being read is still saved after the panel moves to another session or closes", async () => {
    for (const leave of [async () => { render(h(FilesPanel, { store, sessionKey: OTHER, narrow: false }), root); await frame(); }, async () => unmountAll()]) {
        unmountAll();
        saved = [];
        await panel({ rt: reads(), tree: DOWNLOADS() });
        const held = holdReads();
        await item("agent/big.bin", "Download");
        await leave();
        held.release();
        await until(() => saved.length);
        assert.equal(saved[0].name, "big.bin");
        assert.ok((await bytesOfSaved()).equals(Buffer.from(BIG)));
    }
});

test("a read that fails after the panel moved to another session says nothing there", async () => {
    await panel({ rt: reads(), tree: DOWNLOADS() });
    refuseReads(READ_SENTENCE.changed);
    const held = holdReads();
    let answered = false;
    const download = store.downloadFile.bind(store);
    store.downloadFile = async (...a) => { const r = await download(...a); answered = true; return r; };
    await item("agent/fail.txt", "Download");
    render(h(FilesPanel, { store, sessionKey: OTHER, narrow: false }), root);
    await frame();
    held.release();
    await until(() => answered);
    await frame(); await flush();
    assert.deepEqual(notes(), []);
    assert.equal(saved.length, 0);
});

test("a Download picked from a menu drawn before the row went or was hidden reads and saves nothing", async () => {
    const rejected = [], onRejected = (e) => rejected.push(e);
    const debounce = options.debounceRendering;
    process.on("unhandledRejection", onRejected);
    try {
        for (const [what, change] of [
            // The control: the same held click on an unchanged listing does save.
            ["unchanged", (files) => files],
            ["gone", (files) => files.filter((f) => f.name !== "fail.txt")],
            ["hidden", (files) => files.map((f) => (f.name === "fail.txt" ? { ...f, hidden: true } : f))],
        ]) {
            unmountAll();
            saved = [];
            await panel({ rt: reads(), tree: DOWNLOADS() });
            const pick = (await menuOf("agent/fail.txt")).find((b) => b.textContent === "Download");
            assert.ok(pick, what);
            let listed = 0;
            const listFiles = store.listFiles.bind(store);
            store.listFiles = async (...a) => { const r = await listFiles(...a); listed++; return r; };
            // Hold the redraw, so the menu drawn from the old listing is still there to pick from.
            const held = [];
            options.debounceRendering = (run) => held.push(run);
            try {
                const [agent] = DOWNLOADS();
                host.setFiles(KEY, [{ ...agent, children: change(agent.children) }]);
                host.filesChanged(KEY);
                await until(() => listed >= 2);
                await flush();
                assert.ok(listed >= 2, `${what}: the root and agent/ were listed again`);
                assert.ok(pick.isConnected, `${what}: the menu is still the old one`);
                await click(pick);
                await flush(20);
            } finally {
                options.debounceRendering = debounce;
                for (const run of held) run();
            }
            await frame(); await flush();
            if (what === "unchanged") {
                await until(() => saved.length);
                assert.deepEqual(saved.map((x) => x.name), ["fail.txt"], what);
                continue;
            }
            assert.deepEqual(sentReads(), [], `${what}: nothing read`);
            assert.deepEqual(saved, [], `${what}: nothing saved`);
            assert.deepEqual(notes(), [], `${what}: nothing said`);
            assert.deepEqual(rejected, [], `${what}: nothing thrown`);
            // The listing really had changed: redrawn, the row offers no Download.
            if (what === "gone") sameNode(row("agent/fail.txt"), undefined);
            else assert.ok(!(await labelsOf("agent/fail.txt")).includes("Download"));
        }
    } finally { process.off("unhandledRejection", onRejected); }
});

test("the same path in two sessions downloads in both at once, and a file downloads again once its first Download has finished", async () => {
    await panel({ rt: reads(), tree: DOWNLOADS() });
    const held = holdReads();
    await item("agent/fail.txt", "Download");
    render(h(FilesPanel, { store, sessionKey: OTHER, narrow: false }), root);
    await frame(); await flush();
    await openFolder("agent");
    await item("agent/fail.txt", "Download");
    assert.deepEqual(held.out.map((c) => [c.session.hash, c.path]), [["aaaa0001", "agent/fail.txt"], ["bbbb0002", "agent/fail.txt"]]);
    held.release();
    await until(() => saved.length === 2);
    await frame(); await flush();
    assert.equal(saved.length, 2, "one file for each session");
    await item("agent/fail.txt", "Download");
    await until(() => saved.length === 3);
    assert.equal(saved.length, 3, "asked for again, saved again");
});

test("a new Download clears what the failed one before it said", async () => {
    await panel({ rt: reads(), tree: DOWNLOADS() });
    refuseReads(READ_SENTENCE.changed);
    await item("agent/fail.txt", "Download");
    await until(() => notes().length);
    assert.deepEqual(notes(), [READ_SENTENCE.unavailable]);
    delete host.handlers["files.read"];
    const held = holdReads();
    await item("agent/other.txt", "Download");
    assert.deepEqual(notes(), [], "gone as the next one starts");
    held.release();
    await until(() => saved.length);
});

// --- download: the note after a save with secret values replaced ---

const masked = (name) => file(name, { masked: true });
const SECRETS = () => [dir("agent", [masked("keys.json"), masked("more.json"), file("plain.txt"), dir("sub", [file("in.txt")])])];
const noteFor = (name) => `${name}: ${A.MASKED_SAYS}`;
const gone = async () => { await frame(); await flush(); };
/** Download a file and wait for it to be saved and drawn. */
async function save(path) {
    const n = saved.length;
    await item(path, "Download");
    await until(() => saved.length > n);
    await gone();
}
const show = async (key) => { render(h(FilesPanel, { store, sessionKey: key, narrow: false }), root); await gone(); };

/** Press a note's x and run its collapse out on a mocked clock. */
async function dismiss(t) {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    await click($('.fp-act-note button[aria-label="Dismiss"]'));
    t.mock.timers.tick(1_000);
    await gone();
    t.mock.timers.reset();
}

test("a save with values replaced says so with the file's name, and Dismiss takes it away", async (t) => {
    await panel({ rt: reads(), tree: SECRETS() });
    await save("agent/keys.json");
    assert.deepEqual(notes(), [noteFor("keys.json")]);
    assert.equal($(".fp-act-note").getAttribute("role"), null, "the region around it speaks, not the card");
    assert.ok($(".fp-act-note").closest('[role="status"][aria-live="polite"]'));
    await dismiss(t);
    assert.deepEqual(notes(), []);
});

test("a save with nothing replaced says nothing", async () => {
    await panel({ rt: reads(), tree: SECRETS() });
    await save("agent/plain.txt");
    assert.deepEqual(notes(), []);
});

test("the note stays through a selection, another action, a folder change, a change of view and a re-listing", async () => {
    await panel({ rt: reads(), tree: SECRETS() });
    await save("agent/keys.json");
    await select("agent/plain.txt");
    assert.deepEqual(notes(), [noteFor("keys.json")], "after a selection");
    await item("agent/plain.txt", "Rename…");
    assert.ok(field(), "renaming");
    await key(field(), "Escape");
    assert.deepEqual(notes(), [noteFor("keys.json")], "after another action");
    await openFolder("agent/sub");
    assert.ok(row("agent/sub/in.txt"), "opened");
    assert.deepEqual(notes(), [noteFor("keys.json")], "after a folder opened");
    filesMode.value = "list";
    await gone();
    for (let i = 0; i < 2 && !row("agent/keys.json"); i++) await click($(".fp-up"));
    await until(() => row("agent/keys.json"));
    assert.ok(row("agent/keys.json") && !row("agent/sub/in.txt"), "in the folder");
    assert.deepEqual(notes(), [noteFor("keys.json")], "after a folder change");
    await store.send({ type: "files.delete", session: { runtime: "r", hash: "aaaa0001" }, path: "agent/plain.txt" });
    await until(() => !row("agent/plain.txt"));
    sameNode(row("agent/plain.txt"), undefined, "listed again");
    assert.deepEqual(notes(), [noteFor("keys.json")], "after a re-listing");
});

test("the next Download clears the note as it starts, whatever it goes on to answer", async () => {
    await panel({ rt: reads(), tree: SECRETS() });
    await save("agent/keys.json");
    const held = holdReads();
    await item("agent/plain.txt", "Download");
    assert.deepEqual(notes(), []);
    held.release();
    await until(() => saved.length === 2);
});

test("a save that finishes after the panel closed is said when the panel is next shown", async () => {
    await panel({ rt: reads(), tree: SECRETS() });
    const held = holdReads();
    await item("agent/keys.json", "Download");
    unmountAll();
    held.release();
    await until(() => saved.length);
    await flush();
    root = await mount();
    assert.deepEqual(notes(), [noteFor("keys.json")]);
    // Drawn once, it is still there after the panel closes again.
    unmountAll();
    root = await mount();
    assert.deepEqual(notes(), [noteFor("keys.json")]);
});

test("another session's panel never shows the note, and its own session's does again", async () => {
    await panel({ rt: reads(), tree: SECRETS() });
    const held = holdReads();
    await item("agent/keys.json", "Download");
    await show(OTHER);
    held.release();
    await until(() => saved.length);
    await gone();
    assert.deepEqual(notes(), [], "the panel that moved away");
    await show(KEY);
    assert.deepEqual(notes(), [noteFor("keys.json")]);
    await show(OTHER);
    assert.deepEqual(notes(), [], "after it was drawn");
});

test("two overlapping saves with values replaced each have their note, dismissed one at a time", async (t) => {
    await panel({ rt: reads(), tree: SECRETS() });
    const held = holdReads();
    await item("agent/keys.json", "Download");
    await item("agent/more.json", "Download");
    held.release();
    await until(() => saved.length === 2);
    await gone();
    assert.deepEqual(notes().sort(), [noteFor("keys.json"), noteFor("more.json")]);
    const second = notes()[1];
    await dismiss(t);
    assert.deepEqual(notes(), [second]);
});

test("the name in the note has its direction and invisible characters marked, never drawn raw", async () => {
    for (const code of [0x202e, 0x200b]) {
        unmountAll();
        saved = [];
        const name = `a${String.fromCodePoint(code)}<b>.txt`;
        const mark = `\u27e8U+${code.toString(16).toUpperCase()}\u27e9`;
        await panel({ rt: reads(), tree: [dir("agent", [masked(name)])] });
        await save(`agent/${name}`);
        assert.deepEqual(notes(), [noteFor(`a${mark}<b>.txt`)]);
        assert.equal($(".fp-act-note bdi .ctl-mark").textContent, mark);
        sameNode($(".fp-act-note b"), null, "the name is text");
    }
});

test("a deleted session's note is dropped, and a save still being read then adds none", async () => {
    await panel({ rt: reads(), tree: SECRETS() });
    await save("agent/keys.json");
    host.deleteSession(KEY);
    await gone();
    unmountAll();
    root = await mount();
    assert.deepEqual(notes(), []);

    unmountAll();
    saved = [];
    await panel({ rt: reads(), tree: SECRETS() });
    const held = holdReads();
    await item("agent/more.json", "Download");
    host.deleteSession(KEY);
    await gone();
    held.release();
    await until(() => saved.length);
    await gone();
    unmountAll();
    root = await mount();
    assert.deepEqual(notes(), []);
});

test("deleting the session takes its saved note off a panel that is still showing it", async () => {
    await panel({ rt: reads(), tree: SECRETS() });
    await save("agent/keys.json");
    assert.deepEqual(notes(), [noteFor("keys.json")]);
    host.deleteSession(KEY);
    await gone();
    assert.ok($(".fp"), "the panel is still there");
    assert.deepEqual(notes(), []);
});

test("an archived session's note does not come back when it is brought out of the archive", async () => {
    await panel({ rt: reads(), tree: SECRETS() });
    await save("agent/keys.json");
    unmountAll();
    // Archiving reaches a client as the session's removal; the archive then holds it.
    host.deleteSession(KEY);
    host.archive.set(KEY, { summary: summary("aaaa0001"), events: [] });
    await gone();
    await store.send({ type: "session.unarchive", session: { runtime: "r", hash: "aaaa0001" } });
    await gone();
    assert.ok(store.listed().some((s) => s.id.hash === "aaaa0001"), "back");
    root = await mount();
    assert.deepEqual(notes(), []);
});

test("an empty snapshot of the runtime and then a full one leave the note: only a removal ends it", async () => {
    await panel({ rt: reads(), tree: SECRETS() });
    await save("agent/keys.json");
    for (const sessions of [[], [summary("aaaa0001"), summary("bbbb0002")]]) {
        for (const l of host.indexL) l.fn({ type: "snapshot", runtime: "r", sessions });
        await gone();
    }
    unmountAll();
    root = await mount();
    assert.deepEqual(notes(), [noteFor("keys.json")]);
});

// --- download: the saved note leaves by itself ---

const cardSlots = () => $$(".fp-card-slot");
const leavingSlots = () => $$(".fp-card-slot.leaving").length;
/** Mock the clock for one row, then run it over a panel that has the saved note of `agent/keys.json`. */
async function withNote(t) {
    // Mounted on the real clock, so that the live region is ready; the note's own timers are the mocked ones.
    await panel({ rt: reads(), tree: SECRETS() });
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
    await save("agent/keys.json");
    assert.deepEqual(notes(), [noteFor("keys.json")]);
}
/** A panel mounted on the mocked clock, run to where its live region takes notes. */
const remount = async (t) => { root = await mount(); await tick(t, A.LIVE_REGION_DELAY_MS); };
/** Move the mocked clock on and let what it caused be drawn. */
const tick = async (t, ms) => { t.mock.timers.tick(ms); await gone(); };
const dom_ = (el, type, init = {}) => el.dispatchEvent(new dom.window.FocusEvent(type, { bubbles: true, ...init }));
/** Override one property of `document` or `globalThis` until the row ends. */
function stub(t, on, name, value) {
    const was = Object.getOwnPropertyDescriptor(on, name);
    Object.defineProperty(on, name, { configurable: true, get: () => value });
    t.after(() => { if (was) Object.defineProperty(on, name, was); else delete on[name]; });
}
/** Say the document is hidden or visible, until the row ends. */
function visibilityOf(t) {
    let state = "visible";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
    t.after(() => { delete document.visibilityState; });
    return async (next) => { state = next; document.dispatchEvent(new dom.window.Event("visibilitychange")); await gone(); };
}

test("the saved note is there at 9.9 s on screen, collapses at 10 s and is then removed", async (t) => {
    await withNote(t);
    assert.equal(A.SAVED_NOTE_MS, 10_000);
    await tick(t, 9_900);
    assert.equal(leavingSlots(), 0);
    await tick(t, 100);
    assert.equal(leavingSlots(), 1, "collapsing, still there");
    assert.deepEqual(notes(), [noteFor("keys.json")]);
    await tick(t, 1_000);
    assert.equal(cardSlots().length, 0);
    unmountAll();
    await remount(t);
    assert.deepEqual(notes(), [], "gone from the session, not only from the screen");
});

test("Dismiss collapses the note the same way before it is removed", async (t) => {
    await withNote(t);
    await click($(".fp-note-x"));
    assert.equal(leavingSlots(), 1);
    assert.deepEqual(notes(), [noteFor("keys.json")]);
    await tick(t, 1_000);
    assert.deepEqual(notes(), []);
});

test("the pointer over the note holds it, and 4 s at least are left after", async (t) => {
    await withNote(t);
    await tick(t, 9_000);
    const card = $(".fp-act-info");
    dom_(card, "pointerenter");
    await tick(t, 60_000);
    assert.equal(leavingSlots(), 0, "held");
    dom_(card, "pointerleave");
    await tick(t, 3_900);
    assert.equal(leavingSlots(), 0, "4 s are left, not the 1 s there was");
    await tick(t, 100);
    assert.equal(leavingSlots(), 1);
});

test("a hold early in the note's time takes nothing from what was left", async (t) => {
    await withNote(t);
    await tick(t, 1_000);
    dom_($(".fp-act-info"), "pointerenter");
    await tick(t, 60_000);
    dom_($(".fp-act-info"), "pointerleave");
    await tick(t, 8_900);
    assert.equal(leavingSlots(), 0);
    await tick(t, 100);
    assert.equal(leavingSlots(), 1);
});

test("focus in the note holds it, the pointer leaving meanwhile included, and 4 s are left after", async (t) => {
    await withNote(t);
    await tick(t, 9_000);
    const card = $(".fp-act-info"), x = $(".fp-note-x");
    dom_(x, "focusin");
    dom_(card, "pointerenter");
    dom_(card, "pointerleave");
    dom_(x, "focusout", { relatedTarget: card });
    await tick(t, 60_000);
    assert.equal(leavingSlots(), 0, "held by focus");
    dom_(x, "focusout", { relatedTarget: null });
    await tick(t, 3_900);
    assert.equal(leavingSlots(), 0);
    await tick(t, 100);
    assert.equal(leavingSlots(), 1);
});

test("a collapse that expiry started finishes though the pointer and focus arrive", async (t) => {
    await withNote(t);
    await tick(t, 10_000);
    dom_($(".fp-act-info"), "pointerenter");
    dom_($(".fp-note-x"), "focusin");
    await tick(t, 1_000);
    assert.deepEqual(notes(), []);
});

test("Dismiss with the focus on it gives the focus to a row", async (t) => {
    await withNote(t);
    $(".fp-note-x").focus();
    await click($(".fp-note-x"));
    assert.ok(document.activeElement.matches(".fp-body [data-sel]"), document.activeElement.outerHTML);
});

test("a hidden document holds the note", async (t) => {
    await withNote(t);
    const visibility = visibilityOf(t);
    await tick(t, 6_000);
    await visibility("hidden");
    await tick(t, 60_000);
    assert.equal(leavingSlots(), 0);
    await visibility("visible");
    await tick(t, 3_900);
    assert.equal(leavingSlots(), 0);
    await tick(t, 100);
    assert.equal(leavingSlots(), 1, "the time goes on from where it stopped");
});

test("a card that is not drawn holds the note, and the time goes on once it is", async (t) => {
    const watching = new Set();
    stub(t, globalThis, "IntersectionObserver", class {
        constructor(cb) { this.cb = cb; }
        observe(el) { this.el = el; watching.add(this); }
        disconnect() { watching.delete(this); }
    });
    const drawn = async (isIntersecting) => { for (const w of watching) w.cb([{ target: w.el, isIntersecting }]); await gone(); };
    await withNote(t);
    assert.equal(watching.size, 1);
    await tick(t, 60_000);
    assert.equal(leavingSlots(), 0, "not said to be drawn yet");
    await drawn(true);
    await tick(t, 6_000);
    await drawn(false);
    await tick(t, 60_000);
    assert.equal(leavingSlots(), 0);
    await drawn(true);
    await tick(t, 3_900);
    assert.equal(leavingSlots(), 0);
    await tick(t, 100);
    assert.equal(leavingSlots(), 1, "the time goes on from where it stopped");
    await tick(t, 1_000);
    assert.equal(watching.size, 0, "nothing is watched after the card has gone");
});

test("a note raised with the panel closed, and one seen before it closed, have their full time on opening", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
    await panel({ rt: reads(), tree: SECRETS() });
    const held = holdReads();
    await item("agent/keys.json", "Download");
    unmountAll();
    held.release();
    await until(() => saved.length);
    await tick(t, 60_000);
    await remount(t);
    await tick(t, 9_900);
    assert.equal(leavingSlots(), 0);
    unmountAll();
    await remount(t);
    await tick(t, 9_900);
    assert.equal(leavingSlots(), 0, "the time started again");
    await tick(t, 100);
    assert.equal(leavingSlots(), 1);
});

test("two notes expire each on its own", async (t) => {
    await withNote(t);
    await tick(t, 4_000);
    // A new Download clears the notes there are, so the second is raised by two reads that were out at once.
    unmountAll();
    saved = [];
    await panel({ rt: reads(), tree: SECRETS() });
    await tick(t, A.LIVE_REGION_DELAY_MS);
    const gates = [];
    const real = store.send.bind(store);
    store.send = async (c, o) => { if (c.type === "files.read") await new Promise((r) => gates.push(r)); return real(c, o); };
    await item("agent/keys.json", "Download");
    await item("agent/more.json", "Download");
    gates[0]();
    await until(() => saved.length === 1);
    await gone();
    await tick(t, 4_000);
    gates[1]();
    await until(() => saved.length === 2);
    await gone();
    assert.equal(notes().length, 2);
    await tick(t, 6_000);
    assert.equal(leavingSlots(), 1, "the first only");
    await tick(t, 1_000);
    assert.deepEqual(notes(), [noteFor("more.json")]);
    await tick(t, 2_900);
    assert.equal(leavingSlots(), 0, "the second kept its own time");
    await tick(t, 100);
    assert.equal(leavingSlots(), 1);
});

test("with motion reduced the note is removed at the same time, with no leaving state", async (t) => {
    stub(t, globalThis, "matchMedia", (q) => ({ matches: q.includes("reduced-motion"), addEventListener() {}, removeEventListener() {} }));
    await withNote(t);
    await tick(t, 9_900);
    assert.deepEqual(notes(), [noteFor("keys.json")]);
    // No redraw between the tick and the look, so a leaving state would be seen.
    t.mock.timers.tick(100);
    await flush();
    assert.equal(leavingSlots(), 0);
    assert.deepEqual(notes(), []);
});

test("a note whose panel closes during its collapse does not come back", async (t) => {
    await withNote(t);
    await tick(t, 10_000);
    assert.equal(leavingSlots(), 1);
    unmountAll();
    await remount(t);
    assert.deepEqual(notes(), []);
});

test("a refusal does not expire and has no card", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
    await panel({ rt: reads(), tree: SECRETS() });
    await tick(t, A.LIVE_REGION_DELAY_MS);
    host.handlers["files.read"] = () => ({ ok: false, error: { code: "conflict", message: "no" } });
    await item("agent/keys.json", "Download");
    await gone();
    await tick(t, 60_000);
    assert.deepEqual(notes(), [READ_SENTENCE.unavailable]);
    assert.equal(cardSlots().length, 0);
    assert.equal($(".fp-act-note").className, "fp-path-err fp-act-note");
});

test("closing the panel leaves no timer and no visibility listener of the note's", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
    // The note's own timer is the one of its full time; what the mocked clock still holds of those is counted here.
    const live = new Set();
    const set = globalThis.setTimeout, clear = globalThis.clearTimeout;
    globalThis.setTimeout = (fn, ms, ...a) => { const id = set((...b) => { live.delete(id); fn(...b); }, ms, ...a); if (ms === A.SAVED_NOTE_MS) live.add(id); return id; };
    globalThis.clearTimeout = (id) => { live.delete(id); clear(id); };
    t.after(() => { globalThis.setTimeout = set; globalThis.clearTimeout = clear; });
    const listening = new Set();
    const add = document.addEventListener, remove = document.removeEventListener;
    document.addEventListener = function (type, fn, o) { if (type === "visibilitychange") listening.add(fn); return add.call(this, type, fn, o); };
    document.removeEventListener = function (type, fn, o) { if (type === "visibilitychange") listening.delete(fn); return remove.call(this, type, fn, o); };
    t.after(() => { delete document.addEventListener; delete document.removeEventListener; });
    await panel({ rt: reads(), tree: SECRETS() });
    await tick(t, A.LIVE_REGION_DELAY_MS);
    await save("agent/keys.json");
    assert.equal(live.size, 1, "the note's clock runs");
    assert.equal(listening.size, 1);
    unmountAll();
    await flush();
    assert.equal(live.size, 0);
    assert.equal(listening.size, 0);
});

test("a saved note made not to expire is still there long after the time one leaves at", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
    const el = document.body.appendChild(document.createElement("div"));
    panels.push(el);
    let dismissed = 0;
    render(h(A.SavedNote, { name: "out.json", sentence: A.MASKED_SAYS, expires: false, onDismiss: () => dismissed++ }), el);
    await tick(t, A.SAVED_NOTE_MS);
    assert.equal(leavingSlots(), 0, "not collapsing");
    await tick(t, 60_000);
    assert.deepEqual(notes(), [noteFor("out.json")]);
    assert.equal(leavingSlots(), 0);
    assert.equal(dismissed, 0);
});

test("a second press of the x while the note collapses does not start the collapse again", async (t) => {
    // jsdom has no Web Animations: stand one in and keep what would shut the card's box.
    const collapses = [], proto = dom.window.HTMLElement.prototype;
    // The shutting one ends invisible; the box has no height here, so height cannot tell it from the opening.
    proto.animate = (frames) => { if (frames.at(-1).opacity === 0) collapses.push(frames); };
    t.after(() => { delete proto.animate; });
    await withNote(t);
    await click($(".fp-note-x"));
    assert.equal(leavingSlots(), 1);
    assert.equal(collapses.length, 1);
    await tick(t, 100);
    await click($(".fp-note-x"));
    assert.equal(collapses.length, 1, "it goes on shutting, not from the start");
    await tick(t, 1_000);
    assert.deepEqual(notes(), []);
});

test("told twice at once whether the note is drawn, the panel goes by the later answer", async (t) => {
    let report;
    stub(t, globalThis, "IntersectionObserver", class {
        constructor(cb) { report = async (...seen) => { cb(seen.map((isIntersecting) => ({ isIntersecting }))); await gone(); }; }
        observe() {}
        disconnect() {}
    });
    await withNote(t);
    await report(true, false);
    await tick(t, 60_000);
    assert.equal(leavingSlots(), 0, "last said not drawn: held");
    await report(false, true);
    await tick(t, A.SAVED_NOTE_MS);
    assert.equal(leavingSlots(), 1, "last said drawn: its time runs");
});

test("closing a note while the focus is elsewhere leaves the focus where it was", async (t) => {
    await withNote(t);
    const elsewhere = document.body.appendChild(document.createElement("input"));
    elsewhere.focus();
    sameNode(document.activeElement, elsewhere);
    await click($(".fp-note-x"));
    assert.equal(leavingSlots(), 1, "closing");
    sameNode(document.activeElement, elsewhere);
});

// --- download: the saved note is announced ---

const region = () => $('.fp [role="status"][aria-live="polite"]');

test("the live region is in the panel, empty, before a Download, and the note appears inside that same element", async (t) => {
    await panel({ rt: reads(), tree: SECRETS() });
    const before = region();
    assert.ok(before);
    assert.equal(before.childNodes.length, 0, "empty, text nodes included");
    assert.equal(before.getAttribute("aria-atomic"), "false");
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
    await save("agent/keys.json");
    sameNode(region(), before, "the same node");
    assert.equal(before.textContent, noteFor("keys.json"));
    await tick(t, 9_900);
    assert.equal(leavingSlots(), 0, "none of its time had run before it was there");
});

test("a note waiting when the panel opens is put into the region after it has mounted, and its time starts there", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
    await panel({ rt: reads(), tree: SECRETS() });
    const held = holdReads();
    await item("agent/keys.json", "Download");
    unmountAll();
    held.release();
    await until(() => saved.length);
    await flush();
    root = await mount();
    const at = region();
    assert.ok(at);
    assert.equal(at.textContent, "", "the region first, alone");
    await tick(t, A.LIVE_REGION_DELAY_MS);
    sameNode(region(), at);
    assert.equal(at.textContent, noteFor("keys.json"));
    await tick(t, 9_900);
    assert.equal(leavingSlots(), 0, "the wait for the region took nothing from its time");
    await tick(t, 100);
    assert.equal(leavingSlots(), 1);
});
