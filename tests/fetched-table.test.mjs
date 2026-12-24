// fetched-table.test.mjs — ml.table over a fetched URL or a Sheet: the whole table, its stored copy, or a refusal true for its case.

import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchedTable, wholeSheet } from "../src/table/fetched-table.ts";
import { tableFromDelimited, tableOf, tablePreview, MAX_TABLE_ROWS } from "../src/table/table-data.ts";
import { derivedFetchFields } from "../src/ml/fetch-result.ts";

const CALL = 'ml.table("https://a.example/t.csv")';
const lines = (n) => ["id,v", ...Array.from({ length: n }, (_, i) => `${i},0${i % 7}`)].join("\n");
/** A fetched CSV as the run's cache holds it. */
function csv(text, more = {}) {
    const r = { type: "csv", text, url: "https://a.example/t.csv", ok: true, ...more };
    derivedFetchFields(r, { markdown: () => undefined, python: true });
    return r;
}

// --- whole in the cache ---

test("a table the cache holds whole is its own parse, and raw, delimiter and header parse its text again", () => {
    const r = csv(lines(3));
    assert.equal(fetchedTable(r, CALL, {}).table, r.table);
    assert.deepEqual(fetchedTable(r, CALL, { raw: true }).table.rows[1], ["1", "01"]);
    assert.deepEqual(fetchedTable(r, CALL, { header: false }).table.columns, ["0", "1"]);
    assert.deepEqual(fetchedTable(r, CALL, { delimiter: ";" }).table.columns, ["id,v"]);
});

// --- a prefix in the cache, the whole body stored ---

test("past the row cap the stored body is named, with its size and how it was split", () => {
    const n = MAX_TABLE_ROWS + 100, t = fetchedTable(csv(lines(n), { valueKey: "k1" }), CALL, {});
    assert.deepEqual([t.kind, t.key, t.columns, t.delimiter, t.headerless, t.raw, t.rowCount], ["stored", "k1", ["id", "v"], ",", undefined, undefined, n]);
});

test("a body past the text cap: raw, delimiter and header go with the stored read", () => {
    const r = csv(lines(50), { truncated: true, bodyLines: 1001, valueKey: "k2" });
    const plain = fetchedTable(r, CALL, {});
    assert.deepEqual([plain.kind, plain.rowCount, plain.raw], ["stored", 1000, undefined]);
    const raw = fetchedTable(r, CALL, { raw: true });
    assert.deepEqual([raw.kind, raw.raw, raw.columns, raw.headerless], ["stored", true, ["id", "v"], undefined]);
    const bare = fetchedTable(r, CALL, { header: false });
    assert.deepEqual([bare.columns, bare.headerless], [["0", "1"], true]);
    const semi = fetchedTable(r, CALL, { delimiter: ";" });
    assert.deepEqual([semi.columns, semi.delimiter], [["id,v"], ";"]);
});

// --- refused, each for its own reason ---

test("a prefix with no stored copy is refused: over the read cap, or not kept", () => {
    const over = csv(lines(50), { truncated: true });
    assert.throws(() => fetchedTable(over, CALL, {}), (e) => e.message.startsWith(CALL) && /not read whole/.test(e.message) && /clipped at the 64 MB/.test(e.message) && /first 49 rows/.test(e.message));
    const lost = csv(lines(50), { truncated: true, bodyLines: 1001 });
    assert.throws(() => fetchedTable(lost, CALL, {}), (e) => /not read whole/.test(e.message) && /not kept/.test(e.message) && !/64 MB/.test(e.message));
    assert.throws(() => fetchedTable(over, CALL, { raw: true }), /not read whole/, "raw is no way round it");
});

test("a Parquet table's own columns take no raw, delimiter or header; without them it is read", () => {
    const r = { type: "parquet", text: "(a Parquet file)", url: "u", ok: true, table: tableOf(["a"], [[1]], 1) };
    assert.equal(fetchedTable(r, CALL, {}).table, r.table);
    for (const o of [{ raw: true }, { delimiter: "," }, { header: false }]) assert.throws(() => fetchedTable(r, CALL, o), /names its own columns and types/);
});

test("a Sheet is read up to the row cap, and past it refused with its own count", () => {
    const at = tableFromDelimited(lines(MAX_TABLE_ROWS), { delimiter: "," });
    assert.equal(wholeSheet(at, CALL), at);
    assert.throws(() => wholeSheet(tableFromDelimited(lines(MAX_TABLE_ROWS + 1), { delimiter: "," }), CALL), /not read whole.*the sheet has 200,001 rows, and ml\.table reads a sheet of at most 200,000/);
});

// --- what fetch_url promises ---

test("the preview offers the whole table only when its body is stored", () => {
    const t = csv(lines(50), { truncated: true, bodyLines: 1001 }).table;
    assert.match(tablePreview(t, { source: '"u"', stored: true }), /reads all 1,000 rows as a DataFrame/);
    const none = tablePreview(t, { source: '"u"' });
    assert.match(none, /ml\.table\("u"\)` refuses it/);
    assert.doesNotMatch(none, /as a DataFrame/);
});
