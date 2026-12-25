// table-grid-pages.test.js — the table grid's page control (docs/spec/TABLE_VIEW.md, "Pages"): which rows it pages
// through, what it says when the whole table cannot be read, and that none of it reaches a copy or an export wrongly.

const { test, after } = require("node:test");
const assert = require("node:assert");
const { sameNodeLoose } = require("./same-node.mjs");
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep, agentResult, hoverTip } = require("./sidebar-helpers");

after(closeSidebarWorlds);

// --- fixtures and drivers --------------------------------------------------------------------------------

const ids = (n, from = 0) => Array.from({ length: n }, (_, i) => [from + i, `r${from + i}`]);
/** A fetch_url table render: `held` rows of a table the source says has `rowCount`. */
const table = (held, extra = {}) => ({ type: "table", columns: ["id", "name"], rows: ids(held), ...extra });

/** A value store holding `csv`, as the worker would have left it. */
const store = async (csv) => {
    const { IDBFactory } = await import("fake-indexeddb");
    const { ValueStore } = await import("../src/pointers/value-store.ts");
    const idb = new IDBFactory();
    const { key } = await new ValueStore({ idb, budgetBytes: () => 1e9 }).put(new Blob([csv]), { format: "csv" });
    return { idb, key };
};
const csvOfIds = (n) => ["id,name", ...ids(n).map((r) => r.join(","))].join("\n");

/** A run with one step drawing `renderOut`; `cite` is that step's token, cited by the answer, which is what puts a
 *  table's rows into the Markdown and PDF exports. */
const openTableStep = async (w, hash, renderOut, cite) => {
    await w.dispatch(agentStart(hash, "read the table"));
    await w.dispatch(agentStep(hash, 1, { tool: "fetch_url", arguments: { url: "https://x.test/t.csv" }, result: "type: csv", renderOut, ...(cite ? { seq: 1, token: cite } : {}) }));
    await w.dispatch(agentResult(hash, cite ? `done ![t](@tool:${cite}:out)` : "done", 1));
    w.shadow.querySelector(".row").click();
    await w.tick();
    for (const h of w.shadow.querySelectorAll(".astep.tool .astep-head")) h.click();
    await w.tick();
};

const $ = (w, sel) => w.shadow.querySelector(sel);
const byName = (w, re) => [...w.shadow.querySelectorAll(".r-df-btn")].find((b) => re.test(b.getAttribute("aria-label") || ""));
const range = (w) => $(w, ".r-df-range")?.textContent ?? null;
const prevBtn = (w) => byName(w, /^Previous page$/);
const nextBtn = (w) => byName(w, /^Next page$/);
const gutter = (w) => [...w.shadow.querySelectorAll(".r-df-table tbody td.r-df-idx")].map((td) => Number(td.textContent));
const column = (w, j) => [...w.shadow.querySelectorAll(".r-df-table tbody tr")].map((tr) => tr.children[j + 1].textContent);
const header = (w, name) => [...w.shadow.querySelectorAll(".r-df-table thead th")].find((th) => th.textContent.startsWith(name));
const press = async (w, el) => { el.click(); await w.flush(); };
/** Wait for what a read draws. Bounded, and the assertion after it says what was missing. */
const until = async (w, ok) => { for (let i = 0; i < 100 && !ok(); i++) await w.flush(); };
/** A long table opens on its summary: show the rows. */
const showRows = async (w) => { const b = byName(w, /^rows$/); if (b) await press(w, b); };

/** Hold every stored-value read until the returned function is called: `release()` answers, `release(err)` fails. */
function holdReads() {
    const real = Blob.prototype.arrayBuffer;
    let open, fail;
    const gate = new Promise((ok, no) => { open = ok; fail = no; });
    gate.catch(() => {});
    Blob.prototype.arrayBuffer = async function () { await gate; return real.call(this); };
    return (err) => { Blob.prototype.arrayBuffer = real; if (err) fail(err); else open(); };
}

// --- when the control is there, and paging over rows the panel holds -------------------------------------

test("pages: 200 rows draw no control, 201 draw one", async () => {
    const a = await loadSidebarWorld();
    await openTableStep(a, "pg200", table(200));
    assert.equal(a.shadow.querySelectorAll(".r-df-table tbody tr").length, 200);
    sameNodeLoose($(a, ".r-df-pages"), null);
    sameNodeLoose($(a, ".r-py-more"), null);

    const b = await loadSidebarWorld();
    await openTableStep(b, "pg201", table(201));
    await showRows(b);
    assert.equal(range(b), "1-200 of 201");
    await press(b, nextBtn(b));
    assert.equal(range(b), "201-201 of 201");
    assert.deepEqual(gutter(b), [200]);
});

test("pages: first, middle and last page, their gutter indexes, and each turn scrolls the grid to its top", async () => {
    const w = await loadSidebarWorld();
    await openTableStep(w, "pg450", table(450));
    await showRows(w);
    assert.equal(range(w), "1-200 of 450");
    assert.equal(prevBtn(w).disabled, true);
    assert.equal(nextBtn(w).disabled, false);
    assert.equal(gutter(w)[0], 0);
    sameNodeLoose($(w, ".r-py-more"), null, "the control replaces the 'more rows' line");
    const scroller = $(w, ".r-df-scroll");
    Object.defineProperty(scroller, "scrollTop", { value: 90, writable: true, configurable: true });
    await press(w, nextBtn(w));
    assert.equal(range(w), "201-400 of 450");
    assert.equal(scroller.scrollTop, 0);
    assert.deepEqual([gutter(w)[0], gutter(w).at(-1)], [200, 399]);
    assert.equal(prevBtn(w).disabled, false);
    await press(w, nextBtn(w));
    assert.equal(range(w), "401-450 of 450");
    assert.equal(gutter(w).length, 50);
    assert.equal(nextBtn(w).disabled, true);
    await press(w, prevBtn(w));
    assert.equal(range(w), "201-400 of 450");
});

test("pages: a sort orders every row, returns to page 1, and the gutter keeps each row's source index", async () => {
    const w = await loadSidebarWorld();
    await openTableStep(w, "pgsort", table(450));
    await showRows(w);
    await press(w, nextBtn(w));
    await press(w, header(w, "id"));
    assert.equal(range(w), "1-200 of 450");
    await press(w, header(w, "id"));
    assert.deepEqual(gutter(w).slice(0, 3), [449, 448, 447]);
    await press(w, nextBtn(w));
    assert.equal(gutter(w)[0], 249, "the second page of the descending order");
    await press(w, header(w, "id"));   // clearing the sort
    assert.equal(range(w), "1-200 of 450");
    assert.equal(gutter(w)[0], 0);
});

// --- reading the whole table ------------------------------------------------------------------------------

test("pages: turning past the rows held reads the stored table, and sorting it orders all of it", async () => {
    const { idb, key } = await store(csvOfIds(450));
    const w = await loadSidebarWorld({ indexedDB: idb });
    await openTableStep(w, "pgread", table(200, { rowCount: 450, value: key }));
    await showRows(w);
    assert.equal(range(w), "1-200 of 450");
    await press(w, nextBtn(w));
    await until(w, () => range(w) === "201-400 of 450");
    assert.equal(range(w), "201-400 of 450");
    assert.deepEqual(column(w, 1).slice(0, 2), ["r200", "r201"]);
    await press(w, header(w, "id"));
    await press(w, header(w, "id"));
    assert.equal(range(w), "1-200 of 450");
    assert.deepEqual(gutter(w).slice(0, 2), [449, 448]);
});

test("pages: while the whole table loads the rows keep their order, and a failed read sorts the rows held and says so", async () => {
    for (const fails of [false, true]) {
        const { idb, key } = await store(csvOfIds(450));
        const release = holdReads();
        try {
            const w = await loadSidebarWorld({ indexedDB: idb });
            await openTableStep(w, "pgwait", table(200, { rowCount: 450, value: key }));
            await showRows(w);
            await press(w, header(w, "id"));
            await press(w, header(w, "id"));   // the second click turns the sort still waiting, to descending
            assert.equal(range(w), "reading the whole table…");
            assert.deepEqual(gutter(w).slice(0, 3), [0, 1, 2]);
            assert.equal(nextBtn(w).disabled, true);
            release(fails ? new Error("disk says no") : undefined);
            await until(w, () => range(w) !== "reading the whole table…");
            if (fails) {
                assert.equal(range(w), "sorted within the first 200 of 450");
                assert.deepEqual(gutter(w).slice(0, 3), [199, 198, 197]);
                assert.match(await hoverTip(w, $(w, ".r-df-range")), /disk says no/);
            } else {
                assert.equal(range(w), "1-200 of 450");
                assert.deepEqual(gutter(w).slice(0, 3), [449, 448, 447]);
            }
        } finally { release(); }
    }
});

test("pages: a page turn whose read fails keeps the rows held on screen and says why", async () => {
    const { idb, key } = await store(csvOfIds(450));
    const release = holdReads();
    try {
        const w = await loadSidebarWorld({ indexedDB: idb });
        await openTableStep(w, "pgturn", table(200, { rowCount: 450, value: key }));
        await showRows(w);
        await press(w, nextBtn(w));
        assert.equal(range(w), "reading the whole table…");
        release(new Error("disk says no"));
        await until(w, () => range(w) !== "reading the whole table…");
        assert.equal(range(w), "first 200 of 450 rows");
        assert.deepEqual([gutter(w).length, gutter(w)[0]], [200, 0]);
        assert.match(await hoverTip(w, $(w, ".r-df-range")), /disk says no/);
    } finally { release(); }
});

test("pages: a table that replaces one shown sorted on page 2 opens on its own first page, in its own order", async () => {
    const w = await loadSidebarWorld();
    await openTableStep(w, "pgnew", table(450, { value: "v00000000000000aa" }), "a1b2c3d");
    await showRows(w);
    await press(w, header(w, "id"));
    await press(w, header(w, "id"));
    await press(w, nextBtn(w));
    assert.equal(range(w), "201-400 of 450");
    const other = { type: "table", columns: ["id", "name"], rows: ids(450, 5000), value: "v00000000000000ff" };
    await w.dispatch(agentStep("pgnew", 1, { tool: "fetch_url", arguments: { url: "https://x.test/u.csv" }, result: "type: csv", renderOut: other, seq: 1, token: "a1b2c3d" }));
    await w.flush();
    await showRows(w);
    assert.equal(range(w), "1-200 of 450");
    assert.equal(column(w, 0)[0], "5000");
});

test("pages: a read still in flight does not land on the table that replaced it", async () => {
    const { idb, key } = await store(csvOfIds(450));
    const release = holdReads();
    try {
        const w = await loadSidebarWorld({ indexedDB: idb });
        await openTableStep(w, "pgswap", table(200, { rowCount: 450, value: key }), "a1b2c3d");
        await showRows(w);
        await press(w, nextBtn(w));
        assert.equal(range(w), "reading the whole table…");
        const other = { type: "table", columns: ["id", "name"], rows: ids(200, 5000), rowCount: 900, value: "v00000000000000ff" };
        await w.dispatch(agentStep("pgswap", 1, { tool: "fetch_url", arguments: { url: "https://x.test/u.csv" }, result: "type: csv", renderOut: other, seq: 1, token: "a1b2c3d" }));
        await w.flush();
        release();
        for (let i = 0; i < 10; i++) await w.flush();   // the old read answers in this window
        await showRows(w);
        assert.equal(column(w, 0)[0], "5000");
        assert.match(range(w), /^1-200 of (900|the first 200 of 900)$/);
    } finally { release(); }
});

// --- find ------------------------------------------------------------------------------------------------

test("pages: find covers the page on screen, and its count follows a page turn", async () => {
    const w = await loadSidebarWorld();
    await openTableStep(w, "pgfind", table(450));
    await showRows(w);
    const KeyboardEvent = w.window.KeyboardEvent;
    $(w, ".r-df-body").dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }));
    await w.flush();
    const q = $(w, ".r-find-q");
    q.value = "r250";
    q.dispatchEvent(new w.window.Event("input", { bubbles: true }));
    const count = () => $(w, ".r-find-n")?.textContent;
    await until(w, () => !!count());
    assert.equal(count(), "No results");
    await press(w, nextBtn(w));
    await until(w, () => count() !== "No results");
    assert.equal(count(), "1 of 1");
    await press(w, prevBtn(w));
    await until(w, () => count() === "No results");
    assert.equal(count(), "No results");
});

// --- where the whole table cannot be read ------------------------------------------------------------------

const CANNOT_READ = [
    { name: "no value key", rowCount: 450, key: null, idb: true, why: /the whole table is not stored/ },
    { name: "no value store", rowCount: 450, idb: false, why: /this view cannot read the value store/ },
    { name: "the value is gone", rowCount: 450, key: "v00000000000000ff", idb: true, why: /is not in the store/ },
    { name: "past the cell bound", rowCount: 2_500_001, idb: true, why: /it has 5,000,002 cells, and one read returns at most 5,000,000/ },
    { name: "two columns of one name", rowCount: 450, idb: true, columns: ["id", "id"], why: /two columns are named "id"/ },
];

test("pages: where the whole table cannot be read, the control names the rows held, for a page and for a sort", async () => {
    for (const c of CANNOT_READ) {
        const { idb, key } = await store(csvOfIds(450));
        const w = await loadSidebarWorld(c.idb ? { indexedDB: idb } : {});
        const value = c.key === undefined ? key : c.key;
        await openTableStep(w, "pgno", table(200, { rowCount: c.rowCount, ...(c.columns ? { columns: c.columns } : {}), ...(value ? { value } : {}) }));
        await showRows(w);
        const of = c.rowCount.toLocaleString("en-US");
        await until(w, () => range(w) === `first 200 of ${of} rows`);
        assert.equal(range(w), `first 200 of ${of} rows`, c.name);
        assert.match(await hoverTip(w, $(w, ".r-df-range")), c.why, c.name);
        assert.equal(nextBtn(w).disabled, true, c.name);
        assert.ok(byName(w, /^copy 200 rows$/), c.name);
        await press(w, header(w, "id"));
        await press(w, header(w, "id"));
        assert.equal(range(w), `sorted within the first 200 of ${of}`, c.name);
        assert.equal(gutter(w)[0], 199, c.name);
    }
});

test("pages: rows held past one page are paged, and > stops at the last of them when the rest cannot be read", async () => {
    const w = await loadSidebarWorld();
    await openTableStep(w, "pg250", table(250, { rowCount: 50_000 }));
    await showRows(w);
    await press(w, nextBtn(w));
    assert.equal(range(w), "201-250 of the first 250 (50,000 in all)");
    assert.equal(nextBtn(w).disabled, true);
    // Sorted, the line still says which page this is.
    await press(w, header(w, "id"));
    assert.equal(range(w), "1-200, sorted within the first 250 of 50,000");
    await press(w, nextBtn(w));
    assert.equal(range(w), "201-250, sorted within the first 250 of 50,000");
});

test("pages: a table at the cell bound is offered whole, one row past it is not, and the read refuses rather than cuts", async () => {
    const { idb, key } = await store(csvOfIds(450));
    const release = holdReads();   // the stored table here is small: what is offered BEFORE it is read is the claim
    try {
        const at = await loadSidebarWorld({ indexedDB: idb });
        await openTableStep(at, "pgat", table(200, { rowCount: 2_500_000, value: key }));
        await showRows(at);
        assert.ok(byName(at, /^save all 2,500,000 rows$/));
        assert.equal(nextBtn(at).disabled, false);
    } finally { release(); }
    const past = await loadSidebarWorld({ indexedDB: idb });
    await openTableStep(past, "pgpast", table(200, { rowCount: 2_500_001, value: key }));
    await showRows(past);
    assert.ok(byName(past, /^copy 200 rows$/));

    const { storedReadRows } = await import("../src/table/table-data.ts");
    assert.equal(storedReadRows(2_500_000, ["id", "name"]), 2_500_000);
    assert.throws(() => storedReadRows(2_500_001, ["id", "name"]), /more than one read hands back/);
});

test("pages: where the source's count is not known, none is printed", async () => {
    const w = await loadSidebarWorld();
    await openTableStep(w, "pgunk", table(200, { truncated: true }));
    await showRows(w);
    assert.equal(range(w), "first 200 rows");
    await press(w, header(w, "id"));
    assert.equal(range(w), "sorted within the first 200");
    assert.ok(byName(w, /^copy 200 rows$/));
});

test("pages: two columns of one name are never read whole, so each copies its own cells", async () => {
    const csv = ["id,id", ...Array.from({ length: 300 }, (_, i) => `${i},${i + 1000}`)].join("\n");
    const { idb, key } = await store(csv);
    const w = await loadSidebarWorld({ indexedDB: idb });
    await openTableStep(w, "pgdup", { type: "table", columns: ["id", "id"], rows: Array.from({ length: 200 }, (_, i) => [i, i + 1000]), rowCount: 300, value: key });
    let copied = null;
    Object.defineProperty(w.window.navigator, "clipboard", { value: { writeText: (t) => { copied = t; return Promise.resolve(); } }, configurable: true });
    await press(w, byName(w, /^copy (all )?[\d,]+ rows$/));
    await until(w, () => copied !== null);
    assert.deepEqual(copied.split("\n").slice(0, 3), ["id,id", "0,1000", "1,1001"]);
    assert.equal(copied.split("\n").length, 201);
    assert.ok(byName(w, /^(copy 200 rows|Copied)/));
});

// --- the exports and the model's text do not know which page is shown ---------------------------------------

/** What each export holds now: the Markdown file, the printable document and the JSON. */
async function exportsOf(w) {
    const blobs = [];
    w.window.URL.createObjectURL = (b) => { blobs.push(b); return "blob:mock"; };
    w.window.URL.revokeObjectURL = () => {};
    w.window.HTMLAnchorElement.prototype.click = function () {};
    const pick = async (label) => {
        await press(w, $(w, '[aria-label="Export log"]'));
        await press(w, [...w.shadow.querySelectorAll(".menu-item")].find((b) => b.textContent.startsWith(label)));
    };
    const read = (blob) => new Promise((ok) => { const r = new w.window.FileReader(); r.onload = () => ok(r.result); r.readAsText(blob); });
    await pick("Markdown");
    await pick("PDF");
    await pick("JSON");
    const [md, json] = await Promise.all(blobs.map(read));
    // The stamp of the export itself is the one thing that differs between two exports of one run.
    const unstamped = (t) => t.replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d(\.\d+)?Z?)?/g, "<when>");
    return { md: unstamped(md), pdf: unstamped(w.printCalls.at(-1).html), json: unstamped(json) };
}

test("pages: the exports, and the result the model read, are byte-equal on page 1 and page 3, sorted and unsorted", async () => {
    const { idb, key } = await store(csvOfIds(450));
    const w = await loadSidebarWorld({ indexedDB: idb });
    const { toolToken } = await import("../src/util.ts");
    await openTableStep(w, "pgexp", table(200, { rowCount: 450, value: key }), toolToken("pgexp", 1));
    await showRows(w);
    const first = await exportsOf(w);
    assert.match(first.md, /r199/, "positive control: the export carries the rows");
    assert.match(first.json, /type: csv/, "positive control: and the result the model read");
    const same = async (state) => {
        const now = await exportsOf(w);
        for (const f of ["md", "pdf", "json"]) assert.equal(now[f], first[f], `${f}, ${state}`);
    };
    const toPage3 = async () => {
        await press(w, nextBtn(w));
        await until(w, () => range(w) === "201-400 of 450");
        await press(w, nextBtn(w));
        assert.equal(range(w), "401-450 of 450");
    };
    await toPage3();
    await same("page 3 unsorted");
    await press(w, header(w, "id"));
    await press(w, header(w, "id"));
    assert.equal(gutter(w)[0], 449);
    await same("page 1 sorted");
    await toPage3();
    await same("page 3 sorted");
});

// --- a python_exec input table that is only the first rows ------------------------------------------------

/** A python_exec step whose In loaded one table, `held` rows of it, drawn in the panel. */
const openPyInput = async (w, hash, held, extra = {}) => {
    const tables = [{ name: "df", source: { kind: "fetch", label: "https://x.test/t.csv" }, columns: ["id", "name"], rows: ids(held), ...extra }];
    await w.dispatch(agentStart(hash, "read the table"));
    await w.dispatch(agentStep(hash, 1, { tool: "python_exec", arguments: { code: "1" }, result: "1", renderIn: { type: "python-in", mode: "script", code: "1", tables } }));
    await w.dispatch(agentResult(hash, "done", 1));
    w.shadow.querySelector(".row").click();
    await w.tick();
    for (const h of w.shadow.querySelectorAll(".astep.tool .astep-head")) h.click();
    await w.tick();
    for (const h of w.shadow.querySelectorAll('.r-py-in [aria-expanded="false"]')) h.click();
    await w.tick();
    await showRows(w);
};

test("pages: a Python input that is only the first rows says so and prints no total", async () => {
    const w = await loadSidebarWorld();
    await openPyInput(w, "pgpyc", 200, { truncated: true });
    assert.equal(range(w), "first 200 rows");
    assert.ok(byName(w, /^copy 200 rows$/));
    assert.equal($(w, ".r-py-shape").textContent, "(first 200 × 2)");
});

test("pages: a Python input's label counts the source's rows where the count is known", async () => {
    const w = await loadSidebarWorld();
    await openPyInput(w, "pgpyn", 200, { rowCount: 50_000 });
    assert.equal($(w, ".r-py-shape").textContent, "(50,000 × 2)");
});

test("pages: a session stored when a page table was cut at 5,000 rows draws as it was recorded", async () => {
    const w = await loadSidebarWorld();
    await openPyInput(w, "pgpyold", 5000);
    assert.equal($(w, ".r-py-shape").textContent, "(5,000 × 2)");
    assert.equal(range(w), "1-200 of 5,000");
});

test("pages: a whole Python input draws no such line, and a truncated claim that is not `true` is not believed", async () => {
    for (const [hash, extra] of [["pgpyw", {}], ["pgpys", { truncated: "yes" }]]) {
        const w = await loadSidebarWorld();
        await openPyInput(w, hash, 200, extra);
        assert.equal(range(w), null, hash);
        assert.ok(byName(w, /^copy CSV$/), hash);
        assert.equal($(w, ".r-py-shape").textContent, "(200 × 2)", hash);
    }
});
