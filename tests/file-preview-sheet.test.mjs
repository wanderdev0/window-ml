// file-preview-sheet.test.mjs — a workbook in the chat page's file overlay (src/chat/sheet-table.tsx inside file-preview.tsx):
// the line saying what is not drawn, cells as inert text, the sheet names and which sheet is asked for, a late answer, and an
// empty sheet. Over the fake host, as file-preview-overlay.test.mjs.
import { test, before, afterEach } from "node:test";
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

let FilePreviewOverlay, filePreviewOpen, previewSteps, openFilePreview, sheetNotice, columnName, cursorTip;
before(async () => {
    ({ FilePreviewOverlay, filePreviewOpen, previewSteps, openFilePreview } = await import("../src/chat/file-preview.tsx"));
    ({ sheetNotice, columnName } = await import("../src/chat/sheet-table.tsx"));
    ({ cursorTip } = await import("../src/sidebar/ui-kit.tsx"));
});

const KEY = "r:aaaa0001";
const runtime = { id: "r", name: "r", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, filePreview: true }, grants: [{ scope: "view" }, { scope: "drive" }] };
const summary = { id: { runtime: "r", hash: "aaaa0001" }, kind: "agent", status: "running", task: "t", createdTs: 1000, lastTs: 1000, pendingApprovals: 0, saved: true };

const BASE = "Cell values only. Formatting, formulas and charts are not shown.";
const HOSTILE = ["<b>bold</b>", "[x](javascript:alert(1))", "a‮gpj.exe", "<img src=x onerror=alert(1)>", "rows columns cells sheets"];
const SHEETS = [{ name: "Draft", hidden: true }, { name: "Main <i>rows</i>" }, { name: "Empty" }];
const BOOK = [
    { sheets: SHEETS, sheet: 0, columns: 1, cut: [], rows: [{ n: 1, cells: ["draft cell"] }] },
    { sheets: SHEETS, sheet: 1, columns: 5, cut: [], rows: [
        { n: 1, cells: HOSTILE },
        { n: 7, cells: [{ date: "2026-12-24", stored: "46380" }, { formula: true }, null, "12"] },
    ] },
    { sheets: SHEETS, sheet: 2, columns: 0, cut: [], rows: [] },
];
const TREE = () => [
    { name: "book.xlsx", size: 4000, mtimeMs: 1, preview: { table: BOOK } },
    { name: "other.xlsx", size: 4000, mtimeMs: 1, preview: { table: BOOK } },
];

let host, store, over;
async function setup(tree = TREE()) {
    host = new FakeHost({ runtimes: [runtime], sessions: [{ summary }] });
    host.setFiles(KEY, tree);
    store = new ChatStore(host);
    store.start();
    await flush();
    document.body.innerHTML = "";
    over = document.createElement("div");
    document.body.append(over);
    render(h(FilePreviewOverlay, { store }), over);
    await frame();
}
const dialog = () => document.querySelector('[role="dialog"]');
const loading = () => /Loading…/.test(dialog()?.textContent ?? "Loading…");
async function openFile(name) { openFilePreview(KEY, name, name); await frame(); await until(() => !loading()); }
const notice = () => dialog().querySelector(".chat-overlay-notice")?.textContent ?? null;
const pill = (name) => [...dialog().querySelectorAll(".chat-sheet-names button")].find((b) => b.querySelector(".chat-sheet-name").textContent === name);
const click = async (el) => { assert.ok(el, "no such element"); el.dispatchEvent(new dom.window.Event("click", { bubbles: true })); await frame(); };
const cells = () => [...dialog().querySelectorAll(".chat-sheet-table tbody td")];
const previews = () => host.commands.filter((c) => c.type === "files.preview");
const current = () => dialog().querySelector('.chat-sheet-names [aria-current="true"] .chat-sheet-name').textContent;
/** The tip the panel's tooltip layer holds once the pointer is on `el`. */
const tipOn = (el) => {
    cursorTip.value = null;
    for (const t of ["pointermove", "PointerMove"]) el.dispatchEvent(new dom.window.Event(t, { bubbles: true }));
    return cursorTip.value;
};

/** Every `files.preview` waits for its own release, so answers can arrive in any order. */
function holdEach() {
    const held = [], real = store.filePreview.bind(store);
    store.filePreview = (...args) => new Promise((resolve) => held.push(() => real(...args).then(resolve)));
    return held;
}

afterEach(() => { filePreviewOpen.value = null; previewSteps.value = null; if (over) render(null, over); });

// --- the line that is always there: fixed sentences from `cut` and the bounds, nothing from the file ---

const SENTENCE = {
    rows: "Showing the first 2 rows that hold a value.",
    columns: "Columns past AX are not shown.",
    cells: "Long cells are cut at 1,000 characters.",
    sheets: "Only the first 100 sheets are listed.",
};

test("column letters run A to Z, then AA, AB and on", () => {
    assert.deepEqual([0, 1, 25, 26, 27, 49, 51, 52].map(columnName), ["A", "B", "Z", "AA", "AB", "AX", "AZ", "BA"]);
});

test("with nothing cut the line is the fixed one, and it is drawn without a click", async () => {
    await setup();
    await openFile("book.xlsx");
    assert.equal(notice(), BASE);
});

test("each cut alone adds its one sentence", () => {
    for (const [kind, sentence] of Object.entries(SENTENCE)) assert.equal(sheetNotice({ rows: [{}, {}], cut: [kind] }), `${BASE} ${sentence}`);
});

test("all cuts together, in one order whatever order they come in", () => {
    assert.equal(sheetNotice({ rows: [{}, {}], cut: ["sheets", "cells", "columns", "rows"] }), [BASE, ...Object.values(SENTENCE)].join(" "));
});

test("one row drawn is said in the singular, and a long count is grouped", () => {
    assert.match(sheetNotice({ rows: [{}], cut: ["rows"] }), /Showing the first row that holds a value\./);
    assert.match(sheetNotice({ rows: Array(1234).fill({}), cut: ["rows"] }), /Showing the first 1,234 rows/);
});

test("each cut reaches the screen from the answer", async () => {
    for (const [kind, sentence] of Object.entries(SENTENCE)) {
        await setup([{ name: "c.xlsx", size: 9, mtimeMs: 1, preview: { table: [{ sheets: [{ name: "rows" }], sheet: 0, columns: 1, cut: [kind], rows: [{ n: 1, cells: ["cells"] }, { n: 2, cells: ["sheets"] }] }] } }]);
        await openFile("c.xlsx");
        assert.equal(notice(), `${BASE} ${sentence}`);
    }
});

test("no sheet name or cell text is in the line", async () => {
    await setup();
    await openFile("book.xlsx");
    for (const word of ["Main", "Draft", "Empty", "bold", "javascript", "rows columns"]) assert.ok(!notice().includes(word), word);
});

// --- the grid: the file's strings are text, and what a cell stands for is said ---

test("letters across the top, the sheet's own row numbers at the left, row 1 a row like any other", async () => {
    await setup();
    await openFile("book.xlsx");
    const table = dialog().querySelector(".chat-sheet-table");
    assert.deepEqual([...table.querySelectorAll("thead th")].map((c) => c.textContent), ["", "A", "B", "C", "D", "E"]);
    assert.deepEqual([...table.querySelectorAll("tbody th")].map((c) => c.textContent), ["1", "7"]);
    assert.equal(cells().length, 10, "a short row is padded with empty cells");
    assert.equal(cells()[7].textContent, "", "null is empty");
});

test("markup, a javascript link and a direction override in a cell are inert text in their own direction box", async () => {
    await setup();
    await openFile("book.xlsx");
    assert.deepEqual(cells().slice(0, 5).map((c) => c.textContent), HOSTILE);
    const table = dialog().querySelector(".chat-sheet-table");
    assert.equal(table.querySelectorAll("a, b, i, img, script").length, 0);
    for (const c of cells().slice(0, 5)) assert.equal(c.firstElementChild.getAttribute("dir"), "auto");
    for (const n of dialog().querySelectorAll(".chat-sheet-name")) assert.equal(n.getAttribute("dir"), "auto");
    assert.equal(dialog().querySelectorAll(".chat-sheet-names i").length, 0, "a sheet's name is text");
    assert.equal(dialog().querySelectorAll("[title]").length, 0);
});

test("a date shows the date, and its tip the stored number as plain text", async () => {
    await setup();
    await openFile("book.xlsx");
    const el = dialog().querySelector(".chat-sheet-date");
    assert.equal(el.textContent, "2026-12-24");
    const tip = tipOn(el);
    assert.equal(tip.text, "Stored in the file as 46380");
    assert.equal(tip.plain, true);
});

test("a formula with no stored result reads 'not calculated', with a tip of ours", async () => {
    await setup();
    await openFile("book.xlsx");
    const el = dialog().querySelector(".chat-sheet-nocalc");
    assert.equal(el.textContent, "not calculated");
    const tip = tipOn(el);
    assert.equal(tip.text, "The file holds a formula here and no result for it.");
});

test("a workbook has no rendered/raw switch", async () => {
    await setup();
    await openFile("book.xlsx");
    sameNode(dialog().querySelector(".chat-preview-seg"), null);
});

// --- the sheets: what is asked for, what is marked, and an answer that comes late ---

test("the first open sends no sheet and marks the one the runtime chose; a hidden one is marked", async () => {
    await setup();
    await openFile("book.xlsx");
    assert.equal(previews().length, 1);
    assert.ok(!("sheet" in previews()[0]));
    assert.equal(current(), "Main <i>rows</i>");
    assert.equal(pill("Draft").querySelector(".chat-sheet-hidden").textContent.trim(), "hidden");
    sameNode(pill("Empty").querySelector(".chat-sheet-hidden"), null);
});

test("choosing a sheet asks for it; choosing the current one asks for nothing", async () => {
    await setup();
    await openFile("book.xlsx");
    await click(pill("Main <i>rows</i>"));
    assert.equal(previews().length, 1);
    await click(pill("Draft"));
    await until(() => !loading());
    assert.equal(previews()[1].sheet, 0);
    assert.equal(current(), "Draft");
    assert.equal(cells()[0].textContent, "draft cell");
});

test("while a sheet loads the names stay, the body says Loading, and a late answer for another sheet is dropped", async () => {
    await setup();
    await openFile("book.xlsx");
    const held = holdEach();
    const row = dialog().querySelector(".chat-sheet-names");
    await click(pill("Draft"));
    sameNode(dialog().querySelector(".chat-sheet-names"), row, "the same row, so it keeps its scroll and focus");
    assert.ok(loading());
    sameNode(dialog().querySelector(".chat-sheet-table"), null);
    assert.equal(notice(), BASE);
    assert.equal(current(), "Draft");
    await click(pill("Empty"));
    held[1](); await frame();
    held[0](); await frame();
    assert.equal(current(), "Empty");
    assert.match(dialog().textContent, /No cell values in this sheet\./);
    assert.ok(!dialog().textContent.includes("draft cell"));
});

test("another file starts at the default sheet again, and shows nothing of the last one while it loads", async () => {
    await setup();
    await openFile("book.xlsx");
    await click(pill("Draft"));
    await until(() => !loading());
    const held = holdEach();
    openFilePreview(KEY, "other.xlsx", "other.xlsx");
    await frame();
    sameNode(dialog().querySelector(".chat-sheet-names"), null);
    assert.equal(notice(), null);
    held[0](); await frame();
    assert.ok(!("sheet" in previews().at(-1)));
    assert.equal(current(), "Main <i>rows</i>");
});

test("a sheet with no rows says so and draws no grid", async () => {
    await setup();
    await openFile("book.xlsx");
    await click(pill("Empty"));
    await until(() => !loading());
    sameNode(dialog().querySelector(".chat-sheet-table"), null);
    assert.match(dialog().textContent, /No cell values in this sheet\./);
});

test("a workbook with one sheet has no row of names", async () => {
    await setup([{ name: "one.xlsx", size: 9, mtimeMs: 1, preview: { table: [{ sheets: [{ name: "Only" }], sheet: 0, columns: 1, cut: [], rows: [{ n: 1, cells: ["x"] }] }] } }]);
    await openFile("one.xlsx");
    sameNode(dialog().querySelector(".chat-sheet-names"), null);
    assert.ok(dialog().querySelector(".chat-sheet-table"));
});

test("Left and Right step files, but not from the row of sheet names", async () => {
    await setup();
    await openFile("book.xlsx");
    previewSteps.value = { key: KEY, items: [{ path: "book.xlsx", name: "book.xlsx" }, { path: "other.xlsx", name: "other.xlsx" }] };
    await frame();
    const press = async (el) => { el.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })); await frame(); };
    await press(pill("Draft"));
    assert.equal(filePreviewOpen.value.path, "book.xlsx");
    await press(document.body);
    assert.equal(filePreviewOpen.value.path, "other.xlsx");
});

test("the fake host refuses a sheet past the end, and one for a file that has none", async () => {
    await setup([...TREE(), { name: "a.txt", size: 1, mtimeMs: 1, preview: { text: "a" } }]);
    for (const [path, sheet] of [["book.xlsx", 3], ["a.txt", 0]]) {
        const r = await store.filePreview(KEY, path, sheet);
        assert.deepEqual(r.error, { code: "invalid", message: "there is no such sheet in this file" });
    }
});

test("a sheet whose only values are past the last column drawn does not say it has none", async () => {
    await setup([{ name: "wide.xlsx", size: 1, mtimeMs: 1, preview: { table: [{ sheets: [{ name: "Wide" }], sheet: 0, columns: 0, cut: ["columns"], rows: [] }] } }]);
    await openFile("wide.xlsx");
    assert.match(dialog().textContent, /No cell values up to column AX\./);
    assert.doesNotMatch(dialog().textContent, /No cell values in this sheet/);
});
