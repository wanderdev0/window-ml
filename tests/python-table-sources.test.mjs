// python-table-sources.test.mjs — how an `ml.table` source string becomes a table, on the page (ml-python.ts `_hoistTable`,
// what a page-started cell's literals are read with) and in the worker (worker-tools.ts `workerTableRead`, what a run's cell
// reads at the call): a path on the page's site is the URL fetch_url read there, looked up in the fetch cache (which stays
// the gate: nothing is fetched here); a /files path and an @file: pointer are the run's files, read by its reader.
import test from "node:test";
import assert from "node:assert";

const { _hoistTable } = await import("../src/ml/ml-python.ts");
const { mlFetchCache } = await import("../src/ml/ml-fetch-cache.ts");

const onPage = (href) => { globalThis.location = new URL(href); };
const cacheCsv = (url) => mlFetchCache.set(url, { ok: true, url, type: "csv", table: { columns: ["amount"], rows: [[1], [2]] } });

// --- a path on this page's site ---

test("a path ('/sales.csv', './sales.csv') loads the table fetch_url read at that URL on the page's site", async (t) => {
    t.after(() => { delete globalThis.location; });
    onPage("http://site.test/step3");
    cacheCsv("http://site.test/sales.csv");
    for (const src of ["/sales.csv", "./sales.csv"]) {
        const loaded = await _hoistTable.call({}, src);
        assert.equal(loaded.source.kind, "fetch", src);
        assert.deepEqual(loaded.data.rows, [[1], [2]], src);
    }
});

test("a path the page never fetched is refused from the cache, never fetched or read as a selector", async (t) => {
    t.after(() => { delete globalThis.location; });
    onPage("http://site.test/step3");
    await assert.rejects(_hoistTable.call({}, "/never.csv"), (e) => /"http:\/\/site\.test\/never\.csv" is not in this page's fetch cache/.test(e.message) && !/CSS selector/.test(e.message));
});

test("off a web page (an extension page) a path is not resolved against it", async (t) => {
    t.after(() => { delete globalThis.location; });
    onPage("chrome-extension://abcdef/chat.html");
    cacheCsv("chrome-extension://abcdef/sales.csv");
    await assert.rejects(_hoistTable.call({ _queryAll: () => [] }, "/sales.csv"), (e) => !/fetch cache/.test(e.message));
});

// --- the run's files: a /files path and an @file: pointer (worker only; ruling 107) ---

const noDeps = { file: () => ({ error: "no files" }), holds: async () => false, sheet: async () => { throw new Error("no sheet ask here"); } };

test("filesTablePath: `.` and `..` resolve inside /files/; climbing out, or naming the folder, is refused", async () => {
    const { filesTablePath } = await import("../src/sw/worker-tools.ts");
    for (const [src, want] of [
        ["/files/attached/f1/s.csv", "/files/attached/f1/s.csv"],
        ["/files/agent/./out/../s.csv", "/files/agent/s.csv"],
        ["/files//attached///f1/s.csv", "/files/attached/f1/s.csv"],
        ["/files/a/../../files/b.csv", null],
        ["/files/..", null],
        ["/files/../etc/passwd", null],
        ["/files/", null],
        ["/files", null],
        ["/files/a/..", null],
    ]) {
        if (want) assert.equal(filesTablePath(src), want, src);
        else assert.throws(() => filesTablePath(src), /climbs out of \/files\/|the \/files\/ folder, not a file/, src);
    }
});

test("workerTableRead: a /files path is a file answer for the reader, with the call's options; /filesx is not one", async () => {
    const { workerTableRead } = await import("../src/sw/worker-tools.ts");
    const ctx = { tabId: 1, tabUrl: () => "http://site.test/p", cache: new Map() };
    const a = await workerTableRead(ctx, "  /files/agent/../attached/f1/s.tsv ", { raw: true, delimiter: "\t" }, noDeps);
    assert.deepEqual(a, { source: { kind: "file", label: "/files/attached/f1/s.tsv" }, data: { kind: "file", path: "/files/attached/f1/s.tsv", raw: true, delimiter: "\t" } });
    await assert.rejects(workerTableRead(ctx, "/files/../x", {}, noDeps), /climbs out/);
    await assert.rejects(workerTableRead(ctx, "/filesx/s.csv", {}, noDeps), /not among this run's fetches/, "a site path, read from the run's fetches only");
});

test("workerTableRead: an @file: pointer is its /files/attached path; a name that climbs is refused; an unknown file says why", async () => {
    const { workerTableRead } = await import("../src/sw/worker-tools.ts");
    const ctx = { tabId: 1, tabUrl: () => "http://site.test/p", cache: new Map() };
    const files = { "@file:f1": { id: "f1", name: "sales.csv" }, "@file:f2": { id: "f2", name: "../../agent/x.csv" }, "@file:f3": { id: "f3", name: "../f1/sales.csv" } };
    const deps = { ...noDeps, file: (ref) => (files[ref] ? { file: files[ref] } : { error: `no attached file ${ref}` }) };
    assert.deepEqual(await workerTableRead(ctx, "@file:f1", {}, deps), { source: { kind: "file", label: "@file:f1" }, data: { kind: "file", path: "/files/attached/f1/sales.csv" } });
    for (const ref of ["@file:f2", "@file:f3"]) await assert.rejects(workerTableRead(ctx, ref, {}, deps), /not one it can be read under/, ref);
    await assert.rejects(workerTableRead(ctx, "@file:nope", {}, deps), /no attached file @file:nope/);
});

test("workerTableRead: a source that is not a string, empty, or past the length bound is refused before any read", async () => {
    const { workerTableRead, TABLE_SRC_MAX } = await import("../src/sw/worker-tools.ts");
    const ctx = { tabId: 1, tabUrl: () => "http://site.test/p", cache: new Map(), media: { table: async () => { throw new Error("the page was asked"); } } };
    for (const src of [3, null, ["#t"], "", "   "]) await assert.rejects(workerTableRead(ctx, src, {}, noDeps), /takes a source string/, JSON.stringify(src));
    await assert.rejects(workerTableRead(ctx, "#" + "a".repeat(TABLE_SRC_MAX), {}, noDeps), /at most \d+ characters/);
});

test("workerTableRead: a stored table's preview is read by key only when this run holds it", async () => {
    const { workerTableRead } = await import("../src/sw/worker-tools.ts");
    const ctx = { tabId: 1, tabUrl: () => "http://site.test/p", cache: new Map() };
    const meta = { id: "abc1234", kind: "table", value: "v01", table: { columns: ["a"], rows: [[1]], shape: [500, 1], truncated: true } };
    const deref = () => ({ value: "", meta });
    await assert.rejects(workerTableRead(ctx, "@tool:abc1234", {}, { ...noDeps, deref, holds: async () => false }), /not held by this run/);
    const a = await workerTableRead(ctx, "@tool:abc1234", {}, { ...noDeps, deref, holds: async (k) => k === "v01" });
    assert.deepEqual(a.data, { kind: "value", key: "v01", label: "@tool:abc1234", columns: ["a"] });
    assert.equal(a.rowCount, 500);
    await assert.rejects(workerTableRead(ctx, "@tool:abc1234", { delimiter: ";" }, { ...noDeps, deref }), /delimiter and header do not apply/);
});

// --- a path and a selector told apart: one rule, the same answer on the page and in the worker ---

test("sitePathUrl: a path starts with /, ./ or ../ and resolves on the page's origin; everything else is not one", async () => {
    const { sitePathUrl } = await import("../src/ml/ml-python.ts");
    const page = "http://site.test/a/step3";
    for (const [src, want] of [
        ["/sales.csv", "http://site.test/sales.csv"],
        ["./sales.csv", "http://site.test/a/sales.csv"],
        ["../sales.csv", "http://site.test/sales.csv"],
        ["/../../../x.csv", "http://site.test/x.csv"],          // dot segments stop at the root: never another origin
        ["/data/2024 report.csv?x=1", "http://site.test/data/2024%20report.csv?x=1"],
        ["//evil.test/x.csv", null],                            // protocol-relative: another host
        ["/\\evil.test/x.csv", null],                           // the URL parser reads `\` as `/`: off-origin, refused
        ["x.csv", null],                                        // a selector: element x, class csv
        ["sales", null], ["#sales", null], ["table#sales", null], [".sales", null], ["current", null],
        ["http://site.test/sales.csv", null],                  // already a URL: the caller's own branch
        ["", null],
    ]) assert.equal(sitePathUrl(src, page), want, src);
    assert.equal(sitePathUrl("/sales.csv", "chrome-extension://abcdef/chat.html"), null, "an extension page is not a site");
    assert.equal(sitePathUrl("/sales.csv", "about:blank"), null);
    assert.equal(sitePathUrl("/sales.csv", "not a url"), null);
});

test("the page's loader and the worker's give the same answer for the same source, path or selector", async (t) => {
    t.after(() => { delete globalThis.location; });
    const { workerTableRead } = await import("../src/sw/worker-tools.ts");
    const page = "http://site.test/a/step3";
    onPage(page);
    const fetched = "http://site.test/sales.csv";
    const table = { columns: ["amount"], rows: [[1], [2]] };
    mlFetchCache.set(fetched, { ok: true, url: fetched, type: "csv", table });
    const dom = { kind: "rows", columns: ["dom"], rows: [["x"]] };
    /** The DOM reader both hosts end at: one table under `#sales`, and a selector error for anything else. */
    const readDom = (sel) => { if (sel === "#sales") return dom; throw new Error(`"${sel}" is not a valid CSS selector`); };
    const ctx = { tabId: 1, tabUrl: () => page, cache: new Map([[fetched, { ok: true, url: fetched, type: "csv", table }]]),
        media: { table: async (sel) => ({ label: sel, data: readDom(sel) }) } };
    /** What a loader did with the source, in words the two hosts share. */
    const outcome = async (load) => {
        try {
            const r = await load();
            return `${r.source.kind}:${r.data.columns[0]}`;
        } catch (e) {
            const url = /"(https?:\/\/[^"]+)"/.exec(e.message)?.[1];
            if (/fetch cache|among this run's fetches/.test(e.message)) return `not fetched:${url}`;
            if (/CSS selector/.test(e.message)) return "selector error";
            return `other: ${e.message}`;
        }
    };
    for (const [src, want] of [
        ["/sales.csv", "fetch:amount"],
        ["../sales.csv", "fetch:amount"],
        [fetched, "fetch:amount"],
        ["./sales.csv", "not fetched:http://site.test/a/sales.csv"],
        ["/never.csv", "not fetched:http://site.test/never.csv"],
        ["#sales", "dom:dom"],
        ["x.csv", "selector error"],
    ]) {
        const onPage_ = await outcome(() => _hoistTable.call({ _resolveTable: (sel) => readDom(sel) }, src));
        const inWorker = await outcome(() => workerTableRead(ctx, src, {}, noDeps));
        assert.equal(onPage_, want, `page: ${src}`);
        assert.equal(inWorker, want, `worker: ${src}`);
    }
});

// --- rows that are only the source's first part: the answer says so, for the panel's input table ---

test("the log's copy of a read: cut by rows or by cells, counted, and the read itself untouched", async () => {
    const { logRead, LOG_TABLE_ROWS, LOG_TABLE_CELLS } = await import("../src/table/table-preview.ts");
    const read = (n, cols, extra = {}) => ({ source: { kind: "dom", label: "#t" }, data: { kind: "rows", columns: Array.from({ length: cols }, (_, i) => `c${i}`), rows: Array.from({ length: n }, () => [1]) }, ...extra });
    const fits = read(LOG_TABLE_ROWS, 2);
    assert.equal(logRead(fits), fits);
    const long = read(LOG_TABLE_ROWS + 1, 2), cut = logRead(long);
    assert.deepEqual([cut.data.rows.length, cut.rowCount, long.data.rows.length, "rowCount" in long], [LOG_TABLE_ROWS, LOG_TABLE_ROWS + 1, LOG_TABLE_ROWS + 1, false]);
    assert.deepEqual([logRead(read(501, 2000)).data.rows.length, logRead(read(501, 2000)).rowCount], [LOG_TABLE_CELLS / 2000, 501]);
    // Rows that are only a source's first part have no whole count to give.
    assert.equal("rowCount" in logRead(read(LOG_TABLE_ROWS + 1, 1, { truncated: true })), false);
    const stored = { source: { kind: "fetch", label: "u" }, data: { kind: "value", key: "v", label: "u", columns: ["a"] }, preview: [[1]], rowCount: 9 };
    assert.equal(logRead(stored), stored);
});

test("the log's copy of a stored read: its preview is cut by rows or by cells, and keeps its whole count", async () => {
    const { logRead, LOG_TABLE_ROWS, LOG_TABLE_CELLS } = await import("../src/table/table-preview.ts");
    const stored = (n, cols) => ({ source: { kind: "fetch", label: "u" }, data: { kind: "value", key: "v", label: "u", columns: Array.from({ length: cols }, (_, i) => `c${i}`) }, preview: Array.from({ length: n }, (_, i) => [i]), rowCount: 200_101 });
    for (const [n, cols, kept] of [[LOG_TABLE_ROWS + 1, 1, LOG_TABLE_ROWS], [501, 2000, LOG_TABLE_CELLS / 2000]]) {
        const read = stored(n, cols), cut = logRead(read);
        assert.deepEqual([cut.preview.length, cut.preview.at(-1), cut.rowCount, read.preview.length], [kept, [kept - 1], 200_101, n], `${n} rows of ${cols} columns`);
        assert.equal(cut.data, read.data);
    }
});

test("a stored fetched table's data carries the caller's header and raw, from the page's reader and the worker's", async () => {
    const { workerTableRead } = await import("../src/sw/worker-tools.ts");
    const url = "http://site.test/stored.csv";
    const cached = { ok: true, url, type: "csv", text: "a,b\n1,2\n", table: { columns: ["a", "b"], rows: [[1, 2]] }, truncated: true, valueKey: "v7" };
    mlFetchCache.set(url, cached);
    const ctx = { tabId: 1, tabUrl: () => "http://site.test/p", cache: new Map([[url, cached]]) };
    const want = { kind: "value", key: "v7", label: url, columns: ["0", "1"], delimiter: ",", headerless: true, raw: true };
    const opts = { raw: true, header: false };
    assert.deepEqual((await _hoistTable.call({}, url, opts)).data, want, "page");
    assert.deepEqual((await workerTableRead(ctx, url, opts, { ...noDeps, holds: async () => true })).data, want, "worker");
});

test("a page reader's answer that says it is a part is passed on as that by neither host, and the worker's check refuses it", async () => {
    const { workerTableRead } = await import("../src/sw/worker-tools.ts");
    const { checkPageTable } = await import("../src/sw/worker-page-read.ts");
    const data = { kind: "rows", columns: ["a"], rows: [["1"]] };
    const ml = { _resolveTable: () => ({ ...data, truncated: true }) };
    assert.equal((await _hoistTable.call(ml, "#t")).truncated, undefined);
    const ctx = { tabId: 1, tabUrl: () => "http://site.test/p", cache: new Map(), media: { table: async () => ({ label: "#t", data, truncated: true }) } };
    assert.equal((await workerTableRead(ctx, "#t", {}, noDeps)).truncated, undefined);
    assert.equal(checkPageTable({ label: "#t", data, truncated: true }), null);
});

test("a fetched table cut at the parse cap with no stored copy is refused, on the page and in the worker; a whole one is read", async (t) => {
    const { workerTableRead } = await import("../src/sw/worker-tools.ts");
    const url = "http://site.test/big.csv", whole = "http://site.test/whole.csv";
    const cut = { ok: true, url, type: "csv", table: { columns: ["a"], rows: [[1], [2]], shape: [9, 1], truncated: true } };
    mlFetchCache.set(url, cut);
    cacheCsv(whole);
    const ctx = { tabId: 1, tabUrl: () => "http://site.test/p", cache: new Map([[url, cut], [whole, { ok: true, url: whole, type: "csv", table: { columns: ["amount"], rows: [[1]] } }]]) };
    const said = `ml.table("${url}"): it was not read whole, so nothing from it was used: its whole copy was not kept, and only its first 2 rows are held.`;
    for (const [name, load, rows] of [["page", (s) => _hoistTable.call({}, s), [[1], [2]]], ["worker", (s) => workerTableRead(ctx, s, {}, noDeps), [[1]]]]) {
        await assert.rejects(load(url), (e) => e.message === said, name);
        assert.deepEqual((await load(whole)).data.rows, rows, name);
    }
});

// --- a source that is not held: the refusal names no tool ---

test("never fetched (page and worker) and evicted: each refusal says how to go on without naming a tool", async (t) => {
    t.after(() => { delete globalThis.location; });
    const { workerTableRead } = await import("../src/sw/worker-tools.ts");
    onPage("http://site.test/step3");
    const said = async (read) => { try { await read; } catch (e) { return e.message; } assert.fail("not refused"); };
    const never = await said(_hoistTable.call({}, "/never.csv"));
    assert.match(never, /is not in this page's fetch cache/);
    const inWorker = await said(workerTableRead({ tabId: 1, tabUrl: () => "http://site.test/p", cache: new Map() }, "/filesx/s.csv", {}, noDeps));
    assert.match(inWorker, /not among this run's fetches held now/);
    // The cache's answer for an evicted URL: a real eviction reports to the housekeeping log, which holds a test process open.
    const url = "http://site.test/evicted.csv";
    t.mock.method(mlFetchCache, "wasEvicted", (key) => key === url);
    const gone = await said(_hoistTable.call({}, url));
    assert.match(gone, /was fetched earlier, but its parsed table has since been dropped/);
    for (const s of [never, inWorker, gone]) assert.doesNotMatch(s, /fetch_url/);
});

test("the worker's read of a Sheet past the row cap is refused with its own count; a short one is read", async (t) => {
    const { workerTableRead } = await import("../src/sw/worker-tools.ts");
    const real = globalThis.fetch, realChrome = globalThis.chrome;
    t.after(() => { globalThis.fetch = real; globalThis.chrome = realChrome; });
    // A Sheets read asks privacy mode first, which fails closed with no storage to read.
    const area = { get: async () => ({}), set: async () => {}, remove: async () => {} };
    globalThis.chrome = { storage: { local: area, session: area, sync: area } };
    const ctx = { tabId: 1, tabUrl: () => "http://site.test/p", cache: new Map() };
    const read = (csv) => {
        globalThis.fetch = async () => new Response(csv, { headers: { "content-type": "text/csv" } });
        return workerTableRead(ctx, "https://docs.google.com/spreadsheets/d/CUT1/edit", {}, { ...noDeps, sheet: async () => {} });
    };
    await assert.rejects(read("a\n" + "1\n".repeat(200001)), /was not read whole, so nothing from it was used: the sheet has 200,001 rows, and ml\.table reads a sheet of at most 200,000\./);
    const short = await read("a\n1\n");
    assert.deepEqual([short.source.kind, short.data.rows.length, "truncated" in short], ["sheet-external", 1, false]);
});

test("a fetched table parsed again with delimiter, header or raw is refused when that parse cuts it; a short one is read", async () => {
    const { workerTableRead } = await import("../src/sw/worker-tools.ts");
    const url = "http://site.test/again.csv";
    const read = (text, opts) => {
        // The cache's own parse carries no cut, so the refusal can only come from parsing the text again.
        const cache = new Map([[url, { ok: true, url, type: "csv", text, table: { columns: ["a"], rows: [[1]] } }]]);
        return workerTableRead({ tabId: 1, tabUrl: () => "http://site.test/p", cache }, url, opts, noDeps);
    };
    const long = "a\n" + "1\n".repeat(200001);
    for (const opts of [{ delimiter: "," }, { header: true }, { raw: true }]) {
        await assert.rejects(read(long, opts), /was not read whole, so nothing from it was used: its whole copy was not kept/, JSON.stringify(opts));
        const short = await read("a\n1\n", opts);
        assert.deepEqual([short.data.rows.length, "truncated" in short], [1, false], JSON.stringify(opts));
    }
});
