// fetched-table.test.mjs — ml.table over a fetched URL or a Sheet: the whole table, its stored copy, or a refusal true for its case.

import { test } from "node:test";
import assert from "node:assert/strict";
import { FETCH_TABLE_MAX, fetchedTable, wholeSheet } from "../src/table/fetched-table.ts";
import { asTable, storedColumns, tableFromDelimited, tableOf, tablePreview, MAX_TABLE_ROWS } from "../src/table/table-data.ts";
import { LOG_TABLE_ROWS } from "../src/table/table-preview.ts";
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

test("a stored body past the row cap: the log's columns, first row and count are those of the parse the caller asked for", async () => {
    const n = MAX_TABLE_ROWS + 101, text = "id,v,w;x\n" + "7,00,5;z\n".repeat(n);
    const r = csv(text, { valueKey: "k3" });
    const bytes = new TextEncoder().encode(text).buffer;
    for (const [opts, columns, first, rowCount] of [
        [{}, ["id", "v", "w;x"], [7, 0, "5;z"], n],
        [{ raw: true }, ["id", "v", "w;x"], ["7", "00", "5;z"], n],
        [{ header: false }, ["0", "1", "2"], [null, null, "w;x"], n + 1],
        [{ header: true }, ["id", "v", "w;x"], [7, 0, "5;z"], n],
        [{ delimiter: ";" }, ["id,v,w", "x"], [7005, "z"], undefined],
    ]) {
        const t = fetchedTable(r, CALL, opts), name = JSON.stringify(opts);
        assert.deepEqual([t.kind, t.columns, t.preview[0]], ["stored", columns, first], name);
        assert.equal(t.rowCount, rowCount, opts.delimiter ? `${name}: under another delimiter quotes can join or split lines, so the cache's count does not carry over and none is given` : name);
        // The stored bytes read back as that split says, by the reader a column read uses (it takes no raw).
        if (opts.raw) continue;
        const read = await storedColumns(bytes, "csv", t.columns, { delimiter: t.delimiter, headerless: t.headerless });
        assert.deepEqual(t.columns.map((c) => read.columns[c][0]), t.preview[0], name);
        if (rowCount !== undefined) assert.equal(read.rowCount, rowCount, name);
    }
});

test("a stored body with no header line: every line is counted as a record, and a header the caller names takes one away", () => {
    const n = MAX_TABLE_ROWS + 101, r = csv("7,8\n".repeat(n), { valueKey: "k4" });
    assert.equal(r.table.headerless, true, "the fetch's own parse takes no line as a header");
    for (const [opts, columns, rowCount] of [[{}, ["0", "1"], n], [{ raw: true }, ["0", "1"], n], [{ header: false }, ["0", "1"], n], [{ header: true }, ["7", "8"], n - 1]]) {
        const t = fetchedTable(r, CALL, opts);
        assert.deepEqual([t.kind, t.columns, t.rowCount], ["stored", columns, rowCount], JSON.stringify(opts));
    }
});

test("a clipped text's last record is a fragment: the log leaves it out when its parse got that far, and loses nothing when it did not", () => {
    const stored = (n) => csv(`${lines(n)}\n${n},f`, { truncated: true, bodyLines: 9001, valueKey: "k6" });
    // n whole records and the fragment; the log keeps at most LOG_TABLE_ROWS of them.
    for (const [n, kept] of [[50, 50], [LOG_TABLE_ROWS - 1, LOG_TABLE_ROWS - 1], [LOG_TABLE_ROWS, LOG_TABLE_ROWS], [LOG_TABLE_ROWS + 1, LOG_TABLE_ROWS]]) {
        const r = stored(n);
        for (const opts of [{ raw: true }, { header: true }, { delimiter: "," }]) {
            const { preview } = fetchedTable(r, CALL, opts);
            assert.deepEqual([preview.length, String(preview.at(-1)[0])], [kept, String(kept - 1)], `${n} ${JSON.stringify(opts)}`);
        }
        // With no option the preview is the cache's own parse, which the log cuts.
        assert.equal(fetchedTable(r, CALL, {}).preview.length, n);
    }
    // The header line read as a record takes one of the places.
    assert.equal(fetchedTable(stored(50), CALL, { header: false }).preview.length, 51);
});

test("a text held to its end loses no record from the log, even when another delimiter joins its lines into one", () => {
    // Under "," a quote inside a field is a character; under ";" it opens a field that runs to the last line.
    const text = 'id;w,v\nx;"1,2\n' + "3,4\n".repeat(MAX_TABLE_ROWS) + '5,6"';
    const r = csv(text, { valueKey: "k7" });
    assert.equal(r.table.delimiter, ",");
    assert.equal(fetchedTable(r, CALL, { raw: true }).preview.length, LOG_TABLE_ROWS);
    const joined = fetchedTable(r, CALL, { delimiter: ";" });
    assert.deepEqual([joined.kind, joined.preview.length, joined.preview[0][0]], ["stored", 1, "x"]);
    // Control: the same text clipped at the cap has only the fragment there.
    assert.deepEqual(fetchedTable({ ...r, truncated: true }, CALL, { delimiter: ";" }).preview, []);
});

test("the head of a stored body keeps the whole parse's header: numbers in its first rows do not turn the header line into a record", () => {
    // The column is numbers through the head's 200 rows and text further down, so only the whole body reads line 1 as a header.
    const r = csv("1,a\n" + "2,b\n".repeat(200) + "x,b\n".repeat(100), { truncated: true, bodyLines: 302, valueKey: "k4" });
    assert.equal(r.table.headerless, undefined, "the whole parse takes line 1 as a header");
    assert.equal(tableFromDelimited(r.text, { maxRows: 200 }).headerless, true, "the head alone would not");
    const t = fetchedTable(r, CALL, { raw: true });
    assert.deepEqual([t.columns, t.headerless, t.preview[0]], [["1", "a"], undefined, ["2", "b"]]);
});

test("another delimiter decides the header afresh: a header line under the fetch's own split can be a record under it", () => {
    const r = csv("x,y;2\n" + "3,z;5\n".repeat(50), { truncated: true, bodyLines: 52, valueKey: "k5" });
    assert.equal(r.table.headerless, undefined);
    const t = fetchedTable(r, CALL, { delimiter: ";" });
    assert.deepEqual([t.columns, t.headerless, t.preview[0]], [["0", "1"], true, ["x,y", 2]]);
});

// --- the worker's read of a stored body: the check a pointer to it passes, and no request ---

test("a stored body is read only while this run holds it, with the caller's raw, and nothing is fetched or asked of the page", async (t) => {
    const { workerTableRead } = await import("../src/sw/worker-tools.ts");
    const url = "https://a.example/t.csv", asked = [], outside = [];
    const kept = globalThis.fetch;
    t.after(() => { globalThis.fetch = kept; });
    globalThis.fetch = async (u) => { outside.push(["fetch", String(u)]); throw new Error("no request"); };
    const cached = csv(lines(50), { truncated: true, bodyLines: 1001, valueKey: "k9" });
    const ctx = { tabId: 1, tabUrl: () => "https://a.example/p", cache: new Map([[url, cached]]), media: { table: async (s) => { outside.push(["page", s]); throw new Error("no page read"); } } };
    const deps = (held) => ({ file: () => ({ error: "none" }), holds: async (k) => { asked.push(k); return held; }, sheet: async () => { throw new Error("no ask"); } });
    const a = await workerTableRead(ctx, url, { raw: true }, deps(true));
    assert.deepEqual([a.data.kind, a.data.key, a.data.raw, a.data.rows, a.rowCount], ["value", "k9", true, undefined, 1000]);
    await assert.rejects(workerTableRead(ctx, url, {}, deps(false)), (e) => /not read whole/.test(e.message) && /no longer held by this run/.test(e.message));
    assert.deepEqual(asked, ["k9", "k9"], "the holder is asked each time, by the stored key");
    // Another run's cache does not have it, held or not.
    await assert.rejects(workerTableRead({ ...ctx, cache: new Map() }, url, {}, deps(true)), /not among this run's fetches/);
    assert.deepEqual(outside, []);
    // Control: a body the cache holds whole asks no holder.
    ctx.cache.set(url, csv(lines(3)));
    assert.equal((await workerTableRead(ctx, url, {}, deps(false))).data.rows.length, 3);
    assert.equal(asked.length, 2);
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
    const count = (n) => n.toLocaleString("en-US");
    assert.throws(() => wholeSheet(tableFromDelimited(lines(MAX_TABLE_ROWS + 1), { delimiter: "," }), CALL),
        (e) => e.message === `${CALL}: it was not read whole, so nothing from it was used: the sheet has ${count(MAX_TABLE_ROWS + 1)} rows, and ml.table reads a sheet of at most ${count(MAX_TABLE_ROWS)}.`);
});

// --- the fetch's read cap: the figure the refusal names ---

test("the read cap the refusal names is sw-fetch.ts's: a body at it is stored whole, one byte past it is refused as clipped there", async (t) => {
    const { fetchUrlContent } = await import("../src/sw/sw-fetch.ts");
    const max = FETCH_TABLE_MAX;
    const kept = globalThis.fetch;
    t.after(() => { globalThis.fetch = kept; });
    /** `bytes` of CSV in 1,000-byte lines. */
    const body = (bytes) => {
        const b = new Uint8Array(bytes).fill(0x61);
        for (let i = 999; i < bytes; i += 1000) b.set([0x2c, 0x31, 0x0a], i - 2);
        return b;
    };
    const read = async (bytes) => {
        const stored = [];
        globalThis.fetch = async () => new Response(body(bytes), { headers: { "content-type": "text/csv" } });
        const r = await fetchUrlContent("https://a.example/cap.csv", false, "markdown", (b) => stored.push(b.bytes.byteLength));
        derivedFetchFields(r, { markdown: () => undefined, python: true });
        if (stored.length) r.valueKey = "k-cap";
        return { r, stored };
    };
    const at = await read(max);
    assert.deepEqual(at.stored, [max], "the whole body is kept");
    assert.equal(fetchedTable(at.r, CALL, {}).kind, "stored");
    const past = await read(max + 1);
    assert.deepEqual(past.stored, []);
    assert.throws(() => fetchedTable(past.r, CALL, {}), (e) => e.message.includes(`the file was clipped at the ${(max / 1e6).toLocaleString("en-US")} MB a fetch reads of one`) && !/not kept/.test(e.message));
});

// --- page JavaScript: the refusal names the fetch's pointer, and that pointer reads every row ---

test("page code asking for a table held as a prefix is told to read the fetch's pointer, and the same stored key read by it has every row", async () => {
    const { table } = await import("../src/ml/ml-table.ts");
    const { mlFetchCache } = await import("../src/ml/ml-fetch-cache.ts");
    const { workerTableRead } = await import("../src/sw/worker-tools.ts");
    const url = "https://a.example/big.csv", n = 1000;
    const r = csv(lines(50), { truncated: true, bodyLines: n + 1, valueKey: "k7", url });
    mlFetchCache.set(url, r);
    await assert.rejects(table.call({}, url), (e) => e.message === `ml.table("${url}"): it was not read whole, so nothing from it was used: the page holds only its first 49 rows. The whole table is stored: \`const t = await ml.table("@tool:<id>")\` with the fetch's pointer, then \`await t.records()\` or \`await t.col("<name>")\` reads every row; \`t.rows\` is a preview.`);
    // What the pointer of that fetch holds: the preview, the whole size, and the stored body under the same key.
    const body = new TextEncoder().encode(lines(n));
    const preview = { ...r.table, shape: [n, 2], truncated: true };
    const readColumns = (names, plan) => storedColumns(body.slice().buffer, "csv", names, {}, plan);
    const t = await table.call({ dereference: async () => ({ table: asTable(preview, { readColumns }) }) }, "@tool:abc1234");
    const ids = await t.col("id");
    assert.deepEqual([t.shape[0], ids.length, ids.at(-1)], [n, n, n - 1]);
    const a = await workerTableRead({ tabId: 1, tabUrl: () => "https://a.example/p", cache: new Map() }, "@tool:abc1234", {},
        { holds: async (k) => k === "k7", deref: () => ({ value: "", meta: { id: "abc1234", kind: "table", value: "k7", table: preview } }) });
    assert.deepEqual([a.data.kind, a.data.key, a.rowCount], ["value", "k7", n]);
});

test("the refusal's own code, run as written over the real value store: records() and col() give every row, and t.rows is a preview", { timeout: 120000 }, async (t) => {
    const { runOn, CSV, ROWS, DATA_URL } = await import("./isolated-harness.mjs");
    const { table } = await import("../src/ml/ml-table.ts");
    const { mlFetchCache } = await import("../src/ml/ml-fetch-cache.ts");
    const AsyncFunction = (async () => {}).constructor;
    let got, failed;
    t.after(() => { delete globalThis.__followRefusal; });
    // Called by the run's exec in the page's main world: `ml.dereference` is the run's, its column reads answered by the
    // worker from the bytes its fetch_url stored.
    globalThis.__followRefusal = async (ml, id) => {
        try {
            ml.table = (src, opts) => table.call(ml, src, opts);
            mlFetchCache.set(DATA_URL, csv(CSV, { url: DATA_URL, valueKey: "held-by-the-run" }));
            const said = await ml.table(DATA_URL).then(() => assert.fail("not refused"), (e) => e.message);
            const code = [...said.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
            assert.equal(code.length, 4, said);
            assert.equal(code[3], "t.rows");
            const body = `${code[0].replace("<id>", id)};\nreturn { t, records: ${code[1]}, col: ${code[2].replace("<name>", "id")} };`;
            got = await new AsyncFunction("ml", body)(ml);
        } catch (e) { failed = e; }
    };
    // The script names the pointer, so the run sends its read with the call.
    await runOn("none", [(id) => `const named = @tool:${id};\nawait globalThis.__followRefusal(ml, "${id}");\nreturn 1;`]);
    assert.ifError(failed);
    assert.ok(got, "positive control: the exec ran");
    const record = (i) => ({ id: i, n: (i * 7) % 1000, s: `k${i % 13}` });
    assert.equal(got.t.shape[0], ROWS);
    assert.deepEqual([got.records.length, got.records[0], got.records.at(-1)], [ROWS, record(0), record(ROWS - 1)]);
    assert.deepEqual([got.col.length, got.col[0], got.col.at(-1)], [ROWS, 0, ROWS - 1]);
    assert.ok(got.t.rows.length < got.t.shape[0], `${got.t.rows.length} rows in hand`);
    assert.equal(got.t.truncated, true);
});

test("page code's refusal counts the rows the page holds, not the log's shorter preview of them, whatever the option", async () => {
    const { table } = await import("../src/ml/ml-table.ts");
    const { mlFetchCache } = await import("../src/ml/ml-fetch-cache.ts");
    const url = "https://a.example/long.csv";
    // 6,000 data lines, the last one clipped: the page holds 5,999, over the 5,000 a preview parsed for the call keeps.
    mlFetchCache.set(url, csv(lines(6000), { truncated: true, bodyLines: 9001, valueKey: "k8", url }));
    for (const opts of [{}, { raw: true }, { header: true }, { delimiter: "," }])
        await assert.rejects(table.call({}, url, opts), /the page holds only its first 5,999 rows\./, JSON.stringify(opts));
});

// --- what fetch_url promises ---

test("the preview offers the whole table only when its body is stored", () => {
    const t = csv(lines(50), { truncated: true, bodyLines: 1001 }).table;
    assert.match(tablePreview(t, { source: '"u"', stored: true }), /reads all 1,000 rows as a DataFrame/);
    const none = tablePreview(t, { source: '"u"' });
    assert.match(none, /ml\.table\("u"\)` refuses it/);
    assert.doesNotMatch(none, /as a DataFrame/);
});
