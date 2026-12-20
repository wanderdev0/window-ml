// step-edits-row.test.mjs — the person's "edited N files" row on a python_exec step (src/sidebar/transcript/step-edits-row.tsx;
// FILE_ATTACHMENTS.md, "A cell's edits as diffs", slice 3): collapsed by default, it opens to each file's diff, or to its sizes
// and why there is none. File names and row text are outside text: drawn as text, never as markup.

import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
for (const k of ["window", "document", "navigator", "HTMLElement", "Node", "Event", "MouseEvent", "getComputedStyle"]) globalThis[k] ??= dom.window[k];
const { h, render } = createRequire(import.meta.url)("preact");
const { StepEditsRow } = await import("../src/sidebar/transcript/step-edits-row.tsx");

const mount = () => { const el = document.createElement("div"); document.body.appendChild(el); return el; };
const flush = () => new Promise((r) => setTimeout(r, 0));
const EDITS = { files: [
    { path: "agent/a.py", change: "edited", before: 9, after: 9, rows: [{ kind: "del", text: "old = 1", a: 1 }, { kind: "add", text: "new = 2", b: 1 }] },
    { path: "agent/b.bin", change: "edited", before: 5, after: 6, stat: "binary" },
    { path: "agent/c.txt", change: "edited", before: 7, after: 8, stat: "shared" },
    { path: "agent/big.txt", change: "edited", before: 100, after: 200, stat: "long" },
], more: 2 };
/** The row's toggle: its one control. */
const toggle = (root) => root.querySelector("button[aria-expanded]") ?? assert.fail(`no toggle: ${root.innerHTML}`);

// --- the collapsed row ---

test("collapsed by default: one line counting every file the cell changed, the stored entries and the rest", () => {
    const root = mount();
    render(h(StepEditsRow, { edits: EDITS }), root);
    assert.match(root.textContent, /edited 6 files/);
    assert.equal(toggle(root).getAttribute("aria-expanded"), "false");
    assert.ok(!root.textContent.includes("old = 1"), "no diff is drawn while collapsed");
    render(null, root);
});

test("one file reads in the singular", () => {
    const root = mount();
    render(h(StepEditsRow, { edits: { files: [EDITS.files[0]] } }), root);
    assert.match(root.textContent, /edited 1 file\b/);
    render(null, root);
});

test("UPGRADE: a step with no `edits` (stored before slice 3) draws nothing", () => {
    const root = mount();
    render(h(StepEditsRow, { edits: undefined }), root);
    assert.equal(root.innerHTML, "");
    render(null, root);
});

// --- the open row ---

test("opened: each file by path, a diff for one with rows, sizes and why for one without, and the count past the entries", async () => {
    const root = mount();
    render(h(StepEditsRow, { edits: EDITS }), root);
    toggle(root).click(); await flush();
    assert.equal(toggle(root).getAttribute("aria-expanded"), "true");
    const text = root.textContent;
    for (const f of EDITS.files) assert.ok(text.includes(f.path), `${f.path} is not named`);
    assert.ok(root.querySelector(".dline-del")?.textContent.includes("old = 1"), "a.py's removed line");
    assert.ok(root.querySelector(".dline-add")?.textContent.includes("new = 2"), "a.py's added line");
    assert.match(text, /agent\/b\.bin[\s\S]*5[\s\S]*6/, "b.bin's sizes before and after");
    assert.match(text, /also changed outside this cell/, "c.txt's why, in the model line's words");
    assert.match(text, /diff too long to keep/, "big.txt's why");
    assert.match(text, /and 2 more/);
    render(null, root);
});

test("a path and a row's text are drawn as text: markup in either is not markup", async () => {
    const root = mount();
    const evil = { files: [{ path: "agent/<img src=x onerror=alert(1)>.py", change: "new", after: 3, rows: [{ kind: "add", text: "<b>bold</b>", b: 1 }] }] };
    render(h(StepEditsRow, { edits: evil }), root);
    toggle(root).click(); await flush();
    assert.equal(root.querySelector("img"), null, "the path became an element");
    assert.equal(root.querySelector("b"), null, "the row text became an element");
    assert.ok(root.textContent.includes("<img src=x onerror=alert(1)>"));
    render(null, root);
});
