// xlsx-read.test.mjs — the workbook reader (src/session/xlsx-read.ts): what each kind of cell reads as, which files it refuses, and that a value is never dropped or guessed (XLSX_PREVIEW.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { readWorkbook } from "../src/session/xlsx-read.ts";
import { XLSX_BOUNDS } from "../src/session/xlsx-wire.ts";
import { FILE_PREVIEW_MAX } from "../src/session/session-host.ts";
import { dateOf, isDateFormat } from "../src/session/xlsx-dates.ts";
import { XmlRefusal, xmlScanner } from "../src/session/xlsx-xml.ts";
import { bookXml, parts, relsXml, sheetXml, stringsXml, stylesXml, xlsx, zipOf } from "./fixtures/xlsx-file.mjs";

const read = (b, sheet, over = 0) => readWorkbook(b, sheet, over);
/** The rows a workbook reads as, `{ n: [cells] }`, a plain text as its string. */
const rowsOf = (r) => { assert.ok(r.table, `read, not ${JSON.stringify(r)}`); return Object.fromEntries(r.table.rows.map((x) => [x.n, x.cells.map((c) => c && "text" in c && !c.cut ? c.text : c)])); };
const REFUSED = { none: "refused" }, UNREAD = { none: "unread" };
const c = (ref, v, attrs = "") => `<c r="${ref}" ${attrs}><v>${v}</v></c>`;

// --- files other programs write ---

test("every workbook written by the three writers opens, with the same values", async () => {
    const dir = new URL("./fixtures/xlsx/", import.meta.url), files = readdirSync(dir).filter((f) => f.endsWith(".xlsx")).sort();
    assert.deepEqual(files, ["exceljs.xlsx", "openpyxl.xlsx", "xlsxwriter.xlsx"], "the writers this row counts");
    for (const f of files) {
        const r = await read(new Uint8Array(readFileSync(new URL(f, dir))));
        const rows = rowsOf(r);
        assert.deepEqual(r.table.sheets.slice(0, 3), [{ name: "Orders & more" }, { name: "Hidden", hidden: true }, { name: "Empty" }], f);
        assert.deepEqual(r.table.cut, [], f);
        assert.deepEqual(rows[1], ["item", "qty", "price", "day", "at", "total", "ok"], f);
        assert.deepEqual(rows[2].slice(0, 4), ["Tea <green>", "3", "1.5", { date: "2026-12-24", stored: "46380" }], f);
        assert.equal(rows[2][4].date, "2026-12-24 13:05", f);
        // openpyxl never writes a formula's result; the other two were given it
        assert.deepEqual([rows[2][5], rows[3][5]], f.startsWith("openpyxl") ? [{ formula: true }, { formula: true }] : ["4.5", "#DIV/0!"], f);
        assert.deepEqual([rows[2][6], rows[3][6]], ["TRUE", "FALSE"], f);
        assert.deepEqual(rows[3].slice(0, 3), ["naïve 日本 😀", "0.15", "-2"], f);
        assert.deepEqual([rows[5][0], rows[6][0]], ["merged", "link"], f);
        assert.deepEqual(rowsOf(await read(new Uint8Array(readFileSync(new URL(f, dir))), 1)), { 4: [null, null, "deep"] }, f);
    }
});

test("a chart sheet is listed and answers no rows", async () => {
    const r = await read(new Uint8Array(readFileSync(new URL("./fixtures/xlsx/xlsxwriter.xlsx", import.meta.url))), 3);
    assert.equal(r.table.sheets[3].name, "Chart");
    assert.deepEqual([r.table.sheet, r.table.rows, r.table.cut], [3, [], []]);
});

// --- what a cell reads as ---

test("each kind of cell reads as its stored value", async () => {
    const rows = `<row r="2">${c("A2", "0", 't="s"')}<c r="B2" t="inlineStr"><is><r><t>two </t></r><r><rPr><b/></rPr><t>runs</t></r><rPh sb="0" eb="1"><t>phonetic</t></rPh></is></c>${c("C2", "0.15")}${c("D2", "1", 't="b"')}${c("E2", "#N/A", 't="e"')}${c("F2", "2026-12-24T00:00:00", 't="d"')}${c("G2", "a_x000D_b&amp;&#x41;", 't="str"')}</row>`;
    assert.deepEqual(rowsOf(await read(xlsx(rows))), { 2: ["shared", "two runs", "0.15", "TRUE", "#N/A", "2026-12-24T00:00:00", "a\rb&A"] });
});

test("a formula shows its stored result, and says so when the file holds none", async () => {
    const f = "<f>1+1</f>";
    const rows = `<row r="1"><c r="A1">${f}<v>2</v></c><c r="B1">${f}<v></v></c><c r="C1">${f}<v/></c><c r="D1">${f}</c><c r="E1" t="str">${f}<v></v></c><c r="F1" t="s">${f}<v/></c><c r="G1" t="b">${f}<v/></c><c r="H1"><f/><v>0</v></c></row>`;
    const no = { formula: true };
    assert.deepEqual(rowsOf(await read(xlsx(rows))), { 1: ["2", no, no, no, "", no, no, "0"] });
});

test("an inline text is never lost to a type that does not match it", async () => {
    assert.deepEqual(rowsOf(await read(xlsx('<row r="1"><c r="A1"><is><t>a</t></is></c><c r="B1" t="s"><is><t>b</t></is></c></row>'))), { 1: ["a", "b"] });
});

test("a line break in a text reads as one newline however the file writes it", async () => {
    assert.deepEqual(rowsOf(await read(xlsx(`<row r="1">${c("A1", "a\r\nb\rc\nd", 't="str"')}</row>`))), { 1: ["a\nb\nc\nd"] });
});

test("an empty text is a value: a row that holds only one is kept", async () => {
    assert.deepEqual(rowsOf(await read(xlsx('<row r="1"><c r="A1" t="str"><v></v></c></row><row r="2"><c r="A2"><v></v></c></row>'))), { 1: [""] });
});

test("a shared string's phonetic text is no part of it", async () => {
    assert.deepEqual(rowsOf(await read(xlsx(`<row r="1">${c("A1", 0, 't="s"')}</row>`, { "xl/sharedStrings.xml": stringsXml('<t>a</t><rPh sb="0" eb="1"><t>phonetic</t></rPh>') }))), { 1: ["a"] });
});

test("a row and a cell with no reference take the next position, and empty rows are left out", async () => {
    const rows = '<row><c><v>1</v></c><c><v>2</v></c></row><row r="4"/><row r="6"><c r="C6"><v>3</v></c><c><v>4</v></c></row><row><c s="1"/></row>';
    assert.deepEqual(rowsOf(await read(xlsx(rows))), { 1: ["1", "2"], 6: [null, null, "3", "4"] });
});

test("a part whose elements carry a prefix reads the same, and another vocabulary's element does not pass for a cell", async () => {
    const x = `<x:worksheet xmlns:x="m" xmlns:y="n"><x:sheetData><x:row r="1"><x:c r="A1"><x:v>7</x:v></x:c></x:row></x:sheetData></x:worksheet>`;
    assert.deepEqual(rowsOf(await read(xlsx("", { "xl/worksheets/sheet1.xml": x }))), { 1: ["7"] });
    assert.deepEqual(await read(xlsx("", { "xl/worksheets/sheet1.xml": x.replaceAll("x:c", "y:c") })), UNREAD);
    // with no prefix an element is not the part's either, once the root carries one
    for (const tag of ["c", "row"]) assert.deepEqual(await read(xlsx("", { "xl/worksheets/sheet1.xml": x.replaceAll(`x:${tag}`, tag) })), UNREAD, tag);
});

// --- dates ---

test("a number is a date only when its style's first section says so", () => {
    for (const id of [14, 15, 16, 17, 22]) assert.equal(isDateFormat(id, undefined), true, `built-in ${id}`);
    for (const id of [0, 1, 13, 18, 19, 20, 21, 45, 46, 47, 49]) assert.equal(isDateFormat(id, undefined), false, `built-in ${id}`);
    for (const code of ["yyyy-mm-dd", "[$-409]d mmm", 'd "of" mmm', "DD/MM/YY", "yyyy;@"]) assert.equal(isDateFormat(164, code), true, code);
    for (const code of ["General", '0.0 "days"', "0\\d", "0_d", "*d0", "[Red]0", "hh:mm", "[h]:mm d", "0;yyyy", "[>100]yyyy;0", "mmm", '0"y', "0[d"]) assert.equal(isDateFormat(164, code), false, code);
    assert.equal(isDateFormat(14, "0.00"), false, "the workbook's own definition wins");
});

test("a day count is the date a workbook shows, and none where there is no true one", () => {
    for (const [n, from1904, want] of [
        ["46380", false, "2026-12-24"], ["46380.545138888891", false, "2026-12-24 13:05"], ["46380.5451504", false, "2026-12-24 13:05:01"], ["61", false, "1900-03-01"], ["2958465", false, "9999-12-31"],
        ["44918", true, "2026-12-24"], ["0", true, "1904-01-01"], ["4.638E4", false, "2026-12-24"],
        ["60", false, null], ["1", false, null], ["-5", false, null], ["-5", true, null], ["2958466", false, null], ["1e300", false, null], ["abc", false, null], ["", false, null],
        ["46380.9999999", false, "2026-12-25"], ["2958465.9999999", false, null],
    ]) assert.equal(dateOf(n, from1904), want, `${n} ${from1904}`);
});

test("the workbook's 1904 flag and its styles decide the date", async () => {
    const rows = `<row r="1">${c("A1", "44918", 's="1"')}${c("B1", "44918", 's="0"')}${c("C1", "44918", 's="9"')}${c("D1", "10", 's="1"')}</row>`;
    const at = async (more) => rowsOf(await read(xlsx(rows, more)))[1];
    assert.deepEqual(await at({ "xl/workbook.xml": bookXml([["S", "rId1"]], 'date1904="1"') }), [{ date: "2026-12-24", stored: "44918" }, "44918", "44918", { date: "1904-01-11", stored: "10" }]);
    assert.deepEqual(await at({}), [{ date: "2022-12-23", stored: "44918" }, "44918", "44918", "10"]);
});

test("the 1904 flag is read in both of the ways a file writes it", async () => {
    const at = async (v) => rowsOf(await read(xlsx(`<row r="1">${c("A1", "44918", 's="1"')}</row>`, { "xl/workbook.xml": bookXml([["S", "rId1"]], `date1904="${v}"`) })))[1][0].date;
    assert.deepEqual([await at("1"), await at("true"), await at("0"), await at("false")], ["2026-12-24", "2026-12-24", "2022-12-23", "2022-12-23"]);
});

// --- which sheet ---

test("the first worksheet that is not hidden is drawn, another by its place, and one past the end is no sheet", async () => {
    const more = {
        "xl/workbook.xml": bookXml([["a", "rId1", "hidden"], ["b", "rId4", "veryHidden"], ["c", "rId5"]]),
        "xl/_rels/workbook.xml.rels": relsXml(["rId1", "worksheet", "worksheets/sheet1.xml"], ["rId4", "worksheet", "worksheets/sheet1.xml"], ["rId5", "worksheet", "worksheets/sheet3.xml"]),
        "xl/worksheets/sheet3.xml": sheetXml(`<row r="1">${c("A1", "3")}</row>`),
    };
    const b = xlsx(`<row r="1">${c("A1", "1")}</row>`, more);
    const r = await read(b);
    assert.deepEqual([r.table.sheet, r.table.sheets, rowsOf(r)], [2, [{ name: "a", hidden: true }, { name: "b", hidden: true }, { name: "c" }], { 1: ["3"] }]);
    assert.deepEqual(rowsOf(await read(b, 0)), { 1: ["1"] });
    assert.deepEqual(await read(b, 3), { none: "no-sheet" });
});

test("a chart sheet that comes first is passed over for the first worksheet", async () => {
    const r = await read(xlsx(`<row r="1">${c("A1", "5")}</row>`, {
        "xl/workbook.xml": bookXml([["Chart", "rId4"], ["Data", "rId1"]]),
        "xl/_rels/workbook.xml.rels": relsXml(["rId1", "worksheet", "worksheets/sheet1.xml"], ["rId4", "chartsheet", "chartsheets/sheet1.xml"]),
    }));
    assert.deepEqual([r.table.sheet, rowsOf(r)], [1, { 1: ["5"] }]);
});

test("a sheet's name reads up to its bound and refuses the workbook one character past it", async () => {
    const at = (n) => read(xlsx("", { "xl/workbook.xml": bookXml([["n".repeat(n), "rId1"]]) }));
    assert.equal(XLSX_BOUNDS.name, 255);
    assert.equal((await at(XLSX_BOUNDS.name)).table.sheets[0].name.length, XLSX_BOUNDS.name);
    assert.deepEqual(await at(XLSX_BOUNDS.name + 1), REFUSED);
});

test("a sheet's name shows the character an escape in it stands for", async () => {
    const r = await read(xlsx("", { "xl/workbook.xml": bookXml([["A_x0042_C", "rId1"]]) }));
    assert.deepEqual(r.table.sheets, [{ name: "ABC" }]);
});

// --- the caps ---

test("rows, columns and sheets past their caps are cut and said, and only when they hold something", async () => {
    const row = (n, cells) => `<row r="${n}">${cells}</row>`, many = (n) => Array.from({ length: n }, (_, i) => row(i + 1, c(`A${i + 1}`, i))).join("");
    const cutOf = async (b) => { const { table } = await read(b); return [table.rows.length, table.cut]; };
    const R = XLSX_BOUNDS.rows;
    assert.deepEqual(await cutOf(xlsx(many(R))), [R, []]);
    assert.deepEqual(await cutOf(xlsx(many(R) + row(R + 1, `<c r="A${R + 1}" s="1"/>`))), [R, []], "an empty styled cell is not something left out");
    assert.deepEqual(await cutOf(xlsx(many(R + 1))), [R, ["rows"]]);
    assert.equal(XLSX_BOUNDS.columns, 50);
    assert.deepEqual(await cutOf(xlsx(row(1, c("AX1", 1)))), [1, []]);
    assert.deepEqual(await cutOf(xlsx(row(1, c("A1", 1) + c("AY1", 1)))), [1, ["columns"]]);
    assert.deepEqual(await cutOf(xlsx(row(1, c("A1", 1) + '<c r="AY1" s="1"/>'))), [1, []]);
    const sheets = Array.from({ length: XLSX_BOUNDS.sheets + 1 }, (_, i) => [`s${i}`, "rId1"]);
    const r = await read(xlsx("", { "xl/workbook.xml": bookXml(sheets) }));
    assert.deepEqual([r.table.sheets.length, r.table.cut], [XLSX_BOUNDS.sheets, ["sheets"]]);
    assert.deepEqual(await read(xlsx("", { "xl/workbook.xml": bookXml(sheets) }), XLSX_BOUNDS.sheets), { none: "no-sheet" });
});

test("a sheet stops at the row whose text passes the answer's bound, and says so", async () => {
    const cell = 400, wide = 20, rows = (n) => Array.from({ length: n }, (_, r) => `<row r="${r + 1}">${Array.from({ length: wide }, (_, i) => c(`${String.fromCharCode(65 + i)}${r + 1}`, "x".repeat(cell), 't="str"')).join("")}</row>`).join("");
    const last = Math.floor(FILE_PREVIEW_MAX / (cell * wide)) + 1;
    const at = async (n) => { const { table } = await read(xlsx(rows(n))); return [table.rows.length, table.cut]; };
    assert.deepEqual(await at(last), [last, []]);
    assert.deepEqual(await at(100), [last, ["rows"]]);
});

test("a number longer than a cell shows is no date, and is cut like any other text", async () => {
    const at = async (n) => (await read(xlsx(`<row r="1">${c("A1", `46380.${"0".repeat(n - 6)}`, 's="1"')}</row>`))).table.rows[0].cells[0];
    assert.equal((await at(XLSX_BOUNDS.cell)).date, "2026-12-24");
    for (const n of [XLSX_BOUNDS.cell + 1, 5006, 100_000]) assert.deepEqual(await at(n), { text: `46380.${"0".repeat(XLSX_BOUNDS.cell - 6)}`, cut: true }, `${n}`);
});

test("a value behind more white space than is kept refuses the workbook, and is never shown in part", async () => {
    const strings = { "xl/sharedStrings.xml": stringsXml("<t>a</t>", "<t>b</t>") };
    for (const type of ["n", "s", "b", "e", "d"]) for (let pad = 6990; pad < 7020; pad++) {
        const r = await read(xlsx(`<row r="1">${c("A1", `${" ".repeat(pad)}1`, `t="${type}"`)}</row>`, strings));
        if (r.table) assert.deepEqual(rowsOf(r)[1], [{ s: "b", b: "TRUE" }[type] ?? "1"], `${type} ${pad}`);
        else assert.deepEqual(r, REFUSED);
    }
    assert.deepEqual(await read(xlsx(`<row r="1">${c("A1", `${" ".repeat(7003)}12345`)}</row>`)), REFUSED);
    assert.deepEqual(await read(xlsx(`<row r="1">${c("A1", " ".repeat(20_000))}</row>`)), REFUSED);
    // what was kept ends exactly at the cell's bound, and more digits followed it
    const kept = 7 * (XLSX_BOUNDS.cell + 1);
    assert.deepEqual(await read(xlsx(`<row r="1">${c("A1", " ".repeat(kept - XLSX_BOUNDS.cell) + "1".repeat(5000))}</row>`)), REFUSED);
});

test("a value that is no text and fills the cell exactly is whole, and one character more is cut", async () => {
    for (const type of ["n", "b", "e", "d"]) {
        const at = async (n) => (await read(xlsx(`<row r="1">${c("A1", "7".repeat(n), `t="${type}"`)}</row>`))).table.rows[0].cells[0];
        assert.deepEqual(await at(XLSX_BOUNDS.cell), { text: "7".repeat(XLSX_BOUNDS.cell) }, type);
        assert.deepEqual(await at(XLSX_BOUNDS.cell + 1), { text: "7".repeat(XLSX_BOUNDS.cell), cut: true }, type);
    }
});

test("a long cell is sent cut at the bound and the overlap, marked", async () => {
    const at = async (n) => (await read(xlsx("", { "xl/worksheets/sheet1.xml": sheetXml(`<row r="1">${c("A1", "x".repeat(n), 't="str"')}</row>`) }), undefined, 7)).table.rows[0].cells[0];
    assert.deepEqual(await at(XLSX_BOUNDS.cell), { text: "x".repeat(XLSX_BOUNDS.cell) });
    assert.deepEqual(await at(5000), { text: "x".repeat(XLSX_BOUNDS.cell + 7), cut: true });
});

// --- files that are refused, never drawn with a value missing ---

test("a malformed reference refuses the workbook, also past the last row drawn", async () => {
    const good = Array.from({ length: XLSX_BOUNDS.rows + 5 }, (_, i) => `<row r="${i + 1}">${c(`A${i + 1}`, 1)}</row>`).join("");
    const n = XLSX_BOUNDS.rows + 6;
    assert.ok((await read(xlsx(good))).table, "the control reads");
    for (const [why, bad] of Object.entries({
        "a row that repeats": `<row r="${n - 1}"/>`, "a row that descends": '<row r="3"/>', "row 0": '<row r="0"/>', "a row past the last": '<row r="1048577"/>', "a row that is no number": '<row r="x"/>',
        "a cell outside its row": `<row r="${n}">${c("A1", 1)}</row>`, "a cell twice": `<row r="${n}">${c(`B${n}`, 1)}${c(`B${n}`, 1)}</row>`, "a cell that descends": `<row r="${n}">${c(`B${n}`, 1)}${c(`A${n}`, 1)}</row>`,
        "a column past XFD": `<row r="${n}">${c(`XFE${n}`, 1)}</row>`, "a reference with a $": `<row r="${n}">${c(`$A${n}`, 1)}</row>`, "a lower-case reference": `<row r="${n}">${c(`a${n}`, 1)}</row>`,
        "an unknown type": `<row r="${n}">${c(`A${n}`, 1, 't="zz"')}</row>`, "a value twice": `<row r="${n}"><c r="A${n}"><v>1</v><v>2</v></c></row>`,
    })) {
        assert.deepEqual(await read(xlsx(good + bad)), REFUSED, `${why}, past the cap`);
        assert.deepEqual(await read(xlsx(`<row r="1"/><row r="2"/><row r="3"/><row r="${n - 1}"/>${bad}`)), REFUSED, `${why}, in a short sheet`);
    }
    assert.ok((await read(xlsx(`<row r="1048576">${c("XFD1048576", 1)}</row>`))).table, "the last cell there is reads");
});

test("a shared string that is not there refuses the workbook", async () => {
    for (const v of ["1", "-1", "1.5", "", "x"]) assert.deepEqual(await read(xlsx(`<row r="1">${c("A1", v, 't="s"')}</row>`)), REFUSED, JSON.stringify(v));
    assert.deepEqual(await read(xlsx(`<row r="1">${c("A1", 0, 't="s"')}</row>`, { "xl/sharedStrings.xml": null })), REFUSED);
});

test("a part that contradicts itself, or is another kind of part, refuses the workbook", async () => {
    const rows = `<row r="1">${c("A1", 0, 't="s"')}${c("B1", "46380", 's="1"')}</row>`, RELS = "xl/_rels/workbook.xml.rels";
    const sheet = ["rId1", "worksheet", "worksheets/sheet1.xml"], strings = ["rId2", "sharedStrings", "sharedStrings.xml"], styles = ["rId3", "styles", "styles.xml"];
    assert.deepEqual(rowsOf(await read(xlsx(rows, { [RELS]: relsXml(sheet, strings, styles) }))), { 1: ["shared", { date: "2026-12-24", stored: "46380" }] }, "the control reads");
    for (const [why, more] of Object.entries({
        "two relationships of one id": { [RELS]: relsXml(sheet, strings, styles, ["rId1", "worksheet", "worksheets/sheet1.xml"]) },
        "two shared strings parts": { [RELS]: relsXml(sheet, strings, styles, ["rId4", "sharedStrings", "sharedStrings.xml"]) },
        "a sheet with no relationship": { "xl/workbook.xml": bookXml([["S", "rId9"]]) },
        "no sheets": { "xl/workbook.xml": bookXml([]) },
        "styles of another root": { "xl/styles.xml": stylesXml([0, 14]).replaceAll("styleSheet", "other") },
        "shared strings of another root": { "xl/sharedStrings.xml": stringsXml("<t>shared</t>").replaceAll("sst", "other") },
    })) assert.deepEqual(await read(xlsx(rows, more)), REFUSED, why);
});

test("what an extension list holds is passed over wherever it stands, also when it is named as a cell", async () => {
    const row = `<row r="1">${c("A1", 1)}</row>`;
    for (const x of ["<c/>", "<v>7</v>", '<c r="B1"><v>7</v></c>', '<row r="9"><c r="A9"><v>7</v></c></row>']) {
        const ext = `<extLst>${x}</extLst>`;
        assert.deepEqual(rowsOf(await read(xlsx(row + ext))), { 1: ["1"] }, `after the rows: ${x}`);
        assert.deepEqual(rowsOf(await read(xlsx(`${row}<row r="2">${ext}</row>`))), { 1: ["1"] }, `in a row: ${x}`);
        assert.deepEqual(rowsOf(await read(xlsx(`<row r="1"><c r="A1"><v>1</v>${ext}</c></row>`))), { 1: ["1"] }, `in a cell: ${x}`);
    }
});

test("an element among the rows that the reader does not know answers unread, and one that holds no value does not", async () => {
    const x = "<foo>9</foo>";
    for (const rows of [x, `<row r="1">${x}</row>`, `<row r="1"><c r="A1">${x}</c></row>`, `<row r="1"><c r="A1" t="inlineStr"><is>${x}</is></c></row>`, `<row r="1"><c r="A1"><v>1${x}</v></c></row>`, `<row r="1"><c r="A1" t="inlineStr"><is><t>a${x}</t></is></c></row>`, `<mc:AlternateContent>${x}</mc:AlternateContent>`]) assert.deepEqual(await read(xlsx(rows)), UNREAD, rows);
    assert.deepEqual(await read(xlsx(`<row r="1">${c("A1", 0, 't="s"')}</row>`, { "xl/sharedStrings.xml": stringsXml(`<t>a</t>${x}`) })), UNREAD);
    for (const parent of ["t", "phoneticPr"]) assert.deepEqual(await read(xlsx(`<row r="1">${c("A1", 0, 't="s"')}</row>`, { "xl/sharedStrings.xml": stringsXml(`<${parent}>${x}</${parent}>`) })), UNREAD, `in a shared string's ${parent}`);
    assert.deepEqual(rowsOf(await read(xlsx(`<row r="1"><c r="A1"><v>1</v><extLst><ext>${x}</ext></extLst></c><extLst/></row>`))), { 1: ["1"] });
    assert.deepEqual(rowsOf(await read(xlsx("", { "xl/worksheets/sheet1.xml": sheetXml(`<row r="1">${c("A1", 1)}</row>`, x) }))), { 1: ["1"] }, "outside the rows it holds no cell");
});

test("an element named as a property every object has is one the reader does not know, and breaks nothing", async () => {
    for (const name of ["toString", "constructor", "__proto__", "hasOwnProperty"]) {
        const x = `<${name}><x/></${name}>`;
        assert.deepEqual(rowsOf(await read(xlsx(`<row r="1"><c r="A1"><f>${x}</f><v>1</v></c></row>`))), { 1: ["1"] }, name);
        assert.deepEqual(rowsOf(await read(xlsx(`<row r="1">${c("A1", 0, 't="s"')}</row>`, { "xl/sharedStrings.xml": stringsXml(`<r><rPr>${x}</rPr><t>a</t></r>`) }))), { 1: ["a"] }, name);
        assert.deepEqual(await read(xlsx(`<row r="1">${x}</row>`)), UNREAD, name);
        assert.deepEqual(await read(xlsx(`<row r="1">${c("A1", 0, 't="s"')}</row>`, { "xl/sharedStrings.xml": stringsXml(`<t>a</t>${x}`) })), UNREAD, name);
    }
});

test("a part that is not plain, whole XML refuses the workbook", async () => {
    const row = `<row r="1">${c("A1", 1)}</row>`, ok = sheetXml(row), at = (xml) => read(xlsx("", { "xl/worksheets/sheet1.xml": xml }));
    assert.ok((await at(ok)).table);
    // One bad byte in a cell's text, in a sheet that is whole without it: only the decoder can refuse it.
    const inText = sheetXml('<row r="1"><c r="A1" t="inlineStr"><is><t>a~b</t></is></c></row>');
    const notUtf8 = new TextEncoder().encode(inText).map((b) => (b === 0x7e ? 0xff : b));
    assert.deepEqual(rowsOf(await at(inText)), { 1: ["a~b"] });
    assert.equal(notUtf8.filter((b) => b === 0xff).length, 1);
    for (const [why, xml] of Object.entries({
        doctype: ok.replace("<worksheet", "<!DOCTYPE worksheet><worksheet"), "a custom entity": ok.replace("<v>1", "<v>&x;"), "a bare ampersand": ok.replace("<v>1", "<v>& 1"), "a NUL reference": ok.replace("<v>1", "<v>&#0;"), "a surrogate reference": ok.replace("<v>1", "<v>&#xD800;"),
        "another encoding": ok.replace("UTF-8", "ISO-8859-1"), "bytes that are not UTF-8": notUtf8, "cut short": ok.slice(0, -3), "only its last closing tag missing": ok.slice(0, -"</worksheet>".length), "crossed tags": ok.replace("</v></c>", "</c></v>"), "two roots": `${ok}<a/>`, "a second root of the same name": `${ok}<worksheet/>`, "a CDATA of white space after the root": `${ok}<![CDATA[ ]]>`, "text after the root": `${ok}x`,
        "too deep": ok.replace("</worksheet>", `${"<a>".repeat(300)}${"</a>".repeat(300)}</worksheet>`), "an attribute twice": ok.replace('<c r="A1"', '<c r="A1" r="A1"'), "no quotes": ok.replace('<c r="A1"', "<c r=A1"), "a tag that does not end": `${ok.slice(0, -12)}<a ${"b".repeat(200_000)}`,
        "another root": ok.replaceAll("worksheet", "chartsheet"), "no rows element": "<worksheet/>", "two rows elements": ok.replace("</worksheet>", "<sheetData/></worksheet>"), empty: "",
    })) assert.deepEqual(await at(xml), REFUSED, why);
});

test("the scanner reads the same events however the bytes are cut into pieces", () => {
    const xml = new TextEncoder().encode('<?xml version="1.0"?><!-- c > --><a x="1 > 2" y=\'&lt;"\'>é😀 &amp; <b/><![CDATA[<raw> ]] &amp;]]>&#x1F600;</a>\n');
    const run = (size) => {
        const got = [];
        const s = xmlScanner({ open: (p, a) => got.push(["<", p.join("/"), ...[...a()].flat()]), text: (p, t) => { const last = got.at(-1); if (last?.[0] === "t") last[1] += t; else got.push(["t", t]); }, close: (p) => got.push([">", p.join("/")]) });
        for (let i = 0; i < xml.length; i += size) s.write(xml.subarray(i, i + size));
        s.end();
        return got;
    };
    const whole = run(xml.length);
    assert.deepEqual(whole, [["<", "a", "x", "1 > 2", "y", '<"'], ["t", "é😀 & "], ["<", "a/b"], [">", "a/b"], ["t", "<raw> ]] &amp;😀"], [">", "a"]]);
    for (let size = 1; size < 20; size++) assert.deepEqual(run(size), whole, `pieces of ${size}`);
});

/** The text a scanner hands over for these pieces, the last one ending the part. */
const textOf = (...pieces) => {
    let got = "";
    const enc = new TextEncoder(), s = xmlScanner({ text: (_, t) => { got += t; } });
    for (const p of pieces) s.write(enc.encode(p));
    s.end();
    return got;
};
/** The most characters of one tag (`TAG_MAX` in xlsx-xml.ts). */
const TAG_MAX = 64 * 1024;

test("a tag past its bound is refused, whole in one piece or while its end has not come", () => {
    const write = (xml) => () => xmlScanner({}).write(new TextEncoder().encode(xml));
    const tag = (n) => `<a x="${"b".repeat(n - '<a x=""'.length)}"`;
    assert.equal(tag(TAG_MAX).length, TAG_MAX);
    assert.doesNotThrow(write(`${tag(TAG_MAX)}>`), "whole, at the bound");
    assert.throws(write(`${tag(TAG_MAX + 1)}>`), XmlRefusal, "whole, one character past it");
    assert.doesNotThrow(write(tag(TAG_MAX)), "unfinished, at the bound");
    assert.throws(write(tag(TAG_MAX + 1)), XmlRefusal, "unfinished, refused before the part ends");
});

test("a tab or a newline in an attribute's value reads as a space", () => {
    let got;
    xmlScanner({ open: (_, attrs) => { got = attrs().get("x"); } }).write(new TextEncoder().encode('<a x="1\t2\n3">'));
    assert.equal(got, "1 2 3");
});

test("a CDATA section longer than a tag may be arrives whole, also when its end mark is cut by a piece's end", () => {
    const long = "x".repeat(TAG_MAX + 100);
    assert.equal(textOf("<a><![CDATA[", long, long, "]]></a>"), long + long);
    assert.equal(textOf(`<a><![CDATA[${long}]]`, `y${long}]`, "]></a>"), `${long}]]y${long}`, "a `]]` that ends nothing is text");
    assert.equal(textOf(`<a><![CDATA[${long}]]`, "></a>"), long);
});

// --- the zip ---

test("a zip that lies about a part refuses the workbook", async () => {
    const row = `<row r="1">${c("A1", 1234)}</row>`, S = "xl/worksheets/sheet1.xml", all = parts(row), sheet = all[S];
    const swap = (p) => read(zipOf({ ...all, [S]: { data: sheet, ...p } }));
    assert.ok((await swap({})).table && (await swap({ store: true })).table, "both controls read");
    for (const [why, p] of Object.entries({
        "a wrong CRC": { crc: 1 }, "a smaller size": { usize: sheet.length - 1 }, "a larger size": { usize: sheet.length + 1 }, encrypted: { flags: 1 }, "another method": { method: 12 }, "another local name": { localName: "xl/worksheets/sheet2.xml" }, "a range over the next entry": { csize: 4000 }, "a header where there is none": { offset: 7 },
    })) assert.deepEqual(await swap(p), REFUSED, why);
    const entries = Object.entries(all);
    assert.deepEqual(await read(zipOf([...entries, [S, sheet]])), REFUSED, "a part twice");
    assert.deepEqual(await read(zipOf([...entries, [S.toUpperCase(), sheet]])), REFUSED, "a part twice, in other letters");
    assert.deepEqual(await read(zipOf({ ...all, x: { data: "x", offset: 0, localName: "x" } })), REFUSED, "two entries over one range");
    const name = "inner", inside = zipOf({ [name]: { data: "x", store: true } }).slice(0, 30 + name.length + 1), nested = (offset) => read(zipOf([["outer", { data: inside, store: true }], [name, { data: "x", store: true, offset }], ...entries]));
    assert.ok((await nested(undefined)).table, "an entry whose data looks like another reads");
    assert.deepEqual(await nested(30 + "outer".length), REFUSED, "an entry inside another's data");
    const filler = Object.fromEntries(Array.from({ length: XLSX_BOUNDS.entries - entries.length }, (_, i) => [`f/${i}`, { data: "", store: true }]));
    assert.ok((await read(zipOf({ ...all, ...filler }))).table, "the most entries there may be");
    assert.deepEqual(await read(zipOf({ ...all, ...filler, one: { data: "", store: true } })), REFUSED, "one more");
});

test("a value changed in place after the CRC was written is not shown", async () => {
    const b = zipOf(parts("", { "xl/worksheets/sheet1.xml": { data: sheetXml(`<row r="1">${c("A1", "12345678")}</row>`), store: true } }));
    const at = Buffer.from(b).indexOf("12345678");
    assert.ok(at > 0);
    b.fill(0x2a, at, at + 8);
    assert.deepEqual(await read(b), REFUSED);
});

test("a part's target is followed inside the zip only, and nothing is ever fetched", async (t) => {
    const fetched = t.mock.method(globalThis, "fetch", () => { throw new Error("fetched"); });
    const row = `<row r="1">${c("A1", 5)}</row>`;
    const at = (target, mode, more = {}) => read(xlsx(row, { "xl/_rels/workbook.xml.rels": relsXml(["rId1", "worksheet", target, mode]), ...more }));
    assert.deepEqual(rowsOf(await at("worksheets/sheet1.xml")), { 1: ["5"] });
    assert.deepEqual(rowsOf(await at("/xl/worksheets/sheet1.xml")), { 1: ["5"] }, "from the zip's root, as openpyxl writes it");
    for (const target of ["https://example.com/xl/worksheets/sheet1.xml", "file:///xl/worksheets/sheet1.xml", "//xl/worksheets/sheet1.xml", "worksheets\\sheet1.xml", "../xl/worksheets/sheet1.xml", "/xl/../xl/worksheets/sheet1.xml", "./worksheets/sheet1.xml", "worksheets/sheet1%2Exml", "Worksheets/sheet1.xml", "worksheets/none.xml", ""]) assert.deepEqual(await at(target), REFUSED, target);
    assert.deepEqual(await at("worksheets/sheet1.xml", "External"), REFUSED);
    assert.deepEqual(await at("worksheets/a b.xml", undefined, { "xl/worksheets/a%20b.xml": sheetXml(row) }), REFUSED, "nothing is encoded either");
    assert.deepEqual(await at("a:sheet1.xml", undefined, { "xl/a:sheet1.xml": sheetXml(row) }), REFUSED, "a scheme, also when an entry has that very name");
    assert.equal(fetched.mock.callCount(), 0);
});

test("a part past its unpacked bound refuses the workbook without holding it", async () => {
    const big = " ".repeat(XLSX_BOUNDS.part);
    assert.deepEqual(await read(xlsx("", { "xl/workbook.xml": `${bookXml([["S", "rId1"]])}${big}` })), REFUSED);
    assert.deepEqual(await read(xlsx("", { "xl/worksheets/sheet1.xml": { data: `${sheetXml("")}${big}`, usize: 100 } })), REFUSED, "past the size it declares");
});
