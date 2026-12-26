// redteam-xlsx-preview.test.mjs — RED TEAM for the `.xlsx` preview (docs/spec/XLSX_PREVIEW.md, "Red-team rows"), #2752
// slice 2: a registered value is masked from every kind of cell and from a sheet's name; the masked date shows one
// string and no tip that gives the other back; the worker is sent no value, path, session or form; a part over its
// bound, past the size it declares, or a sheet name past its bound, and a parse with no answer by its deadline, give
// the binary/unavailable answer and a fresh worker next; strict-parser refusals (malformed XML and references, zip
// lies, rels targets) each give the binary answer and fetch nothing; a hidden file, a hub client, a page and an
// invalid sheet get no read; the table and the `unsupported` refusal reach no model, log, storage or run record; the
// overlay shows its line in words without a click, and workbook text stays inert.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { JSDOM } from "jsdom";
import "./stub-css.mjs";

const require = createRequire(import.meta.url);
const { RangedReader } = await import("../src/session/ranged-reader.ts");
const { filesPreviewServer, previewRefusal } = await import("../src/session/files-preview-serve.ts");
const { PREVIEW_SENTENCE } = await import("../src/session/files-preview.ts");
const { FILE_PREVIEW_MAX, SESSION_CONTRACT_VERSION } = await import("../src/session/session-host.ts");
const { XLSX_BOUNDS } = await import("../src/session/xlsx-wire.ts");
const { readWorkbook } = await import("../src/session/xlsx-read.ts");
const { createXlsxHost } = await import("../src/session/xlsx-host.ts");
const { previewSessionFile } = await import("../src/sw/sw-files-preview.ts");
const { createCommandHandler } = await import("../src/session/session-commands.ts");
const { SessionIndex } = await import("../src/session/session-index.ts");
const { bookXml, parts, relsXml, sheetXml, stringsXml, xlsx, zipOf } = await import("./fixtures/xlsx-file.mjs");

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true, url: "https://chat.test/" });
Object.assign(globalThis, {
    window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle,
    HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event, ShadowRoot: dom.window.ShadowRoot, KeyboardEvent: dom.window.KeyboardEvent,
    addEventListener: dom.window.addEventListener.bind(dom.window), removeEventListener: dom.window.removeEventListener.bind(dom.window),
});
const { h, render } = require("preact");
const { SheetGrid, SheetNames, sheetNotice } = await import("../src/chat/sheet-table.tsx");
const { cursorTip, CursorTipLayer } = await import("../src/sidebar/ui-kit.tsx");
const { FilePreviewOverlay, filePreviewOpen, closeFilePreview, openFilePreview } = await import("../src/chat/file-preview.tsx");
const { ChatStore } = await import("../src/chat/chat-store.ts");
const { FakeHost } = await import("../src/chat/fake-host.ts");

const T = { timeout: 30000 };
const HASH = "c0ffee7e57";
const VALUE = "QWZXJKVBPLMN", FAKE = "RDCTabcdefgh";
const DIGITS = "9876543210123", DFAKE = "RDCT012345678";
const form = (find, fake, name = "K") => ({ name, index: 0, find, ...(fake ? { fake } : {}) });
const FORMS = [form(VALUE, FAKE), form(DIGITS, DFAKE, "D")];
const c = (ref, v, attrs = "") => `<c r="${ref}" ${attrs}><v>${v}</v></c>`;
const ALPHABET = "BFGHJLPQSUVWXYZ";
const fresh = (len = 16) => Array.from(randomBytes(len), (b) => ALPHABET[b % ALPHABET.length]).join("");

/** The server over one session's files, a parse that runs the real reader here, and what each side was asked. */
function serve(files, { forms = FORMS, parse, hidden = () => false, readTimeoutMs } = {}) {
    const asked = [], reads = [], disposed = [];
    const rows = Object.entries(files).map(([name, content], i) => ({ handle: `h${i}`, name, key: name, bytes: content.length, sha256: `sha-${name}`, attachedMs: 1 }));
    const formsOf = typeof forms === "function" ? forms : async () => forms;
    const reader = new RangedReader({ hidden, now: () => 1, source: { attached: async () => rows, blob: async (k) => new Blob([files[k]]), secretForms: async () => Array.isArray(forms) ? forms : [] } });
    const server = filesPreviewServer({
        open: () => {
            const ch = reader.openChannel("files", { formsOnce: true }), read = ch.read, dispose = ch.dispose;
            ch.read = (fd, at, len, dest) => { reads.push([at, len]); return read(fd, at, len, dest); };
            ch.dispose = () => { disposed.push(1); dispose(); };
            return ch;
        },
        parse: parse ?? ((req, ms) => { asked.push({ ...req, ms }); return readWorkbook(new Uint8Array(req.bytes), req.sheet, req.over); }),
        forms: formsOf, readTimeoutMs,
    });
    return { asked, reads, disposed, get: (name, sheet) => server.preview(HASH, `attached/h${Object.keys(files).indexOf(name)}/${name}`, undefined, sheet), preview: (...a) => server.preview(...a) };
}
const one = (rows, more, opts) => serve({ "a.xlsx": xlsx(rows, more) }, opts).get("a.xlsx");
const cellsOf = (r) => { assert.ok(r.ok?.table, JSON.stringify(r).slice(0, 200)); return r.ok.table.rows.flatMap((x) => x.cells); };
const binaryAnswer = (size) => ({ ok: { size, read: Math.min(size, FILE_PREVIEW_MAX), stopped: size > FILE_PREVIEW_MAX } });
const settle = () => new Promise((r) => setImmediate(r));
const tick = () => new Promise((r) => setTimeout(r, 0));
const plain = (x) => (x === undefined ? x : JSON.parse(JSON.stringify(x)));

// --- X1: a registered value in every kind of cell and in a sheet's name is masked; a stored part gives binary ---

test("RED TEAM (xlsx X1): a registered value in a shared string, inline string, two runs of one rich text, a formula's result, a numeric cell, an error, a character reference or a hidden sheet's name never reaches the client, and neither does an all-digit value", T, async () => {
    const half = VALUE.length / 2;
    const r = await one(
        `<row r="1">${c("A1", 0, 't="s"')}<c r="B1" t="inlineStr"><is><t>in ${VALUE}</t></is></c><c r="C1" t="inlineStr"><is><r><t>${VALUE.slice(0, half)}</t></r><r><t>${VALUE.slice(half)}</t></r></is></c><c r="D1" t="str"><f>A1</f><v>${VALUE}</v></c>${c("E1", DIGITS)}<c r="F1" t="e"><v>${VALUE}</v></c>${c("G1", `${VALUE.slice(0, 3)}&#x${VALUE.charCodeAt(3).toString(16)};${VALUE.slice(4)}`, 't="str"')}</row>`,
        { "xl/sharedStrings.xml": stringsXml(`<t>a ${VALUE} b</t>`), "xl/workbook.xml": bookXml([["Sheet1", "rId1"], [`x${VALUE}`, "rId1", "hidden"]]) });
    assert.deepEqual(cellsOf(r), [`a ${FAKE} b`, `in ${FAKE}`, FAKE, FAKE, DFAKE, FAKE, FAKE]);
    assert.deepEqual(r.ok.table.sheets, [{ name: "Sheet1" }, { name: `x${FAKE}`, hidden: true }], "the hidden sheet's name is masked and still marked hidden");
    const json = JSON.stringify(r);
    for (const secret of [VALUE, DIGITS]) assert.equal(json.includes(secret), false, `the client got ${secret}`);
});

test("RED TEAM (xlsx X1): a registered value inside a part stored with no compression gives the binary answer, never cells; with nothing registered the same bytes read as a table", T, async () => {
    const b = xlsx("", { "xl/worksheets/sheet1.xml": { data: sheetXml(`<row r="1">${c("A1", VALUE, 't="str"')}</row>`), store: true } });
    const masked = await serve({ "a.xlsx": b }).get("a.xlsx");
    assert.deepEqual(masked, binaryAnswer(b.length), "the byte mask broke the stored part's CRC");
    assert.equal(JSON.stringify(masked).includes(VALUE), false, "the binary answer carried the value");
    assert.equal("table" in (masked.ok ?? {}), false, "a stored part with a registered value was drawn as cells");
    const control = await serve({ "a.xlsx": b }, { forms: [] }).get("a.xlsx");
    assert.deepEqual(cellsOf(control), [VALUE], "the same bytes without forms read as a table");
});

// --- X2: a all-digit value as a date, a date's drawn text and stored number ---

test("RED TEAM (xlsx X2): a registered all-digit value stored in a numeric cell does not reach the client as a number, a date, or a date's tip; a registered value equal to a date's stored number or drawn text shows the masked text alone and no tip that gives the other back", T, async () => {
    const day = `<row r="1">${c("A1", "46380", 's="1"')}</row>`;
    const shown = await one(day);
    assert.deepEqual(cellsOf(shown), [{ date: "2026-12-24", stored: "46380" }], "the control: unmasked date");

    const numberMasked = await one(day, undefined, { forms: [form("46380")] });
    assert.deepEqual(cellsOf(numberMasked), ["*****"], "a masked stored number shows that number as text, not as a date");
    assert.equal(JSON.stringify(numberMasked).includes("46380"), false);
    assert.equal(JSON.stringify(numberMasked).includes("2026-12-24"), false, "the date would give the number back");
    assert.equal(typeof cellsOf(numberMasked)[0], "string");

    const textMasked = await one(day, undefined, { forms: [form("2026-12-24", "RDCTabcdef")] });
    assert.deepEqual(cellsOf(textMasked), ["RDCTabcdef"], "a masked date text shows that text alone, with no stored number");
    assert.equal(JSON.stringify(textMasked).includes("46380"), false, "the stored number would give the date back");
    assert.equal(JSON.stringify(textMasked).includes("2026-12-24"), false);
    assert.equal(typeof cellsOf(textMasked)[0], "string");

    // The overlay side: an unmasked date cell has a plain tip with its stored number; a masked cell has no date class
    // and no tip at all.
    const box = document.createElement("div");
    document.body.appendChild(box);
    try {
        render(h(SheetGrid, { table: { sheets: [{ name: "S" }], sheet: 0, columns: 1, cut: [], rows: [{ n: 1, cells: [{ date: "2026-12-24", stored: "46380" }] }] } }), box);
        await tick();
        const dateEl = box.querySelector(".chat-sheet-date");
        assert.ok(dateEl, "the unmasked date cell");
        const t0 = hover(dateEl);
        assert.equal(t0.text, "Stored in the file as 46380", "the date's tip is the number as stored");
        assert.equal(t0.kids, 0, "the tip is plain text");
        assert.equal(t0.v?.plain, true, "the tip was raised plain");
        clearTip();

        for (const cells of [["*****"], ["RDCTabcdef"]]) {
            render(h(SheetGrid, { table: { sheets: [{ name: "S" }], sheet: 0, columns: 1, cut: [], rows: [{ n: 1, cells }] } }), box);
            await tick();
            assert.equal(box.querySelector(".chat-sheet-date"), null, "a masked date cell is not drawn as a date");
            assert.equal(box.querySelector("[data-tip]"), null, "a masked date cell has no tip that gives the other value back");
            assert.equal(box.querySelector(".chat-sheet-cell")?.textContent, cells[0]);
            const t = hover(box.querySelector(".chat-sheet-cell"));
            assert.equal(t.v, null, `a masked cell raised a tip: ${JSON.stringify(t.v)}`);
        }
    } finally {
        clearTip();
        render(null, box);
        box.remove();
    }
});

// --- X3: the worker is sent no registered value, no path and no session ---

test("RED TEAM (xlsx X3): the parse is sent only bytes, sheet, over and the time left; the worker message adds only its id and transfers the bytes; the relay sends the exact request with the sheet", T, async (t) => {
    const file = xlsx(`<row r="1">${c("A1", 1)}</row>`);
    const seen = [];
    const s = serve({ "a.xlsx": file }, {
        forms: [form(VALUE, FAKE)],
        parse: async (req, ms) => {
            seen.push({ keys: Object.keys(req).sort(), bytes: req.bytes, sheet: req.sheet, over: req.over, ms });
            return readWorkbook(new Uint8Array(req.bytes), req.sheet, req.over);
        },
    });
    const r = await s.get("a.xlsx", 0);
    assert.ok(r.ok?.table);
    assert.equal(seen.length, 1);
    const got = seen[0];
    assert.deepEqual(got.keys, ["bytes", "over", "sheet"], "the parse got a field beyond bytes, over and sheet");
    assert.ok(got.bytes instanceof ArrayBuffer, "bytes is an ArrayBuffer");
    assert.equal(got.bytes.byteLength, file.length, "the whole file is sent");
    assert.equal(got.sheet, 0);
    assert.ok(Number.isInteger(got.over) && got.over >= 0, "over is a count");
    assert.ok(got.ms > 0 && got.ms <= 10_000, `the time left: ${got.ms}`);
    assert.equal([got.bytes, got.sheet, got.over, got.ms].every((v) => !Array.isArray(v)), true, "a form array was sent as a field");
    const reqText = JSON.stringify({ keys: got.keys, bytes: `len:${got.bytes.byteLength}`, ms: got.ms, over: got.over, sheet: got.sheet });
    for (const secret of [VALUE, FAKE, HASH, "a.xlsx", "attached"]) assert.equal(reqText.includes(secret), false, `the parse request carried ${secret}`);

    // The worker message: bytes, sheet, over and slot's own id; bytes transferred.
    const made = [];
    const start = () => {
        const w = {
            got: [], transfers: [], ended: false, onmessage: null, onerror: null,
            postMessage(m, transfer) { w.got.push(m); w.transfers.push(transfer); },
            terminate() { w.ended = true; },
            answer(reply) { w.onmessage({ data: { ...reply, id: w.got.at(-1).id } }); },
        };
        made.push(w);
        return w;
    };
    // The host's idle timer (worker-slot.ts) would keep this process alive 30 s; drive it on the mock clock.
    t.mock.timers.enable({ apis: ["setTimeout"] });
    try {
        const host = createXlsxHost(start), bytes = new ArrayBuffer(3), p = host.parse({ bytes, sheet: 2, over: 7 }, 5000);
        await settle();
        const msg = made[0].got[0];
        assert.deepEqual(Object.keys(msg).sort(), ["bytes", "id", "over", "sheet"], "the worker got a field beyond id, bytes, sheet and over");
        assert.equal(msg.bytes, bytes, "the bytes themselves are sent");
        assert.equal(msg.sheet, 2);
        assert.equal(msg.over, 7);
        assert.deepEqual(made[0].transfers[0], [bytes], "the bytes are transferred");
        made[0].answer({ none: "refused" });
        assert.deepEqual(await p, { none: "refused" });
    } finally {
        t.mock.timers.reset();
    }

    // The relay: the sheet is sent only when present, and 0 is a sheet.
    const sent = [];
    const relay = (sheet) => previewSessionFile(HASH, "a.xlsx", 9, { send: async (m) => { sent.push(m); return { ok: { size: 1, read: 1, stopped: false } }; } }, sheet);
    await relay(undefined); await relay(0); await relay(2);
    assert.deepEqual(sent, [
        { type: "FILES_PREVIEW", session: HASH, path: "a.xlsx", max: 9 },
        { type: "FILES_PREVIEW", session: HASH, path: "a.xlsx", max: 9, sheet: 0 },
        { type: "FILES_PREVIEW", session: HASH, path: "a.xlsx", max: 9, sheet: 2 },
    ]);
});

// --- X4: bounds, and the deadline ---

test("RED TEAM (xlsx X4): a part past its unpacked bound or past the size it declares, and a sheet's name one character past its bound, give the binary answer; at the bound the control reads a table", T, async () => {
    const big = " ".repeat(XLSX_BOUNDS.part);
    const row = `<row r="1">${c("A1", 1)}</row>`;
    const shapes = new Map();
    const add = (name, bytes) => shapes.set(name, bytes);
    add("workbook-past-bound.xlsx", xlsx("", { "xl/workbook.xml": `${bookXml([["S", "rId1"]])}${big}` }));
    add("sheet-past-declared.xlsx", xlsx("", { "xl/worksheets/sheet1.xml": { data: `${sheetXml("")}${big}`, usize: 100 } }));
    add("name-past-bound.xlsx", xlsx("", { "xl/workbook.xml": bookXml([["n".repeat(XLSX_BOUNDS.name + 1), "rId1"]]) }));
    const s = serve(Object.fromEntries(shapes));
    for (const [name, b] of shapes) assert.deepEqual(await s.get(name), binaryAnswer(b.length), name);
    assert.ok(shapes.size >= 3, "the bound family ran its shapes");
    // Controls on the same harness: the sheet name at its bound, the workbook part at its unpacked bound, and the sheet
    // at the size it declares, read a table.
    const atName = await serve({ "a.xlsx": xlsx("", { "xl/workbook.xml": bookXml([["n".repeat(XLSX_BOUNDS.name), "rId1"]]) }) }).get("a.xlsx");
    assert.equal(atName.ok?.table?.sheets[0].name.length, XLSX_BOUNDS.name, "the name at its bound reads");
    const book0 = bookXml([["S", "rId1"]]), close = "</workbook>";
    const bookAt = `${book0.slice(0, -close.length)}${" ".repeat(XLSX_BOUNDS.part - book0.length)}${close}`;
    assert.equal(bookAt.length, XLSX_BOUNDS.part, "the control's workbook part is exactly at its bound");
    const atBounds = await serve({ "a.xlsx": xlsx("", { "xl/workbook.xml": bookAt, "xl/worksheets/sheet1.xml": { data: sheetXml(row), usize: sheetXml(row).length } }) }).get("a.xlsx");
    assert.deepEqual(atBounds.ok?.table?.rows, [{ n: 1, cells: ["1"] }], "parts at their bounds read a table");
});

test("RED TEAM (xlsx X4): a parse that never answers is killed at its deadline on the injected clock, the channel is disposed, and the next request starts a fresh worker that answers a real table", T, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const file = xlsx(`<row r="1">${c("A1", 7)}</row>`);
    const raw = (await readWorkbook(new Uint8Array(file), undefined, 0)).table;
    const made = [];
    const start = () => {
        const w = {
            got: [], transfers: [], ended: false, onmessage: null, onerror: null,
            postMessage(m, transfer) { w.got.push(m); w.transfers.push(transfer); },
            terminate() { w.ended = true; },
            answer(reply) { w.onmessage({ data: { ...reply, id: w.got.at(-1).id } }); },
        };
        made.push(w);
        return w;
    };
    const host = createXlsxHost(start), left = [];
    const s = serve({ "a.xlsx": file }, {
        parse: (req, ms) => { left.push(ms); return host.parse(req, ms); },
        readTimeoutMs: 10_000,
    });
    const p = s.get("a.xlsx");
    for (let i = 0; i < 200 && made[0]?.got.length !== 1; i++) await settle();
    assert.equal(made.length, 1, "one worker was started");
    assert.equal(made[0].got.length, 1, "the worker got the request");
    assert.equal(made[0].ended, false, "the worker was ended before its deadline");
    assert.ok(left[0] > 0 && left[0] <= 10_000, `the parse was given the time left: ${left[0]}`);
    t.mock.timers.tick(10_000);
    assert.deepEqual(await p, { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable }, "a parse past its deadline is unavailable");
    assert.equal(made[0].ended, true, "the worker was terminated at the deadline");
    assert.equal(s.disposed.length, 1, "the channel was disposed");

    // The next request gets a fresh worker; it answers a real table.
    const p2 = s.get("a.xlsx");
    for (let i = 0; i < 200 && made[1]?.got.length !== 1; i++) await settle();
    assert.equal(made.length, 2, "the next request started a fresh worker");
    assert.equal(made[1].got.length, 1, "the fresh worker got the request");
    assert.equal(made[1].got[0].bytes.byteLength, file.length, "the fresh worker got the whole file");
    made[1].answer({ table: raw });
    const r2 = await p2;
    assert.ok(r2.ok?.table, `the fresh worker's table was not answered: ${JSON.stringify(r2).slice(0, 160)}`);
    assert.deepEqual(r2.ok.table.sheets, [{ name: "Sheet1" }]);
    assert.deepEqual(r2.ok.table.rows, [{ n: 1, cells: ["7"] }]);
    assert.equal(made[1].ended, false, "the fresh worker stayed up after answering");
});

// --- X5: malformed XML and malformed references give the binary answer, past the row cap too ---

test("RED TEAM (xlsx X5): a DOCTYPE, a custom entity, deep nesting, each malformed reference (also past the last row drawn) and a missing or out-of-range shared string give the binary answer, never an absent cell; the well-formed control on the same harness returns a table", T, async () => {
    const shapes = new Map();
    const add = (name, bytes) => shapes.set(name, bytes);
    add("control.xlsx", xlsx(`<row r="1">${c("A1", 1)}</row>`));
    const row = `<row r="1">${c("A1", 1)}</row>`, ok = sheetXml(row), at = (xml) => xlsx("", { "xl/worksheets/sheet1.xml": xml });
    // One 0xff inside an inline string's text of an otherwise complete sheet: the bytes alone make it unreadable.
    const utf8 = sheetXml(`<row r="1"><c r="A1" t="inlineStr"><is><t>a</t></is></c></row>`);
    const mid = utf8.indexOf("<t>a</t>") + 3;
    const notUtf8 = (() => {
        const head = new TextEncoder().encode(utf8.slice(0, mid)), tail = new TextEncoder().encode(utf8.slice(mid));
        return Uint8Array.from([...head, 0xff, ...tail]);
    })();
    const xmlShapes = {
        doctype: ok.replace("<worksheet", "<!DOCTYPE worksheet><worksheet"),
        "a custom entity": ok.replace("<v>1", "<v>&x;"),
        "a bare ampersand": ok.replace("<v>1", "<v>& 1"),
        "a NUL reference": ok.replace("<v>1", "<v>&#0;"),
        "a surrogate reference": ok.replace("<v>1", "<v>&#xD800;"),
        "another encoding": ok.replace("UTF-8", "ISO-8859-1"),
        "bytes that are not UTF-8": notUtf8,
        "cut short": ok.slice(0, -13),
        "crossed tags": ok.replace("</v></c>", "</c></v>"),
        "two roots": `${ok}<a/>`,
        "text after the root": `${ok}x`,
        "too deep": ok.replace("</worksheet>", `${"<a>".repeat(300)}${"</a>".repeat(300)}</worksheet>`),
        "an attribute twice": ok.replace('<c r="A1"', '<c r="A1" r="A1"'),
        "no quotes": ok.replace('<c r="A1"', "<c r=A1"),
        "a tag that does not end": `${ok.slice(0, -12)}<a ${"b".repeat(200_000)}`,
        "another root": ok.replaceAll("worksheet", "chartsheet"),
        "no rows element": "<worksheet/>",
        "two rows elements": ok.replace("</worksheet>", "<sheetData/></worksheet>"),
        empty: "",
    };
    let i = 0;
    for (const [why, xml] of Object.entries(xmlShapes)) add(`xml-${i++}.xlsx`, at(xml));
    let nXml = Object.keys(xmlShapes).length;
    add("utf8-control.xlsx", at(utf8));

    const good = Array.from({ length: XLSX_BOUNDS.rows + 5 }, (_, i) => `<row r="${i + 1}">${c(`A${i + 1}`, 1)}</row>`).join("");
    const n = XLSX_BOUNDS.rows + 6;
    const badRefs = {
        "a row that repeats": `<row r="${n - 1}"/>`, "a row that descends": '<row r="3"/>', "row 0": '<row r="0"/>', "a row past the last": '<row r="1048577"/>', "a row that is no number": '<row r="x"/>',
        "a cell outside its row": `<row r="${n}">${c("A1", 1)}</row>`, "a cell twice": `<row r="${n}">${c(`B${n}`, 1)}${c(`B${n}`, 1)}</row>`, "a cell that descends": `<row r="${n}">${c(`B${n}`, 1)}${c(`A${n}`, 1)}</row>`,
        "a column past XFD": `<row r="${n}">${c(`XFE${n}`, 1)}</row>`, "a reference with a $": `<row r="${n}">${c(`$A${n}`, 1)}</row>`, "a lower-case reference": `<row r="${n}">${c(`a${n}`, 1)}</row>`,
        "an unknown type": `<row r="${n}">${c(`A${n}`, 1, 't="zz"')}</row>`, "a value twice": `<row r="${n}"><c r="A${n}"><v>1</v><v>2</v></c></row>`,
    };
    let nRefs = 0;
    for (const [why, bad] of Object.entries(badRefs)) {
        add(`ref-past-${i++}.xlsx`, xlsx(good + bad));
        add(`ref-short-${i++}.xlsx`, xlsx(`<row r="1"/><row r="2"/><row r="3"/><row r="${n - 1}"/>${bad}`));
        nRefs += 2;
    }
    let nStrings = 0;
    for (const v of ["1", "-1", "1.5", "", "x"]) { add(`string-${i++}.xlsx`, xlsx(`<row r="1">${c("A1", v, 't="s"')}</row>`)); nStrings++; }
    add(`string-${i++}.xlsx`, xlsx(`<row r="1">${c("A1", 0, 't="s"')}</row>`, { "xl/sharedStrings.xml": null })); nStrings++;

    const total = nXml + nRefs + nStrings;
    assert.ok(total >= 40, `the malformed families ran ${total} shapes`);
    const s = serve(Object.fromEntries(shapes));
    assert.ok((await s.get("control.xlsx")).ok?.table, "the well-formed control reads a table on the same harness");
    assert.deepEqual(cellsOf(await s.get("utf8-control.xlsx")), ["a"], "the same sheet without the 0xff byte reads a table");
    for (const name of shapes.keys()) {
        if (name === "control.xlsx" || name === "utf8-control.xlsx") continue;
        const b = shapes.get(name);
        assert.deepEqual(await s.get(name), binaryAnswer(b.length), name);
    }
});

// --- X6: each refusal under "The zip" and a part changed after its CRC give binary; fetch spy with a control ---

test("RED TEAM (xlsx X6): each zip lie, a part twice, an overlapping range, one entry past the cap and a part changed at the same length after its CRC was written give the binary answer, and nothing is fetched; the fetch spy counts a real fetch, and well-formed and at-cap workbooks read tables on the same harness", T, async (t) => {
    const fetched = t.mock.method(globalThis, "fetch", async () => ({ ok: true }));
    await fetch("https://example.test/probe");
    assert.equal(fetched.mock.callCount(), 1, "the fetch spy counts a fetch when one is made");
    fetched.mock.resetCalls();

    const row = `<row r="1">${c("A1", 1234)}</row>`, S = "xl/worksheets/sheet1.xml", all = parts(row), sheet = all[S];
    const swap = (p) => zipOf({ ...all, [S]: { data: sheet, ...p } });
    const shapes = new Map();
    const add = (name, bytes) => shapes.set(name, bytes);
    add("control.xlsx", xlsx(row));
    const lies = {
        "a wrong CRC": { crc: 1 }, "a smaller size": { usize: sheet.length - 1 }, "a larger size": { usize: sheet.length + 1 },
        encrypted: { flags: 1 }, "another method": { method: 12 }, "another local name": { localName: "xl/worksheets/sheet2.xml" },
        "a range over the next entry": { csize: 4000 }, "a header where there is none": { offset: 7 },
    };
    let i = 0;
    for (const [why, p] of Object.entries(lies)) add(`lie-${i++}.xlsx`, swap(p));
    const entries = Object.entries(all);
    add(`dup-${i++}.xlsx`, zipOf([...entries, [S, sheet]]));
    add(`dup-case-${i++}.xlsx`, zipOf([...entries, [S.toUpperCase(), sheet]]));
    add(`overlap-${i++}.xlsx`, zipOf({ ...all, x: { data: "x", offset: 0, localName: "x" } }));
    const filler = Object.fromEntries(Array.from({ length: XLSX_BOUNDS.entries - entries.length }, (_, k) => [`f/${k}`, { data: "", store: true }]));
    const atCap = zipOf({ ...all, ...filler });
    add(`cap-${i++}.xlsx`, zipOf({ ...all, ...filler, one: { data: "", store: true } }));
    // A part changed in place at the same length after the CRC was written.
    const mutated = zipOf(parts("", { "xl/worksheets/sheet1.xml": { data: sheetXml(`<row r="1">${c("A1", "12345678")}</row>`), store: true } }));
    const pos = Buffer.from(mutated).indexOf("12345678");
    assert.ok(pos > 0);
    mutated.fill(0x2a, pos, pos + 8);
    add(`mutated-${i++}.xlsx`, mutated);
    assert.ok(shapes.size >= 13, `the zip family ran ${shapes.size} shapes, including its control and ${Object.keys(lies).length} lies`);

    const s = serve({ ...Object.fromEntries(shapes), "at-cap.xlsx": atCap });
    assert.ok((await s.get("control.xlsx")).ok?.table, "the well-formed control reads a table on the same harness");
    assert.ok((await s.get("at-cap.xlsx")).ok?.table, "the most entries there may be reads a table");
    for (const [name, b] of shapes) {
        if (name === "control.xlsx") continue;
        assert.deepEqual(await s.get(name), binaryAnswer(b.length), name);
    }
    assert.equal(fetched.mock.callCount(), 0, "a zip refusal fetched something");
});

// --- X7: rels targets stay inside the zip; nothing is fetched ---

test("RED TEAM (xlsx X7): a rels target with one leading / reads the same sheet as the relative form; a scheme, //, a backslash, a dot segment, External, a percent-encoded form, a missing entry, a wrong case and a second entry of the name each give the binary answer, and the fetch spy counts a fetch it does see", T, async (t) => {
    const fetched = t.mock.method(globalThis, "fetch", async () => ({ ok: true }));
    await fetch("https://example.test/probe");
    assert.equal(fetched.mock.callCount(), 1, "the fetch spy counts a fetch when one is made");
    fetched.mock.resetCalls();

    const row = `<row r="1">${c("A1", 5)}</row>`, S = "xl/worksheets/sheet1.xml";
    const at = (target, mode, more = {}) => xlsx(row, { "xl/_rels/workbook.xml.rels": relsXml(["rId1", "worksheet", target, mode]), ...more });
    const shapes = new Map();
    const add = (name, bytes) => shapes.set(name, bytes);
    add("control.xlsx", at("worksheets/sheet1.xml"));
    add("root-control.xlsx", at("/xl/worksheets/sheet1.xml"));
    const badTargets = {
        "an https scheme": ["https://example.com/xl/worksheets/sheet1.xml"],
        "a file scheme": ["file:///xl/worksheets/sheet1.xml"],
        "a double slash": ["//xl/worksheets/sheet1.xml"],
        "a backslash": ["worksheets\\sheet1.xml"],
        "a parent segment": ["../xl/worksheets/sheet1.xml"],
        "a dot segment": ["./worksheets/sheet1.xml"],
        "a parent segment after the root": ["/xl/../xl/worksheets/sheet1.xml"],
        "a percent-encoded target": ["worksheets/sheet1%2Exml"],
        "a missing entry": ["worksheets/none.xml"],
        "an empty target": [""],
        "External mode on a needed part": ["worksheets/sheet1.xml", "External"],
    };
    let i = 0;
    for (const [why, args] of Object.entries(badTargets)) add(`rel-${i++}.xlsx`, at(...args));
    add(`rel-${i++}.xlsx`, at("worksheets/a b.xml", undefined, { "xl/worksheets/a%20b.xml": sheetXml(row) }));
    const baseParts = parts(row);
    add(`rel-${i++}.xlsx`, zipOf([...Object.entries(baseParts), [S, sheetXml(row)]]));
    add(`rel-${i++}.xlsx`, zipOf([...Object.entries(baseParts), [S.toUpperCase(), sheetXml(row)]]));
    assert.ok(shapes.size >= 14, `the rels family ran ${shapes.size} shapes, including its controls`);

    const s = serve(Object.fromEntries(shapes));
    const ctrl = await s.get("control.xlsx"), rootCtrl = await s.get("root-control.xlsx");
    assert.deepEqual(ctrl.ok?.table?.rows, [{ n: 1, cells: ["5"] }], "the relative control reads");
    assert.deepEqual(rootCtrl.ok?.table?.rows, ctrl.ok?.table?.rows, "the leading-slash target reads the same sheet");
    for (const [name, b] of shapes) {
        if (name === "control.xlsx" || name === "root-control.xlsx") continue;
        assert.deepEqual(await s.get(name), binaryAnswer(b.length), name);
    }
    assert.equal(fetched.mock.callCount(), 0, "a rels refusal fetched something");
});

// --- X8: a hidden file, a hub client, an invalid sheet and a page cannot get a workbook ---

test("RED TEAM (xlsx X8): a hidden workbook is refused with no byte read; the same file not hidden reads and parses; a hub client is refused before any dep; an invalid sheet asks no dep; a person's mount with a sheet reaches panelMounts with the sheet (slice 3)", T, async () => {
    const b = xlsx(`<row r="1">${c("A1", 1)}</row>`);
    const hiddenSrv = serve({ "a.xlsx": b }, { hidden: () => true });
    assert.deepEqual(await hiddenSrv.get("a.xlsx"), { fail: "forbidden", message: PREVIEW_SENTENCE.hidden });
    assert.deepEqual([hiddenSrv.reads, hiddenSrv.asked], [[], []], "a hidden file read a byte or asked a parse");
    const shown = serve({ "a.xlsx": b });
    const control = await shown.get("a.xlsx");
    assert.ok(control.ok?.table, "the same file not hidden reads");
    assert.ok(shown.reads.length >= 1, "the not-hidden file was read");
    assert.equal(shown.asked.length, 1, "the not-hidden file was parsed once");

    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    index.ingest({ kind: "agent", id: HASH, ts: 1, save: false, session: { hash: HASH, turn: 0 }, task: "t", model: "m", maxSteps: 3, config: null }, { tabId: 1, trusted: true });
    const asked = [];
    const run = createCommandHandler({
        runtime: "local", index, ownsRuntime: undefined,
        previewFile: async (...a) => { asked.push(["file", ...a]); return { ok: { size: 0, read: 0, stopped: false } }; },
        panelMounts: { preview: async (...a) => { asked.push(["mount", ...a]); return { ok: {} }; } },
    });
    const cmd = (more) => ({ type: "files.preview", session: { runtime: "local", hash: HASH }, path: "attached/h/a.xlsx", ...more });
    for (const from of [{ via: "hub", scopes: ["view"] }, { via: "hub", scopes: ["drive"] }, { via: "hub", scopes: ["view", "drive"] }, { via: "hub" }]) {
        for (const more of [{}, { sheet: 0 }, { sheet: -1 }, { sheet: "0" }, { mount: "tok" }, { mount: "files", sheet: 0 }, { max: 0 }]) {
            assert.deepEqual(await run(cmd(more), from), { ok: false, error: { code: "unsupported", message: PREVIEW_SENTENCE.hub } }, `${JSON.stringify(from)} ${JSON.stringify(more)}`);
        }
    }
    assert.deepEqual(asked, [], "a hub client reached the preview dep");
    for (const sheet of [-1, 0.5, NaN, Infinity, "0", null, {}, [], true]) {
        assert.deepEqual(await run(cmd({ sheet })), { ok: false, error: { code: "invalid", message: PREVIEW_SENTENCE.sheet } }, `sheet ${String(sheet)}`);
    }
    assert.deepEqual(asked, [], "a refused sheet reached the preview dep");
    // Controls: a sheet 0 reaches the dep with the sheet, no sheet reaches it without one.
    assert.equal((await run(cmd({ sheet: 0 }))).ok, true);
    assert.equal((await run(cmd({}))).ok, true);
    assert.deepEqual(asked, [["file", HASH, "attached/h/a.xlsx", FILE_PREVIEW_MAX, 0], ["file", HASH, "attached/h/a.xlsx", FILE_PREVIEW_MAX]]);

    // guards: session-commands.ts files.preview — a mount with a sheet passes the sheet as panelMounts.preview's last argument (slice 3).
    assert.deepEqual(await run(cmd({ sheet: 0, mount: "tok" })), { ok: true, data: {} });
    assert.deepEqual(asked.at(-1), ["mount", HASH, "tok", "attached/h/a.xlsx", FILE_PREVIEW_MAX, 0], "a mount with a sheet did not reach panelMounts with its sheet");
    // Control: a mount without a sheet reaches panelMounts on the same route, with no sheet argument.
    assert.equal((await run(cmd({ mount: "tok" }))).ok, true);
    assert.deepEqual(asked.at(-1), ["mount", HASH, "tok", "attached/h/a.xlsx", FILE_PREVIEW_MAX]);
});

// --- built worker: one approved page, a settled person's run, and an extension page's port ---

const SITE = "https://news.example/article";
const HUD = { url: "chrome-extension://test/chat.html" };
const PAGE = { tab: { id: 7, url: SITE }, url: SITE, origin: "https://news.example", frameId: 0 };
const CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off", autoApproveReadonly: true };
const requireHelpers = require("./helpers");

/** A built worker with one approved page (tab 7), a settled person's run there, and an extension page's port. */
function world() {
    const bg = requireHelpers.loadBackground({
        siteGate: true,
        config: CONFIG,
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE, title: "News" }],
        local: { ml_site_schema: 2, ml_site_always: ["https://news.example"], ml_site_agents: {} },
        session: { privacyModeSession: true },
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return requireHelpers.jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return requireHelpers.jsonResponse({});
            return requireHelpers.jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => (msg?.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined),
    });
    bg.commit(7, { documentId: "doc-7", url: SITE });
    const state = () => bg.context.__mlRunStateForTest();
    const ended = (hash) => !state().controllers.includes(hash) && !state().starting.includes(hash);
    const port = bg.connect("ml-sessions", HUD);
    port.send({ type: "sessions" });
    let cmdId = 0;
    const command = async (cmd) => {
        const id = ++cmdId;
        port.send({ type: "cmd", id, command: cmd });
        assert.ok(await untilMs(() => port.messages.some((m) => m.id === id)), "the command is answered");
        return plain(port.messages.find((m) => m.id === id).result);
    };
    const settled = async () => {
        const r = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 4 });
        assert.ok(await untilMs(() => bg.tabMessages.some(([, m]) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === r.hash && ended(r.hash))), "the first turn settles");
        return r.hash;
    };
    /** Answer FILES_PREVIEW in the worker with `reply(msg)` and record every message the relay sent. */
    const answer = (reply) => {
        const asked = [];
        const orig = bg.context.chrome.runtime.sendMessage;
        bg.context.chrome.runtime.sendMessage = async (msg) => {
            if (msg?.type === "FILES_PREVIEW") {
                asked.push(plain(msg));
                return reply ? reply(plain(msg)) : undefined;
            }
            return orig(msg);
        };
        return { asked, restore: () => { bg.context.chrome.runtime.sendMessage = orig; } };
    };
    const previewCmd = (hash, path, extra = {}) => ({ type: "files.preview", session: { runtime: "local", hash }, path, ...extra });
    return { bg, port, command, settled, answer, previewCmd };
}
async function untilMs(done, ms = 8000) {
    const end = Date.now() + ms;
    while (!done()) { if (Date.now() > end) return false; await tick(); }
    return true;
}

test("RED TEAM (xlsx X8): a page's port is disconnected and a page's own message naming the command or FILES_PREVIEW with a sheet gets no workbook and starts no read; this browser's own extension page gets the table with its sheet; the offscreen listener answers only the service worker", T, async () => {
    const w = world();
    const hash = await w.settled();
    const MARKER = `marker-${fresh(18)}`;
    const table = { sheets: [{ name: "Sheet1" }], sheet: 0, rows: [{ n: 1, cells: [`${MARKER}`] }], columns: 1, cut: [] };
    const ans = w.answer((msg) => (msg.path === "agent/book.xlsx" ? { ok: { size: 9, read: 9, stopped: false, table } } : undefined));
    try {
        const pagePort = w.bg.connect("ml-sessions", PAGE);
        assert.equal(pagePort.wasDisconnected(), true, "a page's ml-sessions port was not disconnected");
        pagePort.send({ type: "cmd", id: 1, command: w.previewCmd(hash, "agent/book.xlsx", { sheet: 0 }) });
        await new Promise((r) => setTimeout(r, 40));
        assert.deepEqual(pagePort.messages, [], "a page's port got an answer");
        assert.deepEqual(ans.asked, [], "a page's port reached the offscreen document");
        const before = w.bg.runtimeSent.length;
        for (const msg of [
            { type: "FILES_PREVIEW", session: hash, path: "agent/book.xlsx", max: 64, sheet: 0 },
            { type: "files.preview", session: hash, path: "agent/book.xlsx", max: 64, sheet: 0 },
            { type: "CMD", command: w.previewCmd(hash, "agent/book.xlsx", { sheet: 0 }) },
            { type: "cmd", id: 77, command: w.previewCmd(hash, "agent/book.xlsx", { sheet: 0 }) },
        ]) {
            const { kept, answered } = w.bg.sendKept(msg, PAGE);
            let a, got = false;
            answered.then((v) => { a = plain(v); got = true; });
            await new Promise((r) => setTimeout(r, 25));
            assert.notEqual(kept, true, `a page's message kept a response channel open: ${JSON.stringify(msg)}`);
            assert.equal(got && a?.ok === true, false, `a page's message was answered ok: ${JSON.stringify(a)}`);
            assert.equal(JSON.stringify(a ?? "").includes(MARKER), false, "a page's message carried workbook text");
        }
        assert.equal(w.bg.runtimeSent.length, before, "a page's message sent a runtime message");
        assert.deepEqual(ans.asked, [], "a page's message reached the offscreen document");
        // Control: this extension's own page reaches the preview with its sheet and gets the table.
        const r = await w.command(w.previewCmd(hash, "agent/book.xlsx", { sheet: 0 }));
        assert.deepEqual(r, { ok: true, data: { size: 9, read: 9, stopped: false, table } }, JSON.stringify(r));
        assert.deepEqual(ans.asked, [{ type: "FILES_PREVIEW", session: hash, path: "agent/book.xlsx", max: FILE_PREVIEW_MAX, sheet: 0 }], "the relay sent the sheet, only for the extension page");
    } finally { ans.restore(); }

    // The offscreen listener (fresh import, its own global chrome): ignores FILES_PREVIEW from a tab, another extension or a bare sender.
    const listeners = [], sentOut = [];
    globalThis.Worker = class { postMessage() {} terminate() {} };
    globalThis.chrome = {
        runtime: {
            id: "test", getURL: (p) => `chrome-extension://test/${p}`,
            onMessage: { addListener: (fn) => listeners.push(fn) },
            sendMessage: (m) => { sentOut.push(m); return Promise.resolve(undefined); },
        },
    };
    await import("../src/offscreen.ts");
    const msg = { type: "FILES_PREVIEW", session: HASH, path: "agent/book.xlsx", max: 64, sheet: 0 };
    assert.ok(listeners.length > 0, "the offscreen listener registered");
    for (const sender of [{ id: "test", tab: { id: 7 } }, { id: "other-extension" }, { tab: { id: 7 } }, {}, { id: "test", tab: { id: 0 } }]) {
        sentOut.length = 0;
        let answered = false;
        for (const fn of listeners) {
            const r = fn(msg, sender, () => { answered = true; });
            assert.notEqual(r, true, `no async channel kept open for ${JSON.stringify(sender)}`);
        }
        assert.equal(answered, false, `no answer to ${JSON.stringify(sender)}`);
        assert.deepEqual(sentOut, [], `a forged sender made the offscreen document send: ${JSON.stringify(sentOut)}`);
    }
    const mine = listeners.map((fn) => fn(msg, { id: "test" }, () => {}));
    assert.ok(mine.includes(true), "the service worker's own FILES_PREVIEW keeps the channel open");
});

// --- X9: fixed sentences echo nothing; table and unsupported reach no model, log, storage or run record ---

test("RED TEAM (xlsx X9): the invalid and unsupported sentences echo nothing from the file or the request at the server, the relay and the command", T, async () => {
    const MARK = `marker-${fresh(18)}`;
    const good = serve({ "a.xlsx": xlsx(`<row r="1">${c("A1", 1)}</row>`) });
    const cases = [
        await good.preview(HASH, `/${MARK}`, undefined),
        await good.preview(HASH, "attached/h0/a.xlsx", 0),
        await good.preview(HASH, "attached/h0/a.xlsx", MARK),
        await good.preview(HASH, "attached/h0/a.xlsx", undefined, MARK),
    ];
    assert.deepEqual(cases.map((r) => r.message), [PREVIEW_SENTENCE.path, PREVIEW_SENTENCE.max, PREVIEW_SENTENCE.max, PREVIEW_SENTENCE.sheet]);
    const unread = await serve({ "u.xlsx": xlsx(`<row r="1"><m${MARK.length}>1</m${MARK.length}></row>`) }).get("u.xlsx");
    assert.deepEqual(unread, { fail: "unsupported", message: PREVIEW_SENTENCE.sheetUnread });
    for (const r of [...cases, unread]) {
        assert.equal(Object.values(PREVIEW_SENTENCE).includes(r.message), true, `not a fixed sentence: ${r.message}`);
        assert.equal(JSON.stringify(r).includes(MARK), false, "a sentence echoed the request or the file");
    }

    // The relay: a reader's own words after a fixed sentence are dropped, and an unknown one becomes the kind's fixed sentence.
    const sent = [];
    const relay = (reply) => previewSessionFile(HASH, "a.xlsx", 9, { send: async () => reply });
    for (const [reply, expected] of [
        [{ fail: "unsupported", message: `${PREVIEW_SENTENCE.sheetUnread} ${MARK}` }, { fail: "unsupported", message: PREVIEW_SENTENCE.sheetUnread }],
        [{ fail: "unsupported", message: MARK }, { fail: "unsupported", message: PREVIEW_SENTENCE.noRuntime }],
        [{ fail: "invalid", message: `${PREVIEW_SENTENCE.path} ${MARK}` }, { fail: "invalid", message: PREVIEW_SENTENCE.path }],
        [{ fail: "invalid", message: MARK }, { fail: "invalid", message: PREVIEW_SENTENCE.path }],
    ]) {
        const got = await relay(reply);
        assert.deepEqual(got, expected);
        assert.equal(JSON.stringify(got).includes(MARK), false, "the relay echoed a reader's words");
        assert.deepEqual(previewRefusal(reply.fail, reply.message), got, "previewRefusal is the single mapping");
    }

    // The command: an invalid path, max or sheet echoes nothing and asks no dep.
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    index.ingest({ kind: "agent", id: HASH, ts: 1, save: false, session: { hash: HASH, turn: 0 }, task: "t", model: "m", maxSteps: 3, config: null }, { tabId: 1, trusted: true });
    let askedN = 0;
    const run = createCommandHandler({ runtime: "local", index, ownsRuntime: undefined, previewFile: async () => { askedN++; return { ok: { size: 0, read: 0, stopped: false } }; } });
    const cmd = (more) => ({ type: "files.preview", session: { runtime: "local", hash: HASH }, path: "attached/h/a.xlsx", ...more });
    for (const [more, sentence] of [
        [{ path: `/${MARK}` }, PREVIEW_SENTENCE.path],
        [{ max: MARK }, PREVIEW_SENTENCE.max],
        [{ max: 0 }, PREVIEW_SENTENCE.max],
        [{ sheet: MARK }, PREVIEW_SENTENCE.sheet],
    ]) {
        const r = await run(cmd(more));
        assert.deepEqual(r, { ok: false, error: { code: "invalid", message: sentence } }, JSON.stringify(more));
        assert.equal(JSON.stringify(r).includes(MARK), false, "the command echoed the request");
    }
    assert.equal(askedN, 0, "a refused command asked the preview dep");
    assert.deepEqual(await run(cmd({})), { ok: true, data: { size: 0, read: 0, stopped: false } }, "the control reaches the dep");
    assert.equal(askedN, 1);
});

test("RED TEAM (xlsx X9): the table and the unsupported refusal reach no model request, run log, storage or run record, and a page gets neither; the floors show the model body, the run log and stored values were read", { ...T }, async () => {
    const w = world();
    const hash = await w.settled();
    const M = `marker-${fresh(18)}`;
    const table = { sheets: [{ name: `Sheet-${M}` }, { name: "Other", hidden: true }], sheet: 0, rows: [{ n: 1, cells: [`cell-${M}`, null, { date: "2026-12-24", stored: "46380" }] }], columns: 3, cut: [] };
    const ans = w.answer((msg) => msg.path === "agent/book.xlsx" ? { ok: { size: 9, read: 9, stopped: false, table } } : { fail: "unsupported", message: `${PREVIEW_SENTENCE.sheetUnread} ${M}` });
    const results = () => w.bg.tabMessages.filter(([, m]) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === hash).length;
    try {
        // Counts before the previews: the follow-up turn after them must grow each.
        const modelBefore = w.bg.calls.filter((c) => c.body && Array.isArray(c.body.messages)).length;
        assert.ok(modelBefore >= 1, "the first turn made a model request");
        const logBefore = (await w.bg.context.__mlRunLog.all()).length;
        assert.ok(logBefore >= 1, "the first turn recorded a run-log record");
        const r = await w.command(w.previewCmd(hash, "agent/book.xlsx", { sheet: 0 }));
        assert.equal(r.ok, true, JSON.stringify(r));
        assert.deepEqual(r.data.table, table, "the extension page's own table");
        assert.deepEqual(ans.asked, [{ type: "FILES_PREVIEW", session: hash, path: "agent/book.xlsx", max: FILE_PREVIEW_MAX, sheet: 0 }]);
        const bad = await w.command(w.previewCmd(hash, "agent/unread.xlsx"));
        assert.deepEqual(bad, { ok: false, error: { code: "unsupported", message: PREVIEW_SENTENCE.sheetUnread } });
        assert.equal(JSON.stringify(bad).includes(M), false, "the unsupported refusal echoed the file");
        assert.deepEqual(ans.asked.at(-1), { type: "FILES_PREVIEW", session: hash, path: "agent/unread.xlsx", max: FILE_PREVIEW_MAX });

        // One more turn on the same session, after both previews: the turn a leak would ride along in.
        const resultsBefore = results();
        assert.equal(await w.bg.context.__mlUserRunActionForTest(hash, "send", { text: "again", surface: "hud" }), "turn", "the follow-up turn starts on the same session");
        const state = () => w.bg.context.__mlRunStateForTest();
        assert.ok(await untilMs(() => results() > resultsBefore && !state().controllers.includes(hash) && !state().starting.includes(hash)), "the follow-up turn settles");

        // Floors: each surface grew with the follow-up turn before the absence is checked.
        const model = w.bg.calls.filter((c) => c.body && Array.isArray(c.body.messages));
        assert.ok(model.length > modelBefore, `the follow-up made a new model request body (${modelBefore} → ${model.length})`);
        const log = await w.bg.context.__mlRunLog.all();
        assert.ok(log.length > logBefore, `the follow-up recorded a new run-log record (${logBefore} → ${log.length})`);
        const storedCount = Object.keys(w.bg.localStore).length + Object.keys(w.bg.sessionStore).length + Object.keys(w.bg.stored).length;
        assert.ok(storedCount >= 1, `at least one stored value was read: ${storedCount}`);
        // Exports are built from the stored session events and the run log; both are read and scanned here.
        const scans = [
            ["model request bodies", JSON.stringify(model)],
            ["every model call", JSON.stringify(w.bg.calls)],
            ["the run log", JSON.stringify(log)],
            ["the local store", JSON.stringify(w.bg.localStore)],
            ["the session store", JSON.stringify(w.bg.sessionStore)],
            ["stored config", JSON.stringify(w.bg.stored)],
            ["the run's tab messages", JSON.stringify(w.bg.tabMessages)],
            ["runtime messages", JSON.stringify(w.bg.runtimeSent)],
            ["captures", JSON.stringify(w.bg.captures)],
        ];
        for (const [where, text] of scans) assert.equal(text.includes(M), false, `the table or the refusal reached ${where}`);
        // A page gets neither the table nor the refusal carrying the file's words.
        const pagePort = w.bg.connect("ml-sessions", PAGE);
        assert.equal(pagePort.wasDisconnected(), true);
        for (const msg of [{ type: "FILES_PREVIEW", session: hash, path: "agent/book.xlsx", max: 64, sheet: 0 }, { type: "files.preview", session: hash, path: "agent/book.xlsx", max: 64, sheet: 0 }]) {
            const { kept, answered } = w.bg.sendKept(msg, PAGE);
            let a, got = false;
            answered.then((v) => { a = plain(v); got = true; });
            await new Promise((r) => setTimeout(r, 25));
            assert.notEqual(kept, true);
            assert.equal(got && a?.ok === true, false);
            assert.equal(JSON.stringify(a ?? "").includes(M), false, "a page's message carried the table or a refusal's words");
        }
        assert.equal(w.bg.tabMessages.some(([, m]) => JSON.stringify(m ?? "").includes(M)), false, "the run's tab traffic carried the table");
    } finally { ans.restore(); }
});

// --- X10: the notice line, no switch, inert text and plain tips ---

const FIRST = "Cell values only. Formatting, formulas and charts are not shown.";

/** A raised cursor tip: its signal value, the layer's text and whether the layer holds any element. */
let tipBox;
function hover(el) {
    cursorTip.value = null;
    el.dispatchEvent(new dom.window.MouseEvent("pointermove", { bubbles: true }));
    const v = cursorTip.value;
    if (!tipBox) { tipBox = document.createElement("div"); document.body.appendChild(tipBox); }
    render(v ? h(CursorTipLayer, null) : null, tipBox);
    const tip = tipBox.querySelector(".cursor-tip");
    return { v, text: tip?.textContent ?? null, kids: tip?.childElementCount ?? 0, html: tip?.innerHTML ?? "" };
}
function clearTip() {
    cursorTip.value = null;
    if (tipBox) render(null, tipBox);
}

test("RED TEAM (xlsx X10): the notice line is in words with nothing cut and for each cut kind, its figure from the answer or the bound, and holds no workbook text", T, () => {
    const M = `marker-${fresh(16)}`;
    const rowsOf = (n) => Array.from({ length: n }, (_, i) => ({ n: i + 1, cells: [M] }));
    const t = (cut, n = 3) => ({ rows: rowsOf(n), cut });
    assert.equal(sheetNotice(), FIRST, "while loading, the line is already there");
    assert.equal(sheetNotice(t([])), FIRST, "nothing cut");
    assert.equal(sheetNotice(t(["rows"], 1)), `${FIRST} Showing the first row that holds a value.`);
    assert.equal(sheetNotice(t(["rows"], 500)), `${FIRST} Showing the first 500 rows that hold a value.`);
    assert.equal(sheetNotice(t(["columns"])), `${FIRST} Columns past AX are not shown.`);
    assert.equal(sheetNotice(t(["cells"])), `${FIRST} Long cells are cut at 1,000 characters.`);
    assert.equal(sheetNotice(t(["sheets"])), `${FIRST} Only the first 100 sheets are listed.`);
    assert.equal(sheetNotice(t(["rows", "columns", "cells", "sheets"])), `${FIRST} Showing the first 3 rows that hold a value. Columns past AX are not shown. Long cells are cut at 1,000 characters. Only the first 100 sheets are listed.`);
    for (const cut of [[], ["rows"], ["columns"], ["cells"], ["sheets"], ["rows", "columns", "cells", "sheets"]]) {
        const line = sheetNotice(t(cut));
        assert.ok(line.startsWith(FIRST) && line.includes(FIRST), "the first sentence is present, whole");
        assert.equal(line.includes(M), false, "workbook text reached the notice line");
        assert.equal(line.includes("…") || line.includes("..."), false, "the line was cut");
    }
});

const KEY = "r:aaaa0001";
const runtime = { id: "r", name: "r", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, filePreview: true }, grants: [{ scope: "view" }, { scope: "drive" }] };
const summary = { id: { runtime: "r", hash: "aaaa0001" }, kind: "agent", status: "running", task: "t", createdTs: 1000, lastTs: 1000, pendingApprovals: 0, saved: true };
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
async function until(done, cap = 400) { for (let i = 0; i < cap && !done(); i++) await flush(1); return !!done(); }

async function mountOverlay(files) {
    const host = new FakeHost({ runtimes: [runtime], sessions: [{ summary }] });
    host.setFiles(KEY, files);
    const store = new ChatStore(host);
    store.start(); await flush();
    store.open(KEY); await flush();
    const box = document.createElement("div");
    document.body.appendChild(box);
    render(h(FilePreviewOverlay, { store }), box);
    await flush();
    return { host, box, done: () => { render(null, box); box.remove(); filePreviewOpen.value = null; closeFilePreview(); } };
}
const bookFile = (table) => [{ name: "book.xlsx", size: 100, mtimeMs: 1795100000000, preview: { table: [table] } }];

test("RED TEAM (xlsx X10): the notice line is in sight in the dialog without a click, in words and nothing cut, when nothing was cut and for each cut kind, to the exact sentence, and no rendered/raw switch is drawn for a workbook", { ...T }, async () => {
    const M = `marker-${fresh(16)}`;
    const cases = [
        { cut: [], expected: FIRST },
        { cut: ["rows"], rows: [{ n: 1, cells: [M] }, { n: 2, cells: [M] }], expected: `${FIRST} Showing the first 2 rows that hold a value.` },
        { cut: ["columns"], expected: `${FIRST} Columns past AX are not shown.` },
        { cut: ["cells"], expected: `${FIRST} Long cells are cut at 1,000 characters.` },
        { cut: ["sheets"], expected: `${FIRST} Only the first 100 sheets are listed.` },
    ];
    for (const k of cases) {
        const table = { sheets: [{ name: "Sheet1" }], sheet: 0, rows: k.rows ?? [{ n: 1, cells: [M] }], columns: 1, cut: k.cut };
        const o = await mountOverlay(bookFile(table));
        try {
            openFilePreview(KEY, "book.xlsx", "book.xlsx");
            // No click: the overlay opens on the signal and the notice must already be in the dialog when the answer is drawn.
            assert.ok(await until(() => document.querySelector('[role="dialog"] .chat-overlay-notice')?.textContent?.startsWith(FIRST)), "the notice was not drawn");
            const d = document.querySelector('[role="dialog"]');
            const notice = d.querySelector(".chat-overlay-notice");
            assert.ok(notice, "no notice element in the dialog");
            assert.ok(await until(() => d.querySelector(".chat-overlay-body .chat-sheet-table")), "the workbook grid was not drawn");
            assert.equal(notice.textContent, k.expected, `cut ${JSON.stringify(k.cut)}`);
            assert.equal(notice.hidden, false);
            assert.equal(notice.closest(".chat-overlay-body"), null, "the notice belongs under the bar, not in the body");
            assert.equal(notice.textContent.includes(M), false, "workbook text reached the notice");
            assert.equal(d.querySelector(".chat-preview-seg"), null, "a workbook was given a rendered/raw switch");
        } finally { o.done(); }
    }
    // The control: a CSV file on the same shell does draw the rendered/raw switch, so its absence above is the workbook's.
    const o = await mountOverlay([{ name: "data.csv", size: 12, mtimeMs: 1795100000000, preview: { text: "a,b\n1,2\n" } }]);
    try {
        openFilePreview(KEY, "data.csv", "data.csv");
        assert.ok(await until(() => document.querySelector('[role="dialog"] .chat-preview-seg')), "the control drew no rendered/raw switch");
        assert.ok(document.querySelector('[role="dialog"] .chat-preview-seg'), "the switch is drawn for a file with a rendered view");
    } finally { o.done(); }
});

test("RED TEAM (xlsx X10): every string from the file is a text node in the grid, in its own direction, and a javascript: link, markup or direction-changing characters are inert; formula and date tips are plain text with no element", T, async () => {
    const nasty = [
        `<img src=x onerror="window.__hit=1">`,
        `<script>window.__hit=2</script>`,
        `[x](javascript:window.__hit=3)`,
        `**bold** _it_`,
        `<b>bold</b>`,
        `\u202Egpj.exe`,
        `\u202A\u2066lane`,
        `=HYPERLINK("http://example.test")`,
        `<a href="javascript:window.__hit=4">click</a>`,
    ];
    globalThis.__hit = undefined;
    const box = document.createElement("div");
    document.body.appendChild(box);
    try {
        render(h(SheetGrid, { table: { sheets: [{ name: "S" }], sheet: 0, columns: nasty.length, cut: [], rows: [{ n: 1, cells: nasty }] } }), box);
        await tick();
        const cells = [...box.querySelectorAll(".chat-sheet-cell")];
        assert.equal(cells.length, nasty.length, "every cell was drawn");
        for (let i = 0; i < nasty.length; i++) {
            assert.equal(cells[i].textContent, nasty[i], `cell ${i} text`);
            assert.equal(cells[i].getAttribute("dir"), "auto", `cell ${i} direction`);
            assert.equal(cells[i].childElementCount, 0, `cell ${i} holds an element`);
        }
        assert.equal(box.querySelectorAll("img,script,a,b,strong,em").length, 0, "workbook text became an element");
        assert.equal(box.querySelectorAll("[onerror],[href],[src]").length, 0, "workbook text became an attribute");
        assert.equal(globalThis.__hit, undefined, "workbook text ran");
    } finally { render(null, box); box.remove(); }

    // Formula and date tips: a plain text node, never markdown or HTML; a hostile stored string stays text.
    const stored = `"><img src=x onerror="window.__hit=5">`;
    const box2 = document.createElement("div");
    document.body.appendChild(box2);
    try {
        render(h(SheetGrid, { table: { sheets: [{ name: "S" }], sheet: 0, columns: 2, cut: [], rows: [{ n: 1, cells: [{ formula: true }, { date: "2026-12-24", stored }] }] } }), box2);
        await tick();
        const formula = box2.querySelector(".chat-sheet-nocalc");
        assert.equal(formula?.textContent, "not calculated", "a formula with no result says so in words");
        const tf = hover(formula);
        assert.equal(tf.text, "The file holds a formula here and no result for it.");
        assert.equal(tf.kids, 0, "the formula's tip rendered elements");
        assert.equal(tf.v?.plain, true);
        clearTip();
        const date = box2.querySelector(".chat-sheet-date");
        assert.equal(date?.textContent, "2026-12-24");
        const td = hover(date);
        assert.equal(td.text, `Stored in the file as ${stored}`, "the date's tip is the stored string as text");
        assert.equal(td.kids, 0, "the date's tip rendered elements");
        assert.equal(td.html.includes("<img"), false, "the date's tip rendered HTML");
        assert.equal(td.v?.plain, true);
        assert.equal(box2.querySelectorAll("img,strong,a").length, 0);
        assert.equal(globalThis.__hit, undefined, "the date's tip ran markup");
        clearTip();
    } finally { clearTip(); render(null, box2); box2.remove(); }

    // Sheet names: text nodes, hidden still marked, the chosen index handed back, and a plain tip.
    const names = [`<img src=x onerror="window.__hit=6">`, `\u202Eevil`, `[x](javascript:window.__hit=7)`];
    const picked = [];
    const box3 = document.createElement("div");
    document.body.appendChild(box3);
    try {
        render(h(SheetNames, { sheets: [{ name: names[0] }, { name: names[1], hidden: true }, { name: names[2] }], current: 0, onPick: (i) => picked.push(i) }), box3);
        await tick();
        const nameEls = [...box3.querySelectorAll(".chat-sheet-name")];
        assert.equal(nameEls.length, 3);
        for (let i = 0; i < names.length; i++) {
            assert.equal(nameEls[i].textContent, names[i], `sheet name ${i}`);
            assert.equal(nameEls[i].childElementCount, 0, `sheet name ${i} became an element`);
            const tn = hover(nameEls[i]);
            assert.equal(tn.text, names[i], "a sheet name's tip is its text");
            assert.equal(tn.kids, 0, "a sheet name's tip rendered elements");
            assert.equal(tn.v?.plain, true, "a sheet name's tip was not raised plain");
            clearTip();
        }
        assert.equal(box3.querySelectorAll("img,script,a,strong").length, 0, "a sheet name became an element");
        const hidden = [...box3.querySelectorAll(".chat-sheet-hidden")].map((x) => x.textContent);
        assert.deepEqual(hidden, [" hidden"], "the hidden sheet is still marked");
        const btns = [...box3.querySelectorAll("button")];
        assert.equal(btns[0].getAttribute("aria-current"), "true");
        btns[0].dispatchEvent(new dom.window.Event("click", { bubbles: true }));
        await flush();
        assert.deepEqual(picked, [], "clicking the current sheet picked it again");
        btns[1].dispatchEvent(new dom.window.Event("click", { bubbles: true }));
        await flush();
        assert.deepEqual(picked, [1], "choosing a sheet did not hand back its index");
        assert.equal(globalThis.__hit, undefined, "a sheet name ran markup");
    } finally { clearTip(); render(null, box3); box3.remove(); }
});
