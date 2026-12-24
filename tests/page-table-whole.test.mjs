// page-table-whole.test.mjs — a page table is read whole or refused, never cut: the walk that counts it, its limits, and the sentences.

import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { extractTable } from "../src/dom/dom.ts";
import { castTableColumns } from "../src/table/table-data.ts";
import { PAGE_TABLE_CAPS, PAGE_TABLE_WIRE_MAX, PAGE_WALK_MS, TableMeter, TableNotWhole, jsonBytes, notReadWhole, wholeHtml } from "../src/table/page-table-caps.ts";
import { PAGE_READ_MS, PAGE_TABLE_SLOW, checkPageTable } from "../src/sw/worker-page-read.ts";

const range = (n) => Array.from({ length: n }, (_, i) => i);
/** The first element of some HTML. */
const el = (html) => new JSDOM(`<body>${html}</body>`).window.document.body.firstElementChild;
const row = (cells, tag = "td") => `<tr>${cells.map((c) => `<${tag}>${c}</${tag}>`).join("")}</tr>`;
const refusal = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof TableNotWhole, String(e?.stack)); return e.why; } assert.fail("not refused"); };

/** A table of `n` empty rows (endless by default) that exists only as its walk: anything but the walk is a touch that is counted. */
function walked(n = Infinity) {
    const seen = { nodes: 0, touches: [] };
    const tr = { localName: "tr", getAttribute: () => null };
    const table = {
        matches: (s) => s === "table",
        ownerDocument: { createTreeWalker: () => ({ nextNode: () => (seen.nodes < n ? (seen.nodes++, tr) : null) }) },
        querySelectorAll: (s) => { seen.touches.push(s); return []; },
        querySelector: (s) => { seen.touches.push(s); return null; },
        get outerHTML() { seen.touches.push("outerHTML"); return ""; },
        get textContent() { seen.touches.push("textContent"); return ""; },
    };
    return { table, seen };
}

// --- whole: past the old cut of 5,000 rows and 200 columns ---

test("12,340 rows and 250 columns are read whole, native and ARIA", () => {
    const long = extractTable(el(`<table><thead>${row(["id", "v"], "th")}</thead><tbody>${range(12_340).map((i) => row([i, i % 7])).join("")}</tbody></table>`));
    assert.deepEqual([long.columns, long.rows.length, long.rows.at(-1)], [["id", "v"], 12_340, ["12339", String(12_339 % 7)]]);
    const wide = extractTable(el(`<table>${row(range(250), "th")}${row(range(250))}</table>`));
    assert.deepEqual([wide.columns.length, wide.rows[0].length, wide.rows[0][249]], [250, 250, "249"]);
    const aria = extractTable(el(`<div role="grid">${range(5_001).map((i) => `<div role="row"><span role="gridcell">${i}</span></div>`).join("")}</div>`));
    assert.deepEqual([aria.rows.length, aria.rows.at(-1)], [5_001, ["5000"]]);
});

test("merged cells still go to the HTML reader, wherever in the table they are", () => {
    assert.equal(extractTable(el(`<table>${row([1, 2]).repeat(6_000)}<tr><td colspan="2">x</td></tr></table>`)), null);
    assert.equal(extractTable(el(`<table><tr><td rowspan="2">x</td><td>1</td></tr>${row([2])}</table>`)), null);
});

// --- refused: each limit, both sides, and nothing collected first ---

test("a table past the row limit is refused after counting to it, with nothing else of it touched", () => {
    const { table, seen } = walked();
    assert.equal(refusal(() => extractTable(table, () => 0)), "has more than 1,000,000 rows");
    assert.equal(seen.nodes, PAGE_TABLE_CAPS.rows + 1);
    assert.deepEqual(seen.touches, []);
    // Control: at the limit the walk ends and the table is read.
    const at = walked(PAGE_TABLE_CAPS.rows);
    extractTable(at.table, () => 0);
    assert.deepEqual(at.seen.touches, ["tr"]);
});

test("a walk that takes too long is refused as that, soon after its limit, with no advice to retry", () => {
    const { table, seen } = walked();
    let t = 0;
    assert.equal(refusal(() => extractTable(table, () => (t += PAGE_WALK_MS / 2 + 1))), "took too long to read");
    assert.ok(seen.nodes <= 4096, `${seen.nodes} rows walked`);
    assert.deepEqual(seen.touches, []);
    for (const s of [notReadWhole('"#t"', "took too long to read"), PAGE_TABLE_SLOW]) {
        assert.match(s, /not read whole/);
        assert.doesNotMatch(s, /retry|settle|did not answer/i);
    }
    assert.ok(PAGE_WALK_MS < PAGE_READ_MS, "the page says why before the worker stops waiting");
});

test("the column and cell-length limits: at them read, past them refused", () => {
    const { columns, cell } = PAGE_TABLE_CAPS;
    assert.equal(extractTable(el(`<table>${row(range(columns))}</table>`)).rows[0].length, columns);
    assert.equal(refusal(() => extractTable(el(`<table>${row(range(columns + 1))}</table>`))), "has more than 2,000 columns");
    assert.equal(extractTable(el(`<table>${row(["x".repeat(cell)])}</table>`)).rows[0][0].length, cell);
    assert.equal(refusal(() => extractTable(el(`<table>${row(["x".repeat(cell + 1)])}</table>`))), "has a cell of more than 100,000 characters");
});

test("the text limit and the cell limit are counted across the table", () => {
    const m = new TableMeter(() => 0), s = "x".repeat(100_000);
    for (let i = 0; i < 160; i++) m.text(s);
    assert.equal(refusal(() => m.text("x")), "has more than 16,000,000 characters of text");
    const c = new TableMeter(() => 0);
    c.add(PAGE_TABLE_CAPS.cells);
    assert.equal(refusal(() => c.add(1)), "has more than 4,000,000 cells");
});

test("text that grows on the wire is refused by its size there, under the character limit", () => {
    const cell = "\u0001".repeat(100_000), rows = (n) => el("<table></table>").ownerDocument.createElement("table");
    const build = (n) => { const t = rows(n); for (let i = 0; i < n; i++) t.insertRow().insertCell().textContent = cell; return t; };
    assert.equal(refusal(() => extractTable(build(81))), "takes more than 48,000,000 bytes to hand over");
    const kept = extractTable(build(79));
    assert.equal(kept.rows.length, 79);
    assert.ok(checkPageTable({ label: "t", data: { kind: "rows", ...kept } }), "and the worker takes it");
});

test("a nested table's cells count each time they are read", () => {
    const t = extractTable(el(`<table><tr><td>a<table><tr><td>b</td><td>c</td></tr></table></td></tr></table>`));
    assert.deepEqual(t.rows, [["abc", "b", "c"], ["b", "c"]]);
});

// --- the size on the wire ---

test("jsonBytes is the UTF-8 size JSON.stringify gives, for every kind of character", () => {
    const every = [...range(0x100), 0x7ff, 0x800, 0x2028, 0x2029, 0xd7ff, 0xe000, 0xffff].map((c) => String.fromCharCode(c));
    for (const s of ["", "plain", 'say "hi" \\ there', "naïve €5 😀", "\ud800", "\udc00", "\ud800\ud800\udc00x", "a\udc00\ud83d\ude00", ...every, every.join("")])
        assert.equal(jsonBytes(s), Buffer.byteLength(JSON.stringify(s)) - 2, JSON.stringify(s));
});

test("the counted size is never under the message's, whatever the number cast turns a cell into", () => {
    const values = ["", ".5", "5.", "-0", "(150)", "$1,234.50", "0.0000001", "9".repeat(30), "1".repeat(21), "x", '"', "\u0001", "😀", "12%"];
    for (const fill of values) for (const odd of values) {
        const rows = range(20).map((i) => [i ? fill : odd, odd]), m = new TableMeter(() => 0);
        for (const r of rows) { m.row(); for (const c of r) m.text(c); }
        for (const read of [rows, castTableColumns([], rows)])
            assert.ok(m.size + 2 >= Buffer.byteLength(JSON.stringify(read)), `${JSON.stringify([fill, odd])}: ${m.size} < ${JSON.stringify(read)}`);
    }
});

test("the HTML of a merged-cell table: kept at the limit, refused past it and past the wire size", () => {
    const { html } = PAGE_TABLE_CAPS;
    assert.equal(wholeHtml("x".repeat(html)).length, html);
    assert.equal(refusal(() => wholeHtml("x".repeat(html + 1))), "has merged or nested cells and more than 16,000,000 characters of HTML");
    assert.equal(refusal(() => wholeHtml("\u0001".repeat(PAGE_TABLE_WIRE_MAX / 6 + 1))), "takes more than 48,000,000 bytes to hand over");
});

// --- the sentence ---

test("a refusal fits the 300 characters the worker keeps of a page's error, with the longest source it names", () => {
    const longest = Math.max(...["has merged or nested cells and more than 16,000,000 characters of HTML", "has a cell of more than 100,000 characters"].map((w) => notReadWhole(JSON.stringify("x".repeat(80)), w).length));
    assert.ok(longest <= 300, String(longest));
});
