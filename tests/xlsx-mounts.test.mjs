// xlsx-mounts.test.mjs — a workbook in a folder on disk: PanelMounts over a fake host, the worker's tickets, the offscreen document's pull and the real reader, joined by a recorded chrome.runtime.sendMessage (XLSX_PREVIEW.md, "A file in a folder on disk").
import { test, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PanelMounts } from "../src/session/files-mounts.ts";
import { filesPreviewServer, PREVIEW_QUEUE_MAX, PREVIEW_READ_TIMEOUT_MS } from "../src/session/files-preview-serve.ts";
import { mountBookServer } from "../src/session/mount-book-serve.ts";
import { PREVIEW_SENTENCE } from "../src/session/files-preview.ts";
import { XLSX_BOUNDS } from "../src/session/xlsx-wire.ts";
import { readWorkbook } from "../src/session/xlsx-read.ts";
import { HostError, READ_CHUNK } from "../src/shell/host-protocol.ts";
import { HANDLE_MAP } from "../src/page-relay.ts";
import { RangedReader } from "../src/session/ranged-reader.ts";
import { bookXml, relsXml, sheetXml, xlsx } from "./fixtures/xlsx-file.mjs";

const HASH = "c0de0001", ROOT = "/w/work", MAX = 262_144;
const OFFSCREEN = { id: "ext", url: "chrome-extension://ext/offscreen.html" };
const VALUE = "QWZXJKVBPLMN", FAKE = "RDCTabcdefgh";
const FORMS = [{ name: "K", index: 0, find: VALUE, fake: FAKE }];
const LATE = { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable }, NO_SHEET = { fail: "invalid", message: PREVIEW_SENTENCE.sheet };
const text = (ref, t) => `<c r="${ref}" t="inlineStr"><is><t>${t}</t></is></c>`;
const tick = async (n = 40) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const b64 = (b) => Buffer.from(b).toString("base64");

let sent, documentDoes;   // every message by sendMessage, and what the offscreen document does with an ask
globalThis.chrome = {
    offscreen: { hasDocument: async () => true },
    runtime: { getURL: (p) => `chrome-extension://ext/${p}`, sendMessage: async (m) => { sent.push(m); return m.type === "FILES_BOOK" ? documentDoes(m) : undefined; } },
};
const { mountBook, bookChunk } = await import("../src/sw/sw-mount-book.ts");
beforeEach(() => { sent = []; });

/** PanelMounts over `files`, its document reading with the real reader; `onFetch` may change the files, stall or throw, and `onStat` stall. */
async function world(files, { forms = async () => FORMS, onFetch, onStat, parse, hidden = [] } = {}) {
    const calls = [], asked = [], version = {};
    const basis = (p) => ({ dev: "1", ino: "7", size: files[p].length, mtimeNs: String(10n ** 18n + BigInt(version[p] ?? 0) * 1_000_000n) });
    const w = { calls, asked, files, change: (p, bytes) => { files[p] = bytes; version[p] = (version[p] ?? 0) + 1; }, fetches: () => calls.filter((c) => c.call === "fetch") };
    const client = {
        isClosed: false,
        mount: async (a) => { calls.push({ call: "mount" }); return { id: "m1", path: a.path }; },
        unmount: async () => ({}),
        stat: async (_s, _m, path) => { calls.push({ call: "stat", path }); await onStat?.(path); return { kind: "file", exists: !!files[path], secret: false, protected: false, basis: basis(path) }; },
        fetch: async (a) => {
            calls.push({ call: "fetch", path: a.path, offset: a.offset, length: a.length });
            await onFetch?.(a, w);
            if (JSON.stringify(a.basis) !== JSON.stringify(basis(a.path))) throw new HostError("ChangedSinceJudged", `changed: ${ROOT}/${a.path}`);
            const d = files[a.path], chunk = d.subarray(a.offset, a.offset + a.length);
            return { eof: a.offset + chunk.length >= d.length, data: { $bytes: b64(chunk) } };
        },
    };
    const server = mountBookServer({
        forms,
        parse: parse ?? (async (req) => { asked.push(req); return readWorkbook(new Uint8Array(req.bytes), req.sheet, req.over); }),
        pull: async (ticket, offset) => { const m = { type: "FILES_BOOK_CHUNK", ticket, offset }; sent.push(m); return bookChunk(m, OFFSCREEN); },
    });
    documentDoes = (m) => server.book(m);
    const pm = new PanelMounts({
        host: async () => ({ client, roots: [{ given: ROOT, path: ROOT }] }), hold: (fn) => fn(), stamp: (h) => h,
        hideEntries: async () => hidden, mask: async (t) => t, draw: async () => { throw new Error("no draw"); }, book: mountBook,
    });
    const [{ token }] = await pm.roots(HASH);
    return Object.assign(w, { get: (path, sheet) => pm.preview(HASH, token, path, MAX, sheet) });
}

/** A workbook whose bytes take several chunks: an entry of noise beside a sheet of one cell. */
const noise = (n) => { let x = 1; return Uint8Array.from({ length: n }, () => (x = (x * 48271) % 2147483647) & 255); };
const big = (cell = "hello") => xlsx(`<row r="1">${text("A1", cell)}</row>`, { "xl/media/noise.bin": noise(READ_CHUNK * 2) });
const first = (r) => { assert.ok(r.ok?.table, JSON.stringify(r).slice(0, 200)); return r.ok.table.rows[0].cells[0]; };

// --- what is answered ---

/** The shelf's answer for the same bytes, through its own reader and byte mask. */
async function shelf(name, bytes) {
    const reader = new RangedReader({ hidden: () => false, now: () => 1, source: { attached: async () => [{ handle: "h", name, key: "k", bytes: bytes.length, sha256: "s", attachedMs: 1 }], blob: async () => new Blob([bytes]), secretForms: async () => FORMS } });
    return filesPreviewServer({ open: () => reader.openChannel("files", { formsOnce: true }), forms: async () => FORMS, parse: async (q) => readWorkbook(new Uint8Array(q.bytes), q.sheet, q.over) }).preview(HASH, `attached/h/${name}`);
}

test("each fixture workbook answers from a folder exactly what it answers from the shelf", async () => {
    const dir = new URL("./fixtures/xlsx/", import.meta.url), names = readdirSync(dir).filter((n) => n.endsWith(".xlsx"));
    assert.ok(names.length >= 3);
    for (const name of names) {
        const bytes = new Uint8Array(readFileSync(new URL(name, dir)));
        const got = await (await world({ [name]: bytes })).get(name);
        assert.ok(got.ok?.table, name);
        assert.deepEqual(got, await shelf(name, bytes), name);
    }
});

test("a sheet is chosen by its number, and one past the last is refused", async () => {
    const w = await world({ "a.XLSX": xlsx(`<row r="1">${text("A1", "one")}</row>`, {
        "xl/workbook.xml": bookXml([["S1", "rId1"], ["S2", "rId4"]]),
        "xl/_rels/workbook.xml.rels": relsXml(["rId1", "worksheet", "worksheets/sheet1.xml"], ["rId4", "worksheet", "worksheets/sheet2.xml"]),
        "xl/worksheets/sheet2.xml": sheetXml(`<row r="1">${text("A1", "two")}</row>`),
    }) });
    assert.equal(first(await w.get("a.XLSX")), "one");
    const r = await w.get("a.XLSX", 1);
    assert.deepEqual([first(r), r.ok.table.sheet, r.ok.table.sheets], ["two", 1, [{ name: "S1" }, { name: "S2" }]]);
    assert.deepEqual(await w.get("a.XLSX", 2), NO_SHEET);
});

test("a file that is no workbook we read keeps its answer, and naming a sheet of it is refused", async () => {
    const zip = xlsx(""), broken = xlsx("<row r='0'/>"), pk = Uint8Array.from([0x50, 0x4b, 3, 4, 0, 0, 1]);
    const w = await world({ "a.txt": Buffer.from("text"), "t.xlsx": Buffer.from("text"), "zip.xlsm": zip, "broken.xlsx": broken, "pk.xlsx": pk, "none.xlsx": new Uint8Array(0) });
    const kept = { "a.txt": { size: 4, text: "text", read: 4, stopped: false }, "t.xlsx": { size: 4, text: "text", read: 4, stopped: false }, "none.xlsx": { size: 0, text: "", read: 0, stopped: false } };
    for (const n of ["zip.xlsm", "broken.xlsx", "pk.xlsx"]) kept[n] = { size: w.files[n].length, read: w.files[n].length, stopped: false };
    for (const [name, ok] of Object.entries(kept)) {
        assert.deepEqual(await w.get(name), { ok }, name);
        assert.deepEqual(await w.get(name, 0), NO_SHEET, `${name}, a sheet named`);
    }
    assert.equal(w.asked.length, 4, "only the two that start as a zip and are named .xlsx were parsed");
    assert.deepEqual(await (await world({ "u.xlsx": xlsx("<row r='1'><foo/></row>") })).get("u.xlsx"), { fail: "unsupported", message: PREVIEW_SENTENCE.sheetUnread });
});

test("a workbook over the bound has no byte read past its first four", async () => {
    const over = new Uint8Array(XLSX_BOUNDS.file + 1); over.set(xlsx(""));
    const w = await world({ "a.xlsx": over });
    assert.deepEqual(await w.get("a.xlsx"), { ok: { size: over.length, read: 4, stopped: true } });
    assert.deepEqual(await w.get("a.xlsx", 0), NO_SHEET);
    assert.deepEqual(w.fetches().map((c) => [c.offset, c.length]), [[0, 4], [0, 4]]);
    assert.deepEqual(sent, []);
});

test("a hidden workbook is refused with no stat and no byte read, a sheet named or not", async () => {
    const w = await world({ "a.xlsx": xlsx("") }, { hidden: [{ id: "h", layer: "session", effect: "hide", kind: "path", source: `${ROOT}/a.xlsx`, pattern: `${ROOT}/a.xlsx` }] });
    for (const sheet of [undefined, 0]) assert.equal((await w.get("a.xlsx", sheet)).fail, "forbidden");
    assert.deepEqual(w.calls.filter((c) => c.call !== "mount"), []);
});

// --- the mask ---

test("a registered value reads as the session's stand-in, also in a part stored as it is, which the shelf cannot open", async () => {
    const rows = `<row r="1">${text("A1", `key ${VALUE}`)}</row>`;
    for (const [book, opens] of [[xlsx(rows), true], [xlsx(rows, { "xl/worksheets/sheet1.xml": { data: sheetXml(rows), store: true } }), false]]) {
        const r = await (await world({ "a.xlsx": book })).get("a.xlsx"), there = await shelf("a.xlsx", book);
        assert.equal(first(r), `key ${FAKE}`);
        assert.ok(!JSON.stringify(r).includes(VALUE));
        assert.equal(!!there.ok.table, opens, "the shelf's byte mask breaks the CRC of a part stored as it is");
    }
});

test("forms that cannot be read refuse the workbook, with no chunk of it asked for", async () => {
    const w = await world({ "a.xlsx": big(VALUE) }, { forms: async () => { throw new Error(VALUE); } });
    assert.deepEqual(await w.get("a.xlsx"), LATE);
    assert.deepEqual(w.fetches().map((c) => c.length), [4]);
    assert.equal(w.asked.length, 0);
});

// --- the pull and its ticket ---

test("no message holds a byte of the workbook, which the pull delivered whole", async () => {
    const book = big(), w = await world({ "a.xlsx": book });
    assert.equal(first(await w.get("a.xlsx")), "hello");
    assert.deepEqual(Buffer.from(w.asked[0].bytes), Buffer.from(book), "the control: the reader got the file");
    const pulls = sent.filter((m) => m.type === "FILES_BOOK_CHUNK");
    assert.deepEqual(pulls.map((m) => m.offset), [0, READ_CHUNK, READ_CHUNK * 2]);
    assert.equal(sent.length, 4);
    const shape = { FILES_BOOK: ["ms", "session", "size", "ticket", "type"], FILES_BOOK_CHUNK: ["offset", "ticket", "type"] };
    for (const m of sent) {
        assert.deepEqual(Object.keys(m).sort(), shape[m.type]);
        for (const v of Object.values(m)) assert.ok(typeof v === "number" || (typeof v === "string" && v.length <= 36), "a short field");
        for (let at = 0; at < book.length; at += READ_CHUNK) assert.ok(!JSON.stringify(m).includes(b64(book.subarray(at, at + 12))));
        assert.ok(!JSON.stringify(m).includes("a.xlsx") && !JSON.stringify(m).includes(ROOT));
    }
});

test("a ticket gives each chunk once, in order, to the offscreen document only; anything else reads nothing", async () => {
    const w = await world({ "a.xlsx": big() }), chunk = (ticket, offset, from = OFFSCREEN) => bookChunk({ ticket, offset }, from);
    const seen = [], none = async (why, p) => { const n = w.fetches().length; assert.equal(await p(), null, why); assert.equal(w.fetches().length, n, `${why}: no fetch`); };
    const run = async (script) => { documentDoes = async (m) => { await script(m); return null; }; assert.deepEqual(await w.get("a.xlsx"), LATE); };
    await run(async ({ ticket: t }) => {
        seen.push(t);
        for (const from of [undefined, {}, { id: "ext", url: "chrome-extension://ext/chat.html" }, { ...OFFSCREEN, tab: { id: 1 } }, { id: "ext" }]) await none(`sender ${JSON.stringify(from)}`, () => bookChunk({ ticket: t, offset: 0 }, from));
        for (const bad of ["", "x", undefined, null, 1, {}]) await none(`ticket ${bad}`, () => chunk(bad, 0));
        assert.equal(Buffer.from(await chunk(t, 0), "base64").length, READ_CHUNK, "the control: the ticket still gives its first chunk");
        await none("the same chunk again", () => chunk(t, 0));
        await none("a wrong offset ended it", () => chunk(t, READ_CHUNK));
    });
    for (const at of [READ_CHUNK, "0", -1, undefined, NaN]) await run(async ({ ticket: t }) => { seen.push(t); await none(`offset ${at}`, () => chunk(t, at)); await none("then the first", () => chunk(t, 0)); });
    await run(async ({ ticket: t }) => {
        seen.push(t);
        for (const at of [0, READ_CHUNK, READ_CHUNK * 2]) assert.ok(await chunk(t, at));
        await none("after the last chunk", () => chunk(t, 0));
    });
    await run(async ({ ticket: t }) => { seen.push(t); });
    await none("after its request was answered", () => chunk(seen.at(-1), 0));
    assert.equal(new Set(seen).size, seen.length, "a ticket each");
    assert.equal(Object.keys(HANDLE_MAP).some((k) => k.startsWith("FILES_BOOK")), false, "no page can send either message");
    assert.equal(Object.values(HANDLE_MAP).some((v) => v.type.startsWith("FILES_BOOK")), false);
});

test("a chunk the host refuses ends the ticket", async () => {
    let t;
    const w = await world({ "a.xlsx": big() }, { onFetch: (a) => { if (a.offset === READ_CHUNK) throw new HostError("Busy", `${ROOT} busy`); } });
    const real = documentDoes; documentDoes = (m) => { t = m.ticket; return real(m); };
    const r = await w.get("a.xlsx");
    assert.equal(r.fail, "unavailable");
    assert.ok(!r.message.includes(ROOT));
    const n = w.fetches().length;
    assert.equal(await bookChunk({ ticket: t, offset: READ_CHUNK * 2 }, OFFSCREEN), null);
    assert.equal(w.fetches().length, n);
});

test("a chunk the host refuses ends the ticket while its request is still open", async () => {
    const w = await world({ "a.xlsx": big() }, { onFetch: (a) => { if (a.offset === READ_CHUNK) throw new HostError("Busy", "busy"); } });
    const got = [];
    documentDoes = async ({ ticket }) => {
        for (const at of [0, READ_CHUNK, READ_CHUNK * 2]) got.push([!!await bookChunk({ ticket, offset: at }, OFFSCREEN), w.fetches().at(-1).offset]);
        return null;
    };
    assert.equal((await w.get("a.xlsx")).fail, "unavailable");
    assert.deepEqual(got, [[true, 0], [false, READ_CHUNK], [false, READ_CHUNK]], "the offset after the refused one was not fetched");
});

test("a file changed between chunks is judged again once and read as one version; changed twice it is refused", async () => {
    let changes = 1;
    const w = await world({ "a.xlsx": big("old") }, { onFetch: (a, x) => { if (a.offset === READ_CHUNK && changes-- > 0) x.change("a.xlsx", big("new")); } });
    assert.equal(first(await w.get("a.xlsx")), "new");
    assert.equal(w.calls.filter((c) => c.call === "stat").length, 2);
    assert.equal(w.asked.length, 1, "nothing of the first version was parsed");
    changes = 9;
    assert.equal((await w.get("a.xlsx")).fail, "unavailable");
    assert.equal(w.calls.filter((c) => c.call === "stat").length, 4);
});

// --- one at a time, and the deadline ---

test("one workbook is read at a time, eight wait, and one more is told to try again with no host call", async () => {
    let go, running = 0, most = 0;
    const held = new Promise((r) => { go = r; });
    const w = await world({ "a.xlsx": xlsx("") }, { parse: async () => { most = Math.max(most, ++running); await held; running--; return { none: "refused" }; } });
    const all = Array.from({ length: PREVIEW_QUEUE_MAX + 1 }, () => w.get("a.xlsx"));
    await tick();
    const before = w.calls.length;
    assert.equal(w.calls.filter((c) => c.call === "stat").length, 1, "those that wait asked the host nothing");
    assert.deepEqual(await w.get("a.xlsx"), { fail: "unavailable", message: PREVIEW_SENTENCE.busy });
    assert.equal(w.calls.length, before);
    go();
    for (const r of await Promise.all(all)) assert.ok(r.ok);
    assert.equal(most, 1);
    assert.ok((await w.get("a.xlsx")).ok, "every place was given back");
});

test("a host that stalls ends at the deadline, for the one reading and the one waiting: no later fetch, and the next is read", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1e12 });
    try {
        let release, t;
        const stall = new Promise((r) => { release = r; });
        const w = await world({ "a.xlsx": big() }, { onFetch: (a) => a.offset === READ_CHUNK && release.held !== true ? stall : undefined });
        const real = documentDoes; documentDoes = (m) => { t = m.ticket; return real(m); };
        const answers = [];
        void w.get("a.xlsx").then((r) => answers.push(["first", r]));
        await tick();
        mock.timers.tick(4_000);
        void w.get("a.xlsx").then((r) => answers.push(["second", r]));
        await tick();
        mock.timers.tick(PREVIEW_READ_TIMEOUT_MS - 4_001);
        await tick();
        assert.deepEqual(answers, []);
        mock.timers.tick(1);
        await tick();
        assert.deepEqual(answers, [["first", LATE]]);
        // The second now runs into the same stall and ends at its own ten seconds, counted from when it was asked for.
        mock.timers.tick(3_999);
        await tick();
        assert.equal(answers.length, 1);
        mock.timers.tick(1);
        await tick();
        assert.deepEqual(answers[1], ["second", LATE]);
        const n = w.fetches().length;
        release.held = true; release();
        await tick();
        assert.equal(await bookChunk({ ticket: t, offset: READ_CHUNK * 2 }, OFFSCREEN), null, "the ticket died with the request");
        assert.equal(w.fetches().length, n, "nothing was fetched after the deadline");
        assert.equal(first(await w.get("a.xlsx")), "hello");
    } finally { mock.timers.reset(); }
});

test("a host that stalls while it judges the file, and answers after the deadline, has no byte asked of it", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1e12 });
    try {
        let release;
        const stall = new Promise((r) => { release = r; });
        const w = await world({ "a.xlsx": big() }, { onStat: () => stall });
        let answer;
        void w.get("a.xlsx").then((r) => { answer = r; });
        await tick();
        assert.equal(w.calls.filter((c) => c.call === "stat").length, 1, "the control: the stat is what stalls");
        mock.timers.tick(PREVIEW_READ_TIMEOUT_MS);
        await tick();
        assert.deepEqual(answer, LATE);
        release();
        await tick();
        assert.deepEqual(w.fetches(), []);
        assert.equal(first(await w.get("a.xlsx")), "hello", "the control: with the host answering, the same file is read");
    } finally { mock.timers.reset(); }
});

test("four workbooks the host never answers give back their places: a text file beside them is previewed", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1e12 });
    try {
        const w = await world({ "a.xlsx": big(), "a.txt": Buffer.from("text") }, { onFetch: (a) => a.path === "a.xlsx" ? new Promise(() => {}) : undefined });
        for (let i = 1; i <= 4; i++) {
            let answer;
            void w.get("a.xlsx").then((r) => { answer = r; });
            await tick();
            assert.equal(w.fetches().length, i, "its read reached the host, and is never answered");
            mock.timers.tick(PREVIEW_READ_TIMEOUT_MS);
            await tick();
            assert.deepEqual(answer, LATE);
        }
        let beside;
        void w.get("a.txt").then((r) => { beside = r; });
        await tick();
        assert.deepEqual(beside, { ok: { size: 4, text: "text", read: 4, stopped: false } });
    } finally { mock.timers.reset(); }
});
