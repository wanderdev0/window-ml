// csv-renderer — the CSV and TSV renderer of a cell's edits and the stored `head` it reads (FILE_ATTACHMENTS.md, "File-type
// renderers for a cell's edits"): the grid's records and pairing, when it returns nothing, the head the close stores, the
// rendered|raw switch in the edits row, and a step stored before `head` existed (the upgrade row).

import { test } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import fs from "node:fs";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import "./stub-css.mjs";
import { cellEdits } from "../src/session/cell-edits.ts";
import { stepEdits, STEP_EDITS_HEAD_MAX_BYTES } from "../src/session/step-edits.ts";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
for (const k of ["window", "document", "navigator", "HTMLElement", "Node", "Event", "MouseEvent", "getComputedStyle"]) globalThis[k] ??= dom.window[k];
const { h, render } = createRequire(import.meta.url)("preact");
const { csvRowsView } = await import("../src/sidebar/transcript/csv-renderer.tsx");
const { renderFile } = await import("../src/sidebar/transcript/file-renderers.ts");
const { StepEditsRow } = await import("../src/sidebar/transcript/step-edits-row.tsx");

const enc = new TextEncoder();
const flush = async (n = 3) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const del = (text, a) => ({ kind: "del", text, a });
const add = (text, b) => ({ kind: "add", text, b });
const same = (text, a, b = a) => ({ kind: "same", text, a, b });
const gap = (skipped) => ({ kind: "gap", skipped });

/** Draw a VNode (or a component) into a fresh element. */
async function drawn(node) {
    const el = document.createElement("div");
    document.body.appendChild(el);
    render(node, el);
    await flush();
    return { el, done: () => { render(null, el); el.remove(); } };
}
const cellsOf = (tr) => [...tr.querySelectorAll("td")].slice(1).map((td) => td.textContent);

// --- the grid: records, pairing and the header ---

test("k removed rows followed directly by k added rows are k replaced pairs, by position, with the differing cells marked", async () => {
    const rows = [same("id,qty,note", 1), del("a,1,x", 2), del("b,2,y", 3), add("a,1,z", 2), add("b,5,y", 3), same("", 4)];
    const { el, done } = await drawn(csvRowsView(rows, undefined));
    const trs = [...el.querySelectorAll("tbody tr")];
    assert.deepEqual(trs.map((t) => t.className), ["csvr-del csvr-rep", "csvr-del csvr-rep", "csvr-add csvr-rep", "csvr-add csvr-rep"]);
    assert.deepEqual([...el.querySelectorAll("thead th")].slice(1).map((t) => t.textContent), ["id", "qty", "note"]);
    const marked = (tr) => [...tr.querySelectorAll("td")].slice(1).map((td) => td.classList.contains("csvr-cell-diff"));
    assert.deepEqual(marked(trs[0]), [false, false, true], "a,1,x against a,1,z: the note differs");
    assert.deepEqual(marked(trs[1]), [false, true, false], "b,2,y against b,5,y: the qty differs");
    assert.deepEqual(marked(trs[2]), [false, false, true]);
    done();
});

test("any other shape is removed and added records, unpaired, and nothing is paired by content", async () => {
    for (const rows of [
        [same("id,qty", 1), del("a,1", 2), del("b,2", 3), add("a,1", 2)],
        [same("id,qty", 1), del("a,1", 2), same("c,3", 3, 2), add("a,9", 3)],
        [same("id,qty", 1), add("a,1", 2), del("a,2", 3)],
    ]) {
        const { el, done } = await drawn(csvRowsView(rows, undefined));
        assert.equal(el.querySelectorAll(".csvr-rep").length, 0, JSON.stringify(rows));
        assert.equal(el.querySelectorAll(".csvr-cell-diff").length, 0);
        done();
    }
});

test("the trailing context row of the final newline is not a record; an empty removed or added line gives nothing", async () => {
    const base = [same("id,qty", 1), del("a,1", 2), add("a,2", 2)];
    const { el, done } = await drawn(csvRowsView([...base, same("", 3)], undefined));
    assert.equal(el.querySelectorAll("tbody tr").length, 2, "the empty context row drew a record");
    done();
    assert.equal(csvRowsView([...base, add("", 3)], undefined), null, "an added blank line drew a grid");
    assert.equal(csvRowsView([same("id,qty", 1), del("", 2), add("a,2", 2)], undefined), null, "a removed blank line drew a grid");
});

test("the header: a stored head, line 1 as context, a new file's first line, a deleted file's first line; otherwise nothing", async () => {
    assert.ok(csvRowsView([gap(18), del("a,1", 20), add("a,2", 20)], "id,qty"), "under a stored head");
    assert.ok(csvRowsView([add("id,qty", 1), add("a,1", 2), same("", 1, 3)], undefined), "a new file");
    assert.ok(csvRowsView([del("id,qty", 1), del("a,1", 2), same("", 3, 1)], undefined), "a deleted file");
    assert.equal(csvRowsView([del("id,qty", 1), add("ID,qty", 1), same("a,1", 2)], undefined), null, "a replaced header drew a grid");
    assert.equal(csvRowsView([same("id,qty", 1), same("a,1", 2)], undefined), null, "context alone drew a grid");
    assert.equal(csvRowsView([same("justone", 1), add("x", 2)], undefined), null, "a one-column file drew a grid");
});

test("a record that spans lines (an odd count of quotes) gives nothing; a quoted delimiter keeps the record's shape", async () => {
    assert.equal(csvRowsView([same("id,note", 1), add('a,"two', 2), add('lines",x', 3)], undefined), null);
    const { el, done } = await drawn(csvRowsView([same("id,note", 1), add('a,"x, y"', 2)], undefined));
    assert.deepEqual(cellsOf(el.querySelector("tbody tr")), ["a", "x, y"]);
    done();
});

test("TSV and CRLF lines parse as their records, numbers are right-aligned, a gap is the grid's gap", async () => {
    const { el, done } = await drawn(csvRowsView([same("id\tqty\r", 1), gap(5), del("a\t1,200\r", 7), add("a\t-3.5\r", 7)], undefined));
    const trs = [...el.querySelectorAll("tbody tr")];
    assert.match(trs[0].textContent, /5 unchanged records/);
    assert.deepEqual(cellsOf(trs[1]), ["a", "1,200"]);
    assert.ok(trs[1].querySelectorAll("td")[2].classList.contains("r-td-num"));
    assert.ok(!trs[1].querySelectorAll("td")[1].classList.contains("r-td-num"));
    assert.ok(trs[2].querySelectorAll("td")[2].classList.contains("r-td-num"));
    done();
});

test("the registry draws CSV and TSV rows and whole text, and a throw in a renderer is nothing", () => {
    const rows = [same("id,qty", 1), del("a,1", 2), add("a,2", 2)];
    assert.ok(renderFile("csv", { form: "rows", rows }));
    assert.equal(renderFile("txt", { form: "rows", rows }), null);
    assert.equal(renderFile("csv", { form: "rows", rows: [null] }), null, "a renderer's throw reached the caller");
});

test("a whole-text CSV draws line 1 as its header and each line after it as one record, numbered by its line in the file", async () => {
    const view = renderFile("csv", { form: "whole text", text: "id,qty\na,1\nb,2\n", ext: "csv", cut: false });
    assert.ok(view, "the whole-text form drew nothing");
    const { el, done } = await drawn(view);
    assert.deepEqual([...el.querySelectorAll("thead th")].slice(1).map((t) => t.textContent), ["id", "qty"]);
    const trs = [...el.querySelectorAll("tbody tr")];
    assert.deepEqual(trs.map(cellsOf), [["a", "1"], ["b", "2"]]);
    assert.deepEqual(trs.map((tr) => tr.querySelector("td.r-df-idx").textContent), ["2", "3"]);
    done();
});

test("a cut whole text that ends inside a line drops that line, and draws nothing when the line opens a quote", async () => {
    const cut = (text) => renderFile("csv", { form: "whole text", text, ext: "csv", cut: true });
    const { el, done } = await drawn(cut("id,qty\na,1\nb,2"));
    assert.deepEqual([...el.querySelectorAll("tbody tr")].map(cellsOf), [["a", "1"]], "the partial last line was drawn as a record");
    done();
    assert.equal(cut('id,qty\na,1\nb,"2'), null, "a cut inside a quoted field drew a grid");
    assert.ok(renderFile("csv", { form: "whole text", text: "id,qty\na,1\nb,2", ext: "csv", cut: false }), "an uncut file with no final newline lost its last record");
});

test("a whole-text CSV with a record of another width past the sniffer's first lines draws nothing", () => {
    const whole = (last) => renderFile("csv", { form: "whole text", text: ["id,p,q", ...Array.from({ length: 8 }, (_, i) => `r${i},a,b`), last].join("\n") + "\n", ext: "csv", cut: false });
    assert.ok(whole("r9,a,b"), "ten even lines drew nothing");
    assert.equal(whole("r9,a"), null, "a short record on line 10 was drawn");
    assert.equal(whole("r9,a,b,c"), null, "a long record on line 10 was drawn");
});

// --- the head the close stores ---

const side = (t) => (t === undefined ? { existed: false, size: 0 } : { existed: true, size: enc.encode(t).length, bytes: enc.encode(t) });
const body = Array.from({ length: 19 }, (_, i) => `r${i + 1},a,b`);
const far = (hdr, last) => [hdr, ...body, last].join("\n") + "\n";
const close = (path, before, after) => cellEdits([{ path, before: side(before), after: side(after), shared: false }], { forms: [], hidden: () => false }).files[0];

test("the close stores line 1 as head for a CSV or TSV edited away from it, and none otherwise", () => {
    assert.equal(close("agent/x.csv", far("id,p,q", "r20,a,b"), far("id,p,q", "r20,c,d")).head, "id,p,q");
    assert.equal(close("agent/x.TSV", far("id\tp", "r20\ta"), far("id\tp", "r20\tc")).head, "id\tp", "the extension is matched lowercased");
    assert.equal("head" in close("agent/x.txt", far("id,p,q", "r20,a,b"), far("id,p,q", "r20,c,d")), false, "a type with no renderer stored a head");
    assert.equal("head" in close("agent/x.csv", "id,p\nr1,a\n", "id,p\nr1,b\n"), false, "rows that hold line 1 stored a head");
    assert.equal("head" in close("agent/x.csv", far("", "r20,a,b"), far("", "r20,c,d")), false, "an empty line 1 stored a head");
    assert.equal("head" in close("agent/x.csv", far("id,p,q", "r20,a,b"), undefined), false, "a deleted file's rows hold line 1");
    const over = "h".repeat(STEP_EDITS_HEAD_MAX_BYTES) + ",b";
    assert.equal("head" in close("agent/x.csv", far(over, "r20,a,b"), far(over, "r20,c,d")), false, "a line 1 past the bound stored a head");
});

test("under a stored head the leading gap counts records, not the header; a deleted file's header is drawn once", async () => {
    const e = close("agent/x.csv", far("id,p,q", "r20,a,b"), far("id,p,q", "r20,c,d"));
    assert.equal(e.rows[0].kind, "gap", "fixture: the rows open with a gap over line 1");
    const shown = await drawn(csvRowsView(e.rows, e.head));
    assert.equal(shown.el.querySelector(".csvr-gap").textContent, `⋮ ${e.rows[0].skipped - 1} unchanged records`, "the leading gap counted the header");
    shown.done();
    const one = await drawn(csvRowsView([gap(1), del("a,1", 2), add("a,2", 2)], "id,qty"));
    sameNode(one.el.querySelector(".csvr-gap"), null, "a gap over the header alone drew an empty gap");
    one.done();
    const two = await drawn(csvRowsView([gap(5), del("a,1", 6), add("a,2", 6), gap(4), del("b,1", 11), add("b,2", 11)], "id,qty"));
    assert.deepEqual([...two.el.querySelectorAll(".csvr-gap")].map((g) => g.textContent), ["⋮ 4 unchanged records", "⋮ 4 unchanged records"], "a gap after the first lost a record");
    two.done();
    const gone = close("agent/x.csv", "id,p\nr1,a\nr2,b\n", undefined);
    assert.equal("head" in gone, false, "a deleted file whose rows hold line 1 stored a head");
    const { el, done } = await drawn(csvRowsView(gone.rows, gone.head));
    assert.deepEqual([...el.querySelectorAll("thead th")].slice(1).map((t) => t.textContent), ["id", "p"]);
    assert.deepEqual([...el.querySelectorAll("tbody tr")].map(cellsOf), [["r1", "a"], ["r2", "b"]], "the header was drawn again as a removed record");
    done();
});

test("the store drops a head past the bound and keeps one only beside its rows", () => {
    const rows = [add("x,y", 30)];
    const entry = (head) => ({ path: "agent/a.csv", change: "edited", before: 1, after: 2, model: { added: 1, removed: 0 }, rows, head });
    assert.equal(stepEdits({ files: [entry("a,b")] }).files[0].head, "a,b");
    assert.equal("head" in stepEdits({ files: [entry("h".repeat(STEP_EDITS_HEAD_MAX_BYTES + 1))] }).files[0], false);
    assert.equal("head" in stepEdits({ files: [{ path: "agent/a.csv", change: "edited", before: 1, after: 2, stat: "binary", head: "a,b" }] }).files[0], false, "an entry with no rows kept a head");
});

// --- the edits row: rendered and raw ---

test("a file whose type draws a view gets the rendered|raw switch, rendered first; raw is the line rows", async () => {
    const edits = { files: [{ path: "agent/t.csv", change: "edited", before: 9, after: 9, head: "id,qty", rows: [gap(18), del("a,1", 20), add("a,2", 20)] }] };
    const { el, done } = await drawn(h(StepEditsRow, { edits, defaultOpen: true }));
    assert.ok(el.querySelector(".r-df-scroll > .r-df-table"), "no grid");
    sameNode(el.querySelector(".dline-add"), null, "the line rows were drawn beside the grid");
    const [rendered, raw] = el.querySelectorAll(".rr-toggle button");
    assert.ok(rendered.classList.contains("on"));
    raw.click();
    await flush();
    sameNode(el.querySelector(".r-df-table"), null, "raw still drew the grid");
    assert.match(el.querySelector(".dline-add").textContent, /a,2/);
    done();
});

test("a file whose renderer returns nothing draws the line rows with no switch", async () => {
    const edits = { files: [{ path: "agent/t.csv", change: "edited", before: 9, after: 9, rows: [gap(18), del("a,1", 20), add("a,2", 20)] }, { path: "agent/a.py", change: "edited", before: 3, after: 3, rows: [del("x = 1", 1), add("x = 2", 1)] }] };
    const { el, done } = await drawn(h(StepEditsRow, { edits, defaultOpen: true }));
    sameNode(el.querySelector(".rr-toggle"), null, "a switch with nothing to switch to");
    assert.equal(el.querySelectorAll(".dlines").length, 2);
    done();
});

// --- the upgrade row: a step stored before `head` existed ---

test("a step stored at 98e644c1 draws the table where its rows hold line 1 and the line rows, with no switch, where they do not", async () => {
    const { edits } = JSON.parse(fs.readFileSync(new URL("./fixtures/step-edits-98e644c1.json", import.meta.url), "utf8"));
    assert.equal(JSON.stringify(edits).includes('"head"'), false, "fixture: written before head existed");
    const snapshot = JSON.stringify(edits);
    for (const f of edits.files) {
        const { el, done } = await drawn(h(StepEditsRow, { edits: { files: [f] }, defaultOpen: true }));
        if (f.path === "agent/short.csv") {
            assert.ok(el.querySelector(".r-df-table"), "the entry whose rows hold line 1 drew no table");
            assert.ok(el.querySelector(".rr-toggle"));
        } else {
            assert.equal(f.path, "agent/long.csv");
            sameNode(el.querySelector(".r-df-table"), null, "an old entry with no header drew a table");
            sameNode(el.querySelector(".rr-toggle"), null, "a switch with nothing to switch to");
            assert.ok(el.querySelector(".dline-add"));
        }
        done();
    }
    assert.equal(JSON.stringify(edits), snapshot, "drawing rewrote the stored step");
});
