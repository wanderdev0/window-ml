// files-panel.test.mjs — the files panel (src/chat/files-panel.tsx) over the client store and the fake host: when a folder is
// asked for, what a row shows, what a `files-changed` hint re-lists, and what the session menu's Files row says. The panel is a
// plain file tree first; the annotations (hidden, the model's name) are checked as a layer on top of it
// (docs/spec/FILE_ATTACHMENTS.md, "The files panel" and "The file browser shows the mounts").
import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";
import { ChatStore } from "../src/chat/chat-store.ts";
import { FakeHost } from "../src/chat/fake-host.ts";
import { SESSION_CONTRACT_VERSION } from "../src/session/session-host.ts";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event, ShadowRoot: dom.window.ShadowRoot });
const { h, render } = createRequire(import.meta.url)("preact");
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
// An effect runs after paint, which jsdom's `requestAnimationFrame` puts a frame away.
const frame = () => new Promise((r) => setTimeout(r, 60));
// Wait for something an effect does: it runs a jsdom frame (~16 ms) after the render that asked for it, so a fixed number of
// `flush` ticks (~1 ms each) is a race against that frame. Polls, with a cap, so a miss fails on its own assertion.
async function until(done, cap = 400) { for (let i = 0; i < cap && !done(); i++) await flush(1); }

let FilesPanel, filesLabel, filesButtonShown, filesOpen, loadFilesOpen, setFilesOpen, FILES_OPEN_KEY, cursorTip, filesMode, FILES_MODE_KEY, fileKindOf, parsePath;
before(async () => {
    ({ FilesPanel, filesLabel, filesButtonShown, filesOpen, loadFilesOpen, setFilesOpen, FILES_OPEN_KEY } = await import("../src/chat/files-panel.tsx"));
    ({ cursorTip } = await import("../src/sidebar/ui-kit.tsx"));
    ({ filesMode, FILES_MODE_KEY } = await import("../src/chat/files-panel.tsx"));
    ({ fileKindOf } = await import("../src/chat/files-kinds.tsx"));
    ({ parsePath } = await import("../src/chat/files-path.tsx"));
});

const KEY = "r:aaaa0001";
const runtime = { id: "r", name: "r", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true }, grants: [{ scope: "view" }, { scope: "drive" }] };
const summary = { id: { runtime: "r", hash: "aaaa0001" }, kind: "agent", status: "running", task: "t", createdTs: 1000, lastTs: 1000, pendingApprovals: 0, saved: true };
const file = (name, over = {}) => ({ name, size: 100, mtimeMs: 1795100000000, ...over });
const dir = (name, children, over = {}) => ({ name, children, ...over });

let host, store, root;
const listed = () => host.commands.filter((c) => c.type === "files.list" && c.limit !== 1).map((c) => `${c.path}${c.cursor ? "@" + c.cursor : ""}`);
async function setup(tree, pageSize, rt = runtime) {
    host = new FakeHost({ runtimes: [rt], sessions: [{ summary }] });
    if (pageSize) host.filesPageSize = pageSize;
    host.setFiles(KEY, tree);
    store = new ChatStore(host);
    store.start();
    await flush();
    store.open(KEY);
    await flush();
    if (root) render(null, root);   // the last test's panel, which would otherwise still answer a "go to"
    root = document.createElement("div");
    document.body.innerHTML = "";
    document.body.appendChild(root);
    // what the page does with a `files-changed` hint the host delivers on the subscription: the store reacts to it
    return store;
}
const mountPanel = async () => { render(h(FilesPanel, { store, sessionKey: KEY, narrow: false }), root); await frame(); await flush(); };
const rows = () => [...root.querySelectorAll(".fp-row")];
const rowOf = (label) => rows().find((r) => r.querySelector(".fp-name")?.textContent === label);
const click = async (el) => { assert.ok(el, `no such row in: ${root.innerHTML.slice(0, 400)}`); el.dispatchEvent(new dom.window.Event("click", { bubbles: true })); await flush(); };
/** Open a row or tile the way a person does: a click (which selects), then the double click. */
const openRow = async (el) => { await click(el); el.dispatchEvent(new dom.window.Event("dblclick", { bubbles: true })); await flush(); };
const prefs = (init = {}) => { const m = new Map(Object.entries(init)); return { get: (k) => m.get(k), set: (k, v) => m.set(k, v), m }; };
const TREE = [
    // `sub` holds two entries: a folder of one under `attached/` is drawn as its file (the section on handle folders, below)
    dir("attached", [file("a.txt"), file("b.txt"), file("c.txt"), dir("sub", [file("deep.txt"), dir("empty", [])])]),
    dir("agent", []),
];

// --- whether the panel is open: closed by default, remembered per device, never moved by an attach ---

beforeEach(() => { filesOpen.value = false; filesMode.value = "tree"; });

test("the panel is closed by default", () => {
    loadFilesOpen(prefs());
    assert.equal(filesOpen.value, false);
});

test("open state survives a reload: the remembered key is read back, and a change is written", () => {
    const p = prefs({ [FILES_OPEN_KEY]: true });
    loadFilesOpen(p);
    assert.equal(filesOpen.value, true, "a reload reads the remembered state");
    setFilesOpen(false);
    assert.equal(p.m.get(FILES_OPEN_KEY), false);
    loadFilesOpen(prefs({ [FILES_OPEN_KEY]: false }));
    assert.equal(filesOpen.value, false);
});

const countText = () => filesLabel(store.filesCount.value.get(KEY)).text;

test("an attach moves the count the Files row says and does not open the panel", async () => {
    await setup(TREE);
    loadFilesOpen(prefs());
    await until(() => filesButtonShown(store, KEY));
    assert.equal(countText(), "4 files");
    host.setFiles(KEY, [TREE[0].children ? dir("attached", [...TREE[0].children, file("new.txt")]) : TREE[0], TREE[1]]);
    store.filesChanged(KEY);
    await until(() => countText() === "5 files");
    assert.equal(countText(), "5 files", "the count moved");
    assert.equal(filesOpen.value, false, "and the panel stayed shut");
});

// --- the Files row: with the agent's count absent it never presents `attached` as the total ---

test("with `agent` absent the row's detail says \"N attached files\"; with it, the total", async () => {
    await setup(TREE);
    host.filesCountsAgent = false;
    await store.refreshFilesCount(KEY);
    assert.equal(countText(), "4 attached files");
    host.filesCountsAgent = true;
    host.setFiles(KEY, [TREE[0], dir("agent", [file("out.json"), file("o2.json")])]);
    await store.refreshFilesCount(KEY);
    assert.equal(countText(), "6 files", "4 attached and 2 made by runs");
});

test("a runtime that does not list files offers no Files row", async () => {
    await setup(TREE);
    host.filesListed = false;
    await store.refreshFilesCount(KEY);
    assert.equal(filesButtonShown(store, KEY), false);
});

const hover = (el) => { for (const t of ["pointermove", "PointerMove"]) el.dispatchEvent(new dom.window.Event(t, { bubbles: true })); };

// --- listing: lazy, paged ---

test("a directory is fetched only when it is opened, once, and again after it was closed", async () => {
    await setup(TREE);
    await mountPanel();
    assert.deepEqual(listed(), [""], "only the root while nothing is open");
    assert.deepEqual(rows().map((r) => r.querySelector(".fp-name").textContent), ["attached", "agent"]);
    await openRow(rowOf("attached"));
    assert.deepEqual(listed(), ["", "attached"]);
    await openRow(rowOf("attached"));   // close
    sameNode(rowOf("a.txt"), undefined, "a closed folder holds nothing");
    await openRow(rowOf("attached"));
    assert.deepEqual(listed(), ["", "attached", "attached"], "reopening asks again, so what it shows is not stale");
});

test("`next` fetches the next page, from a \"more\" row", async () => {
    await setup(TREE);
    host.filesPageSize = 2;
    await mountPanel();
    await openRow(rowOf("attached"));
    assert.deepEqual(rows().map((r) => r.querySelector(".fp-name").textContent), ["attached", "a.txt", "b.txt", "agent"]);
    const more = root.querySelector(".fp-more");
    assert.ok(more, "a more row");
    await click(more);
    assert.deepEqual(listed(), ["", "attached", "attached@2"]);
    assert.deepEqual(rows().map((r) => r.querySelector(".fp-name").textContent), ["attached", "a.txt", "b.txt", "c.txt", "sub", "agent"]);
    sameNode(root.querySelector(".fp-more"), null, "none on the last page");
});

// --- rows ---

test("a hidden entry shows its name, a hidden mark, its size and time, and nothing to preview", async () => {
    await setup([dir("attached", [file("keys.env", { hidden: true, size: 2048 })]), dir("agent", [])]);
    await mountPanel();
    await openRow(rowOf("attached"));
    const r = rowOf("keys.env");
    assert.ok(r.querySelector(".fp-hidden"), "the hidden mark");
    assert.equal(r.querySelector(".fp-hidden").getAttribute("aria-label"), "Hidden", "named, not only drawn");
    assert.equal(r.querySelector(".fp-size").textContent, "2.00 KiB");
    assert.ok(r.querySelector(".fp-time").textContent.length > 0);
    assert.equal(r.tagName, "DIV", "a file row is not a button: there is nothing to open");
    sameNode(root.querySelector("img, pre, iframe"), null, "no preview");
});

test("two entries with one shown label are two rows, each with its own size", async () => {
    await setup([dir("attached", [file("data.csv", { size: 10 }), file("data.csv", { size: 3000 })]), dir("agent", [])]);
    await mountPanel();
    await openRow(rowOf("attached"));
    const same = rows().filter((r) => r.querySelector(".fp-name").textContent === "data.csv");
    assert.equal(same.length, 2);
    assert.deepEqual(same.map((r) => r.querySelector(".fp-size").textContent), ["10 B", "2.93 KiB"]);
});

test("a folder whose shown name is shared is not openable and says why; a file of that name needs nothing", async () => {
    await setup([dir("attached", [dir("old", []), dir("old", [])]), dir("agent", [])]);
    await mountPanel();
    await openRow(rowOf("attached"));
    const olds = rows().filter((r) => r.querySelector(".fp-name").textContent === "old");
    assert.equal(olds.length, 2);
    for (const o of olds) { assert.equal(o.getAttribute("aria-disabled"), "true"); assert.notEqual(o.tagName, "BUTTON"); }
    await openRow(olds[0]);
    assert.deepEqual(listed(), ["", "attached"], "never asked for through the shared name");
    cursorTip.value = null;
    hover(olds[0]);
    assert.equal(cursorTip.value?.text, "Two entries share this name");
});

test("a row shows `realName` when there is one and carries the annotation; without it the masked name, no annotation", async () => {
    await setup([dir("attached", [file("upload-1.txt", { realName: "quarterly report.txt" }), file("plain.txt")]), dir("agent", [])]);
    await mountPanel();
    await openRow(rowOf("attached"));
    const r = rowOf("quarterly report.txt");
    assert.ok(r, "the stored name is shown");
    sameNode(rowOf("upload-1.txt"), undefined);
    const note = r.querySelector(".fp-sees");
    assert.equal(note.getAttribute("aria-label"), "The model sees this as upload-1.txt");
    cursorTip.value = null;
    hover(note);
    assert.equal(cursorTip.value?.text, "The model sees this as upload-1.txt");
    assert.equal(rowOf("plain.txt").querySelector(".fp-notes").children.length, 0, "a row with no annotation is a plain row");
});

test("an empty folder says so, and a failed listing says why where the rows would be", async () => {
    await setup(TREE);
    await mountPanel();
    await openRow(rowOf("agent"));
    assert.match(root.textContent, /Nothing here yet/);
    host.handlers["files.list"] = (c) => (c.path === "attached" ? { ok: false, error: { code: "unavailable", message: "the runtime is unreachable" } } : undefined);
    await openRow(rowOf("attached"));
    assert.match(root.querySelector(".fp-error").textContent, /unreachable/);
});

// --- a `files-changed` hint ---

test("a hint naming an open folder re-lists it; one naming a closed folder does not; with no `dirs` every open one is re-listed", async () => {
    await setup(TREE);
    await mountPanel();
    await openRow(rowOf("attached"));
    await openRow(rowOf("agent"));
    const before = listed().length;
    store.filesChanged(KEY, { dirs: ["attached"] });
    await flush();
    assert.deepEqual(listed().slice(before), ["attached"], "the named open folder");
    const b2 = listed().length;
    store.filesChanged(KEY, { dirs: ["attached/sub"] });
    await flush();
    assert.deepEqual(listed().slice(b2), [], "a closed folder is left alone");
    const b3 = listed().length;
    store.filesChanged(KEY, {});
    await flush();
    assert.deepEqual(listed().slice(b3).sort(), ["", "agent", "attached"], "every open folder, the root included");
});

test("the hint arrives over the host's subscription and reaches the store through the feed; the panel shows what changed", async () => {
    await setup(TREE);
    await mountPanel();
    await openRow(rowOf("attached"));
    host.setFiles(KEY, [dir("attached", [file("a.txt"), file("fresh.txt")]), dir("agent", [])]);
    host.filesChanged(KEY, ["attached"]);
    await flush();
    assert.ok(rowOf("fresh.txt"), "listed again");
});

test("a re-list keeps as many pages as were showing", async () => {
    await setup(TREE);
    host.filesPageSize = 2;
    await mountPanel();
    await openRow(rowOf("attached"));
    await click(root.querySelector(".fp-more"));
    assert.ok(rowOf("sub"));
    store.filesChanged(KEY, { dirs: ["attached"] });
    await flush();
    assert.ok(rowOf("sub"), "the second page is read back, so the list does not shrink under the person");
});

test("the read-only mark shows only where a row differs from its folder", async () => {
    const ro = (n) => ({ ...n, readonly: true, ...(n.children ? { children: n.children.map(ro) } : {}) });
    await setup([ro(dir("attached", [dir("3fa91c2", [file("report.pdf")])])), dir("agent", [file("mine.txt"), file("pinned.txt", { readonly: true })])]);
    await mountPanel();
    await openRow(rowOf("attached"));
    await openRow(rowOf("agent"));
    assert.ok(rowOf("attached").querySelector(".fp-ro"), "attached/ differs from the root, which is writable");
    sameNode(rowOf("report.pdf").querySelector(".fp-ro"), null, "a file inside a read-only folder says nothing more, drawn as its handle folder's one row");
    sameNode(rowOf("mine.txt").querySelector(".fp-ro"), null);
    assert.ok(rowOf("pinned.txt").querySelector(".fp-ro"), "a read-only file in a writable folder is marked");
});

test("a folder row's size cell is empty", async () => {
    await setup(TREE);
    await mountPanel();
    assert.equal(rowOf("attached").querySelector(".fp-size").textContent, "");
});

// --- the row menu: what fileAction offers, and the stored path the panel builds for it ---

const { fileAction, showWords } = await import("../src/chat/files-menu.tsx");
const entry = (over = {}) => ({ name: "n", kind: "file", size: 1, mtimeMs: 1, hidden: false, readonly: false, ...over });

test("fileAction: no detail, no stored path, or a glob character in any segment: none", () => {
    assert.equal(fileAction(entry(), "agent/a.txt", false), null, "a hub listing");
    assert.equal(fileAction(entry(), null, true), null, "a parent's stored path was not known");
    assert.equal(fileAction(entry(), "", true), null, "the root itself");
    for (const stored of ["agent/a*.txt", "agent/a?.txt", "agent/[x]/a.txt", "a*/b.txt", "agent/a[.txt"]) assert.equal(fileAction(entry(), stored, true), null, stored);
    assert.deepEqual(fileAction(entry({ name: "ok" }), "agent/a.b-c d.txt", true), { kind: "hide", source: "/files/agent/a.b-c d.txt" }, "positive control: other characters are literal");
});

test("fileAction: a shown row hides its stored path; a hidden one removes its rule, shows a file, and offers a directory nothing", () => {
    assert.deepEqual(fileAction(entry(), "agent/a.txt", true), { kind: "hide", source: "/files/agent/a.txt" });
    assert.deepEqual(fileAction(entry({ kind: "dir" }), "agent/d", true), { kind: "hide", source: "/files/agent/d" });
    const hidden = (over) => entry({ hidden: true, ...over });
    assert.deepEqual(fileAction(hidden({ unhide: "remove", hiddenBy: "pol-9" }), "agent/a.txt", true), { kind: "remove", id: "pol-9" });
    assert.deepEqual(fileAction(hidden({ unhide: "remove", hiddenBy: "pol-9", kind: "dir" }), "agent/d", true), { kind: "remove", id: "pol-9" }, "the rule on exactly the folder is removable");
    assert.deepEqual(fileAction(hidden({ unhide: "show", hiddenBy: "default:dotenv" }), "agent/.env", true), { kind: "show", source: "/files/agent/.env" });
    assert.equal(fileAction(hidden({ unhide: "show", hiddenBy: "pol-1", kind: "dir" }), "agent/d", true), null, "a show releases the row and nothing under it");
    assert.equal(fileAction(hidden({}), "agent/a.txt", true), null, "the runtime did not say which rule");
    assert.equal(fileAction(hidden({ unhide: "remove" }), "agent/a.txt", true), null, "a removal with no rule id");
    assert.equal(fileAction(hidden({ unhide: "delete", hiddenBy: "x" }), "agent/a.txt", true), null);
});

test("showWords: a folder's wording does not claim only the folder", () => {
    assert.equal(showWords(entry(), "a.txt"), "The model can read a.txt from its next cell.");
    const d = showWords(entry({ kind: "dir" }), "docs");
    assert.match(d, /everything in it that no other rule hides/);
    assert.match(d, /^The model can read docs and everything in it/);
});

/** The `⋮` button of the row labelled `label`, among rows that have a menu. */
const menuBtn = (label) => [...root.querySelectorAll(".fp-row-wrap")].find((w) => w.querySelector(".fp-name")?.textContent === label)?.querySelector(".fp-more-btn");

test("the panel builds a subfolder's stored path from realName: the hide it sends names the stored folder and file", async () => {
    await setup([dir("attached", [dir("up-1", [file("x.txt"), file("y.txt")], { realName: "real dir" })]), dir("agent", [])]);
    await mountPanel();
    await openRow(rowOf("attached"));
    assert.ok(menuBtn("real dir"), "the folder row has a menu");
    await openRow(rowOf("real dir"));
    assert.deepEqual(listed(), ["", "attached", "attached/up-1"], "listed by the shown path");
    await click(menuBtn("x.txt"));
    await click(root.querySelector(".fp-menu [role=menuitem]") ?? [...root.querySelectorAll(".fp-menu *")].find((n) => /Hide from the model/.test(n.textContent)));
    const sent = host.commands.filter((c) => c.type === "policy.files");
    assert.deepEqual(sent.map((c) => [c.op, c.effect, c.source, c.scope]), [["add", "hide", "/files/attached/real dir/x.txt", "session"]]);
});

test("with the host listing as for a hub client (no detail), no row has a menu, and the page carries no detail", async () => {
    await setup(TREE);
    host.filesDetail = false;
    await mountPanel();
    await openRow(rowOf("attached"));
    await openRow(rowOf("sub"));
    const page = await host.send({ type: "files.list", session: { runtime: "r", hash: "aaaa0001" }, path: "attached" });
    assert.equal("detail" in page.data, false);
    assert.equal(root.querySelectorAll(".fp-more-btn").length, 0);
    assert.ok(rowOf("deep.txt"), "positive control: the rows are there");
    host.filesDetail = true;
    host.filesChanged(KEY);
    await flush();
    assert.ok(root.querySelectorAll(".fp-more-btn").length > 0, "the same tree with detail offers menus");
});

// --- a one-file handle folder is drawn as its file (`only`) ---

/** `attached/` as the reader lays it out: a folder per handle, each holding one file, and one folder holding two. */
const HANDLES = () => [
    dir("attached", [
        dir("3fa91c2", [file("report.pdf", { size: 4000 })]),
        dir("9b20e11", [file("upload-1.txt", { realName: "quarterly report.txt", size: 880 })]),
        dir("c41d7a0", [file("one.txt"), file("two.txt")]),
    ].map((n) => ({ ...n, readonly: true }))),
    dir("agent", []),
];

test("a one-file handle folder is one row: the file's label, the handle dim after it, the file's size; never listed as a folder", async () => {
    await setup(HANDLES());
    await mountPanel();
    await openRow(rowOf("attached"));
    const report = rowOf("report.pdf");
    assert.ok(report, "the file's row");
    assert.equal(report.querySelector(".fp-handle")?.textContent, "3fa91c2");
    assert.equal(report.querySelector(".fp-size").textContent, "3.91 KiB");
    assert.equal(report.tagName, "DIV", "a file's row, not a folder's button");
    sameNode(rowOf("3fa91c2"), undefined, "no folder row for it");
    assert.ok(rowOf("quarterly report.txt")?.querySelector(".fp-sees"), "the file's stored name and the model's name, as any file row");
    assert.ok(rowOf("c41d7a0")?.matches("button.fp-dir"), "a folder of two stays a folder");
    assert.deepEqual(listed(), ["", "attached"], "no handle folder was listed");
});

test("a one-file handle folder's menu acts on the file's stored path", async () => {
    await setup(HANDLES());
    await mountPanel();
    await openRow(rowOf("attached"));
    await click(menuBtn("quarterly report.txt"));
    await click([...root.querySelectorAll(".fp-menu *")].find((n) => /Hide from the model/.test(n.textContent)));
    const sent = host.commands.filter((c) => c.type === "policy.files");
    assert.deepEqual(sent.map((c) => [c.op, c.effect, c.source, c.scope]), [["add", "hide", "/files/attached/9b20e11/quarterly report.txt", "session"]]);
});

test("UPGRADE: a runtime from before `only` lists handle folders as folders, and the panel opens them as before", async () => {
    await setup(HANDLES());
    host.filesOnly = false;
    await mountPanel();
    await openRow(rowOf("attached"));
    sameNode(rowOf("report.pdf"), undefined);
    sameNode(root.querySelector(".fp-handle"), null);
    await openRow(rowOf("3fa91c2"));
    assert.ok(rowOf("report.pdf"), "the file, inside its opened folder");
    assert.deepEqual(listed(), ["", "attached", "attached/3fa91c2"]);
});

test("UPGRADE: a handle folder an older build hid by a rule on exactly its path stays a folder, and its menu removes that rule", async () => {
    // `approve` is the scope `policy.files` needs: the rule is made, then removed, for real
    await setup(HANDLES(), undefined, { ...runtime, grants: [...runtime.grants, { scope: "approve" }] });
    const session = { runtime: "r", hash: "aaaa0001" };
    const added = await host.send({ type: "policy.files", session, op: "add", effect: "hide", source: "/files/attached/3fa91c2", scope: "session" });
    assert.equal(added.ok, true, "the older build's rule is stored");
    await mountPanel();
    await openRow(rowOf("attached"));
    assert.ok(rowOf("3fa91c2")?.matches("button.fp-dir"), "drawn as the folder its rule is on");
    assert.ok(rowOf("3fa91c2").querySelector(".fp-hidden"), "marked hidden");
    sameNode(rowOf("report.pdf"), undefined, "not drawn as its file while the folder's rule stands");
    assert.ok(rowOf("quarterly report.txt"), "positive control: an unruled handle folder is still one row");
    await click(menuBtn("3fa91c2"));
    await click([...root.querySelectorAll(".fp-menu *")].find((n) => /Show to the model/.test(n.textContent)));
    const show = async () => { await frame(); await flush(); return [...document.querySelectorAll(".chat-dialog button")].find((b) => b.textContent === "Show"); };
    await click(await show());
    await click(await show());
    const sent = host.commands.filter((c) => c.type === "policy.files" && c.op === "remove");
    assert.deepEqual(sent.map((c) => [c.id, c.confirm === true]), [[added.data.id, false], [added.data.id, true]], "the folder's own rule, removed after the confirm");
    await flush();
    assert.ok(rowOf("report.pdf"), "with the rule gone the folder is drawn as its file");
    sameNode(rowOf("report.pdf").querySelector(".fp-hidden"), null, "and shown");
});

test("an `only` that is not a file is drawn as the folder it is on", async () => {
    const page = { entries: [{ name: "h1", kind: "dir", size: 0, mtimeMs: 1, hidden: false, readonly: true, only: { name: "inner", kind: "dir", size: 0, mtimeMs: 1, hidden: false, readonly: true } }] };
    await setup(HANDLES());
    const { FilesPanelView } = await import("../src/chat/files-panel.tsx");
    render(h(FilesPanelView, { dirs: { "": page } }), root);
    await flush();
    assert.ok(rowOf("h1")?.matches("button.fp-dir"));
    sameNode(rowOf("inner"), undefined);
});

// --- the three views: the tree as before, a list of one folder, a grid of it; the choice is remembered per device ---

const modeBtn = (label) => root.querySelector(`[aria-label="${label} view"]`);
const lnames = () => [...root.querySelectorAll(".fp-lrow .fp-name")].map((n) => n.textContent);
const SORTING = [file("b.txt", { size: 5 }), dir("zdir", []), file("a.txt", { size: 50 }), dir("adir", []), file("c10.txt", { size: 7 }), file("c9.txt", { size: 9 })];

test("the view toggle switches between tree, list and grid, and the choice is written and read back", async () => {
    await setup(TREE);
    const p = prefs();
    loadFilesOpen(p);
    await mountPanel();
    assert.equal(modeBtn("Tree").getAttribute("aria-checked"), "true", "the tree by default");
    assert.ok(root.querySelector(".fp-level"));
    await click(modeBtn("List"));
    assert.ok(root.querySelector(".fp-list"), "a table of the folder");
    sameNode(root.querySelector(".fp-level"), null);
    assert.equal(p.m.get(FILES_MODE_KEY), "list");
    await click(modeBtn("Grid"));
    assert.ok(root.querySelector(".fp-grid"));
    assert.equal(p.m.get(FILES_MODE_KEY), "grid");
    loadFilesOpen(prefs({ [FILES_MODE_KEY]: "list" }));
    assert.equal(filesMode.value, "list", "a reload reads it");
    loadFilesOpen(prefs({ [FILES_MODE_KEY]: "carousel" }));
    assert.equal(filesMode.value, "tree", "a value that is not a view is the tree");
});

test("the list sorts by a header with folders first, reverses on the same header, and says so in aria-sort", async () => {
    await setup(SORTING);
    loadFilesOpen(prefs());
    await mountPanel();
    await click(modeBtn("List"));
    const th = (k) => root.querySelector(`.fp-th-${k}`);
    assert.deepEqual(lnames(), ["adir", "zdir", "a.txt", "b.txt", "c9.txt", "c10.txt"], "by name, folders first, numbers as numbers");
    assert.equal(th("name").getAttribute("aria-sort"), "ascending");
    assert.equal(th("size").getAttribute("aria-sort"), "none");
    await click(th("name").querySelector("button"));
    assert.deepEqual(lnames(), ["zdir", "adir", "c10.txt", "c9.txt", "b.txt", "a.txt"], "reversed, and the folders are still first");
    assert.equal(th("name").getAttribute("aria-sort"), "descending");
    await click(th("size").querySelector("button"));
    assert.deepEqual(lnames().slice(2), ["b.txt", "c10.txt", "c9.txt", "a.txt"], "by size");
    assert.equal(th("size").getAttribute("aria-sort"), "ascending");
    assert.equal(th("name").getAttribute("aria-sort"), "none");
});

test("a folder row of the list opens on a click and on Enter, and the way up goes to the parent", async () => {
    await setup(TREE);
    loadFilesOpen(prefs());
    await mountPanel();
    await click(modeBtn("List"));
    const open = async (name) => { const tr = [...root.querySelectorAll(".fp-lrow")].find((r) => r.querySelector(".fp-name").textContent === name); tr.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); await flush(10); };
    sameNode(root.querySelector(".fp-up"), null, "nothing above the root");
    await openRow([...root.querySelectorAll(".fp-lrow")].find((r) => r.querySelector(".fp-name").textContent === "attached"));
    await flush(10);
    assert.deepEqual(lnames(), ["sub", "a.txt", "b.txt", "c.txt"]);
    await open("sub");
    assert.deepEqual(lnames(), ["empty", "deep.txt"]);
    assert.equal(root.querySelector(".fp-crumb[aria-current=location]").textContent, "sub");
    await click(root.querySelector(".fp-up"));
    assert.deepEqual(lnames(), ["sub", "a.txt", "b.txt", "c.txt"]);
});

test("the list keeps every note and the menu, a shared folder name cannot be opened, and an `only` handle folder is its file", async () => {
    await setup([dir("attached", [dir("h1", [file("keys.env", { hidden: true })])], { readonly: true }), dir("agent", [file("out.json", { realName: "report.json" })]), dir("twin", []), dir("twin", [])]);
    loadFilesOpen(prefs());
    await mountPanel();
    await click(modeBtn("List"));
    const tw = [...root.querySelectorAll(".fp-lrow")].filter((r) => r.querySelector(".fp-name").textContent === "twin");
    assert.equal(tw.length, 2, "two entries, two rows");
    assert.equal(tw[0].getAttribute("aria-disabled"), "true");
    await openRow(tw[0]);
    assert.deepEqual([...root.querySelectorAll(".fp-crumb")].map((c) => c.textContent), ["Files"], "it did not open");
    await openRow([...root.querySelectorAll(".fp-lrow")].find((r) => r.querySelector(".fp-name").textContent === "attached"));
    await flush(10);
    const one = root.querySelector(".fp-lrow");
    assert.equal(one.querySelector(".fp-name").textContent, "keys.env", "a one-file handle folder is its file");
    assert.equal(one.querySelector(".fp-handle").textContent, "h1");
    assert.ok(one.querySelector(".fp-hidden"), "its hidden mark");
    assert.equal(one.classList.contains("fp-file"), true);
});

test("the grid draws a kind icon by extension, never a thumbnail, and the kinds are told apart by name alone", async () => {
    assert.deepEqual(["a.PNG", "b.pdf", "c.csv", "d.py", "e.md", "f.bin", "noext"].map((n) => fileKindOf({ name: n, kind: "file" })), ["image", "pdf", "table", "code", "text", "file", "file"]);
    assert.equal(fileKindOf({ name: "photo.png", kind: "dir" }), "folder", "a folder is a folder whatever it is called");
    await setup([file("x.png"), file("y.pdf"), file("z.csv"), file("run.py"), file("n.txt"), file("blob.bin"), dir("d", [])]);
    loadFilesOpen(prefs());
    await mountPanel();
    await click(modeBtn("Grid"));
    const kindOf = (name) => [...root.querySelectorAll(".fp-tile")].find((t) => t.querySelector(".fp-name").textContent === name).querySelector(".fp-kind-icon").getAttribute("class");
    for (const [n, k] of [["x.png", "image"], ["y.pdf", "pdf"], ["z.csv", "table"], ["run.py", "code"], ["n.txt", "text"], ["blob.bin", "file"], ["d", "folder"]]) {
        assert.match(kindOf(n), new RegExp(`fp-kind-${k}\\b`), `${n} is ${k}`);
    }
    sameNode(root.querySelector(".fp-grid img, .fp-grid canvas"), null, "no thumbnails");
    assert.deepEqual(host.commands.map((c) => c.type).filter((t) => t !== "files.list" && !t.startsWith("session.") && !t.startsWith("policy.")).length, 0);
});

// --- the path bar: breadcrumbs, completions from the keyboard, a missing path in words, Escape, and the tree opening to the path ---

const pbInput = () => root.querySelector(".fp-path-input");
const crumbs = () => [...root.querySelectorAll(".fp-crumb")].map((c) => c.textContent);
const typeInto = async (v) => { const i = pbInput(); i.value = v; i.dispatchEvent(new dom.window.Event("input", { bubbles: true })); await frame(); await flush(8); };
const press = async (k) => { pbInput().dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); await frame(); await flush(8); };
const editPath = async () => { await click(root.querySelector(".fp-path-edit")); await flush(8); };
const opts = () => [...root.querySelectorAll(".fp-path-opt .fp-path-name")].map((n) => n.textContent);
const alertText = () => root.querySelector(".fp-path-err")?.textContent ?? null;

test("breadcrumbs: a root and a segment per folder, and a segment goes back there", async () => {
    await setup(TREE);
    loadFilesOpen(prefs());
    await mountPanel();
    await click(modeBtn("List"));
    assert.deepEqual(crumbs(), ["Files"]);
    await openRow([...root.querySelectorAll(".fp-lrow")].find((r) => r.querySelector(".fp-name").textContent === "attached"));
    await flush(10);
    await openRow([...root.querySelectorAll(".fp-lrow")].find((r) => r.querySelector(".fp-name").textContent === "sub"));
    await flush(10);
    assert.deepEqual(crumbs(), ["Files", "attached", "sub"]);
    assert.equal(root.querySelector(".fp-crumb[aria-current=location]").textContent, "sub");
    await click(root.querySelectorAll(".fp-crumb")[1]);
    await flush(10);
    assert.deepEqual(crumbs(), ["Files", "attached"]);
    assert.deepEqual(lnames(), ["sub", "a.txt", "b.txt", "c.txt"]);
});

test("completions: a case-insensitive prefix of the folders being typed in; Down moves, Tab and Enter on a suggestion complete, Enter on a path goes", async () => {
    await setup([dir("attached", [dir("sub", [dir("deeper", [])]), dir("Sunk", []), file("a.txt")]), dir("agent", []), file("notes.txt")]);
    loadFilesOpen(prefs());
    await mountPanel();
    await click(modeBtn("List"));
    await editPath();
    await typeInto("A");
    assert.deepEqual(opts(), ["attached", "agent"], "folders only, by prefix, whatever the case");
    await typeInto("at");
    assert.deepEqual(opts(), ["attached"]);
    await press("Tab");
    assert.equal(pbInput().value, "attached/", "Tab completes the first suggestion");
    await flush(12);
    assert.deepEqual(opts(), ["sub", "Sunk"], "the folders of the parent being typed, lazily listed");
    await typeInto("attached/su");
    assert.deepEqual(opts(), ["sub", "Sunk"]);
    await press("ArrowDown");
    await press("ArrowDown");
    assert.equal(root.querySelector(".fp-path-opt.on .fp-path-name").textContent, "Sunk");
    assert.equal(pbInput().getAttribute("aria-activedescendant"), "fp-path-opt-1");
    await press("ArrowUp");
    await press("Enter");
    assert.equal(pbInput().value, "attached/sub/", "Enter on a suggestion completes it, and does not go");
    assert.ok(pbInput(), "the field is still open: nothing was gone to");
    await press("Enter");
    sameNode(pbInput(), null, "Enter on a full path goes, and the field closes");
    assert.deepEqual(crumbs(), ["Files", "attached", "sub"]);
    assert.deepEqual(lnames(), ["deeper"]);
});

test("a path that does not exist says so in words, and stays open to be fixed; a file is not a folder; Escape cancels", async () => {
    await setup(TREE);
    loadFilesOpen(prefs());
    await mountPanel();
    await click(modeBtn("List"));
    await editPath();
    await typeInto("attached/nothing");
    await press("Enter");
    assert.equal(alertText(), "No such folder: attached/nothing");
    assert.equal(root.querySelector(".fp-path-err").getAttribute("role"), "alert");
    assert.ok(pbInput(), "the field stays");
    await typeInto("attached/a.txt");
    assert.equal(alertText(), null, "typing clears it");
    await press("Enter");
    assert.match(alertText(), /“a\.txt” is a file, not a folder/);
    await press("Escape");
    sameNode(pbInput(), null, "Escape closes the field");
    assert.equal(alertText(), null);
    assert.deepEqual(crumbs(), ["Files"], "and goes nowhere");
});

test("in the tree, going to a path expands the tree down to it and shows the row", async () => {
    await setup(TREE);
    loadFilesOpen(prefs());
    await mountPanel();
    sameNode(rowOf("deep.txt"), undefined);
    await editPath();
    await typeInto("attached/sub");
    await press("Enter");
    await flush(12);
    assert.equal(root.querySelector('li[data-path="attached/sub"]').getAttribute("aria-expanded"), "true");
    assert.ok(rowOf("deep.txt"), "its contents are listed");
    assert.equal(root.querySelector('li[data-path="attached"]').getAttribute("aria-expanded"), "true", "and so is every folder on the way");
    assert.deepEqual(crumbs(), ["Files", "attached", "sub"]);
});

test("typing a path does not expand the tree: completions are read from a listing of their own", async () => {
    await setup(TREE);
    loadFilesOpen(prefs());
    await mountPanel();
    await editPath();
    await typeInto("attached/");
    assert.ok(opts().includes("sub"));
    assert.equal(root.querySelector('li[data-path="attached"]').getAttribute("aria-expanded"), "false");
});

// --- a typed path names a folder as its row does: the stored name of one whose shown name is masked ---

const MASKED = () => [dir("agent", [dir("h1", [dir("h2", [file("x.txt")], { realName: "deep notes" }), file("y.txt")], { realName: "my notes" }), dir("plain", [])]), dir("attached", [])];

test("a masked folder's completion opens it, and the folders inside it complete too", async () => {
    for (const pageSize of [undefined, 1]) {
        await setup(MASKED(), pageSize);
        loadFilesOpen(prefs());
        await mountPanel();
        await click(modeBtn("List"));
        await editPath();
        await typeInto("agent/my");
        await until(() => opts().length);
        assert.deepEqual(opts(), ["my notes"]);
        await press("Tab");
        assert.equal(pbInput().value, "agent/my notes/");
        await until(() => opts().includes("deep notes"));
        await press("Tab");
        assert.equal(pbInput().value, "agent/my notes/deep notes/");
        await press("Enter");
        await until(() => !pbInput());
        assert.equal(alertText(), null, `pages of ${pageSize ?? "any size"}`);
        assert.deepEqual(crumbs(), ["Files", "agent", "h1", "h2"]);
        await until(() => lnames().length);
        assert.deepEqual(lnames(), ["x.txt"]);
        // A crumb is the shown path, and still goes there.
        await click(root.querySelectorAll(".fp-crumb")[2]);
        await until(() => crumbs().length === 3);
        assert.equal(lnames()[0], "deep notes");
    }
});

test("the page a typed name is found on is the one with the row that shows it, not an earlier row's masked name", async () => {
    await setup([dir("agent", [dir("b", [file("shown-b.txt")], { realName: "c" }), dir("z", [file("stored-b.txt")], { realName: "b" })])], 1);
    loadFilesOpen(prefs());
    await mountPanel();
    await click(modeBtn("List"));
    await editPath();
    await typeInto("agent/b");
    await press("Enter");
    await until(() => !pbInput() || alertText());
    assert.deepEqual([alertText(), crumbs()], [null, ["Files", "agent", "z"]]);
});

test("a typed name is a row's stored name before it is another's shown one, and two rows of one name open neither", async () => {
    await setup([dir("agent", [dir("b", [file("shown-b.txt")], { realName: "c" }), dir("a", [file("stored-b.txt")], { realName: "b" }), dir("t1", [], { realName: "same" }), dir("t2", [], { realName: "same" }), dir("twin", [], { realName: "one" }), dir("twin", [], { realName: "two" })])]);
    loadFilesOpen(prefs());
    await mountPanel();
    await click(modeBtn("List"));
    const goTo = async (p) => { await editPath(); await typeInto(p); await press("Enter"); await until(() => !pbInput() || alertText()); const said = alertText(); if (pbInput()) await press("Escape"); return said; };
    assert.equal(await goTo("agent/b"), null);
    await until(() => lnames().length);
    assert.deepEqual([crumbs(), lnames()], [["Files", "agent", "a"], ["stored-b.txt"]]);
    assert.equal(await goTo("agent/t1"), null, "a shown name no row stores still opens");
    assert.deepEqual(crumbs(), ["Files", "agent", "t1"]);
    await editPath();
    assert.equal(pbInput().value, "agent/same", "the field says its stored name, which another row has too");
    await press("Enter");
    await until(() => !pbInput() || alertText());
    assert.deepEqual([alertText(), crumbs()], [null, ["Files", "agent", "t1"]], "Enter with nothing typed stays all the same");
    assert.equal(await goTo("agent"), null);
    assert.equal(await goTo("agent/same"), "Two entries are named “same”, so it cannot be opened");
    assert.equal(await goTo("agent/one"), "Two entries are named “one”, so it cannot be opened");
    assert.deepEqual(crumbs(), ["Files", "agent"], "and goes nowhere");
});

// Two folders of `agent/`: the one shown to the model as `b` is `c` to the person, and `b` to the person is `z`.
const CROSSED = () => [dir("agent", [dir("b", [dir("in", [file("deep.txt")]), file("of-c.txt")], { realName: "c" }), dir("z", [file("of-b.txt")], { realName: "b" })])];

test("the field opens on the names the rows show, and Enter with nothing typed stays in the folder", async () => {
    for (const mode of ["List", "Tree"]) {
        await setup(CROSSED());
        loadFilesOpen(prefs());
        await mountPanel();
        await click(modeBtn(mode));
        await editPath();
        await typeInto("agent/c");
        await press("Enter");
        await until(() => !pbInput());
        assert.deepEqual(crumbs(), ["Files", "agent", "b"], mode);
        for (const open of [editPath, async () => { await click(root.querySelector(".fp-path")); await flush(8); }]) {
            await open();
            assert.equal(pbInput().value, "agent/c", mode);
            await press("Enter");
            await until(() => !pbInput());
            assert.deepEqual(crumbs(), ["Files", "agent", "b"], `${mode}: Enter stays`);
        }
        await editPath();
        await typeInto(`${pbInput().value}/i`);
        await until(() => opts().length);
        assert.deepEqual(opts(), ["in"], `${mode}: what is appended completes in this folder`);
        await press("Escape");
    }
});

test("listing the open folders again marks every one loading in one change", async () => {
    await setup([dir("agent", [dir("a", [file("f.txt")])])]);
    const { FilesTree } = await import("../src/chat/files-tree.ts");
    const tree = new FilesTree(store, KEY);
    await tree.reveal("agent/a");
    const seen = [], off = tree.dirs.subscribe((m) => seen.push([...m.values()].map((d) => d.loading)));
    seen.length = 0;
    tree.relist();
    assert.deepEqual(seen, [[true, true, true]]);
    off();
});

test("a shown path is paged for by shown names: an earlier row with that stored name does not end the search", async () => {
    await setup([dir("agent", [dir("a", [], { realName: "b" }), dir("b", [file("of-c.txt")], { realName: "c" })])], 1);
    const { FilesTree } = await import("../src/chat/files-tree.ts");
    const tree = new FilesTree(store, KEY);
    assert.deepEqual(await tree.reveal("agent/b"), { ok: true, path: "agent/b" });
    assert.deepEqual(tree.dirs.value.get("agent/b").entries.map((e) => e.name), ["of-c.txt"]);
});

test("a crumb and Back go to the folder they show, not to another whose stored name is that", async () => {
    for (const pageSize of [undefined, 1]) {
        await setup(CROSSED(), pageSize);
        loadFilesOpen(prefs());
        await mountPanel();
        await click(modeBtn("List"));
        const at = `pages of ${pageSize ?? "any size"}`;
        const openNamed = async (name) => { await until(() => lnames().includes(name)); await openRow([...root.querySelectorAll(".fp-lrow")].find((r) => r.querySelector(".fp-name").textContent === name)); };
        const inB = async (how) => {
            await until(() => crumbs().length === 3 && lnames().length);
            assert.deepEqual([crumbs(), lnames()[0]], [["Files", "agent", "b"], "in"], `${at}: ${how}`);
        };
        await openNamed("agent");
        await openNamed("c");
        await inB("by its row");
        await openNamed("in");
        await until(() => crumbs().length === 4);
        await click(root.querySelectorAll(".fp-crumb")[2]);
        await inB("by its crumb");
        await openNamed("in");
        await until(() => crumbs().length === 4);
        await click(document.querySelector('[aria-label="Back"]'));
        await inB("by Back");
    }
});

// --- the path bar only navigates, inside the session's files ---

const REFUSED = ["..", "../x", "/etc", "/", "~", "~/x", "a\\b", "a//b", ".", "./a", "attached/..", "attached/../x", "attached/./sub", "attached//sub", "attached\\sub", "attached/a\u0001b", "attached/\u007f", "attached/ /sub", "attached/ /"];

test("typing a path reaches no action: the commands sent are listings and nothing else, whatever the path names", async () => {
    await setup([dir("attached", [file("keys.env", { hidden: true }), dir("vault", [file("k")], { hidden: true })]), dir("agent", [])]);
    loadFilesOpen(prefs());
    await mountPanel();
    await click(modeBtn("List"));
    const before = host.commands.filter((c) => c.type !== "files.list").length;
    for (const path of ["attached/keys.env", "attached/vault", "attached", "agent", "nope"]) {
        await editPath();
        await typeInto(path);
        await press("Enter");
        if (pbInput()) await press("Escape");
    }
    assert.equal(host.commands.filter((c) => c.type !== "files.list").length, before, "no hide, show, open or policy command came from the bar");
    sameNode(root.querySelector(".fp-menu"), null, "no row menu was opened");
    sameNode(document.querySelector(".chat-dialog"), null, "and no confirmation");
});

test("a hidden folder completes and lists as the listing shows it: its mark, its name, and nothing read of what is inside", async () => {
    await setup([dir("vault", [file("secret.txt")], { hidden: true }), dir("vendor", []), file("vault.txt", { hidden: true })]);
    loadFilesOpen(prefs());
    await mountPanel();
    await click(modeBtn("List"));
    const asked = [];
    const orig = store.listFiles.bind(store);
    store.listFiles = (k, p, c) => { asked.push(p); return orig(k, p, c); };
    await editPath();
    await typeInto("va");
    assert.deepEqual(opts(), ["vault"], "a folder only, hidden or not");
    const opt = root.querySelector(".fp-path-opt");
    assert.ok(opt.querySelector(".fp-hidden"), "its hidden mark, as in the listing");
    assert.equal(opt.querySelector(".fp-hidden").getAttribute("aria-label"), "Hidden");
    assert.deepEqual([...new Set(asked)], [""], "only the folder being typed in was listed, not the hidden one");
    assert.equal(host.commands.some((c) => c.type === "file.read" || c.type === "files.read"), false);
});

test("nothing outside the session's files completes or navigates: each refused path says no such folder and sends no listing", async () => {
    assert.equal(parsePath("attached/sub/"), "attached/sub", "one trailing slash is only what a completion leaves");
    assert.equal(parsePath(""), "");
    for (const bad of REFUSED) assert.equal(parsePath(bad), null, JSON.stringify(bad));
    // the listing may hold names a path may not be typed as (a model writes them): each exists here, so a refusal is told from "not found"
    const odd = [dir("a\u0001b", []), dir("\u007f", []), dir(" ", [dir("sub", [])])];
    await setup([dir("attached", [...TREE[0].children, ...odd]), ...TREE.slice(1)]);
    loadFilesOpen(prefs());
    await mountPanel();
    await click(modeBtn("List"));
    const asked = [];
    const orig = store.listFiles.bind(store);
    store.listFiles = (k, p, c) => { asked.push(p); return orig(k, p, c); };
    for (const bad of REFUSED) {
        await editPath();
        await typeInto(bad);
        await press("Enter");
        assert.equal(alertText(), `No such folder: ${bad}`, `${JSON.stringify(bad)} is refused in words`);
        await press("Escape");
    }
    const escaping = asked.filter((p) => p !== "" && (p.startsWith("/") || p.startsWith("~") || p.includes("\\") || p.split("/").some((s) => s === ".." || s === "." || s === "")));
    assert.deepEqual(escaping, [], "no listing was sent with an escaping path");
    // the one legitimate listing among them is the root's (the part of "attached/..", "attached//sub" before the refusal is never asked)
    assert.deepEqual([...new Set(asked)].filter((p) => !["", "attached"].includes(p)), [], "only the root and `attached`, which \"attached/..\" completes inside, were listed: a refused path is refused whole");
});

test("a typed parent that is not a path of the session's files completes nothing and asks nothing", async () => {
    await setup(TREE);
    loadFilesOpen(prefs());
    await mountPanel();
    const asked = [];
    const orig = store.listFiles.bind(store);
    store.listFiles = (k, p, c) => { asked.push(p); return orig(k, p, c); };
    await editPath();
    for (const v of ["../", "/", "~/", "a//", "attached/../"]) { await typeInto(v); assert.deepEqual(opts(), [], v); }
    assert.deepEqual(asked.filter((p) => p !== ""), []);
});

// --- the view's location is a mount and a path: the shelf today, the shape ready for other mounts ---

test("a tree over a mount lists through that mount, the shelf passes none, and the breadcrumb root is the mount's name", async () => {
    await setup(TREE);
    const { mountLabel } = await import("../src/chat/files-panel.tsx");
    const { FilesTree } = await import("../src/chat/files-tree.ts");
    const seen = [];
    const orig = store.listFiles.bind(store);
    store.listFiles = (k, p, c, m) => { seen.push([p, m]); return orig(k, p, c, m); };
    new FilesTree(store, KEY).open("");
    new FilesTree(store, KEY, "host").open("");
    await flush();
    assert.deepEqual(seen, [["", undefined], ["", "host"]]);
    assert.equal(mountLabel(), "Files", "the shelf is Files");
    assert.equal(mountLabel("host"), "host");
    loadFilesOpen(prefs());
    render(h((await import("../src/chat/files-panel.tsx")).FilesPanelView, { dirs: { "": { entries: [] } }, mount: "host" }), root);
    await frame();
    assert.deepEqual(crumbs(), ["host"]);
});

// --- back and forward: a browser-style history over the folder the panel is in ---

const H = await import("../src/chat/files-history.ts");

test("history: a visit steps; the folder it is in is no step; a new visit after Back drops forward; ends do nothing", () => {
    let h = H.startHistory();
    assert.deepEqual(H.goBack(h), h, "nothing behind at the start");
    assert.deepEqual(H.goForward(h), h, "nothing ahead at the start");
    h = H.visit(h, "attached");
    assert.equal(H.visit(h, "attached"), h, "the folder it is already in is no step");
    h = H.visit(h, "attached/sub");
    assert.deepEqual(h, { back: ["", "attached"], at: "attached/sub", forward: [] });
    h = H.goBack(h);
    assert.deepEqual(h, { back: [""], at: "attached", forward: ["attached/sub"] });
    assert.deepEqual(H.goForward(h), { back: ["", "attached"], at: "attached/sub", forward: [] }, "Forward undoes Back");
    h = H.visit(h, "agent");
    assert.deepEqual(h, { back: ["", "attached"], at: "agent", forward: [] }, "a new visit after Back drops the forward entries");
});

test("history: replaceAt changes the folder without a step, so Back never lands on the folder replaced", () => {
    let h = H.visit(H.startHistory(), "gone");
    h = H.replaceAt(h, "");
    assert.deepEqual(h, { back: [""], at: "", forward: [] });
    assert.equal(H.goBack(h).at, "", "Back goes to the root it came from, not to the vanished folder");
    assert.equal(H.replaceAt(h, ""), h, "the folder it is already in changes nothing");
});

const navBtn = (label) => root.querySelector(`.fp-navbtn[aria-label="${label}"]`);
const listRow = (label) => [...root.querySelectorAll(".fp-list .fp-name")].find((n) => n.textContent === label);

test("Back and Forward over list navigation: disabled at the ends, Up is a step, a new visit after Back drops Forward", async () => {
    await setup(TREE);
    loadFilesOpen(prefs());
    filesMode.value = "list";
    await mountPanel();
    assert.equal(navBtn("Back").disabled, true, "nothing to go back to at the root");
    assert.equal(navBtn("Forward").disabled, true, "nothing ahead");
    await openRow(listRow("attached"));
    assert.ok(listRow("a.txt"), "in attached/");
    assert.equal(navBtn("Back").disabled, false);
    await openRow(listRow("sub"));
    assert.ok(listRow("deep.txt"), "in attached/sub/");
    await click(navBtn("Back"));
    assert.ok(listRow("a.txt"), "Back returns to attached/");
    assert.equal(navBtn("Forward").disabled, false);
    await click(navBtn("Forward"));
    assert.ok(listRow("deep.txt"), "Forward goes to attached/sub/ again");
    assert.equal(navBtn("Forward").disabled, true, "nothing further ahead");
    await click(root.querySelector(".fp-up"));
    assert.ok(listRow("a.txt"), "Up goes to attached/");
    await click(navBtn("Back"));
    assert.ok(listRow("deep.txt"), "Up was a step: Back returns to attached/sub/");
    assert.equal(navBtn("Forward").disabled, false, "attached/ is ahead after that Back");
    await openRow(listRow("empty"));
    assert.equal(navBtn("Forward").disabled, true, "a new visit after Back drops the forward entries");
});

test("in the tree, expanding and collapsing a folder is no step: Back stays disabled", async () => {
    await setup(TREE);
    loadFilesOpen(prefs());
    await mountPanel();
    await openRow(rowOf("attached"));
    assert.ok(rowOf("a.txt"), "expanded");
    await openRow(rowOf("attached"));
    assert.equal(navBtn("Back").disabled, true, "an expand or a collapse adds nothing to go back to");
});

test("a folder that vanished falls back to the root without a step: Back goes to the folder before it, not to the vanished one", async () => {
    await setup(TREE);
    loadFilesOpen(prefs());
    filesMode.value = "list";
    await mountPanel();
    await openRow(listRow("attached"));
    await openRow(listRow("sub"));
    assert.ok(listRow("deep.txt"), "in attached/sub/");
    await click(modeBtn("Tree"));
    host.setFiles(KEY, [dir("attached", [file("a.txt"), file("b.txt"), file("c.txt")]), dir("agent", [])]);
    store.filesChanged(KEY);
    await flush(10);
    await click(modeBtn("List"));
    await until(() => listRow("attached") && !listRow("deep.txt"));
    assert.ok(listRow("attached") && !listRow("deep.txt"), "the list fell back to the root");
    await click(navBtn("Back"));
    await until(() => listRow("a.txt"));
    assert.ok(listRow("a.txt"), "Back goes to attached/, the folder before the vanished one");
});

test("a go from the path bar is a step: Back returns to the folder before it", async () => {
    await setup(TREE);
    loadFilesOpen(prefs());
    filesMode.value = "list";
    await mountPanel();
    await editPath();
    await typeInto("attached/sub");
    await press("Enter");
    await flush(10);
    assert.ok(listRow("deep.txt"), "the path bar went to attached/sub/");
    assert.equal(navBtn("Back").disabled, false, "the go is a step");
    await click(navBtn("Back"));
    await flush(10);
    assert.ok(listRow("attached") && listRow("agent"), "Back returns to the root");
});

test("in the tree, Back opens the way to its folder again after a collapse", async () => {
    await setup(TREE);
    loadFilesOpen(prefs());
    await mountPanel();
    const goTo = async (path) => { await editPath(); await typeInto(path); await press("Enter"); await flush(10); };
    await goTo("attached/sub");
    assert.ok(rowOf("deep.txt"), "the path bar opened the way to attached/sub/");
    await goTo("agent");
    await openRow(rowOf("attached"));
    sameNode(rowOf("deep.txt"), undefined, "attached/ collapsed");
    await click(navBtn("Back"));
    await flush(10);
    assert.ok(rowOf("deep.txt"), "Back opened the way to attached/sub/ again");
});

// --- an edits row's "go to": the panel opens the file's folder and marks the file ---

const GOTO_TREE = [dir("agent", [dir("a", [dir("b", [file("c.csv"), file("twin"), file("twin")])]), file("top.txt")])];
const { GO_TO_SENTENCE } = await import("../src/chat/files-rows.tsx");
const goToSignal = async () => await import("../src/sidebar/transcript/file-goto.ts");
const marked = () => [...root.querySelectorAll(".fp-target")];
const sayings = () => root.querySelector(".fp-path-err")?.textContent;

test("a request for a file opens its folder and marks that row, scrolled into view and focused, in the tree", async () => {
    const { requestFileGoTo, fileGoTo } = await goToSignal();
    await setup(GOTO_TREE);
    await mountPanel();
    requestFileGoTo("aaaa0001", "agent/a/b/c.csv");
    await until(() => marked().length > 0);
    assert.deepEqual(listed().slice(0, 4), ["", "agent", "agent/a", "agent/a/b"]);
    assert.equal(marked().length, 1);
    assert.equal(marked()[0].querySelector(".fp-name").textContent, "c.csv");
    await until(() => document.activeElement === marked()[0], 100);
    sameNode(document.activeElement, marked()[0], "focused once it is drawn");
    assert.equal(fileGoTo.value, null, "taken");
    assert.equal(sayings(), undefined);
});

test("in the list the folder becomes the view's and the row is marked", async () => {
    const { requestFileGoTo } = await goToSignal();
    filesMode.value = "list";
    await setup(GOTO_TREE);
    await mountPanel();
    requestFileGoTo("aaaa0001", "agent/a/b/c.csv");
    await until(() => marked().length > 0);
    assert.equal(root.querySelector(".fp-crumb[aria-current=location]")?.textContent, "b");
    assert.equal(marked()[0].querySelector(".fp-name").textContent, "c.csv");
});

test("in the grid the tile is marked", async () => {
    const { requestFileGoTo } = await goToSignal();
    filesMode.value = "grid";
    await setup(GOTO_TREE);
    await mountPanel();
    requestFileGoTo("aaaa0001", "agent/a/b/c.csv");
    await until(() => marked().length > 0);
    assert.equal(marked()[0].querySelector(".fp-name").textContent, "c.csv");
});

test("a name the folder does not list marks nothing and says so, as text", async () => {
    const { requestFileGoTo } = await goToSignal();
    await setup(GOTO_TREE);
    await mountPanel();
    requestFileGoTo("aaaa0001", "agent/a/b/<b>gone.csv");
    await until(() => sayings());
    assert.equal(sayings(), GO_TO_SENTENCE.missing("<b>gone.csv"));
    sameNode(root.querySelector(".fp-path-err b"), null, "drawn as text, never as markup");
    assert.equal(marked().length, 0);
});

test("a name two entries share marks nothing and says so", async () => {
    const { requestFileGoTo } = await goToSignal();
    await setup(GOTO_TREE);
    await mountPanel();
    requestFileGoTo("aaaa0001", "agent/a/b/twin");
    await until(() => sayings());
    assert.equal(sayings(), GO_TO_SENTENCE.shared("twin"));
    assert.equal(marked().length, 0);
});

test("a file whose folder is gone lists the nearest folder that exists, and names the file", async () => {
    const { requestFileGoTo } = await goToSignal();
    await setup(GOTO_TREE);
    await mountPanel();
    filesMode.value = "list";
    requestFileGoTo("aaaa0001", "agent/a/old/deep/x.csv");
    await until(() => sayings());
    await flush();
    assert.equal(sayings(), GO_TO_SENTENCE.missing("x.csv"));
    assert.equal(root.querySelector(".fp-crumb[aria-current=location]")?.textContent, "a");
    assert.equal(marked().length, 0);
});

test("a path with a file where a folder should be says which segment is a file, at any depth, and stays where it was", async () => {
    const { requestFileGoTo } = await goToSignal();
    const tree = [dir("agent", [file("report.csv"), dir("a", [file("b.csv"), file("c.csv")])]), dir("attached", [file("n1.txt"), file("n2.txt")])];
    for (const [path, seg] of [["agent/report.csv/x.txt", "report.csv"], ["agent/report.csv/y/x.txt", "report.csv"], ["agent/a/b.csv/x.txt", "b.csv"], ["agent/a/b.csv/y/z/x.txt", "b.csv"]]) {
        for (const mode of ["tree", "list", "grid"]) {
            await setup(tree);
            filesMode.value = mode;
            await mountPanel();
            const crumb = () => root.querySelector(".fp-crumb[aria-current=location]")?.textContent;
            const names = () => [...root.querySelectorAll(".fp-name")].map((n) => n.textContent);
            const was = crumb(), drawn = names();
            assert.deepEqual([...drawn].sort(), ["agent", "attached"], `${path} ${mode}: the root is what is shown`);
            requestFileGoTo("aaaa0001", path);
            await until(() => sayings());
            await flush();
            assert.equal(sayings(), `“${seg}” is a file, not a folder`, `${path} ${mode}`);
            assert.equal(crumb(), was, `${path} ${mode}: no other folder becomes the view's`);
            assert.equal(marked().length, 0, `${path} ${mode}`);
            if (mode !== "tree") assert.deepEqual(names(), drawn, `${path} ${mode}: no folder's listing is drawn`);
            // the folders before the file are read to find it; the file itself, and anything under it, never is
            assert.deepEqual(listed().filter((p) => p.includes(".csv")), [], `${path} ${mode}`);
        }
    }
    // control: the same shape with a real folder and a missing file goes to that folder, with the missing-file note
    await setup(tree);
    filesMode.value = "list";
    await mountPanel();
    requestFileGoTo("aaaa0001", "agent/a/gone/x.txt");
    await until(() => sayings());
    await flush();
    assert.equal(sayings(), GO_TO_SENTENCE.missing("x.txt"));
    assert.equal(root.querySelector(".fp-crumb[aria-current=location]")?.textContent, "a");
    assert.ok(lnames().includes("c.csv"), "the nearest folder is listed");
});

test("a file past its folder's first page is marked, and a name on no page says so once every page is read", async () => {
    const { requestFileGoTo } = await goToSignal();
    await setup([dir("agent", ["a", "b", "c", "d", "e"].map((n) => file(`${n}.txt`)))], 2);
    await mountPanel();
    requestFileGoTo("aaaa0001", "agent/e.txt");
    await until(() => marked().length > 0);
    assert.equal(marked()[0]?.querySelector(".fp-name").textContent, "e.txt");
    assert.equal(sayings(), undefined);
    requestFileGoTo("aaaa0001", "agent/z.txt");
    await until(() => sayings());
    assert.equal(sayings(), GO_TO_SENTENCE.missing("z.txt"));
    assert.equal(marked().length, 0);
});

test("a page that fails while the file is looked for shows the failure, never that the file is not listed", async () => {
    const { requestFileGoTo } = await goToSignal();
    await setup([dir("agent", ["a", "b", "c"].map((n) => file(`${n}.txt`)))], 2);
    const list = store.listFiles.bind(store);
    store.listFiles = (k, p, cursor, m) => p === "agent" && cursor ? Promise.resolve({ ok: false, error: { code: "internal", message: "the page failed" } }) : list(k, p, cursor, m);
    await mountPanel();
    requestFileGoTo("aaaa0001", "agent/c.txt");
    await until(() => sayings());
    assert.match(sayings(), /the page failed/);
    assert.equal(marked().length, 0);
});

test("a late answer to an earlier request moves, marks and says nothing over the later one's", async () => {
    const { requestFileGoTo } = await goToSignal();
    for (const first of ["agent/slow/x.txt", "agent/slow/gone.txt", "agent/slow/no/deep/y.txt"]) {
        await setup([dir("agent", [dir("slow", [file("x.txt"), file("w.txt")]), file("top.txt")])]);
        let release; const gate = new Promise((r) => { release = r; });
        const list = store.listFiles.bind(store);
        store.listFiles = async (k, p, cursor, m) => { if (p === "agent/slow") await gate; return list(k, p, cursor, m); };
        filesMode.value = "list";
        await mountPanel();
        requestFileGoTo("aaaa0001", first);
        await flush();
        requestFileGoTo("aaaa0001", "agent/top.txt");
        await until(() => marked().length > 0);
        release();
        await flush(20); await frame();
        assert.equal(marked()[0]?.querySelector(".fp-name").textContent, "top.txt", first);
        assert.equal(sayings(), undefined, first);
        assert.equal(root.querySelector(".fp-crumb[aria-current=location]")?.textContent, "agent", first);
    }
});

test("a request replaced by a later one opens no further folder and reads no further page", async () => {
    const { requestFileGoTo } = await goToSignal();
    const names = ["a", "b", "c", "d", "e", "f", "g", "h"].map((n) => file(`${n}.txt`));
    for (const [first, held, never] of [
        ["agent/one/two/three/x.txt", (p) => p === "agent/one", (p) => p.startsWith("agent/one/")],
        ["agent/many/h.txt", (p, cursor) => p === "agent/many" && cursor, (p) => p === "agent/many"],
    ]) {
        await setup([dir("agent", [dir("one", [dir("two", [dir("three", [file("x.txt")])])]), dir("many", names)]), dir("attached", [file("top.txt")])], 2);
        const calls = []; let release, reached; const gate = new Promise((r) => { release = r; }), at = new Promise((r) => { reached = r; });
        const list = store.listFiles.bind(store);
        store.listFiles = async (k, p, cursor, m) => { calls.push(p); if (held(p, cursor)) { reached(); await gate; } return list(k, p, cursor, m); };
        await mountPanel();
        requestFileGoTo("aaaa0001", first);
        await at;
        requestFileGoTo("aaaa0001", "attached/top.txt");
        await until(() => marked().length > 0);
        const before = calls.length;
        release();
        await flush(20); await frame();
        assert.deepEqual(calls.slice(before).filter((p) => never(p)), [], first);
        assert.equal(calls.length, before, `${first}: nothing at all is listed for it`);
        assert.equal(marked()[0]?.querySelector(".fp-name").textContent, "top.txt", first);
        assert.equal(sayings(), undefined, `${first}: and no note is shown for it`);
    }
});

test("a panel that unmounts while a request's folder is being listed opens no preview", async () => {
    const { requestFileGoTo } = await goToSignal();
    const { filePreviewOpen } = await import("../src/chat/file-preview.tsx");
    const rt = { ...runtime, capabilities: { ...runtime.capabilities, filePreview: true } };
    let early = 0, opened = false;
    try {
        // The listing's answer takes some microtasks to reach the request: the panel leaves after 0 of them, then 1, and so on,
        // up to the first count at which the preview is already open when it leaves.
        for (let ticks = 0; ticks < 60 && !opened; ticks++) {
            filePreviewOpen.value = null;
            await setup([dir("agent", [file("a.txt")])], undefined, rt);
            let release, reached; const gate = new Promise((r) => { release = r; }), at = new Promise((r) => { reached = r; });
            const list = store.listFiles.bind(store);
            store.listFiles = async (k, p, cursor, m) => { const r = await list(k, p, cursor, m); if (p === "agent") { reached(); await gate; } return r; };
            await mountPanel();
            requestFileGoTo("aaaa0001", "agent/a.txt");
            await at;
            release();
            for (let i = 0; i < ticks; i++) await null;
            opened = filePreviewOpen.value !== null;
            render(null, root);
            if (opened) break;
            early++;
            await flush(10);
            assert.equal(filePreviewOpen.value, null, `the panel left ${ticks} microtasks after the listing came`);
        }
        assert.ok(opened, "control: a panel that stays until the request is answered opens the preview");
        assert.ok(early > 1, "and it left before that at more than one point");
    } finally { filePreviewOpen.value = null; }
});

test("a second request for a file whose folder failed to list asks for the folder again", async () => {
    const { requestFileGoTo } = await goToSignal();
    await setup([dir("agent", [file("a.txt")])]);
    const list = store.listFiles.bind(store); let broken = true;
    store.listFiles = (k, p, cursor, m) => p === "agent" && broken ? Promise.resolve({ ok: false, error: { code: "internal", message: "not now" } }) : list(k, p, cursor, m);
    await mountPanel();
    requestFileGoTo("aaaa0001", "agent/a.txt");
    await until(() => sayings());
    assert.match(sayings(), /not now/);
    broken = false;
    requestFileGoTo("aaaa0001", "agent/a.txt");
    await until(() => marked().length > 0);
    assert.equal(sayings(), undefined);
});

test("a folder that cannot be opened shows go's own message and marks nothing", async () => {
    const { requestFileGoTo } = await goToSignal();
    await setup(GOTO_TREE);
    await mountPanel();
    requestFileGoTo("aaaa0001", "nowhere/x.csv");
    await until(() => sayings());
    assert.ok(sayings(), "a message under the path bar");
    assert.equal(marked().length, 0);
});

test("a request for another session's hash is not taken by this panel", async () => {
    const { requestFileGoTo, fileGoTo } = await goToSignal();
    await setup(GOTO_TREE);
    await mountPanel();
    requestFileGoTo("zzzz9999", "agent/a/b/c.csv");
    await flush(); await frame();
    assert.equal(fileGoTo.value?.hash, "zzzz9999", "left for its own panel");
    assert.equal(marked().length, 0);
    assert.deepEqual(listed(), [""], "nothing was opened for it");
    fileGoTo.value = null;
});

// --- selecting rows: a click, Cmd and Shift click, the keys, a right click, a finger (FILE_MANAGE.md, "Selecting") ---

const { isMacPlatform } = await goToSignal();
const MOD = isMacPlatform() ? { metaKey: true } : { ctrlKey: true };
const mouse = async (el, type, init = {}) => { assert.ok(el, `no such element in: ${root.innerHTML.slice(0, 400)}`); el.dispatchEvent(new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, detail: 1, ...init })); await flush(); };
const key = async (el, k, init = {}) => { const e = new dom.window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init }); el.dispatchEvent(e); await flush(); return e; };
// jsdom has no `onpointerdown`, so Preact listens under the cased name; send both, as `hover` does.
const pointer = async (el, type, init = {}) => { for (const t of [type.toLowerCase(), type]) el.dispatchEvent(Object.assign(new dom.window.Event(t, { bubbles: true }), { pointerType: "touch", clientX: 0, clientY: 0, ...init })); await flush(); };
const lrow = (name) => [...root.querySelectorAll(".fp-lrow")].find((r) => r.querySelector(".fp-name").textContent === name);
const selectedNames = () => [...root.querySelectorAll("[data-sel]")].filter((r) => r.closest("[aria-selected='true']") === (r.closest(".fp-tilewrap, .fp-lrow") ?? r.closest("li"))).map((r) => r.querySelector(".fp-name").textContent);
const barText = () => root.querySelector(".fp-selcount")?.textContent ?? null;
/** `agent/` with a folder and four files, the panel listing it in `mode`. */
async function listing(mode = "list") {
    await setup([dir("agent", [dir("plots", [file("p.png")]), file("a.txt"), file("b.txt"), file("c.txt"), file("d.txt")])]);
    loadFilesOpen(prefs());
    await mountPanel();
    if (mode === "tree") { await openRow(rowOf("agent")); return; }
    await click(modeBtn(mode === "list" ? "List" : "Grid"));
    await openRow(mode === "list" ? lrow("agent") : root.querySelector(".fp-tile"));
    await flush(10);
}

test("a click selects a row and opens nothing; a double click opens; the bar counts and clears", async () => {
    await listing("tree");
    const before = listed().length;
    await click(rowOf("plots"));
    assert.equal(listed().length, before, "a click lists nothing");
    assert.equal(rowOf("plots").getAttribute("aria-expanded"), "false");
    assert.deepEqual(selectedNames(), ["plots"]);
    assert.equal(barText(), "1 selected");
    await click(rowOf("a.txt"));
    assert.deepEqual(selectedNames(), ["a.txt"], "the next click replaces it");
    await mouse(rowOf("plots"), "dblclick");
    assert.equal(rowOf("plots").getAttribute("aria-expanded"), "true");
    await click(root.querySelector("[aria-label='Clear selection']"));
    assert.deepEqual(selectedNames(), []);
    assert.equal(barText(), null);
});

test("the disclosure arrow opens with one click and selects nothing", async () => {
    await listing("tree");
    assert.deepEqual(selectedNames(), ["agent"], "positive control: opening agent selected it");
    await click(rowOf("plots").querySelector(".tri"));
    assert.equal(rowOf("plots").getAttribute("aria-expanded"), "true");
    assert.deepEqual(selectedNames(), ["agent"], "the arrow left the selection alone");
});

test("Cmd or Ctrl click adds and removes; Shift click takes the range in the order drawn, as sorted", async () => {
    await listing("list");
    await click(lrow("a.txt"));
    await mouse(lrow("c.txt"), "click", MOD);
    assert.deepEqual(selectedNames(), ["a.txt", "c.txt"]);
    assert.equal(barText(), "2 selected");
    await mouse(lrow("a.txt"), "click", MOD);
    assert.deepEqual(selectedNames(), ["c.txt"]);
    // reverse the names: the range follows what is on screen
    await click(root.querySelector(".fp-th-name button"));
    await click(lrow("d.txt"));
    await mouse(lrow("b.txt"), "click", { shiftKey: true });
    assert.deepEqual(selectedNames(), ["d.txt", "c.txt", "b.txt"]);
    assert.equal(lrow("b.txt").getAttribute("aria-selected"), "true");
    assert.equal(lrow("a.txt").getAttribute("aria-selected"), "false");
});

test("changing folder in the list or the grid clears the selection", async () => {
    for (const mode of ["list", "grid"]) {
        await listing(mode);
        const named = (n) => (mode === "list" ? lrow(n) : [...root.querySelectorAll(".fp-tile")].find((t) => t.querySelector(".fp-name").textContent === n));
        await click(named("a.txt"));
        assert.equal(barText(), "1 selected", mode);
        await click(root.querySelector(".fp-up"));
        await flush(10);
        assert.equal(barText(), null, `${mode}: nothing selected above`);
        await openRow(named("agent"));
        await flush(10);
        assert.equal(barText(), null, `${mode}: and coming back does not restore it`);
        filesMode.value = "tree";
    }
});

test("another session starts with nothing selected, though its files have the same names", async () => {
    const { FilesPanelView } = await import("../src/chat/files-panel.tsx");
    await setup(TREE);
    const dirs = { "": { entries: [{ name: "a.txt", kind: "file", size: 1, mtimeMs: 1795100000000, hidden: false, readonly: false }] } };
    const draw = async (scope) => { render(h(FilesPanelView, { scope, dirs }), root); await frame(); };
    await draw("r:one");
    await click(rowOf("a.txt"));
    await draw("r:one");
    assert.equal(barText(), "1 selected", "positive control: a redraw keeps it");
    await draw("r:two");
    assert.equal(barText(), null);
});

test("a refresh that drops a selected name drops it from the selection", async () => {
    await listing("list");
    await click(lrow("a.txt"));
    await mouse(lrow("b.txt"), "click", MOD);
    host.setFiles(KEY, [dir("agent", [dir("plots", []), file("b.txt"), file("c.txt")])]);
    host.filesChanged(KEY);
    await until(() => !lrow("a.txt"));
    await flush(10);
    assert.deepEqual(selectedNames(), ["b.txt"]);
    assert.equal(barText(), "1 selected");
});

test("closing a folder of the tree drops its selected rows", async () => {
    await listing("tree");
    await click(rowOf("a.txt"));
    await click(rowOf("agent").querySelector(".tri"));
    assert.equal(barText(), null);
});

test("arrows move, Shift+arrow extends, Enter opens, Escape clears and goes no further", async () => {
    await listing("list");
    await click(lrow("a.txt"));
    await key(lrow("a.txt"), "ArrowDown");
    assert.deepEqual(selectedNames(), ["b.txt"]);
    sameNode(document.activeElement, lrow("b.txt"), "focus moves with it");
    await key(lrow("b.txt"), "ArrowDown", { shiftKey: true });
    await key(lrow("c.txt"), "ArrowDown", { shiftKey: true });
    assert.deepEqual(selectedNames(), ["b.txt", "c.txt", "d.txt"]);
    let reached = 0;
    const listen = () => { reached++; };
    document.addEventListener("keydown", listen);
    const first = await key(lrow("d.txt"), "Escape");
    assert.equal(barText(), null);
    assert.equal(first.defaultPrevented, true);
    assert.equal(reached, 0, "the press that cleared reached nothing outside the panel");
    await key(lrow("d.txt"), "Escape");
    assert.equal(reached, 1, "with nothing selected Escape is not the panel's");
    document.removeEventListener("keydown", listen);
    await key(lrow("d.txt"), "ArrowUp");
    await key(lrow("c.txt"), "ArrowUp");
    await key(lrow("b.txt"), "ArrowUp");
    await key(lrow("a.txt"), "ArrowUp");
    await key(lrow("plots"), "Enter");
    await flush(10);
    assert.equal(root.querySelector(".fp-crumb[aria-current=location]").textContent, "plots", "Enter opened the folder");
});

test("Escape is left to a dialog or an overlay that is open over the panel", async () => {
    await listing("list");
    await click(lrow("a.txt"));
    const over = document.body.appendChild(document.createElement("div"));
    over.className = "chat-lightbox";
    const e = await key(lrow("a.txt"), "Escape");
    assert.equal(e.defaultPrevented, false);
    assert.equal(barText(), "1 selected");
    over.remove();
});

test("keys typed in the path bar move no row", async () => {
    await listing("list");
    await click(lrow("a.txt"));
    await editPath();
    await key(pbInput(), "ArrowDown");
    assert.deepEqual(selectedNames(), ["a.txt"]);
});

const menuText = () => root.querySelector(".fp-menu")?.textContent ?? null;
const hides = () => host.commands.filter((c) => c.type === "policy.files").map((c) => c.source);

test("a right click selects the row and opens its menu", async () => {
    await listing("list");
    await click(lrow("a.txt"));
    await mouse(lrow("b.txt"), "contextmenu");
    assert.deepEqual(selectedNames(), ["b.txt"]);
    assert.equal(menuText(), "Hide from the model");
});

test("a right click on one of several selected keeps them, and its hide is for every one", async () => {
    await listing("list");
    await click(lrow("a.txt"));
    await mouse(lrow("b.txt"), "click", MOD);
    await mouse(lrow("a.txt"), "contextmenu");
    assert.deepEqual(selectedNames(), ["a.txt", "b.txt"]);
    assert.equal(menuText(), "Hide 2 items from the model");
    await click(root.querySelector(".fp-menu [role=menuitem]"));
    await flush(10);
    assert.deepEqual(hides().sort(), ["/files/agent/a.txt", "/files/agent/b.txt"]);
    assert.equal(menuText(), null);
});

for (const mode of ["tree", "list", "grid"]) test(`the ⋮ of one of several selected rows is the selection's menu; another row's, or a lone selected row's, is its own (${mode})`, async () => {
    await listing(mode);
    const wrap = (name) => [...root.querySelectorAll(".fp-lrow, .fp-tilewrap, .fp-row-wrap")].find((w) => w.querySelector(".fp-name").textContent === name);
    const row = (name) => (wrap(name).matches("[data-sel]") ? wrap(name) : wrap(name).querySelector("[data-sel]"));
    const more = (name) => wrap(name).querySelector(".fp-more-btn");
    await click(row("a.txt"));
    await click(more("a.txt"));
    assert.equal(menuText(), "Hide from the model");
    await click(more("a.txt"));
    await mouse(row("b.txt"), "click", MOD);
    await click(more("c.txt"));
    assert.equal(menuText(), "Hide from the model");
    await click(more("c.txt"));
    assert.equal(menuText(), null);
    await click(more("b.txt"));
    assert.equal(menuText(), "Hide 2 items from the model");
    assert.deepEqual(selectedNames(), ["a.txt", "b.txt"]);
    await click(root.querySelector(".fp-menu [role=menuitem]"));
    await flush(10);
    assert.deepEqual(hides().sort(), ["/files/agent/a.txt", "/files/agent/b.txt"]);
});

test("when one of the selected rows offers no hide, the menu says nothing applies to all and sends nothing", async () => {
    await setup([file("shown.txt"), file("kept.env", { hidden: true })]);
    loadFilesOpen(prefs());
    await mountPanel();
    await click(rowOf("shown.txt"));
    await mouse(rowOf("kept.env"), "click", MOD);
    await mouse(rowOf("shown.txt"), "contextmenu");
    assert.equal(menuText(), "No option applies to all 2 selected");
    const item = root.querySelector(".fp-menu [role=menuitem]");
    assert.equal(item.getAttribute("aria-disabled"), "true");
    await click(item);
    assert.deepEqual(hides(), []);
});

test("by touch: a tap opens a folder, a long press selects and the click after it opens nothing", async () => {
    await listing("list");
    await pointer(lrow("plots"), "PointerDown");
    await new Promise((r) => setTimeout(r, 450));
    await flush();
    await pointer(lrow("plots"), "PointerUp");
    await click(lrow("plots"));
    assert.deepEqual(selectedNames(), ["plots"]);
    assert.equal(root.querySelector(".fp-crumb[aria-current=location]").textContent, "agent", "it did not open");
    await pointer(lrow("a.txt"), "PointerDown");
    await pointer(lrow("a.txt"), "PointerUp");
    await click(lrow("a.txt"));
    assert.deepEqual(selectedNames(), ["a.txt"], "a tap on a file with nothing to open selects it");
    await pointer(lrow("plots"), "PointerDown");
    await pointer(lrow("plots"), "PointerUp");
    await mouse(lrow("plots"), "click");
    await flush(10);
    assert.equal(root.querySelector(".fp-crumb[aria-current=location]").textContent, "plots");
});

test("by touch: the contextmenu a long press raises opens no menu and leaves the selection as the press made it", async () => {
    await listing("list");
    const longPress = async (name) => {
        await pointer(lrow(name), "PointerDown");
        await until(() => pressSeen(name));
        const e = new dom.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true });
        lrow(name).dispatchEvent(e);
        await flush();
        assert.equal(e.defaultPrevented, true, "nor the browser's own menu");
        assert.equal(menuText(), null);
        await pointer(lrow(name), "PointerUp");
        await click(lrow(name));
    };
    let pressSeen = (name) => selectedNames().includes(name);
    await longPress("a.txt");
    assert.deepEqual(selectedNames(), ["a.txt"]);
    await longPress("b.txt");
    assert.deepEqual(selectedNames(), ["a.txt", "b.txt"], "no menu of several rows either");
    pressSeen = (name) => !selectedNames().includes(name);
    await longPress("a.txt");
    assert.deepEqual(selectedNames(), ["b.txt"], "a press that removed a row is not undone");
});

test("a double click with Cmd, Ctrl or Shift, or by touch, opens nothing", async () => {
    await listing("list");
    const here = () => root.querySelector(".fp-crumb[aria-current=location]").textContent;
    for (const init of [MOD, { shiftKey: true }]) {
        await mouse(lrow("plots"), "dblclick", init);
        await flush(10);
        assert.equal(here(), "agent", JSON.stringify(init));
    }
    await pointer(lrow("plots"), "PointerDown");
    await pointer(lrow("plots"), "PointerUp");
    await mouse(lrow("plots"), "dblclick");
    await flush(10);
    assert.equal(here(), "agent", "touch");
    await pointer(lrow("plots"), "PointerDown", { pointerType: "mouse" });
    await mouse(lrow("plots"), "dblclick");
    await flush(10);
    assert.equal(here(), "plots", "positive control: a plain one opens");
});

test("after a touch, a keyboard or assistive click on a folder selects it and does not open it", async () => {
    await listing("list");
    await pointer(lrow("a.txt"), "PointerDown");
    await pointer(lrow("a.txt"), "PointerUp");
    await mouse(lrow("plots"), "click", { detail: 0 });
    await flush(10);
    assert.equal(root.querySelector(".fp-crumb[aria-current=location]").textContent, "agent");
    assert.deepEqual(selectedNames(), ["plots"]);
});

test("Clear selection puts focus on the row the selection was anchored at", async () => {
    await listing("list");
    await click(lrow("a.txt"));
    await mouse(lrow("c.txt"), "click", { shiftKey: true });
    sameNode(document.activeElement, lrow("c.txt"), "positive control: focus is elsewhere");
    const x = root.querySelector("[aria-label='Clear selection']");
    x.focus();
    await click(x);
    assert.equal(barText(), null);
    sameNode(document.activeElement, lrow("a.txt"));
});

test("by touch: a finger that moves is scrolling, not pressing", async () => {
    await listing("list");
    await pointer(lrow("a.txt"), "PointerDown");
    await pointer(lrow("a.txt"), "PointerMove", { clientY: 40 });
    await new Promise((r) => setTimeout(r, 450));
    await flush();
    assert.equal(barText(), null);
});

// --- the "go to" mark goes once the person acts in the panel, and an empty-space click clears the selection ---

const fpBody = () => root.querySelector(".fp-body");
const markedName = () => marked().map((r) => r.querySelector(".fp-name").textContent);
const CLEAR = "[aria-label='Clear selection']";
/** `GOTO_TREE` mounted in `mode` with `agent/a/b/c.csv` asked for, marked and focused. */
async function asked(mode = "list", path = "agent/a/b/c.csv") {
    const { requestFileGoTo } = await goToSignal();
    filesMode.value = mode;
    await setup(GOTO_TREE);
    await mountPanel();
    requestFileGoTo("aaaa0001", path);
    await until(() => marked().length > 0 && document.activeElement === marked()[0]);
    assert.equal(marked().length, 1, "positive control: the row is marked");
    sameNode(document.activeElement, marked()[0], "positive control: and focused");
    return marked()[0];
}
const otherRow = () => [...root.querySelectorAll("[data-sel]")].find((r) => r.querySelector(".fp-name").textContent === "twin");

const ACTS = {
    "a click on the marked row": async (row) => { await mouse(row, "click"); },
    "a click on another row": async () => { await mouse(otherRow(), "click"); },
    "a Cmd or Ctrl click": async () => { await mouse(otherRow(), "click", MOD); },
    "an arrow": async (row) => { await key(row, row === row.parentElement.firstElementChild && root.querySelector(".fp-lrow, .fp-tilewrap") ? "ArrowDown" : "ArrowUp"); },
    "a long press": async (row) => {
        await pointer(row, "PointerDown");
        await until(() => row.closest("[aria-selected='true']"), 1000);
        await pointer(row, "PointerUp");
    },
    "a context menu": async (row) => { await mouse(row, "contextmenu"); },
    "Escape with nothing selected": async (row) => { await key(row, "Escape"); },
    "a click on empty space": async () => { await mouse(fpBody(), "click"); },
};
for (const mode of ["tree", "list", "grid"]) for (const [what, act] of Object.entries(ACTS)) {
    test(`the "go to" mark goes on ${what} (${mode})`, async () => {
        const row = await asked(mode);
        await act(row);
        await flush();
        assert.deepEqual(markedName(), []);
    });
}

// The row cleared by Escape keeps the focus, so pressing it again causes no blur: the press itself has to end `data-quiet`.
for (const mode of ["tree", "list", "grid"]) for (const what of ["a click on the marked row", "a long press", "a context menu"]) {
    test(`${what.replace("marked", "cleared")} draws the row as any other again (${mode})`, async () => {
        const row = await asked(mode);
        await key(row, "Escape");
        assert.equal(row.hasAttribute("data-quiet"), true, "positive control: quiet once cleared");
        sameNode(document.activeElement, row, "positive control: and still focused");
        await ACTS[what](row);
        await flush();
        assert.equal(row.hasAttribute("data-quiet"), false);
    });
}

for (const [what, clear] of [["X", () => mouse(root.querySelector(CLEAR), "click")], ["Escape", () => key(document.activeElement, "Escape")]]) {
    for (const mode of ["tree", "list", "grid"]) test(`clearing the selection with ${what} removes the "go to" mark (${mode})`, async () => {
        const row = await asked(mode);
        // selected without the click that would end the mark by itself: the state a selection made before the "go to" leaves
        await selectThenAsk(row);
        await clear();
        assert.equal(barText(), null);
        assert.deepEqual(markedName(), []);
    });
}
/** A row selected first and the file asked for afterwards, so both the selection and the mark are on screen. */
async function selectThenAsk(row) {
    const { requestFileGoTo } = await goToSignal();
    await mouse(row, "click");
    assert.equal(barText(), "1 selected");
    requestFileGoTo("aaaa0001", "agent/a/b/c.csv");
    await until(() => marked().length > 0);
    assert.equal(marked().length, 1, "positive control: marked again, with the selection still there");
    assert.equal(barText(), "1 selected");
}

for (const mode of ["tree", "list", "grid"]) test(`a later "go to" the same file marks it and focuses it again (${mode})`, async () => {
    const { requestFileGoTo } = await goToSignal();
    const row = await asked(mode);
    await mouse(fpBody(), "click");
    assert.deepEqual(markedName(), []);
    row.blur();
    requestFileGoTo("aaaa0001", "agent/a/b/c.csv");
    await until(() => marked().length > 0 && document.activeElement === marked()[0]);
    assert.deepEqual(markedName(), ["c.csv"]);
    sameNode(document.activeElement, marked()[0], "after the mark was cleared");
    // and while the mark is still there: the same value is asked for again
    marked()[0].blur();
    requestFileGoTo("aaaa0001", "agent/a/b/c.csv");
    await until(() => document.activeElement === marked()[0]);
    sameNode(document.activeElement, marked()[0], "while the mark was still on screen");
});

for (const mode of ["tree", "list", "grid"]) test(`a click on empty space in the files area clears the selection (${mode})`, async () => {
    await listing(mode);
    const first = () => root.querySelector("[data-sel]");
    await mouse(first(), "click");
    assert.equal(barText(), "1 selected");
    await mouse(fpBody(), "click");
    assert.equal(barText(), null);
    assert.deepEqual(selectedNames(), []);
});

test("what is not a click on empty space keeps the selection", async () => {
    await listing("list");
    await mouse(lrow("a.txt"), "click");
    const keeps = async (what, act) => { await act(); assert.equal(barText(), "1 selected", what); };
    await keeps("a Shift click on empty space", () => mouse(fpBody(), "click", { shiftKey: true }));
    await keeps("a Cmd or Ctrl click on empty space", () => mouse(fpBody(), "click", MOD));
    await keeps("a column header", () => mouse(root.querySelector(".fp-th-size"), "click"));
    await keeps("a header's sort button", () => mouse(root.querySelector(".fp-th-name button"), "click"));
    await keeps("a click outside the panel", () => mouse(document.body, "click"));
    await keeps("a drag that started on a row and ended on empty space", async () => {
        await pointer(lrow("b.txt"), "PointerDown", { pointerType: "mouse" });
        await mouse(fpBody(), "click");
    });
    await keeps("a press on empty space that moved away", async () => {
        await pointer(fpBody(), "PointerDown", { pointerType: "mouse" });
        await mouse(fpBody(), "click", { clientX: 40, clientY: 40 });
    });
    await mouse(lrow("a.txt"), "contextmenu");
    assert.equal(menuText(), "Hide from the model", "positive control: the row's menu is open");
    await keeps("the click that closes an open menu", async () => {
        await pointer(fpBody(), "PointerDown", { pointerType: "mouse" });
        document.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true }));
        await flush();
        await mouse(fpBody(), "click");
    });
    // and the control: a plain press and click on empty space clears
    await pointer(fpBody(), "PointerDown", { pointerType: "mouse" });
    await mouse(fpBody(), "click");
    assert.equal(barText(), null);
});
