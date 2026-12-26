// xlsx-preview.test.mjs — a workbook through `files.preview`: the server over a real ranged reader, the mask on every cell, the worker's host and its deadline, the relay and the command (XLSX_PREVIEW.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import { RangedReader } from "../src/session/ranged-reader.ts";
import { filesPreviewServer } from "../src/session/files-preview-serve.ts";
import { PREVIEW_SENTENCE } from "../src/session/files-preview.ts";
import { FILE_PREVIEW_MAX } from "../src/session/session-host.ts";
import { XLSX_BOUNDS } from "../src/session/xlsx-wire.ts";
import { readWorkbook } from "../src/session/xlsx-read.ts";
import { maskedSheet } from "../src/session/xlsx-mask.ts";
import { createXlsxHost } from "../src/session/xlsx-host.ts";
import { previewSessionFile } from "../src/sw/sw-files-preview.ts";
import { createCommandHandler } from "../src/session/session-commands.ts";
import { SessionIndex } from "../src/session/session-index.ts";
import { bookXml, sheetXml, stringsXml, xlsx } from "./fixtures/xlsx-file.mjs";

const HASH = "c0ffee7e57";
const VALUE = "QWZXJKVBPLMN", FAKE = "RDCTabcdefgh", DIGITS = "9876543210123", DFAKE = "RDCT012345678";
const form = (find, fake, name = "K") => ({ name, index: 0, find, ...(fake ? { fake } : {}) });
const FORMS = [form(VALUE, FAKE), form(DIGITS, DFAKE, "D")];
const c = (ref, v, attrs = "") => `<c r="${ref}" ${attrs}><v>${v}</v></c>`;

/** The server over one session's files, a parse that runs the real reader here, and what each side was asked. */
function serve(files, { forms = FORMS, parse, hidden = () => false, readTimeoutMs } = {}) {
    const asked = [], reads = [];
    const rows = Object.entries(files).map(([name, content], i) => ({ handle: `h${i}`, name, key: name, bytes: content.length, sha256: `sha-${name}`, attachedMs: 1 }));
    const formsOf = typeof forms === "function" ? forms : async () => forms;
    const reader = new RangedReader({ hidden, now: () => 1, source: { attached: async () => rows, blob: async (k) => new Blob([files[k]]), secretForms: async () => Array.isArray(forms) ? forms : [] } });
    const server = filesPreviewServer({
        open: () => { const ch = reader.openChannel("files", { formsOnce: true }), read = ch.read; ch.read = (fd, at, len, dest) => { reads.push([at, len]); return read(fd, at, len, dest); }; return ch; },
        parse: parse ?? ((req, ms) => { asked.push({ ...req, ms }); return readWorkbook(new Uint8Array(req.bytes), req.sheet, req.over); }),
        forms: formsOf, readTimeoutMs,
    });
    return { asked, reads, get: (name, sheet) => server.preview(HASH, `attached/h${Object.keys(files).indexOf(name)}/${name}`, undefined, sheet) };
}
const one = (rows, more, opts) => serve({ "a.xlsx": xlsx(rows, more) }, opts).get("a.xlsx");
const cellsOf = (r) => { assert.ok(r.ok?.table, JSON.stringify(r).slice(0, 200)); return r.ok.table.rows.flatMap((x) => x.cells); };

// --- what is answered ---

test("a workbook answers its table and no text, whole and not stopped", async () => {
    const b = xlsx(`<row r="1">${c("A1", 1)}${c("C1", 2)}</row>`), s = serve({ "a.XLSX": b });
    assert.deepEqual(await s.get("a.XLSX"), { ok: { size: b.length, read: b.length, stopped: false, table: { sheets: [{ name: "Sheet1" }], sheet: 0, rows: [{ n: 1, cells: ["1", null, "2"] }], columns: 3, cut: [] } } });
    assert.deepEqual(Object.keys(s.asked[0]).sort(), ["bytes", "ms", "over", "sheet"], "the worker is sent no session, path or registered value");
});

test("a file that is no workbook we read keeps the answer it had, and naming a sheet of it is refused", async () => {
    const broken = xlsx("<row r='0'/>"), zip = xlsx(""), text = new TextEncoder().encode("just text"), big = new Uint8Array(XLSX_BOUNDS.file + 1);
    big.set(zip);
    const s = serve({ "broken.xlsx": broken, "zip.xlsm": zip, "text.xlsx": text, "big.xlsx": big, "none.xlsx": new Uint8Array(0) });
    const kept = { "broken.xlsx": { size: broken.length, read: broken.length, stopped: false }, "zip.xlsm": { size: zip.length, read: zip.length, stopped: false }, "text.xlsx": { size: 9, text: "just text", read: 9, stopped: false }, "big.xlsx": { size: big.length, read: FILE_PREVIEW_MAX, stopped: true }, "none.xlsx": { size: 0, text: "", read: 0, stopped: false } };
    for (const [name, ok] of Object.entries(kept)) {
        assert.deepEqual(await s.get(name), { ok }, name);
        assert.deepEqual(await s.get(name, 0), { fail: "invalid", message: PREVIEW_SENTENCE.sheet }, `${name}, a sheet named`);
    }
    assert.equal(s.asked.length, 2, "only the broken workbook was parsed, once each time");
});

test("a sheet past the last and one that is no place are refused, with a sentence that repeats nothing", async () => {
    const s = serve({ "a.xlsx": xlsx("") });
    assert.equal((await s.get("a.xlsx", 0)).ok.table.sheet, 0);
    for (const sheet of [1, 1e9, -1, 0.5, NaN, "0", null, {}]) assert.deepEqual(await s.get("a.xlsx", sheet), { fail: "invalid", message: PREVIEW_SENTENCE.sheet }, String(sheet));
});

test("a sheet holding an element the reader does not know says so in fixed words", async () => {
    assert.deepEqual(await one("<row r='1'><foo/></row>"), { fail: "unsupported", message: PREVIEW_SENTENCE.sheetUnread });
});

test("a hidden workbook is refused before a byte of it is read", async () => {
    const s = serve({ "a.xlsx": xlsx("") }, { hidden: () => true });
    assert.deepEqual(await s.get("a.xlsx", 0), { fail: "forbidden", message: PREVIEW_SENTENCE.hidden });
    assert.deepEqual([s.reads, s.asked], [[], []]);
});

// --- the mask ---

test("a registered value reaches the client from no kind of cell and from no sheet's name", async () => {
    const half = VALUE.length / 2, r = await one(
        `<row r="1">${c("A1", 0, 't="s"')}<c r="B1" t="inlineStr"><is><t>in ${VALUE}</t></is></c><c r="C1" t="inlineStr"><is><r><t>${VALUE.slice(0, half)}</t></r><r><t>${VALUE.slice(half)}</t></r></is></c><c r="D1" t="str"><f>A1</f><v>${VALUE}</v></c>${c("E1", DIGITS)}${c("F1", VALUE, 't="e"')}${c("G1", `${VALUE.slice(0, 3)}&#x${VALUE.charCodeAt(3).toString(16)};${VALUE.slice(4)}`, 't="str"')}</row>`,
        { "xl/sharedStrings.xml": stringsXml(`<t>a ${VALUE} b</t>`), "xl/workbook.xml": bookXml([["Sheet1", "rId1"], [`x${VALUE}`, "rId1", "hidden"]]) });
    assert.deepEqual(cellsOf(r), [`a ${FAKE} b`, `in ${FAKE}`, FAKE, FAKE, DFAKE, FAKE, FAKE]);
    assert.deepEqual(r.ok.table.sheets, [{ name: "Sheet1" }, { name: `x${FAKE}`, hidden: true }]);
});

test("a value that crosses the cell's cut is masked whole before the cut", async () => {
    for (let before = XLSX_BOUNDS.cell - VALUE.length - 1; before <= XLSX_BOUNDS.cell + 1; before++) {
        const r = await one(`<row r="1">${c("A1", "x".repeat(before) + VALUE + "y".repeat(3000), 't="str"')}</row>`);
        assert.deepEqual(cellsOf(r), [("x".repeat(before) + FAKE + "y".repeat(20)).slice(0, XLSX_BOUNDS.cell)], `after ${before}`);
        assert.deepEqual(r.ok.table.cut, ["cells"]);
    }
});

test("a cell is said to be cut when the reader cut it, and when only the masked text is too long", () => {
    const cutOf = (cell, forms = []) => maskedSheet({ sheets: [{ name: "S" }], sheet: 0, rows: [{ n: 1, cells: [cell] }], cut: [] }, forms);
    const full = "x".repeat(XLSX_BOUNDS.cell);
    assert.deepEqual(cutOf({ text: full }).cut, []);
    assert.deepEqual(cutOf({ text: full, cut: true }).cut, ["cells"], "cut by the reader, and the text it sent fits");
    // a stand-in has the value's bytes, so for a value of two-byte characters it is twice as many characters
    const value = "é".repeat(8), text = "x".repeat(XLSX_BOUNDS.cell - 8) + value, fake = "RDCTabcdefghijkl";
    assert.deepEqual(cutOf({ text }).cut, []);
    const r = cutOf({ text }, [form(value, fake)]);
    assert.deepEqual([r.rows[0].cells[0], r.cut], [("x".repeat(XLSX_BOUNDS.cell - 8) + fake).slice(0, XLSX_BOUNDS.cell), ["cells"]]);
});

test("a mask that changes a date's number, or its text, shows that masked text alone", async () => {
    const day = `<row r="1">${c("A1", "46380", 's="1"')}</row>`;
    assert.deepEqual(cellsOf(await one(day)), [{ date: "2026-12-24", stored: "46380" }]);
    const number = cellsOf(await one(day, undefined, { forms: [form("46380")] }));
    assert.deepEqual(number, ["*****"], "the date would give the number back");
    const text = cellsOf(await one(day, undefined, { forms: [form("2026-12-24", "RDCTabcdef")] }));
    assert.deepEqual(text, ["RDCTabcdef"], "the number would give the date back");
});

test("forms that cannot be read answer unavailable, never unmasked cells", async () => {
    const s = serve({ "a.xlsx": xlsx(`<row r="1">${c("A1", 1)}</row>`) }, { forms: async () => { throw new Error("no forms"); } });
    assert.deepEqual(await s.get("a.xlsx"), { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable });
    assert.equal(s.asked.length, 0);
});

test("a value the ranged reader replaced inside an uncompressed part gives the binary answer", async () => {
    const b = xlsx("", { "xl/worksheets/sheet1.xml": { data: sheetXml(`<row r="1">${c("A1", VALUE, 't="str"')}</row>`), store: true } });
    assert.deepEqual(await serve({ "a.xlsx": b }).get("a.xlsx"), { ok: { size: b.length, read: b.length, stopped: false } });
    assert.ok((await serve({ "a.xlsx": b }, { forms: [] }).get("a.xlsx")).ok.table, "with nothing registered it reads");
});

test("a first row of dates with very long numbers is drawn cut, never answered as no rows", async () => {
    const long = `46380.${"0".repeat(5000)}`, ref = (i) => (i < 26 ? "" : "A") + String.fromCharCode(65 + (i % 26));
    const row = (n) => `<row r="${n}">${Array.from({ length: 50 }, (_, i) => c(`${ref(i)}${n}`, long, 's="1"')).join("")}</row>`;
    const { table } = (await one(row(1) + row(2))).ok;
    assert.ok(table.rows.length >= 1);
    assert.deepEqual(table.rows[0].cells, Array(50).fill(long.slice(0, 1000)));
    assert.ok(table.cut.includes("cells"));
});

// --- the answer's size ---

test("the answer holds whole rows up to its bound, says rows were cut, and never cuts through a character", async () => {
    const wide = (n) => `<row r="${n}">${Array.from({ length: 50 }, (_, i) => `<c t="str"><v>${"字".repeat(999)}😀</v></c>`).join("")}</row>`;
    const r = await one(wide(1) + wide(2) + wide(3)), cells = cellsOf(r);
    assert.deepEqual([r.ok.table.rows.length, r.ok.table.cut], [1, ["rows", "cells"]]);
    assert.ok(cells.every((x) => x === "字".repeat(999)));
});

// --- the worker's host ---

/** A worker that answers when told. */
function fakeWorkers() {
    const made = [];
    return { made, start: () => { const w = { got: [], ended: false, onmessage: null, onerror: null, postMessage(m) { w.got.push(m); }, terminate() { w.ended = true; }, answer(r) { w.onmessage({ data: { ...r, id: w.got.at(-1).id } }); } }; made.push(w); return w; } };
}
const settle = () => new Promise((r) => setImmediate(r));

test("one workbook at a time; one that never ends is killed at its deadline and the next gets a fresh worker", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { made, start } = fakeWorkers(), host = createXlsxHost(start), req = () => ({ bytes: new ArrayBuffer(1), over: 0 });
    const a = host.parse(req(), 1000), b = host.parse(req(), 1500), late = host.parse(req(), 1000);
    await settle();
    assert.equal(made[0].got.length, 1, "the second waits");
    t.mock.timers.tick(999); assert.equal(made[0].ended, false);
    t.mock.timers.tick(1);
    assert.deepEqual([await a, await late, made[0].ended], [null, null, true]);
    await settle();
    assert.equal(made.length, 2);
    made[1].answer({ none: "refused" });
    assert.deepEqual(await b, { none: "refused" });
    await settle();
    assert.equal(made[1].got.length, 1, "the one whose time ran out while it waited was never sent");
});

test("a worker that crashes fails its own preview only", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });   // the idle clock after the last answer would hold this file open
    const { made, start } = fakeWorkers(), host = createXlsxHost(start), a = host.parse({ bytes: new ArrayBuffer(1), over: 0 }, 5000), b = host.parse({ bytes: new ArrayBuffer(1), over: 0 }, 5000);
    await settle();
    made[0].onerror({ message: "boom" });
    assert.equal(await a, null);
    await settle();
    made[1].answer({ none: "no-sheet" });
    assert.deepEqual(await b, { none: "no-sheet" });
});

test("a parse with no answer is unavailable, and it is given what is left of the request's time", async () => {
    let ms;
    const s = serve({ "a.xlsx": xlsx("") }, { parse: async (_, left) => { ms = left; return null; }, readTimeoutMs: 5000 });
    assert.deepEqual(await s.get("a.xlsx"), { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable });
    assert.ok(ms > 0 && ms <= 5000, String(ms));
});

// --- the relay and the command ---

const TABLE = { sheets: [{ name: "a", hidden: true }, { name: "b" }], sheet: 1, rows: [{ n: 3, cells: ["x", null, { date: "d", stored: "1" }, { formula: true }] }], columns: 4, cut: ["rows"] };

test("the relay sends the sheet, rebuilds the table field by field, and refuses one off its shape", async () => {
    const sent = [], relay = (ok, sheet) => previewSessionFile(HASH, "a.xlsx", 9, { send: async (m) => { sent.push(m); return { ok }; } }, sheet), head = { size: 1, read: 1, stopped: false };
    const extra = structuredClone({ ...TABLE, path: "p" });
    extra.rows[0].style = extra.sheets[0].rel = extra.rows[0].cells[2].raw = extra.rows[0].cells[3].text = "p";
    assert.deepEqual(await relay({ ...head, table: extra }, 1), { ok: { ...head, table: TABLE } });
    assert.deepEqual(sent, [{ type: "FILES_PREVIEW", session: HASH, path: "a.xlsx", max: 9, sheet: 1 }]);
    const row = (cells, n = 1) => ({ rows: [{ n, cells }] });
    for (const bad of [{ sheets: null }, { sheets: [{ name: 1 }] }, { sheet: 2 }, { sheet: -1 }, { rows: {} }, row([1]), row([{ date: "d" }]), row([{}]), row([undefined]), row(["a", "b", "c", "d", "e"]), row(["a"], "1"), { columns: 51 }, { cut: ["other"] }, { cut: "rows" }, { rows: Array(501).fill({ n: 1, cells: [] }) }]) assert.deepEqual(await relay({ ...head, table: { ...TABLE, ...bad } }), { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable }, JSON.stringify(bad).slice(0, 80));
    assert.deepEqual(await relay({ ...head, text: "t", table: TABLE }), { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable }, "text and a table");
});

test("the command passes a sheet on, for the shelf and for a folder on disk, and refuses one that is no place", async () => {
    const index = new SessionIndex({ runtime: "local", spawn: "w1" }), asked = [];
    index.ingest({ kind: "agent", id: HASH, ts: 1, save: false, session: { hash: HASH, turn: 0 }, task: "t", model: "m", maxSteps: 3, config: null }, { tabId: 1, trusted: true });
    const run = createCommandHandler({ runtime: "local", index, ownsRuntime: undefined, previewFile: async (...a) => { asked.push(a); return { ok: { size: 0, read: 0, stopped: false } }; }, panelMounts: { preview: async (...a) => { asked.push(["mount", ...a]); return { ok: {} }; } } });
    const cmd = (more) => run({ type: "files.preview", session: { runtime: "local", hash: HASH }, path: "attached/h/a.xlsx", ...more });
    assert.equal((await cmd({ sheet: 2 })).ok, true);
    assert.equal((await cmd({})).ok, true);
    assert.deepEqual(asked, [[HASH, "attached/h/a.xlsx", FILE_PREVIEW_MAX, 2], [HASH, "attached/h/a.xlsx", FILE_PREVIEW_MAX]]);
    for (const more of [{ sheet: -1 }, { sheet: "1" }, { sheet: null }, { sheet: 1.5 }, { sheet: -1, mount: "token" }]) assert.deepEqual(await cmd(more), { ok: false, error: { code: "invalid", message: PREVIEW_SENTENCE.sheet } }, JSON.stringify(more));
    assert.equal(asked.length, 2, "a refused command asked nothing");
    assert.equal((await cmd({ sheet: 2, mount: "token" })).ok, true);
    assert.equal((await cmd({ mount: "token" })).ok, true);
    assert.deepEqual(asked.slice(2), [["mount", HASH, "token", "attached/h/a.xlsx", FILE_PREVIEW_MAX, 2], ["mount", HASH, "token", "attached/h/a.xlsx", FILE_PREVIEW_MAX]]);
});
