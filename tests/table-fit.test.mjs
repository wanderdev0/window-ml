// table-fit.test.mjs — the check of a table a Python cell returned (table-fit.ts `pythonTable`): its shape, its fields and its size.

import { test } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { PAGE_TABLE_CAPS } from "../src/table/page-table-caps.ts";
import { capPageTable, PY_TABLE_FIELDS, PY_TABLE_ROWS, pythonTable } from "../src/table/table-fit.ts";
import { plain, wireCall, wireRun } from "./ml-wire-harness.mjs";

// --- a table a Python cell returns is used only when it has a table's shape ---

test("what our own Python writes is a table, kept as it came", () => {
    for (const t of [
        { columns: ["x"], rows: [[9]] },
        { columns: ["x"], rows: [[9]], rowCount: 1 },
        { columns: ["x"], rows: Array.from({ length: PY_TABLE_ROWS }, (_, i) => [i]), rowCount: 5000 },
        { columns: [], rows: [] },
        { columns: [], rows: [[], []] },
        { columns: ["a", "a"], rows: [[1, 2]] },
        { columns: ["o"], rows: [[{ __ml_unrenderable__: "Foo" }], [[1, 2]], [{ k: "v" }], [null], [true], ["x"]] },
    ]) assert.deepEqual(pythonTable(structuredClone(t)), t);
});

test("anything else is no table", () => {
    for (const t of [undefined, null, 0, 5, "", "hello", true, [], [1, 2], {}, { columns: ["x"] }, { rows: [[1]] },
        { columns: "x", rows: [[1]] }, { columns: { length: 1, 0: "x" }, rows: [[1]] }, { columns: [1], rows: [[1]] }, { columns: ["x", null], rows: [[1, 2]] },
        { columns: ["x"], rows: "nope" }, { columns: ["x"], rows: { length: 1 } }, { columns: ["x"], rows: ["n"] }, { columns: ["x"], rows: [[1], null] },
        { columns: ["x"], rows: [[1, 2]] }, { columns: ["x"], rows: [[]] },
        // A hole in the rows or the names: `every` would pass over it.
        { columns: ["x"], rows: [[1], , [2]] }, { columns: ["x", , "y"], rows: [] },
        ...["lots", null, -1, 1.5, 0, Infinity, NaN, 2 ** 60, [1], {}].map((rowCount) => ({ columns: ["x"], rows: [[9]], rowCount })),
    ]) assert.equal(pythonTable(t), undefined, JSON.stringify(t));
});

// --- a table names only a stored value its own run holds ---

test("only the table's own fields are read, so none it carries names a stored value", () => {
    const t = pythonTable({ columns: ["x"], rows: [[9]], rowCount: 1, value: "k", valueKey: "k", type: "table", truncated: true, extra: 1 });
    assert.deepEqual(t, { columns: ["x"], rows: [[9]], rowCount: 1 });
});

test("the check knows every field the wrapper writes into the table", () => {
    const src = fs.readFileSync(path.resolve(import.meta.dirname, "../src/python/python-runtime.ts"), "utf8");
    const set = [...src.matchAll(/^\s*_json_table\s*=\s*(.*)$/gm)].map((m) => m[1]).filter((v) => v !== "None");
    assert.equal(set.length, 1, "one line writes the table; a second one is read here too");
    const fields = [...set[0].matchAll(/'(\w+)':/g)].map((m) => m[1]);
    assert.deepEqual(fields.sort(), [...PY_TABLE_FIELDS].sort());
});

// --- its size is a real one's ---

test("past the preview's rows it is cut, and says how many there were", () => {
    const rows = Array.from({ length: 5000 }, (_, i) => [i]);
    const t = pythonTable({ columns: ["x"], rows });
    assert.deepEqual([t.rows.length, t.rows.at(-1), t.rowCount], [PY_TABLE_ROWS, [PY_TABLE_ROWS - 1], 5000]);
    assert.equal(pythonTable({ columns: ["x"], rows, rowCount: 9000 }).rowCount, 9000);
    assert.equal(pythonTable({ columns: ["x"], rows, rowCount: 4999 }), undefined, "a count below the rows it came with");
});

test("a cell or a column name past the cap is cut, never made null", () => {
    const C = PAGE_TABLE_CAPS.cell, long = "x".repeat(C + 5);
    const t = pythonTable({ columns: [long], rows: [[long], [{ k: long }], ["y"]] });
    assert.deepEqual([t.columns[0].length, t.rows[0][0].length, t.rows[1][0].length, t.rows[2][0]], [C, C, C, "y"]);
});

const wide = (n, rows) => ({ columns: Array.from({ length: n }, (_, i) => `c${i}`), rows: Array.from({ length: rows }, () => Array(n).fill(1)) });

test("a table wider than a page's may be is whole, and a page's keeps its own limit", () => {
    const t = wide(3000, 100), cuts = [];
    assert.deepEqual(pythonTable(t, (c) => cuts.push(c)), t);
    assert.deepEqual(cuts, []);
    assert.equal(capPageTable(t, () => {}).columns.length, PAGE_TABLE_CAPS.columns);
});

test("past the cell limit rows are cut as a page's are, with the count kept and the cut noted", () => {
    const t = wide(30_000, PY_TABLE_ROWS), fits = Math.floor(PAGE_TABLE_CAPS.cells / 30_000), cuts = [];
    const got = pythonTable(t, (c) => cuts.push(c));
    assert.deepEqual([got.columns.length, got.rows.length, got.rows[0].length, got.rowCount], [30_000, fits, 30_000, PY_TABLE_ROWS]);
    assert.deepEqual(cuts, [{ field: "rows", what: "rows", from: PY_TABLE_ROWS, to: fits }]);
});

test("a cut cell is noted, and the preview's own 200 rows are not", () => {
    const cuts = [], note = (c) => cuts.push(c);
    pythonTable({ columns: ["x"], rows: Array.from({ length: 300 }, () => [1]) }, note);
    assert.deepEqual(cuts, []);
    pythonTable({ columns: ["x"], rows: [["x".repeat(PAGE_TABLE_CAPS.cell + 1)]] }, note);
    assert.deepEqual(cuts, [{ field: "rows", what: "cell", from: 1, to: PAGE_TABLE_CAPS.cell }]);
});

test("a cut column name is noted, once for all of them", () => {
    const cuts = [], long = "x".repeat(PAGE_TABLE_CAPS.cell + 1);
    pythonTable({ columns: [long, "ok", long], rows: [[1, 2, 3]] }, (c) => cuts.push(c));
    assert.deepEqual(cuts, [{ field: "columns", what: "cell", from: 2, to: PAGE_TABLE_CAPS.cell }]);
});

// --- in a run: what a later cell reads, and where a cut is said ---

test("a later cell reads every column of a wide table through its pointer", async () => {
    const t = wide(3000, 100);
    let id, read, n = 0;
    const calls = [{ name: "python_exec", args: { code: "df" } }, { name: "python_exec", args: { code: "0" } }];
    await wireRun(async (wire, bg) => { if (n++) read = plain(await wireCall(bg, wire, "table", [`@tool:${id}`])); }, {
        calls, store: true, pyAnswer: () => ({ ok: true, value: "text", stdout: "", table: t }),
        onEvent: (e) => { if (e?.kind === "agent-step" && e.renderOut?.df) id ??= e.token ?? e.tokenId ?? e.pointer; if (e?.renderOut?.df) assert.equal(e.renderOut.df.columns.length, 3000); },
    });
    const text = JSON.stringify(read);
    assert.ok(text.includes('"c2999"') && text.includes('"c0"'), text.slice(0, 300));
    const data = read.data?.value?.data ?? read.value?.data ?? read.data?.data;
    assert.deepEqual([data?.columns?.length, data?.rows?.length, data?.rows?.at(-1)?.length], [3000, 100, 3000], text.slice(0, 300));
});

test("a cut is a record of the run's execution log, as a page's is", async () => {
    const cut = { field: "rows", what: "rows", from: 200, to: 133 };
    const r = await wireRun(async () => {}, { calls: [{ name: "python_exec", args: { code: "df" } }],
        pyAnswer: () => ({ ok: true, value: "text", stdout: "", table: { columns: ["x"], rows: [[1]], rowCount: 200 }, tableCuts: [cut] }) });
    const said = plain((await r.bg.context.__mlRunLog.all()).filter((e) => e.run === r.hash && e.kind === "table-capped"));
    assert.deepEqual(said.map((e) => [e.level, e.subsystem, e.reason, e.detail]), [["warn", "python", "rows", { field: "rows", from: 200, to: 133 }]]);
});

test("a table with every cut there can be has a record of each, five in all, and a longer list writes no more", async () => {
    const cuts = [["columns", "columns"], ["columns", "cell"], ["rows", "rows"], ["rows", "cell"], ["rows", "cell-type"]].map(([field, what], i) => ({ field, what, from: i + 2, to: 1 }));
    const r = await wireRun(async () => {}, { calls: [{ name: "python_exec", args: { code: "df" } }],
        pyAnswer: () => ({ ok: true, value: "text", stdout: "", table: { columns: ["x"], rows: [[1]], rowCount: 4 }, tableCuts: [...cuts, { field: "rows", what: "rows", from: 9, to: 9 }] }) });
    const said = plain((await r.bg.context.__mlRunLog.all()).filter((e) => e.run === r.hash && e.kind === "table-capped"));
    assert.deepEqual(said.map((e) => [e.detail.field, e.reason, e.detail.from]), cuts.map((c) => [c.field, c.what, c.from]));
});

test("a list of cuts that is not one leaves the cell's result as it is, and records nothing", async () => {
    for (const tableCuts of [5, "rows", {}, [null, 7]]) {
        const r = await wireRun(async () => {}, { calls: [{ name: "python_exec", args: { code: "df" } }],
            pyAnswer: () => ({ ok: true, value: "the text", stdout: "", table: { columns: ["x"], rows: [[1]] }, tableCuts }) });
        assert.match(r.toolResults.join("\n"), /the text/, JSON.stringify(tableCuts));
        assert.deepEqual(plain((await r.bg.context.__mlRunLog.all()).filter((e) => e.kind === "table-capped")), []);
    }
});
