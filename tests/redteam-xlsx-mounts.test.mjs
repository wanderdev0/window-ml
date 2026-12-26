// redteam-xlsx-mounts.test.mjs — RED TEAM for slice 3 of the .xlsx preview: a workbook in a folder on disk
// (XLSX_PREVIEW.md, "A file in a folder on disk"; FILE_ATTACHMENTS.md, "The browser over a folder on disk (item 8's
// slice)"). Written against ml-fs's eight rows for the slice, each here over the real chain: PanelMounts over a
// settling fake host (basis checked at every fetch, as the host does), the worker's tickets (sw-mount-book.ts), the
// offscreen document's pull and parse (mount-book-serve.ts), the real reader (xlsx-read.ts) and the real mask
// (xlsx-mask.ts), joined by a recorded chrome.runtime.sendMessage. Row 6 uses the real command handler
// (session-commands.ts) over a SessionIndex and the real PanelMounts.
//
// Named existing rows, not written again here: forged and other-session tokens on list/thumbnail/preview (R1,
// redteam-files-panel-mounts.test.mjs); a hub sender (R10 there, and X8 in redteam-xlsx-preview.test.mjs); a run,
// ml.fs, tool, page or empty sender on all three commands (R11 there); an unknown or foreign session hash (R9,
// redteam-files-preview-command.test.mjs); the shelf's own mask, bounds, deadlines and text rendering (X1-X10,
// redteam-xlsx-preview.test.mjs). Row 6 below adds the mount .xlsx with a sheet those rows do not carry.
import { test, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";

import { PanelMounts, MOUNT_SENTENCE } from "../src/session/files-mounts.ts";
import { mountBookServer } from "../src/session/mount-book-serve.ts";
import { PREVIEW_SENTENCE } from "../src/session/files-preview.ts";
import { THUMB_SENTENCE } from "../src/session/files-thumb-serve.ts";
import { PREVIEW_READ_TIMEOUT_MS } from "../src/session/files-preview-serve.ts";
import { XLSX_BOUNDS } from "../src/session/xlsx-wire.ts";
import { readWorkbook } from "../src/session/xlsx-read.ts";
import { HostError, READ_CHUNK } from "../src/shell/host-protocol.ts";
import { createFilesSource } from "../src/python/files-source.ts";
import { SessionIndex } from "../src/session/session-index.ts";
import { createCommandHandler } from "../src/session/session-commands.ts";
import { FILE_PREVIEW_MAX } from "../src/session/session-host.ts";
import { HANDLE_MAP, PAGE_STARTED_TYPES } from "../src/page-relay.ts";
import { bookXml, relsXml, sheetXml, stringsXml, xlsx } from "./fixtures/xlsx-file.mjs";

const T = { timeout: 15000 };
const HASH = "c0de0001", OTHER_HASH = "c0de0002", ROOT = "/w/work", MAX = 262_144;
const OFFSCREEN = { id: "ext", url: "chrome-extension://ext/offscreen.html" };
const VALUE = "QWZXJKVBPLMN", FAKE = "RDCTabcdefgh";
const FORMS = [{ name: "K", index: 0, find: VALUE, fake: FAKE }];
const LATE = { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable };
const NO_SHEET = { fail: "invalid", message: PREVIEW_SENTENCE.sheet };
const HIDDEN = { fail: "forbidden", message: THUMB_SENTENCE.hidden };
const PROTECTED = { fail: "forbidden", message: MOUNT_SENTENCE.protected };
const NOT_A_FILE = { fail: "invalid", message: THUMB_SENTENCE.notAFile };
const UNKNOWN = { fail: "invalid", message: MOUNT_SENTENCE.unknown };

const text = (ref, t) => `<c r="${ref}" t="inlineStr"><is><t>${t}</t></is></c>`;
const tick = async (n = 80) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const b64 = (b) => Buffer.from(b).toString("base64");
const noise = (n) => { let x = 1; return Uint8Array.from({ length: n }, () => (x = (x * 48271) % 2147483647) & 255); };
/** A workbook whose bytes take several chunks: an entry of noise beside a sheet of one cell. */
const big = (cell = "hello", padLen = READ_CHUNK * 2, more = {}) => xlsx(`<row r="1">${text("A1", cell)}</row>`, { "xl/media/noise.bin": noise(padLen), ...more });
/** The cells of the first row, asserting the answer is a table. */
const cellsOf = (r) => { assert.ok(r.ok?.table, JSON.stringify(r).slice(0, 240)); return r.ok.table.rows[0].cells; };

let sent, documentDoes;   // every message by sendMessage, and what the offscreen document does with an ask
globalThis.chrome = {
    offscreen: { hasDocument: async () => true },
    runtime: { getURL: (p) => `chrome-extension://ext/${p}`, sendMessage: async (m) => { sent.push(m); return m.type === "FILES_BOOK" ? documentDoes(m) : undefined; } },
};
const { mountBook, bookChunk } = await import("../src/sw/sw-mount-book.ts");
beforeEach(() => { sent = []; });

let inoSeq = 100;
const ent = (data, extra = {}) => ({ data: data instanceof Uint8Array ? data : Buffer.from(data), ino: extra.ino ?? String(inoSeq++), mtimeNs: extra.mtimeNs ?? "1000000000000000000", ...extra });

/**
 * PanelMounts over a settling fake host. `tree` maps a mount-relative path to an entry: `data` is the file's current
 * bytes, `ino`/`mtimeNs`/`dev` its identity (decimal strings, as the host sends them), `kind` (default "file"), `secret`, `protected`, `fetchError` what the
 * host answers. Every fetch checks the basis it was handed, as the real host does (ChangedSinceJudged), and `onFetch`
 * may change the tree, stall or throw before that check. `opts.forms`, `opts.parse`, `opts.hidden`, `opts.hideEntries`
 * override the offscreen document's forms, parser and the session's hide rules for one world.
 */
function makeWorld(initial, opts = {}) {
    const tree = new Map(Object.entries(initial));
    const calls = [], asked = [], bytesRead = new Map();
    const basisOf = (p) => {
        const e = tree.get(p);
        return e ? { dev: e.dev ?? "1", ino: e.ino, size: e.data.length, mtimeNs: e.mtimeNs ?? "1000000000000000000" } : undefined;
    };
    const linked = (p) => {
        const segs = p.split("/").filter(Boolean);
        for (let i = 1; i < segs.length; i++) if (tree.get(segs.slice(0, i).join("/"))?.kind === "symlink") return true;
        return false;
    };
    const client = {
        isClosed: false,
        mount: async (a) => { calls.push({ call: "mount", path: a.path }); return { id: "m1", path: a.path }; },
        unmount: async () => { calls.push({ call: "unmount" }); return {}; },
        list: async () => { throw new Error("the fake host is asked to list"); },
        stat: async (_session, _mount, path) => {
            calls.push({ call: "stat", path });
            await opts.onStat?.(path, w);
            if (linked(path)) throw new HostError("IsSymlink", `through a link: ${ROOT}/${path}`);
            const e = tree.get(path);
            return {
                exists: !!e, kind: e?.kind ?? "file", secret: !!e?.secret, protected: !!e?.protected || /(^|\/)\.git(\/|$)/i.test(path),
                basis: e && e.kind !== "symlink" ? basisOf(path) : undefined,
            };
        },
        fetch: async (a) => {
            calls.push({ call: "fetch", path: a.path, offset: a.offset, length: a.length });
            if (opts.onFetch) await opts.onFetch(a, w);
            const e = tree.get(a.path);
            if (!e) throw new HostError("NotFound", `no such file: ${ROOT}/${a.path}`);
            if (e.kind === "symlink" || linked(a.path)) throw new HostError("IsSymlink", `a link: ${ROOT}/${a.path}`);
            if (e.fetchError) throw typeof e.fetchError === "function" ? e.fetchError(a) : e.fetchError;
            const b = basisOf(a.path);
            if (a.basis && (b.dev !== a.basis.dev || b.ino !== a.basis.ino || b.size !== a.basis.size || b.mtimeNs !== a.basis.mtimeNs)) {
                throw new HostError("ChangedSinceJudged", `changed since judged: ${ROOT}/${a.path}`);
            }
            const d = e.data, chunk = d.subarray(a.offset, a.offset + a.length);
            bytesRead.set(a.path, (bytesRead.get(a.path) ?? 0) + chunk.length);
            return { eof: a.offset + chunk.length >= d.length, data: { $bytes: b64(chunk) } };
        },
    };
    const server = mountBookServer({
        forms: (session) => (opts.forms ?? (async () => FORMS))(session),
        parse: opts.parse ?? (async (req) => { asked.push(req); return readWorkbook(new Uint8Array(req.bytes), req.sheet, req.over); }),
        pull: async (ticket, offset) => {
            const m = { type: "FILES_BOOK_CHUNK", ticket, offset };
            sent.push(m);
            return bookChunk(m, OFFSCREEN);
        },
    });
    documentDoes = (m) => server.book(m);
    const pm = new PanelMounts({
        host: async () => ({ client, roots: [{ given: ROOT, path: ROOT }] }),
        hold: (fn) => fn(),
        stamp: (h) => h,
        hideEntries: opts.hideEntries ?? (async () => opts.hidden ?? []),
        mask: async (t) => t,
        draw: async () => { throw new Error("no draw"); },
        book: mountBook,
    });
    const w = {
        pm, client, calls, asked, tree, bytesRead, sent, root: ROOT, max: MAX,
        fetches: (p) => calls.filter((c) => c.call === "fetch" && (p === undefined || c.path === p)),
        stats: (p) => calls.filter((c) => c.call === "stat" && (p === undefined || c.path === p)),
        returned: (p) => bytesRead.get(p) ?? 0,
        put: (path, data, extra = {}) => { tree.set(path, ent(data, extra)); },
        del: (path) => { tree.delete(path); },
        swap: (path, data, extra = {}) => {
            const old = tree.get(path);
            tree.set(path, ent(data, { ino: String(BigInt(old?.ino ?? 0) + 1000000n), mtimeNs: String(BigInt(old?.mtimeNs ?? 1000000000000000000n) + 1000000n), ...extra }));
        },
        tokenFor: async (hash = HASH) => {
            const roots = await pm.roots(hash);
            assert.ok(roots?.length === 1, "the control: the host names one root");
            return roots[0].token;
        },
        open: async (hash = HASH) => {
            const roots = await pm.roots(hash);
            assert.ok(roots?.length === 1, "the control: the host names one root");
            const token = roots[0].token;
            return (path, sheet) => pm.preview(hash, token, path, MAX, sheet);
        },
    };
    return w;
}

// --- row 1: a registered value in every shape, across the cut, in a date's text and number, and in an uncompressed part ---

test("RED TEAM (xlsx mounts 1): a registered value in a shared string, rich-text runs, an inline string, a formula's result or a sheet's name never reaches the client from a folder on disk", T, async () => {
    const half = VALUE.length / 2;
    const rows = `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c>${text("C1", `in ${VALUE}`)}<c r="D1" t="inlineStr"><is><r><t>${VALUE.slice(0, half)}</t></r><r><t>${VALUE.slice(half)}</t></r></is></c><c r="E1" t="str"><f>UPPER("x")</f><v>${VALUE}</v></c><c r="F1" t="s"><f>A1</f><v>3</v></c></row>`;
    const book = xlsx(rows, {
        "xl/workbook.xml": bookXml([["S " + VALUE, "rId1"], ["H " + VALUE, "rId4", "hidden"]]),
        "xl/_rels/workbook.xml.rels": relsXml(["rId1", "worksheet", "worksheets/sheet1.xml"], ["rId2", "sharedStrings", "sharedStrings.xml"], ["rId3", "styles", "styles.xml"], ["rId4", "worksheet", "worksheets/sheet1.xml"]),
        "xl/sharedStrings.xml": stringsXml(`<t>key ${VALUE} tail</t>`, `<r><t>${VALUE.slice(0, half)}</t></r><r><t>${VALUE.slice(half)}</t></r>`, "<t>other</t>", `<t>${VALUE}</t>`),
    });
    const w = makeWorld({ "a.xlsx": ent(book) });
    const r = await (await w.open())("a.xlsx");
    // guards: xlsx-mask.ts maskedSheet — fakeStrings over the sheet names and every cell string before any cut; xlsx-read.ts readWorkbook joins rich runs and reads a formula's cached string result as a cell.
    assert.deepEqual(cellsOf(r), [`key ${FAKE} tail`, FAKE, `in ${FAKE}`, FAKE, FAKE, FAKE]);
    assert.deepEqual(r.ok.table.sheets, [{ name: `S ${FAKE}` }, { name: `H ${FAKE}`, hidden: true }], "a sheet's name is masked and a hidden one stays marked hidden");
    assert.equal(JSON.stringify(r).includes(VALUE), false, "the client got the registered value");
});

test("RED TEAM (xlsx mounts 1): a registered value that crosses the cell's cut is masked whole before the cut, so the client sees the fake's start and no part of the value", T, async () => {
    for (const start of [0, 985, 990, 995, 999]) {
        const full = "x".repeat(start) + VALUE + "y".repeat(60);
        const w = makeWorld({ "a.xlsx": ent(xlsx(`<row r="1">${text("A1", full)}</row>`)) });
        const r = await (await w.open())("a.xlsx");
        // guards: xlsx-mask.ts maskedSheet masks the held text then calls cutTo(XLSX_BOUNDS.cell); xlsx-read.ts cellOf clip keeps `shows = cell + over` so a value crossing the cut is whole for the mask.
        const want = (("x".repeat(start) + FAKE) + "y".repeat(60)).slice(0, XLSX_BOUNDS.cell);
        assert.equal(cellsOf(r)[0], want, `start ${start}`);
        assert.equal(JSON.stringify(r).includes(VALUE), false, `start ${start}: the client got the value`);
        if (start === 0) assert.deepEqual(r.ok.table.cut, [], "an uncut cell reports no cut");
        else assert.ok(r.ok.table.cut.includes("cells"), `start ${start}: the cut was not reported`);
    }
});

test("RED TEAM (xlsx mounts 1): a date's drawn text and its stored number never reach the client from a folder on disk; whichever is masked shows that one masked text alone", T, async () => {
    const book = xlsx(`<row r="1"><c r="A1" s="1"><v>46380</v></c></row>`);
    const get = async (forms) => {
        const w = makeWorld({ "a.xlsx": ent(book) }, { forms: async () => forms });
        return (await w.open())("a.xlsx");
    };
    // guards: xlsx-mask.ts maskedSheet — a date whose stored number or drawn text the mask changed is answered as that one masked string, never {date, stored}.
    assert.deepEqual(cellsOf(await get([])), [{ date: "2026-12-24", stored: "46380" }], "control: the unmasked date");
    const byNumber = await get([{ name: "K", index: 0, find: "46380" }]);
    assert.deepEqual(cellsOf(byNumber), ["*****"], "a masked stored number shows the masked number as text, not as a date");
    assert.equal(JSON.stringify(byNumber).includes("46380"), false);
    assert.equal(JSON.stringify(byNumber).includes("2026-12-24"), false, "the date would give the number back");
    const byText = await get([{ name: "K", index: 0, find: "2026-12-24", fake: "RDCTabcdef" }]);
    assert.deepEqual(cellsOf(byText), ["RDCTabcdef"], "a masked date text shows that text alone");
    assert.equal(JSON.stringify(byText).includes("46380"), false, "the stored number would give the date back");
    assert.equal(JSON.stringify(byText).includes("2026-12-24"), false);
});

test("RED TEAM (xlsx mounts 1): a registered value inside a part stored with no compression is masked from a folder on disk — the workbook opens and the sheet name, shared string or cell is masked", T, async () => {
    const read = async (book) => { const w = makeWorld({ "a.xlsx": ent(book) }); return { w, r: await (await w.open())("a.xlsx") }; };
    // guards: xlsx-read.ts readWorkbook inflatePieces reads a stored part (the shelf's byte mask breaks its CRC, X1); xlsx-mask.ts maskedSheet masks its strings after the read.
    const rows = `<row r="1">${text("A1", VALUE)}</row>`;
    {
        const { r } = await read(xlsx("", { "xl/worksheets/sheet1.xml": { data: sheetXml(rows), store: true } }));
        assert.equal(cellsOf(r)[0], FAKE, "a stored sheet part opens and is masked");
        assert.equal(JSON.stringify(r).includes(VALUE), false);
    }
    {
        const { r } = await read(xlsx(`<row r="1"><c r="A1" t="s"><v>0</v></c></row>`, { "xl/sharedStrings.xml": { data: stringsXml(`<t>${VALUE}</t>`), store: true } }));
        assert.equal(cellsOf(r)[0], FAKE, "a stored shared strings part is masked");
        assert.equal(JSON.stringify(r).includes(VALUE), false);
    }
    {
        const { r } = await read(xlsx(`<row r="1">${text("A1", "plain")}</row>`, { "xl/workbook.xml": { data: bookXml([["S " + VALUE, "rId1"]]), store: true } }));
        assert.equal(cellsOf(r)[0], "plain");
        assert.deepEqual(r.ok.table.sheets, [{ name: `S ${FAKE}` }], "a stored workbook part opens and its sheet name is masked");
        assert.equal(JSON.stringify(r).includes(VALUE), false);
    }
});

// --- row 2: forms that cannot be read ---

test("RED TEAM (xlsx mounts 2): when the session's forms cannot be read — the ask throws or its answer is missing or malformed — the answer is unavailable with no cells, no parse ask and no chunk pulled", T, async () => {
    const book = big(VALUE);
    const store = () => ({ get: async () => { throw new Error("no store read"); }, rows: async () => [] });
    const answers = [
        ["the ask throws", () => { throw new Error(`FILES_SECRET_FORMS failed for ${ROOT}/a.xlsx ${VALUE}`); }],
        ["undefined", () => undefined],
        ["null", () => null],
        ["a string", () => "forms"],
        ["an empty object", () => ({})],
        ["forms null", () => ({ forms: null })],
        ["forms a string", () => ({ forms: "x" })],
        ["forms a plain object", () => ({ forms: { 0: { find: VALUE, fake: FAKE } } })],
        ["a null element", () => ({ forms: [null] })],
        ["an element with no find", () => ({ forms: [{}] })],
        ["a numeric find", () => ({ forms: [{ find: 1 }] })],
        ["a later null element", () => ({ forms: [{ find: VALUE, fake: FAKE }, null] })],
    ];
    let askedAsks = 0;
    for (const [why, answer] of answers) {
        const source = createFilesSource({ store, send: async (m) => { askedAsks++; assert.equal(m.type, "FILES_SECRET_FORMS"); assert.equal(m.session, HASH); return answer(); } });
        const w = makeWorld({ "a.xlsx": ent(book) }, { forms: (session) => source.secretForms(session) });
        const r = await (await w.open())("a.xlsx");
        // guards: files-source.ts secretForms throws on a failed or malformed answer; mount-book-serve.ts book reads the forms before its chunk loop and answers null on a throw.
        assert.deepEqual(r, LATE, why);
        assert.deepEqual(Object.keys(r).sort(), ["fail", "message"], why);
        for (const leak of [VALUE, ROOT, "a.xlsx", "forms"]) assert.equal(JSON.stringify(r).includes(leak), false, `${why}: echoed ${leak}`);
        assert.deepEqual(w.asked, [], `${why}: a parse was asked`);
        assert.deepEqual(w.fetches().map((c) => [c.offset, c.length]), [[0, 4]], `${why}: a chunk was read past the head`);
        assert.deepEqual(w.sent.filter((m) => m.type === "FILES_BOOK_CHUNK"), [], `${why}: a chunk was pulled`);
    }
    assert.equal(askedAsks, answers.length, "control: every ask reached the source once");
    // Control: a well-formed answer through the same source reads the table, masked, and pulls its chunks.
    const good = createFilesSource({ store, send: async () => ({ forms: FORMS }) });
    const w = makeWorld({ "a.xlsx": ent(book) }, { forms: (session) => good.secretForms(session) });
    const r = await (await w.open())("a.xlsx");
    assert.equal(cellsOf(r)[0], FAKE);
    assert.ok(w.sent.some((m) => m.type === "FILES_BOOK_CHUNK"), "control: the good answer pulled chunks");
});

// --- row 3: the pull (FILES_BOOK_CHUNK) ---

test("RED TEAM (xlsx mounts 3): FILES_BOOK_CHUNK gives null and reads no byte for any sender but the offscreen document, an unknown, used or finished ticket, and any offset but the next", T, async () => {
    const w = makeWorld({ "a.xlsx": ent(big("hello")) });
    const open = await w.open();
    const chunk = (...a) => bookChunk({ ticket: a[0], offset: a[1] }, a.length >= 3 ? a[2] : OFFSCREEN);
    const seen = [];
    const none = async (why, p) => { const n = w.fetches().length; assert.equal(await p(), null, why); assert.equal(w.fetches().length, n, `${why}: the host was fetched`); };
    const run = async (script) => {
        let scriptError;
        documentDoes = async (m) => { try { await script(m); } catch (e) { scriptError = e; } return null; };
        const r = await open("a.xlsx");
        if (scriptError) throw scriptError;
        assert.deepEqual(r, LATE);
    };
    {
        await run(async ({ ticket: t }) => {
            seen.push(t);
            const wrongSenders = [
                undefined, null, {}, { id: "ext" },
                { id: "ext", url: "chrome-extension://ext/chat.html" },
                { id: "ext", url: "chrome-extension://other/offscreen.html" },
                { id: "ext", url: "chrome-extension://ext/offscreen.html?x=1" },
                { id: "ext", url: "chrome-extension://ext/offscreen.html#x" },
                { id: "ext", url: "chrome-extension://ext/offscreen.html/" },
                { id: "ext", url: "chrome-extension://ext/offscreen.htm" },
                { id: "ext", url: "https://evil.example/offscreen.html" },
                { ...OFFSCREEN, tab: { id: 1 } },
                { ...OFFSCREEN, tab: { id: 0, url: "https://evil.example/" } },
                { tab: { id: 7, url: "https://evil.example/" }, url: "https://evil.example/" },
                { id: "other", url: OFFSCREEN.url, tab: { id: 2 } },
                { id: "ext", tab: { id: 7 }, url: "chrome-extension://ext/chat.html" },
            ];
            // guards: sw-mount-book.ts bookChunk — isOffscreenSender(sender) requires tab == null and url === chrome.runtime.getURL("offscreen.html").
            for (const from of wrongSenders) await none(`sender ${JSON.stringify(from)}`, () => chunk(t, 0, from));
            // The control: the exact offscreen sender gets the first chunk, once.
            const first = await chunk(t, 0, OFFSCREEN);
            assert.equal(Buffer.from(first, "base64").length, READ_CHUNK, "the control: the offscreen document gets the first chunk");
            await none("the same chunk again", () => chunk(t, 0));
            await none("after the used chunk ended the ticket", () => chunk(t, READ_CHUNK));
        });
        for (const bad of ["", "x", "null", "undefined", "0", "1".repeat(36), OFFSCREEN.url]) {
            await run(async ({ ticket: t }) => { seen.push(t); await none(`unknown ticket ${JSON.stringify(bad)}`, () => chunk(bad, 0)); });
        }
        await run(async ({ ticket: t }) => { seen.push(t); });
        await none("a ticket whose request was answered", () => chunk(seen.at(-1), 0));
        await run(async ({ ticket: t }) => {
            seen.push(t);
            for (const at of [0, READ_CHUNK, READ_CHUNK * 2]) assert.ok(await chunk(t, at), `chunk ${at}`);
            await none("after the last chunk", () => chunk(t, 0));
            await none("past the last chunk", () => chunk(t, READ_CHUNK * 3));
        });
        // guards: sw-mount-book.ts bookChunk — message.offset !== t.next deletes the ticket; the last chunk (t.next >= t.size) deletes it.
        for (const at of [READ_CHUNK, "0", "1", -1, -READ_CHUNK, READ_CHUNK + 1, READ_CHUNK * 2, NaN, Infinity, null, undefined, {}, []]) {
            await run(async ({ ticket: t }) => {
                seen.push(t);
                await none(`offset ${typeof at === "string" ? JSON.stringify(at) : String(at)}`, () => chunk(t, at));
                await none("then the first offset", () => chunk(t, 0));
            });
        }
        await run(async ({ ticket: t }) => {
            seen.push(t);
            assert.ok(await chunk(t, 0));
            await none("a repeated first offset", () => chunk(t, 0));
            await none("then the second offset", () => chunk(t, READ_CHUNK));
        });
        assert.equal(new Set(seen).size, seen.length, "a distinct ticket for each request");
        assert.equal(Object.keys(HANDLE_MAP).some((k) => k.startsWith("FILES_BOOK")), false, "no page-started map entry names FILES_BOOK");
        assert.equal(Object.values(HANDLE_MAP).some((v) => v.type.startsWith("FILES_BOOK")), false);
        assert.equal([...PAGE_STARTED_TYPES].some((t) => t.startsWith("FILES_BOOK")), false, "no page-started type names FILES_BOOK");
    }

    // guards: sw-mount-book.ts bookChunk — a read that throws deletes the ticket, and the error's text never reaches the answer.
    let ticket2, nth = 0;
    const w2 = makeWorld({ "a.xlsx": ent(big("hello")) }, { onFetch: () => { if (++nth === 3) throw new HostError("Busy", `host detail ${ROOT}/a.xlsx ${VALUE}`); } });
    const real = documentDoes;
    documentDoes = (m) => { ticket2 = m.ticket; return real(m); };
    const r = await (await w2.open())("a.xlsx");
    assert.deepEqual(r, { fail: "unavailable", message: MOUNT_SENTENCE.busy }, "a chunk the host refuses answers with the fixed busy sentence");
    assert.equal(JSON.stringify(r).includes(VALUE), false);
    const n2 = w2.fetches().length;
    assert.equal(await bookChunk({ ticket: ticket2, offset: READ_CHUNK * 2 }, OFFSCREEN), null, "the ticket of a failed chunk is dead");
    assert.equal(w2.fetches().length, n2, "a dead ticket read a byte");
});

// --- row 4: hidden, secret, protected, .git and symlinked workbooks ---

test("RED TEAM (xlsx mounts 4): a hidden, secret, protected, .git or symlinked workbook is refused with no byte read, sheet named or not; a symlink is refused at the stat and at the fetch", T, async () => {
    const book = xlsx(`<row r="1">${text("A1", VALUE)}</row>`);
    const okBook = xlsx(`<row r="1">${text("A1", "ok")}</row>`);
    const hiddenRule = [{ id: "h", layer: "session", effect: "hide", kind: "path", source: `${ROOT}/hidden.xlsx`, pattern: `${ROOT}/hidden.xlsx` }];
    const tree = {
        "hidden.xlsx": ent(book),
        "secret.xlsx": ent(book, { secret: true }),
        "protected.xlsx": ent(book, { protected: true }),
        ".git/inside.xlsx": ent(book),
        ".Git/inside.xlsx": ent(book),
        "dir/.git/inside.xlsx": ent(book),
        "dir/.GIT/inside.xlsx": ent(book),
        "link.xlsx": ent(book, { kind: "symlink" }),
        "lnk": ent(new Uint8Array(0), { kind: "symlink" }),
        "lnk/inside.xlsx": ent(book),
        "swap.xlsx": ent(book, { fetchError: new HostError("IsSymlink", `a link: ${ROOT}/swap.xlsx`) }),
        "late-protected.xlsx": ent(book, { fetchError: new HostError("Protected", `protected: ${ROOT}/late-protected.xlsx ${VALUE}`) }),
        "ok.xlsx": ent(okBook),
        ".github/inside.xlsx": ent(okBook),
    };
    const w = makeWorld(tree, { hidden: hiddenRule });
    const get = await w.open();
    const cases = [
        ["hidden.xlsx", HIDDEN, 0, 0, "hidden by the session's rule"],
        ["secret.xlsx", HIDDEN, 1, 0, "marked secret at the stat"],
        ["protected.xlsx", PROTECTED, 1, 0, "marked protected at the stat"],
        [".git/inside.xlsx", PROTECTED, 0, 0, ".git segment"],
        [".Git/inside.xlsx", PROTECTED, 0, 0, ".Git segment in another case"],
        ["dir/.git/inside.xlsx", PROTECTED, 0, 0, "a .git segment below the top"],
        ["dir/.GIT/inside.xlsx", PROTECTED, 0, 0, "a .GIT segment below the top in another case"],
        ["link.xlsx", NOT_A_FILE, 1, 0, "a symlinked file"],
        ["lnk/inside.xlsx", NOT_A_FILE, 1, 0, "a file under a symlinked folder"],
        ["swap.xlsx", NOT_A_FILE, 1, 1, "a symlink seen only at the fetch"],
        ["late-protected.xlsx", PROTECTED, 1, 1, "protection seen only at the fetch"],
    ];
    // guards: files-mounts.ts preview refuses throughGit before any call; judged refuses a missing hide list, a hidden path, a non-file, a secret and a protected stat before reading; answer maps IsSymlink and Protected to fixed sentences.
    for (const [path, want, wantStats, wantFetches, why] of cases) {
        for (const sheet of [undefined, 0, 3]) {
            const statsBefore = w.stats(path).length, fetchesBefore = w.fetches(path).length;
            const r = await get(path, sheet);
            assert.deepEqual(r, want, `${why}, sheet ${String(sheet)}`);
            assert.equal("table" in r, false, `${why}: a table was answered`);
            assert.equal(JSON.stringify(r).includes(VALUE), false, `${why}: the value reached the refusal`);
            assert.equal(w.returned(path), 0, `${why}: a byte of the file was returned`);
            assert.equal(w.stats(path).length - statsBefore, wantStats, `${why}: stat calls`);
            assert.equal(w.fetches(path).length - fetchesBefore, wantFetches, `${why}: fetch calls`);
            assert.equal(w.asked.length, 0, `${why}: a parse was asked`);
        }
    }
    // The same path with no hide rule reads its table, and `.github` is not `.git`: the controls.
    const shown = await makeWorld(tree).open();
    assert.deepEqual(cellsOf(await shown("hidden.xlsx")), [FAKE], "control: without the rule the same workbook reads and is masked");
    assert.deepEqual(cellsOf(await get("ok.xlsx")), ["ok"], "control: a plain workbook reads");
    assert.deepEqual(cellsOf(await get(".github/inside.xlsx")), ["ok"], "control: .github is not a .git segment");
    // A hide list that cannot be read refuses before the stat, as a hidden path does.
    const blind = makeWorld({ "a.xlsx": ent(book) }, { hideEntries: async () => undefined });
    const blindGet = await blind.open();
    for (const sheet of [undefined, 0]) assert.deepEqual(await blindGet("a.xlsx", sheet), HIDDEN, `a hide list that is not known, sheet ${String(sheet)}`);
    assert.deepEqual([blind.stats().length, blind.fetches().length], [0, 0], "an unknown hide list read nothing");
});

// --- row 5: a workbook swapped or grown between chunks ---

test("RED TEAM (xlsx mounts 5): a workbook swapped or grown between chunks is read whole as the new version or refused, never as a mixed table", T, async () => {
    const two = (a, b, padLen = READ_CHUNK * 2) => xlsx(`<row r="1">${text("A1", a)}${text("B1", b)}</row>`, { "xl/media/noise.bin": noise(padLen) });
    const sameSize = (a, b) => {
        const rows = `<row r="1">${text("A1", a)}${text("B1", b)}</row>`;
        return xlsx(rows, { "xl/worksheets/sheet1.xml": { data: sheetXml(rows), store: true }, "xl/media/noise.bin": { data: noise(READ_CHUNK + 100), store: true } });
    };
    // guards: files-mounts.ts read passes the judged basis on every fetch and answer retries a ChangedSinceJudged once; mount-book-serve.ts book accepts only a full chunk of the expected length, so a mix never parses into a table.
    // (a) swapped once between chunk 0 and chunk 1: the old read is refused at the fetch, judged again, and the new version is read whole.
    {
        let done = false;
        const w = makeWorld({ "a.xlsx": ent(two("old-A", "old-B")) }, { onFetch: (a, x) => { if (a.offset === READ_CHUNK && !done) { done = true; x.swap("a.xlsx", two("new-A", "new-B")); } } });
        const r = await (await w.open())("a.xlsx");
        assert.deepEqual(cellsOf(r), ["new-A", "new-B"], "the retried read is the whole new version");
        assert.equal(JSON.stringify(r).includes("old-"), false, "a cell of the old version reached the client");
        assert.equal(w.asked.length, 1, "only the new version was parsed");
        assert.equal(w.stats().length, 2, "the file was judged twice");
    }
    // (b) swapped between the head read and the first full chunk.
    {
        let done = false;
        const w = makeWorld({ "a.xlsx": ent(two("old-A", "old-B")) }, { onFetch: (a, x) => { if (a.offset === 0 && a.length === READ_CHUNK && !done) { done = true; x.swap("a.xlsx", two("new-A", "new-B")); } } });
        const r = await (await w.open())("a.xlsx");
        assert.deepEqual(cellsOf(r), ["new-A", "new-B"]);
        assert.equal(JSON.stringify(r).includes("old-"), false);
    }
    // (c) swapped on every attempt: both attempts fail the basis check and the answer is the fixed unavailable refusal.
    {
        const w = makeWorld({ "a.xlsx": ent(two("old-A", "old-B")) }, { onFetch: (a, x) => { if (a.offset === READ_CHUNK) x.swap("a.xlsx", two("new-A", "new-B")); } });
        const r = await (await w.open())("a.xlsx");
        assert.deepEqual(r, { fail: "unavailable", message: MOUNT_SENTENCE.unavailable }, "a file swapped under every read is refused");
        assert.equal("table" in r, false);
        const text = JSON.stringify(r);
        for (const cell of ["old-A", "old-B", "new-A", "new-B"]) assert.equal(text.includes(cell), false, `a cell reached the refusal: ${cell}`);
        assert.equal(w.asked.length, 0, "a half read was parsed");
    }
    // (d) grown between chunks: the basis size changes, so the read is retried and the whole grown version is answered.
    {
        let done = false;
        const w = makeWorld({ "a.xlsx": ent(two("old-A", "old-B", READ_CHUNK * 2)) }, { onFetch: (a, x) => { if (a.offset === READ_CHUNK && !done) { done = true; x.swap("a.xlsx", two("grown-A", "grown-B", READ_CHUNK * 3)); } } });
        const r = await (await w.open())("a.xlsx");
        assert.deepEqual(cellsOf(r), ["grown-A", "grown-B"]);
        assert.equal(JSON.stringify(r).includes("old-"), false);
        assert.equal(w.tree.get("a.xlsx").data.length > READ_CHUNK * 3, true, "control: the new version is larger and takes another chunk");
        assert.equal(w.asked[0].bytes.byteLength, w.tree.get("a.xlsx").data.length, "the parse got the whole grown file");
    }
    // (e) swapped for a file of the same size and the same mtime, different ino only: the host still answers ChangedSinceJudged and the new whole version is read.
    {
        let done = false;
        const w = makeWorld({ "a.xlsx": ent(sameSize("old-A", "old-B"), { mtimeNs: "700000000000000000" }) }, { onFetch: (a, x) => { if (a.offset === READ_CHUNK && !done) { done = true; x.swap("a.xlsx", sameSize("new-A", "new-B"), { mtimeNs: "700000000000000000" }); } } });
        assert.equal(sameSize("old-A", "old-B").length, sameSize("new-A", "new-B").length, "control: the two versions have the same size");
        const r = await (await w.open())("a.xlsx");
        assert.deepEqual(cellsOf(r), ["new-A", "new-B"]);
        assert.equal(JSON.stringify(r).includes("old-"), false);
        assert.equal(w.stats().length, 2, "the inode change was noticed on the same size and time");
    }
});

// --- row 6: a forged or other session's token, a hub client, and a run, tool or page sending a sheet with a mount ---

test("RED TEAM (xlsx mounts 6): a forged or other session's token, a hub client, and a run, ml.fs, tool or page sending a sheet with a mount .xlsx are refused before the host is called; the person's own request reaches the mounts layer with its sheet", T, async () => {
    const book = xlsx(`<row r="1">${text("A1", "ok")}</row>`);
    const w = makeWorld({ "a.xlsx": ent(book) });
    const tokenA = await w.tokenFor(HASH), tokenB = await w.tokenFor(OTHER_HASH);
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    for (const h of [HASH, OTHER_HASH]) {
        index.ingest({ kind: "agent", id: h, ts: 1, save: false, session: { hash: h, turn: 0 }, task: "t", model: "m", maxSteps: 3, config: null }, { tabId: 1, trusted: true });
    }
    const previews = [];
    const run = createCommandHandler({
        runtime: "local", index, ownsRuntime: undefined,
        previewFile: async (...a) => { previews.push(["file", ...a]); return { ok: { size: 0, read: 0, stopped: false } }; },
        panelMounts: { preview: (...a) => { previews.push(["mount", ...a]); return w.pm.preview(...a); } },
    });
    const cmd = (more = {}) => ({ type: "files.preview", session: { runtime: "local", hash: HASH }, path: "a.xlsx", mount: tokenA, max: FILE_PREVIEW_MAX, ...more });
    const refused = async (why, command, from, want) => {
        const r = await run(command, from);
        assert.deepEqual(r, { ok: false, error: { code: want.code, message: want.message } }, why);
        assert.equal(JSON.stringify(r).includes(tokenA) || JSON.stringify(r).includes(tokenB), false, `${why}: a token echoed`);
        assert.equal(JSON.stringify(r).includes(VALUE), false, `${why}: the value echoed`);
    };
    // A forged token, the other session's token and a token of another root: invalid, before the mounts layer or the host.
    // guards: session-commands.ts files.preview calls panelMounts.preview; files-mounts.ts find requires the token's record to hold this session's hash.
    for (const token of ["T0K-forged", tokenA + "x", tokenA.slice(0, -1), tokenB]) {
        for (const more of [{ mount: token, sheet: 0 }, { mount: token }, { mount: token, sheet: 1 }]) {
            await refused(`token ${token} ${JSON.stringify(more)}`, cmd(more), { via: "this browser" }, { code: "invalid", message: MOUNT_SENTENCE.unknown });
        }
    }
    assert.equal(w.calls.length, 0, "a refused token reached the host");
    assert.equal(previews.length, 12, "each refused token reached the mounts layer once, which refused it by its hash");
    previews.length = 0;
    // A hub client is refused before any dep, with or without a sheet. (X8 holds the same sender; this is the mount .xlsx.)
    for (const from of [{ via: "hub", scopes: ["view"] }, { via: "hub", scopes: ["view", "drive"] }, { via: "hub" }]) {
        for (const more of [{ sheet: 0 }, {}]) {
            await refused(`hub ${JSON.stringify(from)} ${JSON.stringify(more)}`, cmd(more), from, { code: "unsupported", message: PREVIEW_SENTENCE.hub });
        }
    }
    assert.deepEqual([w.calls.length, previews.length], [0, 0], "a hub client reached the mount layer or the host");
    // A run, ml.fs, tool, page or empty sender carrying this session's own token, `.xlsx` and a sheet is refused before the mounts layer and the host. (R11 holds the token refusal on a .png; here it is a mount .xlsx with a sheet.)
    for (const from of [{ via: "run" }, { via: "ml.fs" }, { via: "tool" }, { via: "page" }, {}]) {
        for (const more of [{ sheet: 0 }, {}]) {
            await refused(`${JSON.stringify(from)} ${JSON.stringify(more)}`, cmd(more), from, { code: "unsupported", message: PREVIEW_SENTENCE.hub });
        }
    }
    assert.deepEqual([w.calls.length, previews.length], [0, 0], "another origin reached the mount layer or the host with a sheet and a mount");
    // An invalid sheet with a mount .xlsx is refused before the mounts layer and the host.
    // guards: session-commands.ts files.preview checks isPreviewSheet before the mount branch.
    for (const sheet of [-1, 0.5, NaN, Infinity, "0", null, {}, [], true]) {
        await refused(`sheet ${String(sheet)}`, cmd({ sheet }), { via: "this browser" }, { code: "invalid", message: PREVIEW_SENTENCE.sheet });
    }
    assert.deepEqual([w.calls.length, previews.length], [0, 0], "a refused sheet reached the mount layer or the host");
    // Control: the person's own request with the token, a sheet and the mount .xlsx reaches the mounts layer with its sheet and reads the table.
    const r = await run(cmd({ sheet: 0 }), { via: "this browser" });
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 240));
    assert.deepEqual(r.data.table.rows[0].cells, ["ok"]);
    assert.deepEqual(previews, [["mount", HASH, tokenA, "a.xlsx", FILE_PREVIEW_MAX, 0]], "the mounts layer got the hash, token, path, bound and sheet");
    assert.ok(w.fetches("a.xlsx").length > 0, "control: the accepted request fetched the host");
});

// --- row 7: a host that stalls ---

test("RED TEAM (xlsx mounts 7): a host that stalls at the head read or inside a chunk ends the preview at the deadline, fetches nothing more, and leaves the next preview working while the stalled read is still pending", T, async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1e12 });
    try {
        for (const where of ["head", "chunk"]) {
            let stallPath = "a.xlsx", release;
            const book = (cell) => big(cell);
            const w = makeWorld({ "a.xlsx": ent(book("first")), "b.xlsx": ent(book("second")) }, {
                onFetch: (a) => {
                    const hit = where === "head" ? (a.offset === 0 && a.length === 4) : a.offset === READ_CHUNK;
                    if (a.path !== stallPath || !hit) return;
                    return new Promise((r) => { release = r; });
                },
            });
            const open = await w.open();
            let ticket;
            const real = documentDoes;
            documentDoes = (m) => { ticket = m.ticket; return real(m); };
            let answer = "pending";
            void open("a.xlsx").then((r) => { answer = r; });
            await tick();
            mock.timers.tick(PREVIEW_READ_TIMEOUT_MS - 1);
            await tick();
            assert.equal(answer, "pending", `${where}: answered before the deadline`);
            mock.timers.tick(1);
            await tick();
            // guards: files-mounts.ts workbook — the deadline timer aborts the signal, gone rejects every raced wait, and finally clears and aborts.
            assert.deepEqual(answer, LATE, `${where}: the answer at the deadline`);
            const stalledTicket = ticket;
            const n = w.fetches().length;
            mock.timers.tick(PREVIEW_READ_TIMEOUT_MS * 2);
            await tick();
            assert.equal(w.fetches().length, n, `${where}: a fetch after the deadline`);
            if (where === "chunk") {
                assert.equal(typeof stalledTicket, "string", "control: the stalled chunk had a ticket");
                assert.equal(await bookChunk({ ticket: stalledTicket, offset: READ_CHUNK * 2 }, OFFSCREEN), null, "the stalled request's ticket is dead at the deadline");
                assert.equal(w.fetches().length, n, "the dead ticket read a byte");
            } else {
                assert.equal(stalledTicket, undefined, "the head stall never got as far as a ticket");
            }
            // The next preview works while the stalled host call is still pending: every place was given back.
            stallPath = "none";
            const second = await open("b.xlsx");
            assert.equal(cellsOf(second)[0], "second", `${where}: the next preview after the stall`);
            const n2 = w.fetches().length;
            release?.();
            await tick();
            assert.deepEqual(answer, LATE, `${where}: the stalled preview stays unavailable`);
            assert.equal(w.fetches().length, n2, `${where}: a fetch after the stalled call was released`);
        }
    } finally { mock.timers.reset(); }
});

// --- row 8: no refusal echoes the path, the file, the ticket or a host message ---

test("RED TEAM (xlsx mounts 8): no refusal echoes the path, the file, the ticket or a host message, and the messages to the offscreen document carry no path, file name or value", T, async () => {
    const ALLOWED = new Set([...Object.values(PREVIEW_SENTENCE), ...Object.values(MOUNT_SENTENCE), ...Object.values(THUMB_SENTENCE)]);
    const NAME = "secret-name.xlsx", ECHO = "host-internal-detail";
    const markers = (w) => [ROOT, NAME, VALUE, ECHO, "EACCES", ...new Set(w.sent.filter((m) => m.type === "FILES_BOOK").map((m) => m.ticket))];
    const refuse = (r, marks, why) => {
        assert.equal(typeof r?.fail, "string", `${why}: not a refusal: ${JSON.stringify(r)}`);
        assert.deepEqual(Object.keys(r).sort(), ["fail", "message"], `${why}: a refusal with another field: ${JSON.stringify(r)}`);
        assert.equal("table" in r, false, `${why}: a table`);
        assert.ok(ALLOWED.has(r.message), `${why}: message ${JSON.stringify(r.message)} is not a fixed sentence`);
        const text = JSON.stringify(r);
        for (const m of marks) if (m) assert.equal(text.includes(m), false, `${why}: echoed ${JSON.stringify(m)}: ${text}`);
    };
    const book = big(VALUE);
    // (a) Every host error code at the head fetch, with the path, file name, value and a host phrase in its message.
    // guards: files-mounts.ts answer maps each host error to a fixed sentence; no byte, path or host message reaches the answer.
    for (const code of ["Busy", "EACCES", "Protected", "IsSymlink", "IsDirectory", "NotADirectory", "NotFound", "UnknownMount", "MountReplaced", "ChangedSinceJudged", "EFBIG", "Failed", "Disconnected", "BadRequest"]) {
        const w = makeWorld({ [NAME]: ent(book) }, { onFetch: (a, x) => { throw new HostError(code, `${ECHO} ${ROOT}/${a.path} ${VALUE}`); } });
        const get = await w.open();
        for (const sheet of [undefined, 0]) {
            const r = await get(NAME, sheet);
            refuse(r, markers(w), `host ${code}, sheet ${String(sheet)}`);
        }
    }
    // (b) A host error at a chunk, with a live ticket, an echo in its message: the refusal holds neither the echo nor the ticket.
    {
        let nth = 0;
        const w = makeWorld({ [NAME]: ent(book) }, { onFetch: () => { if (++nth === 3) throw new HostError("Busy", `${ECHO} ${ROOT}/${NAME} ${VALUE} EACCES`); } });
        const r = await (await w.open())(NAME);
        refuse(r, markers(w), "a host error inside a chunk");
        assert.ok(w.sent.some((m) => m.type === "FILES_BOOK_CHUNK"), "control: chunks were pulled before the error");
    }
    // (c) A workbook whose parts are refused or unread, a named sheet past the last, a sheet on a file that is no zip, and
    // one over the size bound: each is a fixed refusal or the binary answer, never containing the file's text.
    {
        const badZip = makeWorld({ [NAME]: ent(xlsx("<row r='0'/>")) });
        const r1 = await (await badZip.open())(NAME, 0);
        assert.deepEqual(r1, NO_SHEET, "a refused workbook with a sheet");
        refuse(r1, markers(badZip), "refused workbook, sheet named");
        const unread = makeWorld({ [NAME]: ent(xlsx("<row r='1'><foo/></row>")) });
        const r2 = await (await unread.open())(NAME);
        assert.deepEqual(r2, { fail: "unsupported", message: PREVIEW_SENTENCE.sheetUnread }, "an unread workbook");
        refuse(r2, markers(unread), "unread workbook");
        const past = makeWorld({ [NAME]: ent(xlsx(`<row r="1">${text("A1", "one")}</row>`)) });
        const r3 = await (await past.open())(NAME, 2);
        assert.deepEqual(r3, NO_SHEET, "a sheet past the last");
        refuse(r3, markers(past), "sheet past the last");
        const txt = makeWorld({ [NAME]: ent(Buffer.from(`plain text ${VALUE} ${ROOT}/${NAME}`)) });
        const r4 = await (await txt.open())(NAME, 0);
        assert.deepEqual(r4, NO_SHEET, "a sheet named on a non-zip .xlsx");
        refuse(r4, markers(txt), "non-zip with a sheet");
        const over = new Uint8Array(XLSX_BOUNDS.file + 1);
        over.set(xlsx(""));
        const bigWorld = makeWorld({ [NAME]: ent(over) });
        const r5 = await (await bigWorld.open())(NAME, 0);
        assert.deepEqual(r5, NO_SHEET, "a sheet named on a workbook over the bound");
        refuse(r5, markers(bigWorld), "over-bound workbook with a sheet");
    }
    // (d) The token-layer and hide refusals echo nothing either.
    {
        const w = makeWorld({ [NAME]: ent(book) });
        const get = await w.open();
        refuse(await w.pm.preview(HASH, "T0K-forged", NAME, 0), markers(w), "forged token");
        refuse(await get(".git/" + NAME), markers(w), ".git path");
        refuse(await get("absent.xlsx"), markers(w), "absent file");
    }
    // (e) What is sent to the offscreen document, and what the offscreen document is asked for, carries no path, file
    // name, value or host text; the ticket is the only name it holds.
    {
        const w = makeWorld({ [NAME]: ent(book) });
        const r = await (await w.open())(NAME);
        assert.equal(cellsOf(r)[0], FAKE, "control: the workbook read as a table");
        const messages = w.sent;
        assert.ok(messages.some((m) => m.type === "FILES_BOOK") && messages.some((m) => m.type === "FILES_BOOK_CHUNK"), "control: both message kinds were sent");
        for (const m of messages) {
            const text = JSON.stringify(m);
            for (const leak of [ROOT, NAME, VALUE, FAKE, ECHO, "EACCES"]) assert.equal(text.includes(leak), false, `a message to the offscreen document held ${leak}: ${text}`);
        }
    }
});
