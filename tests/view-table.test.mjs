// view-table.test.mjs — a table output as a view's data: one binding for the compile, the draw and the pointer's
// `schema`, the source's row count as the N of "n of N", and what an older session's step still draws
// (docs/spec/PROVENANCE_TEMPLATES.md, "Which values a view binds").
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { runOn } from "./isolated-harness.mjs";

const require = createRequire(import.meta.url);

const { bindTable, tableTotals, viewTooWide, VIEW_MAX_COLUMNS } = await import("../src/view/view-table.ts");
const { VIEW_MAX_ITEMS } = await import("../src/view/view-node.ts");
const { tableOf, tableOfRender, RENDER_TABLE_ROWS } = await import("../src/table/table-data.ts");
const { checkTemplate } = await import("../src/view/view-compile.ts");
const { checkAgainst } = await import("../src/view/view-value.ts");
const { renderView, viewOriginOf } = await import("../src/view/view-render.ts");
const { drawViewEmbed } = await import("../src/view/view-embed.ts");
const { compileView, compiled } = await import("../src/sw/sw-view-compile.ts");
const { TOOL_DETAILS } = await import("../src/tools/tool-details.ts");
const { runAgentLoop } = await import("../src/agent/agent-loop.ts");
const { derefPipe, TokenStore } = await import("../src/pointers/token-pipe.ts");
const { toolToken } = await import("../src/util.ts");

const COLS = ["sku", "units", "unit price"];
const ROWS = [["A1", 3, 1.5], ["B2", 5, null]];
const TPL = "({ data }) => <Stack>{data.rows.map(r => <Row><Text>{r.sku}</Text><Text>{r[\"unit price\"]}</Text></Row>)}</Stack>";
const RUN = "runA", MINT = { runHash: RUN, seq: 4, n: 0 };
const many = (n) => Array.from({ length: n }, (_, i) => [`S${i}`, i, i / 2]);
/** A table pointer over a table, and the run that holds it; reading any stored value fails the test. */
const pointer = (table, extra = {}) => ({ id: toolToken(RUN, 1), tool: "fetch_url", kind: "table", t: 0, step: 1, out: "sku,units", table, ...extra });
const held = (p) => ({ pointer: (id) => (id === p.id ? p : null), readStored: async () => { throw new Error("a table's stored whole was read"); }, forms: async () => [], bounded: true });
const compile = (tpl, p) => compileView(tpl, `@tool:${p.id}`, MINT, held(p));
const cells = (n, out = []) => { if ("cls" in n) out.push(n); else n.children.forEach((c) => cells(c, out)); return out; };

// --- the binding ---

test("a table binds as { columns, rows } with each row an object by column name, sharing nothing with the table", () => {
    const src = { columns: COLS, rows: ROWS };
    const { data, total } = bindTable(src);
    assert.deepEqual(data, { columns: COLS, rows: [{ sku: "A1", units: 3, "unit price": 1.5 }, { sku: "B2", units: 5, "unit price": null }] });
    assert.equal(total, 2);
    data.rows[0].sku = "changed";
    data.columns.push("x");
    assert.equal(src.rows[0][0], "A1");
    assert.equal(COLS.length, 3);
});

test("a repeated column keeps every cell under its own name, also where the suffix is taken", () => {
    const { data } = bindTable({ columns: ["a", "a", "a.1", "a"], rows: [[1, 2, 3, 4]] });
    assert.equal(new Set(data.columns).size, 4);
    assert.equal(data.columns[2], "a.1", "a column that was already unique keeps its name");
    assert.deepEqual(data.columns.map((c) => data.rows[0][c]), [1, 2, 3, 4]);
});

test("a short row's missing cell and a number JSON cannot write are null; no rows bind as an empty array", () => {
    assert.deepEqual(bindTable({ columns: ["a", "b", "c"], rows: [[1, NaN]] }).data.rows, [{ a: 1, b: null, c: null }]);
    assert.deepEqual(bindTable({ columns: [], rows: [] }), { data: { columns: [], rows: [] }, total: 0 });
});

test("the rows held are the rows one .map draws", () => {
    assert.equal(RENDER_TABLE_ROWS, VIEW_MAX_ITEMS);
    assert.equal(bindTable({ columns: ["a"], rows: many(300) }).data.rows.length, VIEW_MAX_ITEMS);
    assert.equal(bindTable({ columns: ["a"], rows: many(300) }).total, 300);
});

// --- compile and draw ---

test("a table pointer compiles without reading its stored whole, and N is the source's row count", async () => {
    const p = pointer(tableOf(COLS, many(RENDER_TABLE_ROWS), 5000), { value: "v:whole" });
    const r = await compile(TPL, p);
    assert.ok(compiled(r), JSON.stringify(r));
    assert.equal(r.requires, '{ rows: { sku: string, "unit price": number }[] }');
    assert.match(r.draws, /per data\.rows \(200 of 5000\)/);
});

test("the draw over the step's render has the cells the compile accepted, and says how many of the source's rows it drew", async () => {
    const render = { type: "table", columns: COLS, rows: many(RENDER_TABLE_ROWS), rowCount: 5000 };
    const p = pointer(tableOfRender(render));
    const r = await compile(TPL, p);
    const t = tableOfRender(render);
    const out = drawViewEmbed({ view: r.view, template: TPL, handle: r.handle, n: 0 }, r.view.slice(6), { columns: t.columns, rows: t.rows, rowCount: t.shape[0] }, viewOriginOf("fetch_url"));
    assert.ok("drawn" in out, JSON.stringify(out).slice(0, 200));
    const all = cells(out.drawn);
    assert.equal(all.filter((c) => c.cls === "verbatim").length, 400);
    assert.deepEqual(all.at(-1), { cls: "capped", chain: "data.rows", drawn: 200, of: 5000 });
});

test("a preview shorter than the cap draws what it holds and still names the source's count", () => {
    const { data, total } = bindTable({ columns: COLS, rows: many(50), rowCount: 5000 });
    const totals = tableTotals(data, total), l1 = checkTemplate(TPL);
    assert.match(checkAgainst(l1, data, totals).draws, /\(50 of 5000\)/);
    const all = cells(renderView(l1.tree, data, viewOriginOf("fetch_url"), totals));
    assert.deepEqual(all.at(-1), { cls: "capped", chain: "data.rows", drawn: 50, of: 5000 });
    assert.equal(all.length, 101);
});

test("a row past those held is an error that says so, also through ?., and one past the source is past the end", async () => {
    const p = pointer(tableOf(COLS, many(200), 5000));
    const text = async (chain) => (await compile(`({ data }) => <Text>{${chain}}</Text>`, p)).errors[0].text;
    assert.equal(await text("data.rows[250].sku"), "data.rows holds its first 200 of 5000 rows; data.rows[250] is past them");
    assert.equal(await text("data.rows[250]?.sku"), "data.rows holds its first 200 of 5000 rows; data.rows[250] is past them", "a row that exists is never drawn as absent");
    assert.equal(await text("data.rows[5000].sku"), "data.rows has 5000 items; data.rows[5000] is past the end");
});

test("a table wider than the cap is refused by name at the compile and draws as plain output; one at the cap compiles", async () => {
    const wide = (n) => tableOf(Array.from({ length: n }, (_, i) => `c${i}`), [Array.from({ length: n }, (_, i) => i)]);
    const tpl = "({ data }) => <Text>{data.rows[0].c0}</Text>";
    assert.ok(compiled(await compile(tpl, pointer(wide(VIEW_MAX_COLUMNS)))));
    const p = pointer(wide(VIEW_MAX_COLUMNS + 1));
    assert.deepEqual((await compile(tpl, p)).errors.map((e) => e.text), [`@tool:${p.id} has 201 columns; a view binds a table of at most 200, so make a smaller table first`]);
    assert.match(drawViewEmbed({ view: "@view:abc1234", template: tpl, handle: "", n: 0 }, "abc1234", p.table).why, /has 201 columns, more than a view draws/);
});

test("a DataFrame draws as made by code, a fetched table as copied", () => {
    const { data } = bindTable({ columns: COLS, rows: ROWS }), tree = checkTemplate(TPL).tree;
    assert.ok(cells(renderView(tree, data, viewOriginOf("python_exec"))).every((c) => c.cls === "computed"));
    assert.ok(cells(renderView(tree, data, viewOriginOf("fetch_url"))).every((c) => c.cls === "verbatim"));
});

// --- what models write for a table's rows ---

test("data.map over a table is data.rows.map: the same answer at the compile and the same drawing", async () => {
    const p = pointer({ columns: COLS, rows: many(3), shape: [5000, 3] });
    const nested = "({ data }) => <Stack>{data.rows.map(r => <Stack>{data.rows.map(q => <Text>{q.sku}{r.units}</Text>)}</Stack>)}</Stack>";
    for (const rows of [TPL, nested]) {
        const bare = rows.replaceAll("data.rows.map", "data.map");
        const [a, b] = [await compile(rows, p), await compile(bare, p)];
        assert.ok(compiled(a) && compiled(b), JSON.stringify(b));
        assert.deepEqual([b.requires, b.draws], [a.requires, a.draws]);
        const saved = { columns: COLS, rows: many(3), rowCount: 5000 };
        const [x, y] = [rows, bare].map((template) => drawViewEmbed({ template }, "abc1234", saved));
        assert.ok("drawn" in x, JSON.stringify(x));
        assert.deepEqual(y, x);
    }
});

test("only an iterated bare data over a table is read as its rows", async () => {
    const p = pointer({ columns: COLS, rows: ROWS, shape: [2, 3] });
    const first = await compile("({ data }) => <Text>{data[0].sku}</Text>", p);
    assert.match(first.errors[0].text, /^data has no key "0"; keys: columns, rows$/);
    const map = "({ data }) => <Stack>{data.map(r => <Text>{r.sku}</Text>)}</Stack>";
    const json = drawViewEmbed({ template: map }, "abc1234", JSON.stringify({ columns: COLS, rows: [{ sku: "A1" }] }));
    assert.match(json.why, /data is an object; \.map needs an array/);
    assert.ok("drawn" in drawViewEmbed({ template: map }, "abc1234", JSON.stringify([{ sku: "A1" }])), "a JSON array is iterated as written");
});

test("a cell read by position is an error naming its column, in the table's order; a column named by a number is itself", async () => {
    const at = (cell) => `({ data }) => <Stack>{data.rows.map(r => <Text>{${cell}}</Text>)}</Stack>`;
    const why = async (cell, columns = COLS) => (await compile(at(cell), pointer({ columns, rows: [["A1", 3, 1.5]], shape: [1, 3] }))).errors?.[0].text;
    assert.match(await why("r[1]"), /^r has no key "1"; keys: sku, units, "unit price"; a row is read by column name: r\.units \(in item 0 of data\.rows\)$/);
    assert.match(await why("r[2]"), /a row is read by column name: r\["unit price"\]/);
    assert.doesNotMatch(await why("r[7]"), /read by column name/, "no such column");
    assert.doesNotMatch(await why("r[1]", ["a", "x".repeat(65), "b"]), /read by column name/, "a name too long to print whole");
    assert.match(await why("r[0]", ["z", "7", "3"]), /read by column name: r\.z/, "the table's order, not the object's, which lists 3 and 7 first");
    assert.equal(await why("r[1]", ["a", "1", "b"]), undefined, "the column named 1");
    const json = drawViewEmbed({ template: at("r[1]") }, "abc1234", JSON.stringify({ columns: ["a", "b"], rows: [{ a: 1, b: 2 }] }));
    assert.doesNotMatch(json.why, /read by column name/, "JSON rows have no column order");
});

// --- the outputs the model is told bind as a table ---

/** The pointer one loop step mints from what its tool answered. */
async function mintFrom(name, answer) {
    const store = new TokenStore();
    let turn = 0;
    await runAgentLoop("t", { tools: [{ name, description: "", parameters: { type: "object", properties: {} } }], maxSteps: () => 3, toolTokens: true, runHash: RUN, tokenStore: store, claimValue: () => {} }, {
        callModel: async () => (turn++ === 0 ? { content: "", tool_calls: [{ id: "c1", name, arguments: {} }] } : { content: "done", tool_calls: [] }),
        runTool: async () => answer,
        autoApprove: () => null,
        buildMessages: (task) => [{ role: "user", content: task }],
        pushAssistant: (m, msg) => m.push({ role: "assistant", ...msg }),
        pushToolResult: (m, c, result) => m.push({ role: "tool", content: result }),
    });
    return store.all()[0];
}

test("a CSV the worker's fetch_url read binds as a table; the same CSV fetched with a pipe is text", { timeout: 60000 }, async () => {
    const url = "https://data.example/stock.csv", tpl = "({ data }) => <Text>{data.rows[0].sku}</Text>";
    const ask = (id) => `return await ml.view.compile(${JSON.stringify(tpl)}, "@tool:${id}")`;
    const run = (args) => runOn("userScripts", [ask], { fetches: [{ url, token: "stock", ...args }], bodies: { [url]: "sku,units\nA1,3\nB2,5\n" } });
    const whole = JSON.parse((await run({})).results[0].split("\n\n(Ran in an isolated world")[0]);
    assert.match(whole.view ?? "", /^@view:[0-9a-f]{7}$/, JSON.stringify(whole));
    assert.match((await run({ pipe: "head 2" })).results[0], /holds text, not JSON or a table/);
});

test("a DataFrame python_exec returned binds as a table, small or past its preview; the sandbox's half is in python.test.mjs", async () => {
    const { ml } = require("./helpers").loadDomWorld();
    for (const extra of [{}, { rowCount: 5000, value: "v00000000000000aa" }]) {
        ml.pythonExec = async () => ({ ok: true, value: "  sku  units", stdout: "", resultTable: { columns: COLS, rows: ROWS, ...extra } });
        const out = await ml.pythonTool().run({ code: "return df" });
        const p = await mintFrom("python_exec", { result: out.content, renderOut: out.render });
        assert.equal(p.kind, "table");
        assert.ok(compiled(await compile(TPL, p)), JSON.stringify(extra));
    }
});

test("every render that types a pointer a table stores the table on it, also with no rows", async () => {
    for (const renderOut of [{ type: "table", columns: COLS, rows: [] }, { type: "python-out", df: { columns: COLS, rows: [] } }]) {
        const p = await mintFrom("fetch_url", { result: "x", renderOut });
        assert.equal(p.kind, "table");
        assert.deepEqual([p.table.columns, p.table.rows], [COLS, []]);
        assert.ok(compiled(await compile("({ data }) => <Text>{data.columns[0]}</Text>", p)));
    }
});

test("the figures the model reads are the constants", () => {
    assert.equal(/A view draws a table's first (\d+) rows/.exec(TOOL_DETAILS.compile_view)?.[1], String(VIEW_MAX_ITEMS));
    assert.equal(/at most (\d+)/.exec(viewTooWide(VIEW_MAX_COLUMNS + 1))?.[1], String(VIEW_MAX_COLUMNS));
});

// --- the shape the model reads ---

test("schema on a table pointer prints the shape a view binds, counted by the source's rows", () => {
    const p = pointer(tableOf(COLS, ROWS, 5000));
    const shape = '{ columns: string[] /* 3 items */, rows: { sku: string, units: number, "unit price": number | null }[] /* 5000 items */ }';
    assert.equal(derefPipe(p, "out", "schema"), shape);
    assert.equal(derefPipe(p, "out", "jsonschema"), shape);
    assert.equal(derefPipe(p, "out", ".columns"), JSON.stringify(COLS, null, 2), "every other stage reads the table as before");
});

test("schema of a call's arguments describes the arguments, never the table", () => {
    assert.equal(derefPipe(pointer(tableOf(COLS, ROWS), { in: '{"url":"x"}' }), "in", "schema"), "{ url: string }");
});

// --- a session from before tables bound ---

test("UPGRADE: a render saved with no row count and no dtypes binds the rows it has; one that is no table is none", () => {
    const old = JSON.parse(JSON.stringify({ type: "table", columns: COLS, rows: ROWS }));
    const t = tableOfRender(old);
    assert.deepEqual([t.columns, t.rows, t.shape], [COLS, ROWS, [2, 3]]);
    assert.equal(tableOfRender({ type: "exec-out", value: "[]" }), undefined);
    assert.equal(tableOfRender({ type: "python-out", stdout: "x" }), undefined);
    assert.equal(tableOfRender(undefined), undefined);
});
