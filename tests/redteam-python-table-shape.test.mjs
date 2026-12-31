// redteam-python-table-shape.test.mjs — the table a Python cell returns.
//
// A table a Python cell returns is used only when it has a table's shape.
// guards: a `_json_table` text is attached as a table only when it is an object with string `columns`, an array of rows
// that are arrays as wide as the columns, and a `rowCount`, when present, a whole number no smaller than the rows; a
// shape that is not a table leaves no `df` on the step, makes neither the step's render nor the Markdown, PDF/HTML and
// JSON exports throw, and the rows the worker attaches never exceed a real frame's preview (`PY_TABLE_ROWS`).
//
// A table names only a stored value its own run holds.
// guards: a `value` key in the table text is dropped on a worker-built python_exec (worker-tools.ts `pythonShape`) and
// on a page's `ml.pythonExec` (ml-python.ts `pythonExec`), as `withHeldValuesOnly` drops it on a page's answer envelope;
// only the worker's own `valueKey` becomes the table's value; a key held by another session of the same browser is
// never read or drawn.
//
// A cut of a returned table is recorded, and an array with a hole is no table.
// guards: a column name past the cell limit is cut to it and recorded, as a cut cell is: a `python`/`table-capped`
// record (reason `cell`, detail `columns`) for a Python table built by the worker, and a `page`/`answer-capped` record
// for a page's table answer; a rows or columns array with a hole, built without `JSON.parse`, is no table, on the
// worker-built python_exec reply and on a page's `ml.pythonExec` answer too.
// pin: a table of no rows or one row with up to the cell limit of columns is accepted, one past it is cut.
//
// The real python-worker.ts (full worker, fake self, real Pyodide) produces each answer; the built background bundle
// (`dist/background.js`, so `npm run build:all` first) turns it into the step's render; RenderPanel (jsdom + preact)
// and the real exports consume it.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";
import "./stub-css.mjs";
import { NO_CDN_URL } from "./no-cdn-fetch.mjs";
import { JSDOM } from "jsdom";

const require_ = createRequire(import.meta.url);
const { IDBFactory } = require_("fake-indexeddb");
const ROOT = path.resolve(import.meta.dirname, "..");
const { ValueStore } = await import("../src/pointers/value-store.ts");
const { serializeSession, sessionToHtml } = await import("../src/sidebar/export/export.ts");
const { sessionToJson, serializeSessionJson } = await import("../src/sidebar/export/export-json.ts");
const { pythonTable } = await import("../src/table/table-fit.ts");
const { PAGE_TABLE_CAPS } = await import("../src/sw/worker-page-read.ts");
const { wireRun, plain } = await import("./ml-wire-harness.mjs");

const T = { timeout: 60000 };
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
/** A column name one character past the cell limit. */
const LONG_NAME = "n".repeat(PAGE_TABLE_CAPS.cell + 1);

/** The shapes a cell's table text can be that are NOT a table. */
const FORGED = [
    ["a JSON string", "hello"],
    ["a JSON number", 5],
    ["a JSON array", [1, 2]],
    ["an empty object", {}],
    ["an object with no rows", { columns: ["x"] }],
    ["rows that is not an array", { columns: ["x"], rows: "nope" }],
    ["a row that is not an array", { columns: ["x"], rows: ["nope"] }],
    ["columns that are not strings", { columns: [1, 2], rows: [[1, 2]] }],
    ["a rowCount that is not a count", { columns: ["x"], rows: [[9]], rowCount: "lots" }],
];
const GOOD = { columns: ["x"], rows: [[9]], rowCount: 1 };
const SIZE_N = 5000;
const FORGED_BIG = { columns: ["a"], rows: Array.from({ length: SIZE_N }, (_, i) => [i]), rowCount: SIZE_N };

/** Builds a cell whose returned table is the text `tableText`. */
const forgeCell = (tableText) => [
    "import json as _j",
    `TEXT = ${JSON.stringify(tableText)}`,
    "def _ml_dumps(o, *a, **k):",
    '    if isinstance(o, dict) and "columns" in o and "rows" in o:',
    "        return TEXT",
    "    return _j.dumps(o, default=str)",
    "import pandas as pd",
    'return pd.DataFrame({"a": [1, 2]})',
].join("\n");
const REAL_BIG_CELL = `import pandas as pd\nreturn pd.DataFrame({"a": list(range(${SIZE_N}))})`;

const CELLS = [
    ...FORGED.map(([, v], i) => ({ name: `shape-${i}`, code: forgeCell(JSON.stringify(v)), extra: { run: `shape-${i}` } })),
    { name: "good", code: forgeCell(JSON.stringify(GOOD)), extra: { run: "good" } },
    { name: "forged-big", code: forgeCell(JSON.stringify(FORGED_BIG)), extra: { run: "forged-big" } },
    { name: "real-big", code: REAL_BIG_CELL, extra: { run: "real-big" } },
    { name: "long-name", code: forgeCell(JSON.stringify({ columns: [LONG_NAME, "ok", LONG_NAME], rows: [[1, 2, 3]] })), extra: { run: "long-name" } },
];

/** The child script: boot the real python-worker.ts as the FULL worker (a fake `self`, `name: "full"`), run each cell
 *  in its own run namespace (`run`, so the cell's module-level binding of `_ml_dumps` is the one the epilogue calls),
 *  and print every worker reply after a marker Pyodide's own stdout cannot collide with. */
const BOOT_SCRIPT = [
    'import path from "node:path";',
    'import fs from "node:fs";',
    'import os from "node:os";',
    'import { pathToFileURL } from "node:url";',
    'const ROOT = process.env.WML_ROOT, DIST = path.join(ROOT, "dist");',
    'const shim = fs.mkdtempSync(path.join(os.tmpdir(), "wml-tableshape-"));',
    'fs.mkdirSync(path.join(shim, "pyodide"));',
    'fs.writeFileSync(path.join(shim, "pyodide", "pyodide.mjs"),',
    '    "import { loadPyodide as real } from " + JSON.stringify(pathToFileURL(path.join(DIST, "pyodide", "pyodide.mjs")).href) + ";\\n" +',
    '    "export const loadPyodide = (o) => real({ ...o, indexURL: " + JSON.stringify(path.join(DIST, "pyodide") + "/") + ", packageBaseUrl: " + JSON.stringify(path.join(DIST, "pyodide") + "/") + " });\\n");',
    'const posted = [];',
    'let handler = null;',
    'globalThis.self = Object.assign(Object.create(globalThis), {',
    '    name: "full",',
    '    location: { href: pathToFileURL(shim + "/").href },',
    '    postMessage: (m) => { posted.push(m); },',
    '    addEventListener: (type, fn) => { if (type === "message") handler = fn; },',
    '});',
    'await import(pathToFileURL(path.join(ROOT, "src/python/python-worker.ts")).href);',
    'let nextId = 1;',
    'async function cell(code, extra) {',
    '    const id = nextId++;',
    '    handler({ data: { id, code, image: null, hardened: false, tables: null, ...extra } });',
    '    for (let i = 0; i < 12000; i++) {',
    '        const done = posted.find((m) => m.id === id && !m.partial && !m.started && !m.booted && !m.mlCall);',
    '        if (done) return done;',
    '        await new Promise((r) => setTimeout(r, 10));',
    '    }',
    '    throw new Error("no answer for cell " + id);',
    '}',
    // The cells come on stdin: the long-name cell alone is ~200 KB, past Linux's 128 KiB limit on one env string.
    'const jobs = JSON.parse(fs.readFileSync(0, "utf8"));',
    'const out = [];',
    'for (const job of jobs) {',
    '    try {',
    '        const reply = await cell(job.code, job.extra);',
    '        const { id, ipc, ...rest } = reply;',
    '        out.push({ name: job.name, answer: JSON.parse(JSON.stringify(rest)), ...(ipc ? { ipcBytes: ipc.byteLength } : {}) });',
    '    } catch (e) {',
    '        out.push({ name: job.name, error: String((e && e.stack) || e) });',
    '    }',
    '}',
    'fs.rmSync(shim, { recursive: true, force: true });',
    // Exit only once stdout has taken the whole payload: process.exit straight after write cuts it at the pipe's size.
    'process.stdout.write("\\n@@JSON@@\\n" + JSON.stringify(out), () => process.exit(0));',
].join("\n");

let answers = null;
let h, render, act, RenderPanel, installServices, services, doc;
let indexedDBforStore = null;

before(async () => {
    // 1. the real Python worker's answers.
    const r = spawnSync(process.execPath, ["--import", "tsx", "--import", NO_CDN_URL, "--input-type=module", "-e", BOOT_SCRIPT], {
        cwd: ROOT, encoding: "utf8", input: JSON.stringify(CELLS), timeout: 240000, maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, WML_ROOT: ROOT },
    });
    assert.equal(r.error, undefined, `python-worker spawn failed: ${r.error?.message}`);
    assert.equal(r.status, 0, `python-worker boot failed: ${r.stderr?.slice(0, 2000)}`);
    const marker = r.stdout.lastIndexOf("\n@@JSON@@\n");
    assert.ok(marker >= 0, `no JSON in the worker's stdout: ${r.stdout?.slice(-500)} ${r.stderr?.slice(-500)}`);
    const list = JSON.parse(r.stdout.slice(marker + "\n@@JSON@@\n".length));
    for (const x of list) assert.equal(x.error, undefined, `${x.name}: ${x.error}`);
    answers = new Map(list.map((x) => [x.name, x]));

    // 2. jsdom + preact for RenderPanel (as tests/output-cell.test.mjs sets it up).
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.Node = dom.window.Node;
    globalThis.NodeFilter = dom.window.NodeFilter;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.ShadowRoot = dom.window.ShadowRoot;
    globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    doc = dom.window.document;
    ({ h, render } = require_("preact"));
    ({ act } = require_("preact/test-utils"));
    ({ RenderPanel } = await import("../src/sidebar/transcript/render-panel.tsx"));
    ({ installServices, services } = await import("../src/sidebar/services.ts"));

    // 3. the worker's own value store (fake-indexeddb) for withHeldValuesOnly's holder lookup.
    indexedDBforStore = new IDBFactory();
    globalThis.indexedDB = indexedDBforStore;
});
after(() => { try { pagePort?.close(); render?.(null, doc?.getElementById("root")); doc?.defaultView?.close(); } catch { /* gone */ } });

/** A stored value held by `session`, with `sentinel` as its one row. */
async function storedValue(idb, session, sentinel) {
    const key = (await new ValueStore({ idb, budgetBytes: () => 1e9 }).put(new Blob([`secret\n${sentinel}\n`]), { format: "csv", ...(session ? { session } : {}) })).key;
    return { key, sentinel };
}
const holdersOf = async (idb, key) => (await new ValueStore({ idb, budgetBytes: () => 1e9 }).rows()).find((row) => row.key === key)?.sessions ?? null;

/** The built worker's answer, as the offscreen document hands it to the background (the table and its cuts as the
 *  worker sent them). */
const sandboxAnswer = (name) => {
    const a = answers.get(name).answer;
    return { ok: true, stdout: a.stdout ?? "", value: a.value, ...(a.table !== undefined ? { table: a.table } : {}), ...(a.tableCuts !== undefined ? { tableCuts: a.tableCuts } : {}) };
};

/** One python_exec step of a worker-built run, with `answer` as the offscreen document's reply; returns the step's renderOut. */
async function stepFor(answer, opts = {}) {
    const evs = [];
    const r = await wireRun(async () => {}, {
        calls: [{ name: "python_exec", args: { code: "df" } }],
        onEvent: (e) => evs.push(e),
        pyAnswer: () => answer,
        ...opts,
    });
    const steps = evs.filter((e) => e?.kind === "agent-step" && e.tool === "python_exec" && e.renderOut !== undefined);
    assert.ok(steps.length, `the fixture: one python_exec step with a renderOut: ${JSON.stringify(evs.filter((e) => e?.kind === "agent-step").map((e) => e.tool))}`);
    return { renderOut: steps.at(-1).renderOut, step: steps.at(-1), run: r };
}

/** Mount a step's render desc in RenderPanel, run its effects and let a table they read be drawn; returns what it drew and
 *  any error thrown while rendering. */
async function draw(desc, servicesPatch) {
    const before = services();
    if (servicesPatch) installServices({ ...before, ...servicesPatch });
    const host = doc.getElementById("root");
    render(null, host);
    let error = null;
    try { await act(async () => { render(h(RenderPanel, { d: desc }), host); }); await act(async () => { await tick(0); }); }
    catch (e) { error = e; }
    const html = host.innerHTML;
    render(null, host);
    if (servicesPatch) installServices(before);
    return { error, html };
}

/** One agent session carrying a single python_exec step with `renderOut`. */
const sessionOf = (renderOut) => ({
    hash: "tbl1", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 2, status: "ok", turns: [], task: "a table", answers: [],
    steps: [{ step: 1, seq: 1, tool: "python_exec", arguments: { code: "df" }, result: "2", renderOut }],
});

// --- (1) a table a Python cell returns is used only when it has a table's shape ---

test("the Python worker attaches no table for a shape that is not a table", T, () => {
    const attachedBad = [];
    FORGED.forEach(([name], i) => {
        const attached = answers.get(`shape-${i}`).answer.table;
        if (attached !== undefined) attachedBad.push(`${name}: attached ${JSON.stringify(attached)}`);
    });
    assert.deepEqual(attachedBad, [], "the Python worker attached a non-table shape as a table");
});

test("control: the Python worker attaches a well-formed table unchanged", T, () => {
    const good = answers.get("good").answer.table;
    assert.deepEqual(good, GOOD, "a well-formed table is still attached unchanged");
});

test("a forged table shape leaves no table on the step and makes neither the step's render nor the Markdown and JSON exports throw", T, async () => {
    const bad = [];
    for (let i = 0; i < FORGED.length; i++) {
        const [name] = FORGED[i];
        const { renderOut } = await stepFor(sandboxAnswer(`shape-${i}`));
        if (renderOut?.df !== undefined) bad.push(`${name}: step df = ${JSON.stringify(renderOut.df).slice(0, 120)}`);
        // guards: the step's render draws without throwing.
        const drawn = await draw(renderOut);
        if (drawn.error) bad.push(`${name}: RenderPanel threw ${drawn.error?.message}`);
        // guards: both exports serialize the step without throwing.
        const s = sessionOf(renderOut);
        for (const [fmt, run] of [
            ["Markdown", () => serializeSession(s)],
            ["PDF/HTML", () => sessionToHtml(s, "run")],
            ["JSON", () => serializeSessionJson(s)],
            ["JSON document", () => sessionToJson(s)],
        ]) {
            try { run(); } catch (e) { bad.push(`${name}: ${fmt} export threw ${e?.message}`); }
        }
    }
    assert.deepEqual(bad, [], "a forged table shape was used, drew wrong, or threw in an export");
});

test("control: a well-formed table is drawn by RenderPanel and carried by the Markdown and JSON exports", T, async () => {
    const { renderOut } = await stepFor(sandboxAnswer("good"));
    assert.equal(JSON.stringify(renderOut.df), JSON.stringify(GOOD), "a well-formed table is the step's df");
    const drawn = await draw(renderOut);
    assert.equal(drawn.error, null, `RenderPanel threw: ${drawn.error?.stack}`);
    assert.match(drawn.html, />\s*9\s*</, "the table's cell 9 is drawn");
    const s = sessionOf(renderOut);
    for (const [fmt, text] of [["Markdown", serializeSession(s).md], ["PDF/HTML", sessionToHtml(s, "run")], ["JSON", serializeSessionJson(s)]]) {
        assert.match(text, /(^|[^\d])9([^\d]|$)/, `the ${fmt} export carries the table's cell`);
    }
});

// --- (2) a table names only a stored value its own run holds: the three routes, enumerated ---
//
// guards: the three routes are a page's answer envelope, a run's renderOut (sw-values.ts `withHeldValuesOnly`); a
// worker-built run's python_exec (worker-tools.ts `pythonShape`); and a page's `ml.pythonExec` (ml-python.ts
// `pythonExec`).

test("page answer envelope (withHeldValuesOnly): another session's stored key is dropped from a frame's df.value; the run's own key and its tab's disclosed key stay", T, async () => {
    const idb = indexedDBforStore;
    const { withHeldValuesOnly, runMayClaim } = await import("../src/sw/sw-values.ts");
    const other = await storedValue(idb, "other-run", "OTHER-SENTINEL-A");
    const own = await storedValue(idb, "this-run", "OWN-SENTINEL");
    const tabbed = await storedValue(idb, "page:7", "TAB-SENTINEL");
    const env = (key) => ({ renderOut: { type: "python-out", stdout: "", df: { columns: ["x"], rows: [[9]], rowCount: 2, value: key } } });
    const theirs = await withHeldValuesOnly(env(other.key), "this-run", runMayClaim(null));
    assert.equal(theirs.renderOut.df.value, undefined, `another session's key survived the page envelope: ${JSON.stringify(theirs.renderOut.df)}`);
    assert.equal((await withHeldValuesOnly(env(own.key), "this-run", runMayClaim(null))).renderOut.df.value, own.key, "control: the run's own key stays");
    assert.equal((await withHeldValuesOnly(env(tabbed.key), "this-run", runMayClaim("page:7"))).renderOut.df.value, tabbed.key, "control: a page-built run's disclosed tab key stays");
});

test("worker-built python_exec (worker-tools.ts pythonShape): a value key in the table text that is not the worker's own key is dropped, and no stored rows of it are read or drawn", T, async () => {
    const idb = new IDBFactory();
    const other = await storedValue(idb, "other-run", "OTHER-SENTINEL-W");
    const answer = { ok: true, stdout: "", value: "2", table: { columns: ["x"], rows: [[9]], rowCount: SIZE_N, value: other.key } };
    const { renderOut, run } = await stepFor(answer, { idb });
    assert.ok(renderOut.df, "positive control: the well-formed table is the step's df");
    assert.equal(renderOut.df.value, undefined, `the table text's other-session key reached the step's df: ${JSON.stringify(renderOut.df)}`);
    assert.deepEqual(await holdersOf(idb, other.key), ["other-run"], "the run took no hold on another session's value");
    // guards: the sidebar's table view reads the whole value by that key alone when it is in summary mode (rowCount >
    // PY_DF_ROWS); the spy catches a read of the table text's key and the HTML any stored row it drew.
    const reads = [];
    const drawn = await draw(renderOut, { storedTable: async (key) => { reads.push(key); return { rowCount: 1, columns: { x: [other.sentinel] } }; } });
    assert.equal(drawn.error, null, `RenderPanel threw: ${drawn.error?.stack}`);
    assert.deepEqual(reads, [], `the panel read stored rows by the forged key: ${JSON.stringify(reads)}`);
    assert.ok(!drawn.html.includes(other.sentinel), "the other session's stored rows were drawn");
    assert.ok(run, "the fixture: the run ended");
});

test("worker-built python_exec control: the worker's own valueKey is kept, and a table text's other key beside it does not replace it or get read", T, async () => {
    const idb = new IDBFactory();
    const other = await storedValue(idb, "other-run", "OTHER-SENTINEL-W2");
    const own = await storedValue(idb, "", "OWN-SENTINEL-W2");
    const answer = { ok: true, stdout: "", value: "2", valueKey: own.key, table: { columns: ["x"], rows: [[9]], rowCount: SIZE_N, value: other.key } };
    const { renderOut, run } = await stepFor(answer, { idb });
    assert.equal(renderOut.df.value, own.key, "the worker's own key is the df's value");
    assert.deepEqual(await holdersOf(idb, other.key), ["other-run"], "no hold on the tabled other key");
    assert.ok((await holdersOf(idb, own.key) ?? []).includes(run.hash), "the run holds its own returned frame");
    const reads = [];
    const drawn = await draw(renderOut, { storedTable: async (key) => { reads.push(key); return { rowCount: 1, columns: { x: [own.sentinel] } }; } });
    assert.equal(drawn.error, null, `RenderPanel threw: ${drawn.error?.stack}`);
    assert.deepEqual(reads, [own.key], "control: the spy reads the run's OWN key (so a read is seen), and not the other's");
    assert.ok(drawn.html.includes(own.sentinel), "control: the rows read by the run's own key are drawn");
});

/** A page world's end of the channel for ml.pythonExec: a fake window whose one dispatched port (page-channel.ts opens
 *  its main side once and keeps it) answers each PYTHON_EXEC_REQUEST with the current `pageAnswer`. */
let pageWin = null, pagePort = null, pageAnswer = null;
async function pythonExecAnswer(answer) {
    const { pythonExec } = await import("../src/ml/ml-python.ts");
    pageAnswer = answer;
    if (!pageWin) {
        pageWin = { dispatchEvent: (e) => {
            pagePort = e.ports[0];
            pagePort.onmessage = (ev) => {
                if (ev.data?.type !== "PYTHON_EXEC_REQUEST") return;
                pagePort.postMessage({ type: "PYTHON_EXEC_RESPONSE", requestId: ev.data.requestId, result: pageAnswer });
            };
            return true;
        } };
    }
    const realWin = globalThis.window;
    globalThis.window = pageWin;
    try {
        const r = await pythonExec.call({}, "x = 1");
        assert.ok(pagePort, "the fixture: the page channel handed its port");
        return r;
    } finally { globalThis.window = realWin; }
}

test("page ml.pythonExec (ml-python.ts): a value key in the table text that is not the worker's own key is dropped, and no stored rows of it are read or drawn", T, async () => {
    const other = await storedValue(indexedDBforStore, "other-run", "OTHER-SENTINEL-P");
    const r = await pythonExecAnswer({ ok: true, stdout: "", value: "2", table: { columns: ["x"], rows: [[9]], rowCount: SIZE_N, value: other.key } });
    assert.ok(r.resultTable, "positive control: the well-formed table reached resultTable");
    assert.equal(r.resultTable.value, undefined, `the table text's other-session key reached resultTable: ${JSON.stringify(r.resultTable)}`);
    const reads = [];
    const drawn = await draw({ type: "python-out", stdout: "", value: "2", df: r.resultTable }, { storedTable: async (key) => { reads.push(key); return { rowCount: 1, columns: { x: [other.sentinel] } }; } });
    assert.equal(drawn.error, null, `RenderPanel threw: ${drawn.error?.stack}`);
    assert.deepEqual(reads, [], `the panel read stored rows by the forged key: ${JSON.stringify(reads)}`);
    assert.ok(!drawn.html.includes(other.sentinel), "the other session's stored rows were drawn");
});

test("page ml.pythonExec control: the worker's own valueKey is kept, and a table text's other key beside it does not replace it", T, async () => {
    const other = await storedValue(indexedDBforStore, "other-run", "OTHER-SENTINEL-P2");
    const own = await storedValue(indexedDBforStore, "this-run", "OWN-SENTINEL-P2");
    const r = await pythonExecAnswer({ ok: true, stdout: "", value: "2", valueKey: own.key, table: { columns: ["x"], rows: [[9]], rowCount: SIZE_N, value: other.key } });
    assert.equal(r.resultTable.value, own.key, "the worker's own key is the resultTable's value");
    const reads = [];
    const drawn = await draw({ type: "python-out", stdout: "", value: "2", df: r.resultTable }, { storedTable: async (key) => { reads.push(key); return { rowCount: 1, columns: { x: [own.sentinel] } }; } });
    assert.equal(drawn.error, null, `RenderPanel threw: ${drawn.error?.stack}`);
    assert.deepEqual(reads, [own.key], "control: the spy reads the run's OWN key, and not the other's");
    assert.ok(drawn.html.includes(own.sentinel), "control: the rows read by the run's own key are drawn");
});

// --- (3) size: bounded as a real frame is; the magnitude is measured, not asserted ---

test("a table a cell returns is bounded as a real one is: the rows the worker attaches never exceed a real frame's preview", T, () => {
    const real = answers.get("real-big").answer.table;
    const realRows = Array.isArray(real?.rows) ? real.rows.length : null;
    assert.equal(realRows, 200, "the fixture: a real 5000-row frame's table preview is 200 rows");
    const forged = answers.get("forged-big").answer.table;
    const attached = Array.isArray(forged?.rows) ? forged.rows.length : 0;
    assert.ok(attached <= realRows, `a well-formed 5000-row table text attached ${attached} rows; a real 5000-row frame's preview is ${realRows}`);
});

test("SIZE (measured, not asserted): figures for a 5000-row forged table text against a real 5000-row frame", T, async () => {
    const rowsOf = (a) => a.table?.rows?.length;
    const realAns = sandboxAnswer("real-big");
    const forgedAns = sandboxAnswer("forged-big");
    const realW = await stepFor({ ...realAns, valueKey: "preview-key" });
    const forgedW = await stepFor(forgedAns);
    const md = (ro) => serializeSession(sessionOf(ro)).md.length;
    const js = (ro) => serializeSessionJson(sessionOf(ro)).length;
    const fig = {
        real: { workerRows: rowsOf(answers.get("real-big").answer), ipcBytes: answers.get("real-big").ipcBytes, dfRows: realW.renderOut.df?.rows.length, dfBytes: JSON.stringify(realW.renderOut.df).length, stepEventBytes: JSON.stringify(realW.step).length, markdownBytes: md(realW.renderOut), jsonBytes: js(realW.renderOut) },
        forged: { workerRows: rowsOf(answers.get("forged-big").answer), dfRows: forgedW.renderOut.df?.rows.length, dfBytes: JSON.stringify(forgedW.renderOut.df).length, stepEventBytes: JSON.stringify(forgedW.step).length, markdownBytes: md(forgedW.renderOut), jsonBytes: js(forgedW.renderOut) },
    };
    console.log("SIZE MEASURE", JSON.stringify(fig));
    // guards: a real frame's preview is the first 200 rows, the rest in the stored IPC.
    assert.equal(fig.real.workerRows, 200, "the real frame's table preview is 200 rows");
    assert.equal(realW.renderOut.df.rowCount, SIZE_N, "with the whole frame's row count");
    // pin: the forged figures are measured, not asserted.
});

// --- (4) a cut of a returned table is recorded: a column name past the cell limit, as a cut cell is ---

test("a Python table's column name past the cell limit is cut to it, and the cut is a python/table-capped record of the run's execution log", T, async () => {
    const C = PAGE_TABLE_CAPS.cell, ans = answers.get("long-name").answer;
    assert.deepEqual(ans.table.columns.map((c) => c.length), [C, 2, C], "the worker cuts the long column names to the cell limit");
    assert.deepEqual(ans.tableCuts, [{ field: "columns", what: "cell", from: 2, to: C }], "the worker notes one cut cell for the long column names");
    const { renderOut, run } = await stepFor(sandboxAnswer("long-name"));
    assert.equal(JSON.stringify(renderOut.df.columns.map((c) => c.length)), JSON.stringify([C, 2, C]), "the step's table carries the column names cut");
    const said = plain((await run.bg.context.__mlRunLog.all()).filter((e) => e.run === run.hash && e.kind === "table-capped"));
    assert.deepEqual(said.map((e) => [e.level, e.subsystem, e.reason, e.detail]), [["warn", "python", "cell", { field: "columns", from: 2, to: C }]], "the cut is a python/table-capped record");
});

test("a page's table answer with a column name past the cell limit is cut to it, and the cut is a page/answer-capped record of the run's execution log", T, async () => {
    const C = PAGE_TABLE_CAPS.cell, evs = [];
    const r = await wireRun(async () => {}, {
        calls: [{ name: "click", args: { selector: "#x" } }],
        onEvent: (e) => evs.push(e),
        // Only the call itself carries the table; its render preview and precheck answer as a page's do, with no render.
        pageAnswer: (m) => (m?.payload?.renderOnly || m?.payload?.precheck || m?.payload?.finish ? { result: "" }
            : { result: "a table", renderOut: { type: "table", columns: [LONG_NAME, "ok"], rows: [[1, 2]] } }),
    });
    const steps = evs.filter((e) => e?.kind === "agent-step" && e.tool === "click" && e.renderOut !== undefined);
    assert.ok(steps.length, `the fixture: one click step with a renderOut: ${JSON.stringify(evs.filter((e) => e?.kind === "agent-step").map((e) => e.tool))}`);
    assert.deepEqual(plain(steps.at(-1).renderOut.columns).map((c) => c.length), [C, 2], "the step's table carries the column names cut");
    const said = plain((await r.bg.context.__mlRunLog.all()).filter((e) => e.run === r.hash && e.kind === "answer-capped"));
    assert.deepEqual(said.map((e) => [e.level, e.subsystem, e.reason, e.detail]), [["warn", "page", "cell", { tool: "click", slot: "renderOut", field: "columns", from: 1, to: C }]], "the cut is a page/answer-capped record");
});

// --- (5) the edges of a table's shape: the column limit for zero and one row, and an array with a hole ---

test("the column limit of a Python table: a table of no rows or one row with up to the cell limit of columns is accepted, one past it is cut", T, () => {
    const C = PAGE_TABLE_CAPS.cells;
    // pin: a table of no rows or one row with up to the cell limit of columns is accepted, one past it is cut.
    const shapes = {
        "no rows": (n) => ({ columns: Array(n).fill("c"), rows: [] }),
        "one row": (n) => ({ columns: Array(n).fill("c"), rows: [Array(n).fill(7)] }),
    };
    for (const [name, make] of Object.entries(shapes)) {
        const at = make(C), cutsAt = [];
        const kept = pythonTable(at, (c) => cutsAt.push(c));
        assert.ok(kept, `${name}: a table of ${C} columns is a table`);
        assert.equal(kept.columns, at.columns, `${name}: a table at the limit keeps its columns as they came`);
        assert.equal(kept.columns.length, C, `${name}: a table of ${C} columns keeps all of them`);
        assert.equal(kept.rows.length, at.rows.length, `${name}: the rows are kept`);
        assert.deepEqual(cutsAt, [], `${name}: no cut is noted at the limit`);
        const past = make(C + 1), cutsPast = [];
        const cut = pythonTable(past, (c) => cutsPast.push(c));
        assert.ok(cut, `${name}: one column past the limit is still a table`);
        assert.equal(cut.columns.length, C, `${name}: one column past the limit is cut to ${C}`);
        assert.deepEqual(cutsPast, [{ field: "columns", what: "columns", from: C + 1, to: C }], `${name}: the cut of the columns is noted`);
        if (at.rows.length === 1) assert.equal(cut.rows[0].length, C, `${name}: the row is cut to the columns kept`);
    }
});

test("pythonTable: a rows or columns array with a hole is not a table, built without JSON.parse", T, () => {
    const holeyRows = { columns: ["x"], rows: [[1], , [2]] };
    const holeyColumns = { columns: ["x", , "y"], rows: [] };
    assert.ok(!(1 in holeyRows.rows), "the fixture: rows[1] is a hole");
    assert.ok(!(1 in holeyColumns.columns), "the fixture: columns[1] is a hole");
    assert.equal(pythonTable(holeyRows), undefined, "a hole in the rows is not a table");
    assert.equal(pythonTable(holeyColumns), undefined, "a hole in the columns is not a table");
    assert.equal(JSON.stringify(pythonTable({ columns: ["x"], rows: [[1], [2], [3]] })), JSON.stringify({ columns: ["x"], rows: [[1], [2], [3]] }), "control: the dense rows are a table");
    assert.equal(JSON.stringify(pythonTable({ columns: ["x", "y"], rows: [[1, 2]] })), JSON.stringify({ columns: ["x", "y"], rows: [[1, 2]] }), "control: the dense columns are a table");
});

test("a worker-built python_exec answer whose table has a hole in its rows or columns leaves no table on the step", T, async () => {
    for (const table of [{ columns: ["x"], rows: [[1], , [2]] }, { columns: ["x", , "y"], rows: [] }]) {
        const { renderOut } = await stepFor({ ok: true, stdout: "", value: "2", table });
        assert.equal(renderOut?.df, undefined, `a holey table reached the step's df: ${JSON.stringify(renderOut?.df)}`);
    }
    const dense = await stepFor({ ok: true, stdout: "", value: "2", table: { columns: ["x"], rows: [[1], [2], [3]] } });
    assert.equal(JSON.stringify(dense.renderOut.df), JSON.stringify({ columns: ["x"], rows: [[1], [2], [3]] }), "control: the dense table is the step's df");
});

test("page ml.pythonExec: an answer whose table has a hole in its rows or columns carries no resultTable", T, async () => {
    for (const table of [{ columns: ["x"], rows: [[1], , [2]] }, { columns: ["x", , "y"], rows: [] }]) {
        const r = await pythonExecAnswer({ ok: true, stdout: "", value: "2", table });
        assert.equal(r.resultTable, undefined, `a holey table reached resultTable: ${JSON.stringify(r.resultTable)}`);
    }
    const dense = await pythonExecAnswer({ ok: true, stdout: "", value: "2", table: { columns: ["x"], rows: [[1], [2], [3]] } });
    assert.equal(JSON.stringify(dense.resultTable), JSON.stringify({ columns: ["x"], rows: [[1], [2], [3]] }), "control: the dense table reaches resultTable");
});
