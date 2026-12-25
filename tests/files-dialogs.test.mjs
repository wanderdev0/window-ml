// files-dialogs.test.mjs — the files panel's delete and move dialogs and its rename field (src/chat/files-dialogs.tsx,
// docs/spec/FILE_MANAGE.md, "The person-facing strings"): the literals, the counts, the focus, the keys, and that a file
// name from outside is only ever drawn as marked text.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event, ShadowRoot: dom.window.ShadowRoot });
const { h, render } = createRequire(import.meta.url)("preact");
// An effect runs after paint, which jsdom's `requestAnimationFrame` puts a frame away.
const frame = () => new Promise((r) => setTimeout(r, 60));

const { FilesDeleteDialog, FilesMoveDialog, FileRenameField, FILE_DIALOG_SAYS: SAYS } = await import("../src/chat/files-dialogs.tsx");

let root;
const mount = async (C, props) => {
    root = document.createElement("div");
    document.body.appendChild(root);
    render(h(C, props), root);
    await frame();
};
afterEach(() => { if (root) render(null, root); document.body.innerHTML = ""; root = null; });

/** A recorder for a callback: `calls` holds each call's arguments. */
const spy = () => { const f = (...a) => { f.calls.push(a); }; f.calls = []; return f; };
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const button = (label) => $$("button").find((b) => b.textContent === label);
const press = async (el, key, over = {}) => {
    const e = new dom.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...over });
    el.dispatchEvent(e);
    await frame();
    return e;
};
const type = async (el, value) => { el.value = value; el.dispatchEvent(new dom.window.Event("input", { bubbles: true })); await frame(); };
const tap = async (el) => { el.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true })); await frame(); };

const HOSTILE = "a\u202e<img src=x>.txt";
/** The element draws the hostile name as marked text: a marker, no element made of it, no raw override character. */
const drawnSafely = (el) => {
    assert.ok(el, "the place is drawn");
    assert.ok(el.querySelector(".ctl-mark"), "the direction character is marked");
    sameNode(el.querySelector("img"), null, "markup stays text");
    assert.ok(el.textContent.includes("<img src=x>"), "and is shown");
    assert.ok(!el.textContent.includes("\u202e"), "no raw override");
    sameNode(document.querySelector("img, [title]"), null);
    for (const n of $$("[aria-label]")) assert.ok(!n.getAttribute("aria-label").includes("img"), "no name in a label");
};

// --- the delete dialog: the literals and the summed counts ---

const fileRow = (name, hidden = 0) => ({ name, kind: "file", hidden });
const dirRow = (name, files, hidden = 0) => ({ name, kind: "dir", files, hidden });
const del = async (rows, over = {}) => {
    const p = { rows, busy: false, refusals: [], onConfirm: spy(), onClose: spy(), ...over };
    await mount(FilesDeleteDialog, p);
    return { p, title: $(".chat-dialog h2").textContent, body: $$(".fdlg-body").map((n) => n.textContent) };
};

// The one place each literal is typed again: every other row reads it from the component's own table.
test("every sentence, by its exact text", () => {
    assert.equal(SAYS.deleteOne.join("x"), "Delete x?");
    assert.equal(SAYS.deleteMany(3), "Delete 3 items?");
    assert.equal(SAYS.oneFile, "This removes it from the session. It can't be undone.");
    assert.equal(SAYS.emptyFolder, "This removes the folder. It can't be undone.");
    assert.equal(SAYS.folder(1), "This removes the folder and the 1 file in it. It can't be undone.");
    assert.equal(SAYS.folder(40), "This removes the folder and the 40 files in it. It can't be undone.");
    assert.equal(SAYS.many, "This removes them from the session. It can't be undone.");
    assert.equal(SAYS.manyWithFolders(1, 1), "This removes them and the 1 file in the folder. It can't be undone.");
    assert.equal(SAYS.manyWithFolders(4, 2), "This removes them and the 4 files in the folders. It can't be undone.");
    assert.equal(SAYS.itIsHidden, "It is hidden from the model.");
    assert.equal(SAYS.someHidden(1), "1 of them is hidden from the model.");
    assert.equal(SAYS.someHidden(2), "2 of them are hidden from the model.");
    assert.equal(SAYS.moveOne + "x", "Move x");
    assert.equal(SAYS.moveMany(2), "Move 2 items");
    assert.equal(SAYS.noFolder("x"), "There is no folder x in this session's files.");
});

const one = (name) => SAYS.deleteOne.join(name);
for (const [what, rows, title, body] of [
    ["one visible file, with no hidden line", [fileRow("out.json")], one("out.json"), [SAYS.oneFile]],
    ["one hidden file, which says it is", [fileRow("k.env", 1)], one("k.env"), [SAYS.oneFile, SAYS.itIsHidden]],
    ["a folder with one file", [dirRow("p", 1)], one("p"), [SAYS.folder(1)]],
    ["a folder with files", [dirRow("p", 40)], one("p"), [SAYS.folder(40)]],
    ["an empty folder", [dirRow("p", 0)], one("p"), [SAYS.emptyFolder]],
    ["one hidden file in a folder", [dirRow("p", 3, 1)], one("p"), [SAYS.folder(3), SAYS.someHidden(1)]],
    ["hidden files in a folder", [dirRow("p", 3, 2)], one("p"), [SAYS.folder(3), SAYS.someHidden(2)]],
    ["several rows, counts summed", [dirRow("p", 4, 1), dirRow("q", 2), fileRow("k.env", 1)], SAYS.deleteMany(3), [SAYS.manyWithFolders(6, 2), SAYS.someHidden(2)]],
    ["several rows, one file in one folder", [dirRow("p", 1), fileRow("a")], SAYS.deleteMany(2), [SAYS.manyWithFolders(1, 1)]],
    ["several rows, one of two folders has files", [dirRow("p", 4), dirRow("q", 0)], SAYS.deleteMany(2), [SAYS.manyWithFolders(4, 1)]],
    ["several rows, two folders of one file each", [dirRow("p", 1), dirRow("q", 1)], SAYS.deleteMany(2), [SAYS.manyWithFolders(2, 2)]],
    ["several files", [fileRow("a"), fileRow("b")], SAYS.deleteMany(2), [SAYS.many]],
]) {
    test(`delete: ${what}`, async () => {
        const d = await del(rows);
        assert.equal(d.title, title);
        assert.deepEqual(d.body, body);
    });
}

test("delete: Cancel has the focus, and the buttons call what they say", async () => {
    const { p } = await del([fileRow("a")]);
    sameNode(document.activeElement, button("Cancel"));
    await tap(button("Delete"));
    assert.equal(p.onConfirm.calls.length, 1);
    await tap(button("Cancel"));
    assert.equal(p.onClose.calls.length, 1);
    await press(document.activeElement, "Escape");
    assert.equal(p.onClose.calls.length, 2);
});

test("delete: busy holds Delete, and each refusal is shown", async () => {
    await del([fileRow("a")], { busy: true, refusals: ["The session's files could not be changed.", "That name is reserved."] });
    assert.equal(button("Delete").disabled, true);
    assert.deepEqual($$("[role=alert]").map((n) => n.textContent), ["The session's files could not be changed.", "That name is reserved."]);
});

test("delete: a hostile name in the title and in a refusal", async () => {
    await del([fileRow(HOSTILE)], { refusals: [`A file or folder named ${HOSTILE} is already in agent.`] });
    drawnSafely($(".chat-dialog h2"));
    drawnSafely($("[role=alert]"));
});

// --- the move dialog: the field, its completion and the keys ---

const entry = (name, kind = "dir") => ({ name, kind, size: 0, mtimeMs: 0, hidden: false, readonly: false });
const TREE = { "": [entry("agent")], agent: [entry("plots"), entry("tables"), entry("x.txt", "file")], "agent/plots": [] };
const move = async (over = {}) => {
    const p = { names: ["out.json"], busy: false, onMove: spy(), onClose: spy(), complete: async (parent) => TREE[parent] ?? null, ...over };
    await mount(FilesMoveDialog, p);
    return { p, input: $("#fdlg-mv-in") };
};
const options = () => $$("[role=option]").map((n) => n.textContent);

test("move: the literals, the focus on the field, and Move disabled while empty", async () => {
    const { input } = await move();
    assert.equal($(".chat-dialog h2").textContent, SAYS.moveOne + "out.json");
    assert.equal($("label").textContent, "Folder");
    sameNode(document.activeElement, input);
    assert.equal(button("Move").disabled, true);
    assert.ok(button("Cancel"));
    await type(input, "  ");
    assert.equal(button("Move").disabled, true, "spaces are empty");
    await type(input, "agent");
    assert.equal(button("Move").disabled, false);
});

test("move: several rows", async () => {
    await move({ names: ["a", "b"] });
    assert.equal($(".chat-dialog h2").textContent, SAYS.moveMany(2));
});

test("move: folders complete by prefix, and Tab or Enter on a highlighted one takes it", async () => {
    const { p, input } = await move();
    await type(input, "agent/");
    assert.deepEqual(options(), ["plots", "tables"], "folders only");
    await type(input, "agent/TA");
    assert.deepEqual(options(), ["tables"]);
    await press(input, "Tab");
    assert.equal(input.value, "agent/tables/");
    await type(input, "agent/");
    await press(input, "ArrowDown");
    await press(input, "Enter");
    assert.equal(input.value, "agent/plots/");
    assert.equal(p.onMove.calls.length, 0, "taking a folder does not move");
    await press(input, "Enter");
    assert.deepEqual(p.onMove.calls, [["agent/plots"]]);
});

test("move: Enter moves; busy and empty do not", async () => {
    const a = await move();
    await press(a.input, "Enter");
    assert.equal(a.p.onMove.calls.length, 0, "empty");
    await type(a.input, "agent");
    await press(a.input, "Enter", { isComposing: true });
    assert.equal(a.p.onMove.calls.length, 0, "composing");
    await press(a.input, "Enter");
    assert.deepEqual(a.p.onMove.calls, [["agent"]]);
    render(null, root); document.body.innerHTML = "";
    const b = await move({ busy: true, initial: "agent" });
    assert.equal(button("Move").disabled, true);
    await press(b.input, "Enter");
    assert.equal(b.p.onMove.calls.length, 0);
});

test("move: Escape with the list open closes only the list, and the next Escape the dialog", async () => {
    const { p, input } = await move();
    await type(input, "agent/");
    assert.ok($("[role=listbox]"));
    await press(input, "Escape");
    sameNode($("[role=listbox]"), null);
    assert.equal(p.onClose.calls.length, 0, "the dialog stays");
    await press(input, "Escape");
    assert.equal(p.onClose.calls.length, 1);
});

test("move: a refusal is shown, and a path that is not one says there is no such folder", async () => {
    const { p, input } = await move({ refusal: "That name is reserved." });
    assert.equal($("[role=alert]").textContent, "That name is reserved.");
    await type(input, "../x");
    await press(input, "Enter");
    assert.equal($("[role=alert]").textContent, SAYS.noFolder("../x"));
    assert.equal(p.onMove.calls.length, 0);
    await type(input, "agent");
    assert.equal($("[role=alert]").textContent, "That name is reserved.", "editing drops the dialog's own sentence");
});

test("move: a hostile name in the title, a completion, the typed path and a refusal", async () => {
    const { input } = await move({ names: [HOSTILE], refusal: `A file or folder named ${HOSTILE} is already in agent.`, complete: async () => [{ ...entry(HOSTILE), realName: HOSTILE }] });
    drawnSafely($(".chat-dialog h2"));
    drawnSafely($("[role=alert]"));
    drawnSafely($("[role=option]"));
    await type(input, HOSTILE);
    drawnSafely($(".fdlg-marked"));
});

// --- the rename field ---

const rename = async (name = "report.tar.gz", kind = "file", over = {}) => {
    const p = { name, kind, onCommit: spy(), onCancel: spy(), ...over };
    await mount(FileRenameField, p);
    return { p, input: $("input") };
};
const selected = (i) => i.value.slice(i.selectionStart, i.selectionEnd);

test("rename: focus on mount, the name selected up to its extension, whole for a folder or a dot name", async () => {
    for (const [name, kind, want] of [["report.tar.gz", "file", "report.tar"], ["v1.2", "dir", "v1.2"], [".env", "file", ".env"], ["Makefile", "file", "Makefile"]]) {
        const { input } = await rename(name, kind);
        sameNode(document.activeElement, input);
        assert.equal(selected(input), want, name);
        assert.equal(input.getAttribute("aria-label"), "Rename");
        render(null, root); document.body.innerHTML = "";
    }
});

test("rename: Enter commits a changed name, Escape cancels", async () => {
    const { p, input } = await rename();
    await type(input, "new.gz");
    await press(input, "Enter");
    assert.deepEqual(p.onCommit.calls, [["new.gz"]]);
    await press(input, "Escape");
    assert.equal(p.onCancel.calls.length, 1);
    assert.equal(p.onCommit.calls.length, 1);
});

test("rename: an unchanged, empty or blank name cancels", async () => {
    for (const value of ["report.tar.gz", "", "   "]) {
        const { p, input } = await rename();
        await type(input, value);
        await press(input, "Enter");
        assert.equal(p.onCommit.calls.length, 0, JSON.stringify(value));
        assert.equal(p.onCancel.calls.length, 1, JSON.stringify(value));
        render(null, root); document.body.innerHTML = "";
    }
});

test("rename: Enter and Escape while composing do nothing, and busy does not commit", async () => {
    const { p, input } = await rename();
    await type(input, "x");
    await press(input, "Enter", { isComposing: true });
    await press(input, "Enter", { keyCode: 229 });
    await press(input, "Escape", { isComposing: true });
    assert.equal(p.onCommit.calls.length + p.onCancel.calls.length, 0);
    render(null, root); document.body.innerHTML = "";
    const b = await rename("a", "file", { busy: true });
    await type(b.input, "b");
    await press(b.input, "Enter");
    assert.equal(b.p.onCommit.calls.length, 0);
});

test("rename: its keys and presses do not reach the row around it", async () => {
    const { input } = await rename();
    const reached = [];
    for (const t of ["keydown", "click", "dblclick", "pointerdown", "contextmenu"]) document.body.addEventListener(t, () => reached.push(t), { once: true });
    await press(input, "Delete");
    for (const t of ["click", "dblclick", "pointerdown", "contextmenu"]) input.dispatchEvent(new dom.window.MouseEvent(t, { bubbles: true }));
    assert.deepEqual(reached, []);
});

test("rename: the marked line only while the text needs it, and a hostile refusal", async () => {
    const { input } = await rename("plain.txt");
    sameNode($(".fdlg-marked"), null);
    await type(input, HOSTILE);
    drawnSafely($(".fdlg-marked"));
    await type(input, "plain.txt");
    sameNode($(".fdlg-marked"), null);
    render(null, root); document.body.innerHTML = "";
    await rename("a", "file", { refusal: `A file or folder named ${HOSTILE} is already in agent.` });
    drawnSafely($("[role=alert]"));
});
