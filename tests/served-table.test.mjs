// served-table.test.mjs — JSON text in a table's cell or a sheet's is masked per string literal, as served text is
// (src/python/table-fake.ts, src/session/xlsx-mask.ts; SECRET_HANDLES.md, "What the worker serves to code is faked"): in
// each carrier a cell parses to the mask of its parsed value, and a cell holding nothing registered keeps every byte.
import { test } from "node:test";
import assert from "node:assert/strict";
import { tableFromArrays, tableToIPC, tableFromIPC, vectorFromArray, Utf8, LargeUtf8, Int64, Int32, Dictionary, compressionRegistry, CompressionType, RecordBatchFileWriter } from "apache-arrow";
import { parquetWriteBuffer } from "hyparquet-writer";

const { deriveFakes, sessionFakeKey, namedForms, fakeServedText, fakeOverlap } = await import("../src/secret-fake.ts");
const { maskOverlap } = await import("../src/secret-mask.ts");
const { fakeStoredTable, fakeSpans, TableNotFaked } = await import("../src/python/table-fake.ts");
const { maskedSheet } = await import("../src/session/xlsx-mask.ts");
const { XLSX_BOUNDS } = await import("../src/session/xlsx-wire.ts");

const VALUE = "hunter2/correct-horse";
const key = await sessionFakeKey(Uint8Array.from({ length: 32 }, (_, i) => i), "s1");
const formsOf = (...values) => deriveFakes(key, namedForms([], values.map((value, i) => ({ name: `V${i}`, value }))));
const FORMS = await formsOf(VALUE), FAKE = FORMS[0].fake;
/** Every UTF-16 unit of `s` as a JSON escape. */
const escaped = (s) => Array.from({ length: s.length }, (_, i) => `\\u${s.charCodeAt(i).toString(16).padStart(4, "0")}`).join("");
const bufOf = (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
const textOf = (buffer) => new TextDecoder().decode(buffer);

/** Cells holding the value in several spellings, between cells that hold none; `KEPT` are the places that stay as they were. */
const CELLS = [
    "filler", `{"k":"${escaped(VALUE)}"}`, "C:\\new\\temp", `{"k":"${VALUE.slice(0, 9)}${escaped(VALUE.slice(9))}"}`, "",
    `{"k":"a\\/b"}`, JSON.stringify({ k: `{"k":"${escaped(VALUE)}"}` }), `{"k":"${VALUE}"}`, "last é",
];
const KEPT = [0, 2, 4, 5, 8];
/** Asserts that `cells` are {@link CELLS} masked. */
const checkCells = (cells, what) => {
    for (const i of KEPT) assert.equal(cells[i], CELLS[i], `${what}: cell ${i}`);
    for (const i of [1, 3, 7]) assert.deepEqual(JSON.parse(cells[i]), { k: FAKE }, `${what}: cell ${i}`);
    assert.deepEqual(JSON.parse(JSON.parse(cells[6]).k), { k: FAKE }, `${what}: cell 6`);
};

// --- a stored table's cells ---

test("Arrow, file and stream, each text type: every cell is masked, and the cells after a shorter one read as before", async () => {
    const order = vectorFromArray(CELLS.map((_, i) => BigInt(i)), new Int64());
    for (const [name, type] of [["Utf8", new Utf8()], ["LargeUtf8", new LargeUtf8()], ["Dictionary", new Dictionary(new Utf8(), new Int32())]]) {
        for (const kind of ["file", "stream"]) {
            const out = await fakeStoredTable(`arrow-${kind}`, bufOf(tableToIPC(tableFromArrays({ text: vectorFromArray(CELLS, type), order }), kind)), FORMS);
            const back = tableFromIPC(new Uint8Array(out.buffer));
            checkCells([...back.getChild("text")], `${name}, ${kind}`);
            assert.deepEqual([...back.getChild("order")], CELLS.map((_, i) => BigInt(i)));
            assert.ok(!textOf(out.buffer).includes(escaped(VALUE).slice(-30)), `${name}, ${kind}: nothing of it is left in the bytes`);
        }
    }
});

test("Arrow: null cells stay null, and a cell or a value holding U+0000 has its column masked cell by cell", async () => {
    const holed = [null, ...CELLS, null, "a\u0000b"];
    for (const forms of [FORMS, await formsOf(VALUE, "with\u0000nul-inside")]) {
        const out = await fakeStoredTable("arrow-file", bufOf(tableToIPC(tableFromArrays({ text: vectorFromArray(holed, new Utf8()) }), "file")), forms);
        const cells = [...tableFromIPC(new Uint8Array(out.buffer)).getChild("text")];
        assert.deepEqual([cells[0], cells.at(-2), cells.at(-1)], [null, null, "a\u0000b"]);
        checkCells(cells.slice(1, -2), "holed");
    }
});

test("a column whose offsets cannot be changed is refused when a value becomes shorter, and masked when none does", () => {
    const refuse = () => new TableNotFaked("text", "held");
    const column = (cell) => { const values = new TextEncoder().encode(cell); return [values, Int32Array.of(0, values.length)]; };
    assert.throws(() => fakeSpans(...column(CELLS[1]), 0, 1, FORMS, true, refuse), TableNotFaked);
    const [values, offsets] = column(CELLS[7]);
    fakeSpans(values, offsets, 0, 1, FORMS, true, refuse);
    assert.equal(textOf(values), `{"k":"${FAKE}"}`);
});

/** How many bytes `run` reads for escapes: each copy of a text is searched for its first backslash once. */
const bytesRead = async (run) => {
    const real = Uint8Array.prototype.indexOf;
    let n = 0;
    Uint8Array.prototype.indexOf = function (...a) { if (a.length === 1 && a[0] === 0x5c) n += this.length; return real.apply(this, a); };
    try { await run(); } finally { Uint8Array.prototype.indexOf = real; }
    return n;
};
/** A text of 15,006 characters that gives up one escape a copy: 3,001 copies to its end. */
const CHAIN = `\\u005c${"u005c".repeat(3000)}`;
/** The most that texts of `length` bytes together may read in one call: a joined pass, then each alone, 16 MB over both. */
const mostRead = (length) => 18 * length + 16_000_000;

test("the text columns of one table, and the cells of one sheet, read no more than one call may, and the cells beside are masked", async () => {
    const cells = [...CELLS, ...Array(5).fill(CHAIN)], names = ["a", "b", "c", "d"], length = names.length * cells.join("\u0000").length;
    const file = bufOf(tableToIPC(tableFromArrays(Object.fromEntries(names.map((n) => [n, vectorFromArray(cells, new Utf8())]))), "file"));
    let out;
    const table = await bytesRead(async () => { out = await fakeStoredTable("arrow-file", file, FORMS); });
    assert.ok(table > 16_000_000, `control, the pool was spent: ${table}`);
    assert.ok(table <= mostRead(length), `a table: ${table} bytes read, at most ${mostRead(length)}`);
    const back = tableFromIPC(new Uint8Array(out.buffer));
    for (const n of names) checkCells([...back.getChild(n)].slice(0, CELLS.length), `column ${n}`);

    const text = Array(20).fill({ text: CHAIN, cut: true });
    const sheet = await bytesRead(() => { maskedSheet({ sheets: [{ name: "S" }], sheet: 0, rows: [{ n: 1, cells: text }], cut: [] }, FORMS); });
    // Each cut cell is masked once more by itself.
    assert.ok(sheet > 16_000_000 && sheet <= mostRead(20 * CHAIN.length) + 9 * 20 * CHAIN.length, `a sheet: ${sheet} bytes read`);
});

test("Arrow: a cell with U+0000 of its own beside one that is masked to its end: every cell stays in its place", async () => {
    const cells = ["a\u0000b", "c", "x".repeat(200) + CHAIN, "last"];
    const out = await fakeStoredTable("arrow-file", bufOf(tableToIPC(tableFromArrays({ text: vectorFromArray(cells, new Utf8()) }), "file")), FORMS);
    const back = [...tableFromIPC(new Uint8Array(out.buffer)).getChild("text")];
    assert.deepEqual([back[0], back[1], back[3]], [cells[0], cells[1], "last"]);
    assert.match(back[2], /\*$/, "control: the mask of it ran to its end");
});

test("a cell that becomes shorter: the cells after it read back whole, and the bytes left at the end are zero", () => {
    const cells = [CELLS[1], "after", "", "last é"], bytes = cells.map((c) => new TextEncoder().encode(c));
    const values = new Uint8Array(bytes.reduce((n, b) => n + b.length, 0)), offsets = new Int32Array(cells.length + 1);
    bytes.forEach((b, i) => { values.set(b, offsets[i]); offsets[i + 1] = offsets[i] + b.length; });
    fakeSpans(values, offsets, 0, cells.length, FORMS, true);
    assert.deepEqual(cells.map((_, i) => textOf(values.subarray(offsets[i], offsets[i + 1]))), [`{"k":"${FAKE}"}`, "after", "", "last é"]);
    const left = values.subarray(offsets.at(-1));
    assert.equal(left.length, 5 * VALUE.length, "an escape is six bytes, its character one");
    assert.ok(left.every((b) => b === 0));
});

test("Arrow: a column the reader copied out of the table is refused in a sentence that names the column and no value", async () => {
    /** The cells in a column called `name`, with two bytes more of padding after the schema's message: the reader copies what is then not aligned. */
    const moved = (name) => {
        const stream = tableToIPC(tableFromArrays({ [name]: vectorFromArray(CELLS, new Utf8()) }), "stream");
        const length = new DataView(stream.buffer, stream.byteOffset).getInt32(4, true), out = new Uint8Array(stream.length + 2);
        out.set(stream.subarray(0, 8 + length));
        out.set(stream.subarray(8 + length), 10 + length);
        new DataView(out.buffer).setInt32(4, length + 2, true);
        return out;
    };
    assert.deepEqual([...tableFromIPC(moved("text")).getChild("text")], CELLS, "control: the table still reads");
    await assert.rejects(fakeStoredTable("arrow-stream", moved("text").buffer, FORMS), (e) => {
        assert.equal(e.message, "column text is Utf8 stored compressed, which cannot be served with registered values replaced, so this table is not read.");
        return e instanceof TableNotFaked;
    });
    for (const name of [VALUE, escaped(VALUE)]) await assert.rejects(fakeStoredTable("arrow-stream", moved(name).buffer, FORMS), (e) => {
        assert.ok(e instanceof TableNotFaked && /named with a registered value/.test(e.message) && e.message.includes(FAKE), e.message);
        return !e.message.includes(VALUE) && !e.message.includes("\\u00");
    });
});

test("Arrow: a value that contains U+0000 is not matched across two cells", async () => {
    const cells = ["with", "nul-inside"], forms = await formsOf("with\u0000nul-inside");
    const out = await fakeStoredTable("arrow-file", bufOf(tableToIPC(tableFromArrays({ text: vectorFromArray(cells, new Utf8()) }), "file")), forms);
    assert.deepEqual([...tableFromIPC(new Uint8Array(out.buffer)).getChild("text")], cells);
});

test("Arrow: a column whose offsets alone are compressed is refused when a cell becomes shorter, and masked when none does", async (t) => {
    // A codec that keeps what it was given and writes its number: the offsets get smaller, the text "does not" and stays as it is.
    const kept = [], MAGIC = [0x28, 0xb5, 0x2f, 0xfd];
    const encode = (b) => b.includes(0x7b) ? new Uint8Array(b.length + 1) : Uint8Array.of(...MAGIC, kept.push(b.slice()) - 1, 0);
    compressionRegistry.set(CompressionType.ZSTD, { encode, decode: (b) => kept[b[4]].slice() });
    t.after(() => compressionRegistry.set(CompressionType.ZSTD, null));
    const table = (cells) => bufOf(RecordBatchFileWriter.writeAll(tableFromArrays({ text: vectorFromArray(cells, new Utf8()) }), { compressionType: CompressionType.ZSTD }).toUint8Array(true));
    const data = tableFromIPC(new Uint8Array(table(CELLS))).getChild("text").data[0];
    assert.notEqual(data.valueOffsets.buffer, data.values.buffer, "control: the text lies in the table, its offsets do not");
    await assert.rejects(fakeStoredTable("arrow-file", table(CELLS), FORMS), (e) => {
        assert.equal(e.message, "column text is Utf8 stored compressed, which cannot be served with registered values replaced, so this table is not read.");
        return e instanceof TableNotFaked;
    });
    const same = await fakeStoredTable("arrow-file", table(["filler", CELLS[7]]), FORMS);
    assert.deepEqual([...tableFromIPC(new Uint8Array(same.buffer)).getChild("text")], ["filler", `{"k":"${FAKE}"}`]);
});

test("Arrow: a schema's metadata holding JSON text with the value refuses the read", async () => {
    const table = tableFromArrays({ text: vectorFromArray(["filler"], new Utf8()) });
    table.schema.metadata.set("pandas", CELLS[1]);
    await assert.rejects(fakeStoredTable("arrow-file", bufOf(tableToIPC(table, "file")), FORMS), (e) => e instanceof TableNotFaked && /metadata/.test(e.message));
});

test("Parquet: a text column is masked cell by cell; a table holding nothing registered is handed over as it is", async () => {
    const parquet = (cells) => parquetWriteBuffer({ columnData: [{ name: "text", data: cells, type: "STRING" }] });
    const out = await fakeStoredTable("parquet", parquet(CELLS), FORMS);
    assert.equal(out.format, "arrow-stream");
    checkCells([...tableFromIPC(new Uint8Array(out.buffer)).getChild("text")], "Parquet");
    const one = await fakeStoredTable("parquet", parquet(["filler", CELLS[1]]), FORMS);
    assert.equal(one.format, "arrow-stream", "one cell is enough");
    const clean = parquet(KEPT.map((i) => CELLS[i]));
    assert.equal((await fakeStoredTable("parquet", clean, FORMS)).buffer, clean);
});

test("Parquet: a column with no Arrow form that holds a value refuses the read, also when it is the only one that does", async () => {
    const parquet = (k) => parquetWriteBuffer({ columnData: [{ name: "text", data: ["filler"], type: "STRING" }, { name: "odd", data: [{ k }], type: "JSON" }] });
    await assert.rejects(fakeStoredTable("parquet", parquet(VALUE), FORMS), (e) => e instanceof TableNotFaked && /^column odd is JSON/.test(e.message) && !e.message.includes(VALUE));
    const clean = parquet("filler");
    assert.equal((await fakeStoredTable("parquet", clean, FORMS)).buffer, clean, "control: with no value in it the table is handed over");
});

test("delimited text: a quoted cell parses to the mask of its value, also when the value holds double quotes", async () => {
    const quoted = (s) => `"${s.replaceAll("\"", "\"\"")}"`;
    const value = "ma\"de/\"up\"-Value", forms = await formsOf(VALUE, value);
    const spelled = [JSON.stringify({ k: value }), `{"k":"${escaped(value)}"}`, `{"k":"${value.replace("\"", "\\u0022").replace(/"(?=up)/, "\\\"").replace(/"(?=-)/, "\\u0022")}"}`];
    const want = JSON.parse(fakeServedText(spelled[1], forms));
    for (const cell of spelled) {
        const out = textOf((await fakeStoredTable("csv", bufOf(new TextEncoder().encode(`a,b\n1,${quoted(cell)}\n2,x\n`)), forms)).buffer);
        const at = /^a,b\n1,"(.*)"\n2,x\n$/.exec(out);
        assert.ok(at, out);
        assert.deepEqual(JSON.parse(at[1].replaceAll("\"\"", "\"")), want, cell);
    }
});

test("delimited text: a value in a key of a quoted cell's JSON text, in each spelling and at two levels", async () => {
    const value = "ma\"de/\"up\"-Value", forms = await formsOf(value), half = value.length / 2 | 0;
    const plain = (v) => JSON.stringify(v).slice(1, -1);
    for (const spelling of [plain(value), escaped(value), escaped(value.slice(0, half)) + plain(value.slice(half)), plain(value.slice(0, half)) + escaped(value.slice(half))]) {
        const once = `{"${spelling}":1}`;
        assert.deepEqual(JSON.parse(once), { [value]: 1 }, "control: the spelling is the value's");
        for (const [cell, read] of [[once, JSON.parse], [JSON.stringify(once), (t) => JSON.parse(JSON.parse(t))]]) {
            const out = textOf((await fakeStoredTable("csv", bufOf(new TextEncoder().encode(`"${cell.replaceAll("\"", "\"\"")}",2\n`)), forms)).buffer);
            assert.ok(out.startsWith("\"") && out.endsWith("\",2\n"), out);
            assert.deepEqual(read(out.slice(1, -4).replaceAll("\"\"", "\"")), { [forms[0].fake]: 1 }, cell);
        }
    }
});

test("delimited text: a quoted field that is the value itself, plain and escaped, and a field with an odd number of quotes", async () => {
    const value = "ma\"de/\"up\"-Value", forms = await formsOf(value), fake = forms[0].fake;
    const csv = async (text) => textOf((await fakeStoredTable("csv", bufOf(new TextEncoder().encode(text)), forms)).buffer);
    for (const field of [value.replaceAll("\"", "\"\""), escaped(value)]) assert.equal(await csv(`path,b\nC:\\new,"${field}"\n`), `path,b\nC:\\new,"${fake}"\n`);
    for (const spelling of [value, value.replaceAll("\"", "\"\""), escaped(value)]) for (const [open, close] of [["\"", ""], ["", "\""], ["\"\"\"", ""], ["\"", "\"\""]]) {
        const out = await csv(`C:\\new,${open}${spelling}${close}\n1,2\n`);
        assert.ok(!out.includes(spelling) && !out.replaceAll("\"\"", "\"").includes(value), out);
        assert.ok(out.startsWith("C:\\new,") && out.endsWith("\n1,2\n"), out);
    }
});

test("delimited text holding nothing registered keeps every byte, one that is not UTF-8 included", async () => {
    const bytes = Uint8Array.of(...new TextEncoder().encode("a,b\n\"C:\\new \"\"x\"\"\","), 0xff, 0xe9, 0x5c, 0x6e, 0x0a);
    for (const format of ["csv", "tsv"]) assert.deepEqual(new Uint8Array((await fakeStoredTable(format, bufOf(bytes), FORMS)).buffer), bytes);
    const held = Uint8Array.of(...new TextEncoder().encode(`{"k":"${escaped(VALUE)}"}`), 0xff, 0xe9);
    const out = new Uint8Array((await fakeStoredTable("csv", bufOf(held), FORMS)).buffer);
    assert.deepEqual(out, Uint8Array.of(...new TextEncoder().encode(`{"k":"${FAKE}"}`), 0xff, 0xe9), "and beside a masked value too");
});

// --- a sheet's cells ---

const sheetOf = (cells, names = ["S"], forms = FORMS) => maskedSheet({ sheets: names.map((name) => ({ name })), sheet: 0, rows: [{ n: 1, cells }], cut: [] }, forms);

test("a sheet's cells and names are masked as a table's cells are", () => {
    const sheet = sheetOf(CELLS.map((text) => ({ text })), CELLS);
    checkCells(sheet.rows[0].cells, "cells");
    checkCells(sheet.sheets.map((s) => s.name), "names");
    assert.deepEqual(sheet.cut, []);
});

test("a cell the reader cut inside an escaped value shows none of it, at any level and wherever the cut falls", async () => {
    const twice = JSON.stringify(escaped(VALUE)).slice(1, -1);
    for (const [what, spelling, forms] of [["escaped", escaped(VALUE), FORMS], ["escaped twice", twice, FORMS], ["a surrogate pair", escaped("made😀up-Value-é9"), await formsOf("made😀up-Value-é9")]]) {
        const start = XLSX_BOUNDS.cell - spelling.length;
        for (let n = 7; n < spelling.length; n++) {   // from its first whole character on
            const shown = sheetOf([{ text: `{"n":"\\n${"x".repeat(start)}`.slice(0, start) + spelling.slice(0, n), cut: true }], ["S"], forms).rows[0].cells[0];
            assert.match(shown.slice(start), /^\**$/, `${what}, cut after ${n}`);
            assert.equal(shown.slice(0, start), `{"n":"\\n${"x".repeat(start)}`.slice(0, start), "the text before it stays");
        }
    }
});

test("a value longer than the 265 characters sent past the cut shows no first part, in each spelling and at two levels", async () => {
    const value = Array.from({ length: 100 }, (_, i) => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[(i * 7 + (i >> 5)) % 32]).join(""), forms = await formsOf(value);
    assert.equal(Math.max(fakeOverlap(forms), maskOverlap(forms)), 265);
    const sent = XLSX_BOUNDS.cell + 265, half = value.length / 2;
    const spelled = { "all escaped": escaped(value), "first half escaped": escaped(value.slice(0, half)) + value.slice(half), "second half escaped": value.slice(0, half) + escaped(value.slice(half)) };
    for (const [what, once] of Object.entries(spelled)) for (const spelling of [once, JSON.stringify(once).slice(1, -1)]) {
        // The value's last 20 characters are past what the reader sends, and it starts inside what the cell shows.
        const start = sent - spelling.length + 20;
        assert.ok(start < XLSX_BOUNDS.cell, what);
        for (const before of ["x".repeat(start), `${"x".repeat(start - 2)}{"`]) {   // as text, and as a key
            const shown = sheetOf([{ text: (before + spelling).slice(0, sent), cut: true }], ["S"], forms).rows[0].cells[0];
            assert.equal(shown.slice(0, start), before, what);
            assert.match(shown.slice(start), /^\*+$/, what);
        }
    }
});

test("a value whose escaped spelling fits in the 265 characters past the cut is masked whole, in a value and in a key", () => {
    for (const spelling of [escaped(VALUE), JSON.stringify(escaped(VALUE)).slice(1, -1)]) for (const [open, close] of [["{\"k\":\"", "\"}"], ["{\"", "\":1}"]]) {
        assert.ok(spelling.length < 265);
        // The value starts ten characters before the cell's bound and ends before the reader's cut.
        const before = "x".repeat(XLSX_BOUNDS.cell - 10 - open.length) + open, text = before + spelling + close + "y".repeat(500);
        const sheet = sheetOf([{ text: text.slice(0, XLSX_BOUNDS.cell + 265), cut: true }]);
        assert.equal(sheet.rows[0].cells[0], before + FAKE.slice(0, 10));
        assert.deepEqual(sheet.cut, ["cells"]);
    }
});
