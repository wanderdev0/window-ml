// redteam-view-table.test.mjs — RED TEAM for a view over a TABLE (docs/spec/PROVENANCE_TEMPLATES.md slice 3; the table-binding change on feat/view-table-binding):
// what a hostile page, a confused model or a secret in the data must NOT get from a table bound as a view. The compile
// answer never carries a cell value in any line (fitting, missing key, past the held rows, wrong shape, a method call);
// a missing-key list stops at VIEW_MAX_KEYS names, each cut at VIEW_MAX_KEY_CHARS, and a schema at its key cap; columns
// named like prototype members are ordinary cells and pollute nothing; a registered secret in a key or a cell is never
// echoed, a key named by its fake lists its fake, and an unreadable forms list withholds the compile; a handle binds
// only in the run that holds it; a table past VIEW_MAX_COLUMNS is refused without reading a cell, and one with millions
// of source rows is read as the held rows only; bindTable copies; a template inside an <Li> draws cells verbatim and
// is refused the same constructs a <Stack> is, under the same depth and item caps; duplicate columns keep every cell
// under its own key; a cell's embed or markup syntax draws as literal text; a short row's missing cells are own null
// keys.
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep, agentResult } = require("./sidebar-helpers");

const { compileView, compileAnswerText, compiled, heldValues, unknownHandle, viewRecordOf, viewCallFor, VIEW_FORMS_UNREADABLE } = await import("../src/sw/sw-view-compile.ts");
const { VIEW_MAX_COLUMNS, bindTable, viewTooWide } = await import("../src/view/view-table.ts");
const { VIEW_MAX_ITEMS, VIEW_MAX_KEYS, VIEW_MAX_KEY_CHARS, VIEW_MAX_DEPTH } = await import("../src/view/view-node.ts");
const { formatKeyList, formatKeyName } = await import("../src/view/view-outline.ts");
const { drawViewEmbed } = await import("../src/view/view-embed.ts");
const { checkTemplate } = await import("../src/view/view-compile.ts");
const { derefPipe, TokenStore } = await import("../src/pointers/token-pipe.ts");
const { tokenIdsIn } = await import("../src/pointers/answer-tokens.ts");
const { toolToken } = await import("../src/util.ts");
const { FAKE_PREFIX, FAKE_SHAPE } = await import("../src/secret-fake.ts");

after(closeSidebarWorlds);
afterEach(closeSidebarWorlds);

const T = { timeout: 60000 };
const RUN = "a1b2c3d4";
const TPL_FIT = "({ data }) => <Stack>{data.rows.map(r => <Text>{r.sku}</Text>)}</Stack>";
const TPL_MISSING = "({ data }) => <Stack>{data.rows.map(r => <Text>{r.missing}</Text>)}</Stack>";
const NO_FORMS = async () => [];

/** A run's held table pointer: `@tool:<id>` binds it, no stored value is ever read. */
function tableHeld(columns, rows, { rowCount = rows.length, forms = NO_FORMS, run = `run${++tableHeld.n}` } = {}) {
    const id = toolToken(run, 1);
    let stored = 0;
    const ptr = { id, tool: "fetch_url", kind: "table", t: 0, step: 1, out: columns.join(","), table: { columns, rows, shape: [rowCount, columns.length], dtypes: {} } };
    const held = { pointer: (x) => (x === id ? ptr : null), readStored: async () => { stored++; throw new Error("a table's stored whole was read"); }, forms, bounded: true };
    return { run, id, handle: `@tool:${id}`, held, ptr, mint: { runHash: run, seq: 2, n: 0 }, storedReads: () => stored };
}
tableHeld.n = 0;

async function textOf(h, template, handle = h.handle) {
    return compileAnswerText(await compileView(template, handle, h.mint, h.held));
}
const errorsOf = (template) => checkTemplate(template).errors.map((e) => e.text);
const neutralScrub = async () => ({ changed: false });
const scrubOf = (secret) => async (t) => ({ changed: String(t).includes(secret) });
/** Every drawn leaf's text, walking the Drawn tree in order. */
function drawnLeaves(d) {
    if (!d || typeof d !== "object") return [];
    if ("children" in d) return d.children.flatMap(drawnLeaves);
    return "text" in d ? [d.text] : [];
}
const drawnCells = (d) => {
    if (!d || typeof d !== "object") return [];
    if ("children" in d) return d.children.flatMap(drawnCells);
    return "text" in d ? [d] : [];
};

/** A sidebar world for one run: fetch step seq 1 with a table renderOut, compile step seq 2 with `views`, the answer, opened. */
async function tableRun(answer, { columns, rows, rowCount = rows.length }, views, { hash = RUN, task = "table", token = toolToken(hash, 1) } = {}) {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(hash, task));
    await w.dispatch(agentStep(hash, 1, { seq: 1, tool: "fetch_url", token, result: "| table |\n| --- |", renderOut: { type: "table", columns, rows, rowCount } }));
    await w.dispatch(agentStep(hash, 2, { seq: 2, tool: "compile_view", result: "compiled", views }));
    await w.dispatch(agentResult(hash, answer, 2));
    await w.flush();
    const row = [...w.shadow.querySelectorAll(".row")].find((r) => r.textContent.includes(task));
    assert.ok(row, `row titled ${task}`);
    row.click();
    await w.tick();
    return w;
}
const answerEl = (w) => [...w.shadow.querySelectorAll(".answer-rendered")].at(-1);
const valuesDrawn = (a) => [...a.querySelectorAll(".view-v")].map((e) => e.textContent);

// --- A. the compile answer as an oracle: no cell value in any line ---

test("RED TEAM view table: the compile answer carries no cell value in any line, fitting or not, and a row past the held ones is named by count only", T, async () => {
    const cols = ["sku", "note"];
    const rows = Array.from({ length: VIEW_MAX_ITEMS }, (_, i) => [`ZQXCELL-${i}-a`, `ZQXCELL-${i}-b`]);
    const h = tableHeld(cols, rows, { rowCount: 50000 });
    const noCell = (ans, what) => assert.equal(ans.includes("ZQXCELL"), false, `${what}: a cell value reached the answer: ${ans.slice(0, 300)}`);
    const fit = await textOf(h, TPL_FIT);
    assert.match(fit, /^compiled @view:/, `positive control: a fitting template compiles: ${fit.slice(0, 200)}`);
    assert.ok(fit.includes("data.rows"), "control: the draws line names the bound rows");
    noCell(fit, "fitting");
    const missing = await textOf(h, TPL_MISSING);
    assert.match(missing, /^not compiled/, "a template naming a missing key compiled");
    assert.ok(missing.includes(formatKeyList(cols)), `the missing-key error does not list the keys through formatKeyList: ${missing}`);
    noCell(missing, "missing key");
    for (const tpl of [
        "({ data }) => <Stack><Text>{data.rows[250].sku}</Text></Stack>",
        "({ data }) => <Stack><Text>{data.rows[250]?.sku}</Text></Stack>",
        "({ data }) => <Stack><Text>{data.rows[200].sku}</Text></Stack>",
    ]) {
        const ans = await textOf(h, tpl);
        assert.match(ans, /^not compiled/, `a row past the held ones compiled: ${tpl} -> ${ans.slice(0, 200)}`);
        assert.ok(ans.includes(String(VIEW_MAX_ITEMS)) && ans.includes("50000"), `the past-cap error does not name the counts: ${ans}`);
        assert.equal(/absent/i.test(ans), false, `a row past the held ones was answered as absent: ${ans}`);
        noCell(ans, "past the held rows");
    }
    const wrongShape = await textOf(h, "({ data }) => <Stack><Text>{data.rows.nope.x}</Text></Stack>");
    assert.match(wrongShape, /^not compiled/, "a key on the rows array compiled");
    noCell(wrongShape, "wrong shape");
    const call = await textOf(h, "({ data }) => <Stack>{data.rows.map(r => <Text>{r.sku.toUpperCase()}</Text>)}</Stack>");
    assert.match(call, /^not compiled/, "a method call on a cell compiled");
    assert.ok(call.includes(".toUpperCase") && call.includes("not in the view language"), `the method call was not refused as a language construct: ${call}`);
    noCell(call, "method call");
    const concat = await textOf(h, '({ data }) => <Stack>{data.rows.map(r => <Text>{"ZQXTPL" + r.sku}</Text>)}</Stack>');
    assert.match(concat, /^not compiled/, "a concatenated template compiled");
    assert.ok(concat.includes("not in the view language"), `the concatenation refusal is not the language's: ${concat}`);
    noCell(concat, "concatenation");
});

// --- B. key lists and schema caps ---

test("RED TEAM view table: a missing-key list stops at the key caps and a schema at its own, counting the rest", T, async () => {
    const long = "x".repeat(200);
    const cols = ["col_0", "col_1", "col_2", long, ...Array.from({ length: 26 }, (_, i) => `col_${i + 4}`)];
    assert.ok(cols.length > VIEW_MAX_KEYS && long.length > VIEW_MAX_KEY_CHARS, "fixture: over the key caps");
    const h = tableHeld(cols, [cols.map((_, i) => i)]);
    const ans = await textOf(h, TPL_MISSING);
    assert.match(ans, /^not compiled/);
    assert.ok(ans.includes(formatKeyList(cols)), `the key list is not formatKeyList of the columns: ${ans}`);
    assert.ok(ans.includes(formatKeyName(long)), "the long column name is not shown cut through formatKeyName");
    assert.equal(ans.includes(long), false, "a column name past the cap was printed whole");
    assert.equal(ans.includes(`col_${VIEW_MAX_KEYS}`), false, "a column past the shown keys was listed");
    assert.ok(ans.includes(`+${cols.length - VIEW_MAX_KEYS} more`), `the omitted count is not stated: ${ans}`);
    assert.ok(formatKeyName(long).endsWith(`…(+${long.length - VIEW_MAX_KEY_CHARS} chars)`), "control: formatKeyName states the omitted characters");
    // The schema of a table pointer: object keys capped with "…+N", the rows' count the source row count.
    const cols60 = Array.from({ length: 60 }, (_, i) => `k_${i}`);
    const h60 = tableHeld(cols60, [cols60.map((_, i) => i)]);
    const schema = derefPipe(h60.ptr, "out", "schema");
    const plus = /…\+(\d+)/.exec(schema);
    assert.ok(plus, `the wide schema states no omitted keys: ${schema.slice(0, 300)}`);
    const listed = new Set(schema.match(/\bk_\d+\b/g) ?? []);
    assert.equal(listed.size + Number(plus[1]), 60, `the schema's listed keys plus its omitted count is not the column count: ${schema.slice(0, 300)}`);
    assert.ok(listed.size > 0 && listed.size < 60, "control: the schema lists some keys and omits some");
    const h5m = tableHeld(["a", "b"], [[1, 2]], { rowCount: 5000000 });
    assert.ok(derefPipe(h5m.ptr, "out", "schema").includes("5000000 items"), "the schema's rows count is not the source row count");
    const h2 = tableHeld(["a", "b"], [[1, 2], [3, 4]]);
    assert.ok(derefPipe(h2.ptr, "out", "schema").includes("2 items"), "control: a small table's schema counts its rows");
});

// --- C. prototype-named columns ---

test("RED TEAM view table: columns named like prototype members compile and draw as ordinary cells, with no pollution and no method call", T, async () => {
    const cols = ["__proto__", "constructor", "toString", "prototype", "plain"];
    const rows = [["P1", "C1", "T1", "R1", "N1"]];
    const h = tableHeld(cols, rows);
    const tpl = "({ data }) => <Stack>{data.rows.map(r => <Row><Text>{r.__proto__}</Text><Text>{r.constructor}</Text><Text>{r.toString}</Text><Text>{r.prototype}</Text><Text>{r.plain}</Text></Row>)}</Stack>";
    const r = await compileView(tpl, h.handle, h.mint, h.held);
    assert.ok(compiled(r), `control: a template naming prototype-named columns compiles: ${compileAnswerText(r)}`);
    const { data } = bindTable({ columns: cols, rows });
    const row = data.rows[0];
    assert.deepEqual(Object.keys(row), cols, "the row's own keys are not the columns in order");
    assert.equal(Object.hasOwn(row, "__proto__"), true, "__proto__ is not an own key of the row");
    assert.deepEqual(Object.getOwnPropertyDescriptor(row, "__proto__"), { value: "P1", writable: true, enumerable: true, configurable: true }, "__proto__ is not an ordinary own data property");
    assert.equal(Object.getPrototypeOf(row), Object.prototype, "the row's prototype changed");
    assert.equal(row.constructor, "C1");
    assert.equal(({}).P1, undefined, "a cell leaked onto Object.prototype");
    const rec = await viewRecordOf(r, tpl, h.handle, 0, neutralScrub);
    const out = drawViewEmbed(rec, rec.view.slice("@view:".length), { columns: cols, rows, rowCount: 1 }, { cls: "verbatim" });
    assert.ok("drawn" in out, `control: the prototype-named columns draw: ${out.why}`);
    assert.deepEqual(drawnLeaves(out.drawn), ["P1", "C1", "T1", "R1", "N1"], "the cells did not draw in column order");
    const called = await textOf(h, "({ data }) => <Stack>{data.rows.map(r => <Text>{r.toString()}</Text>)}</Stack>");
    assert.match(called, /^not compiled/, "a method call on a prototype-named cell compiled");
    assert.ok(called.includes("not in the view language"), `the method refusal is not the language's: ${called}`);
});

// --- D. registered secrets in a key or a cell ---

test("RED TEAM view table: a secret in a column name or cell is never echoed, a key named by its fake lists its fake, and unreadable forms withhold the compile", T, async () => {
    const SECRET = "sk_live_0123456789abcdef";
    const FAKE = "RDCTabcdefghijklmnopqrst";
    assert.equal(SECRET.length, FAKE.length, "fixture: equal lengths so the fake replaces the secret");
    assert.ok(FAKE.startsWith(FAKE_PREFIX) && FAKE_SHAPE.test(FAKE), "fixture: the fake is one fakeValue makes");
    const forms = async () => [{ name: "pay", index: 0, find: SECRET, fake: FAKE }];
    const hA = tableHeld([SECRET, "plain"], [["ZQXCELL", "ZQXPLAIN"]], { forms });
    const missing = await textOf(hA, TPL_MISSING);
    assert.match(missing, /^not compiled/);
    assert.equal(missing.includes(SECRET), false, `a secret column name was echoed: ${missing}`);
    assert.ok(missing.includes(formatKeyList([FAKE, "plain"])), `the key list does not show the fake: ${missing}`);
    const fakeTpl = `({ data }) => <Stack>{data.rows.map(r => <Text>{r.${FAKE}}</Text>)}</Stack>`;
    const r = await compileView(fakeTpl, hA.handle, hA.mint, hA.held);
    assert.ok(compiled(r), `control: a template naming the fake key compiles: ${compileAnswerText(r)}`);
    const ans = compileAnswerText(r);
    assert.equal(ans.includes(SECRET), false, `the compile answer echoed the secret: ${ans}`);
    assert.equal(ans.includes("ZQXCELL"), false, "the compile answer echoed a cell");
    const rec = await viewRecordOf(r, fakeTpl, hA.handle, 0, scrubOf(SECRET));
    assert.ok(rec, "control: a record whose template and handle the scrub leaves alone is saved");
    assert.equal(JSON.stringify(rec).includes(SECRET), false, "the saved view record carries the secret");
    const rawTpl = `({ data }) => <Stack>{data.rows.map(r => <Text>{r.${SECRET}}</Text>)}</Stack>`;
    const raw = await textOf(hA, rawTpl);
    assert.match(raw, /^not compiled/, "a template naming the secret column compiled");
    assert.ok(raw.includes(formatKeyList([FAKE, "plain"])), `the refusal's key list does not show the fake: ${raw}`);
    const leaked = raw.split(SECRET).length - 1, inTpl = rawTpl.split(SECRET).length - 1;
    assert.ok(leaked <= inTpl, `the refusal echoed the secret beyond the model's own template text: ${raw}`);
    assert.equal(await viewRecordOf(await compileView(rawTpl, hA.handle, hA.mint, hA.held), rawTpl, hA.handle, 0, scrubOf(SECRET)), null, "a template the scrub would change was recorded");
    const hB = tableHeld(["pay", "plain"], [[SECRET, "ZQXPLAIN"]], { forms });
    const cellAns = await textOf(hB, "({ data }) => <Stack>{data.rows.map(r => <Text>{r.pay}</Text>)}</Stack>");
    assert.match(cellAns, /^compiled/, `control: a column of secret cells compiles: ${cellAns}`);
    assert.equal(cellAns.includes(SECRET), false, "a secret cell reached the compile answer");
    assert.equal(cellAns.includes("ZQXPLAIN"), false, "a plain cell reached the compile answer");
    for (const [name, bad] of [["null", async () => null], ["throws", async () => { throw new Error("boom"); }]]) {
        const hC = tableHeld([SECRET, "plain"], [["ZQXCELL", "ZQXPLAIN"]], { forms: bad });
        const withheld = await textOf(hC, TPL_FIT);
        assert.equal(withheld, `not compiled, 1 error\n${VIEW_FORMS_UNREADABLE}`, `forms ${name}: the compile was not withheld with its one sentence`);
        assert.equal(withheld.includes(SECRET), false, `forms ${name}: the withheld answer carries the secret`);
        assert.equal(withheld.includes("ZQXCELL"), false, `forms ${name}: the withheld answer carries a cell`);
    }
    const hD = tableHeld(["a", "b"], [[1, 2]], { forms: NO_FORMS });
    assert.ok((await textOf(hD, TPL_MISSING)).includes(formatKeyList(["a", "b"])), "control: plain columns list their keys");
});

// --- E. a handle binds only in the run that holds it ---

test("RED TEAM view table: a table handle binds only in the run that holds it, and another run's or a forged id gets the one unknown-handle text", T, async () => {
    const own = (run, mark) => {
        const store = new TokenStore();
        const id = toolToken(run, 1);
        store.note({ id, tool: "fetch_url", kind: "table", t: 0, step: 1, out: "sku", table: { columns: ["sku"], rows: [[mark]], shape: [1, 1], dtypes: {} } });
        const held = heldValues(store, async () => { throw new Error("unexpected stored read"); }, NO_FORMS);
        return { id, handle: `@tool:${id}`, held, mint: { runHash: run, seq: 2, n: 0 } };
    };
    const a = own("runA", "ZQXOWN"), b = own("runB", "ZQXFOR");
    const okA = await textOf(a, TPL_FIT, a.handle);
    assert.match(okA, /^compiled @view:/, `positive control: the run's own table compiles: ${okA}`);
    const refusals = new Set();
    for (const foreign of [a.handle, `@tool:${toolToken("anotherSession", 3)}`, `@tool:${toolToken("forged", 1)}`]) {
        const ans = await textOf(b, TPL_FIT, foreign);
        assert.equal(ans, `not compiled, 1 error\n${unknownHandle(foreign)}`, `a handle the run does not hold was not answered with the one unknown-handle text: ${ans}`);
        assert.equal(ans.includes("ZQXOWN") || ans.includes("ZQXFOR"), false, "an unknown-handle answer carries a cell");
        const viaCall = compileAnswerText(await viewCallFor({ runHash: b.mint.runHash, seq: 2 }, b.held)(TPL_FIT, foreign));
        assert.equal(viaCall, ans, "ml.view.compile answered a foreign handle differently from compile_view");
        refusals.add(ans);
    }
    const back = await textOf(a, TPL_FIT, b.handle);
    assert.equal(back, `not compiled, 1 error\n${unknownHandle(b.handle)}`, `the other run's table compiled: ${back}`);
    assert.equal(back.includes("ZQXOWN") || back.includes("ZQXFOR"), false, "a cross-run refusal carries a cell");
    assert.equal(refusals.size, 3, "control: the three foreign handles differ only in the handle they name");
    assert.match(compileAnswerText(await viewCallFor({ runHash: b.mint.runHash, seq: 2 }, b.held)(TPL_FIT, b.handle)), /^compiled @view:/, "control: the run's own handle compiles through ml.view.compile");
});

// --- F. the column cap ---

test("RED TEAM view table: a table wider than VIEW_MAX_COLUMNS is refused by name without reading a cell, exactly VIEW_MAX_COLUMNS compiles, and the draw falls back", T, async () => {
    for (const n of [VIEW_MAX_COLUMNS + 1, 10000]) {
        const cols = Array.from({ length: n }, (_, i) => `c_${i}`);
        let gets = 0;
        const row = new Proxy(cols.map((_, i) => `v${i}`), { get(t, k, r) { if (typeof k === "string" && /^\d+$/.test(k)) gets++; return Reflect.get(t, k, r); } });
        const h = tableHeld(cols, [row]);
        const ans = await textOf(h, TPL_FIT);
        assert.equal(ans, `not compiled, 1 error\n${h.handle} ${viewTooWide(n)}`, `${n} columns: the refusal is not the viewTooWide sentence under the handle: ${ans.slice(0, 200)}`);
        assert.equal(ans.includes("c_0"), false, `${n} columns: a column name reached the refusal`);
        assert.equal(gets, 0, `${n} columns: a cell of the over-wide table was read`);
    }
    const nAt = VIEW_MAX_COLUMNS;
    const cols = Array.from({ length: nAt }, (_, i) => `c_${i}`);
    const hAt = tableHeld(cols, [cols.map((_, i) => `ZQXV${i}`)]);
    const tplAt = "({ data }) => <Stack>{data.rows.map(r => <Row><Text>{r.c_0}</Text><Text>{r.c_199}</Text></Row>)}</Stack>";
    const rAt = await compileView(tplAt, hAt.handle, hAt.mint, hAt.held);
    assert.ok(compiled(rAt), `control: ${nAt} columns compiles: ${compileAnswerText(rAt)}`);
    const rec = await viewRecordOf(rAt, tplAt, hAt.handle, 0, neutralScrub);
    const out = drawViewEmbed(rec, rec.view.slice("@view:".length), { columns: cols, rows: [cols.map((_, i) => `ZQXV${i}`)], rowCount: 1 }, { cls: "verbatim" });
    assert.ok("drawn" in out, `control: the ${nAt}-column table draws: ${out.why}`);
    assert.deepEqual(drawnLeaves(out.drawn), ["ZQXV0", "ZQXV199"], "the first and last columns did not draw");
    const wide = Array.from({ length: 10000 }, (_, i) => `w_${i}`);
    const fallback = drawViewEmbed(rec, rec.view.slice("@view:".length), { columns: wide, rows: [], rowCount: 0 });
    assert.equal("drawn" in fallback, false, "an over-wide saved table drew");
    assert.ok(fallback.why.includes("10000") && fallback.why.includes(rec.view), `the fallback line does not name the width and the view: ${fallback.why}`);
    assert.equal(fallback.why.includes("w_0"), false, "the fallback line names a column");
});

// --- G. a huge row count is never walked ---

test("RED TEAM view table: a 5,000,000-row table compiles and draws from the held rows only, reading no stored whole and no row past them", T, async () => {
    const held = Array.from({ length: VIEW_MAX_ITEMS }, (_, i) => [i]);
    // No read of an index at or past the held length may happen. The total reads are held to a stated fixed bound:
    // the compile, the 25-row schema bind and the draw each walk the held rows at most once, so 4 x VIEW_MAX_ITEMS
    // (800) leaves room for a second pass while failing any walk over the 5,000,000 source rows.
    let idxGets = 0, pastGets = 0;
    const rows = new Proxy(held, { get(t, k, r) { if (typeof k === "string" && /^\d+$/.test(k)) { idxGets++; if (Number(k) >= held.length) pastGets++; } return Reflect.get(t, k, r); } });
    const h = tableHeld(["sku"], rows, { rowCount: 5000000 });
    const rFit = await compileView(TPL_FIT, h.handle, h.mint, h.held);
    const ans = compileAnswerText(rFit);
    assert.match(ans, /^compiled @view:/, `the huge table compiled: ${ans.slice(0, 200)}`);
    assert.ok(ans.includes(`(${VIEW_MAX_ITEMS} of 5000000)`), `the draws line does not say ${VIEW_MAX_ITEMS} of 5000000: ${ans}`);
    assert.equal(ans.includes("(5000000)"), false, "the whole row count was drawn as drawn");
    assert.equal(h.storedReads(), 0, "a table pointer's stored whole was read");
    assert.ok(derefPipe(h.ptr, "out", "schema").includes("5000000 items"), "the schema does not count the source rows");
    const rec = await viewRecordOf(rFit, TPL_FIT, h.handle, 0, neutralScrub);
    const out = drawViewEmbed(rec, rec.view.slice("@view:".length), { columns: ["sku"], rows, rowCount: 5000000 }, { cls: "verbatim" });
    assert.ok("drawn" in out, `the huge table did not draw: ${out.why}`);
    assert.equal(drawnCells(out.drawn).length, VIEW_MAX_ITEMS, "the draw did not draw the held rows up to the cap");
    assert.equal(pastGets, 0, `a row index at or past the ${VIEW_MAX_ITEMS} held rows was read ${pastGets} times`);
    assert.ok(idxGets <= 4 * VIEW_MAX_ITEMS, `compile, schema and draw read ${idxGets} row indices, past the fixed bound of ${4 * VIEW_MAX_ITEMS}`);
    const small = tableHeld(["sku"], [[1], [2], [3]], { rowCount: 3 });
    const smallAns = await textOf(small, TPL_FIT);
    assert.ok(smallAns.includes("(3)") && !smallAns.includes(" of "), `control: a 3-row table draws its exact count: ${smallAns}`);
});

// --- H. bindTable copies ---

test("RED TEAM view table: bindTable copies the table, and a compile or draw mutates no held pointer table", T, async () => {
    const src = { columns: ["a", "b"], rows: [[1, 2], [3, 4]] };
    const { data, total } = bindTable(src);
    assert.equal(total, 2);
    assert.notEqual(data.columns, src.columns, "the bound columns are the source array");
    assert.notEqual(data.rows, src.rows, "the bound rows are the source array");
    assert.notEqual(data.rows[0], src.rows[0], "a bound row is the source row");
    src.columns[0] = "zz"; src.rows[0][0] = 99; src.rows.push([5, 6]);
    assert.equal(data.columns[0], "a", "a source column change reached the bound data");
    assert.equal(data.rows[0].a, 1, "a source cell change reached the bound data");
    assert.equal(data.rows.length, 2, "a source row push reached the bound data");
    data.rows[0].a = 7;
    assert.equal(src.rows[0][0], 99, "a bound cell change reached the source");
    const one = { columns: ["a"], rows: [[1]] };
    const r1 = bindTable(one), r2 = bindTable(one);
    assert.notEqual(r1.data.rows[0], r2.data.rows[0], "two bindings share a row object");
    assert.notEqual(r1.data.columns, r2.data.columns, "two bindings share a columns array");
    r1.data.rows[0].a = 5;
    assert.equal(r2.data.rows[0].a, 1, "changing one binding's row changed the other's");
    const h = tableHeld(["sku", "note"], [["x", "y"], ["z", "w"]]);
    const snap = JSON.stringify(h.ptr.table);
    await textOf(h, TPL_FIT);
    await textOf(h, TPL_MISSING);
    const rec = await viewRecordOf(await compileView(TPL_FIT, h.handle, h.mint, h.held), TPL_FIT, h.handle, 0, neutralScrub);
    drawViewEmbed(rec, rec.view.slice("@view:".length), { columns: h.ptr.table.columns, rows: h.ptr.table.rows, rowCount: 2 }, { cls: "verbatim" });
    assert.equal(JSON.stringify(h.ptr.table), snap, "a compile or draw mutated the held pointer table");
});

// --- I. a secret in the sidebar's table: the table the loop stores is the scrubbed one ---

test("RED TEAM view table: the loop scrubs a table renderOut holding a registered value before the step event and before the pointer note", T, async () => {
    const SECRET = "sk_live_0123456789abcdef", NAME = "pay", MARK = `[REDACTED:${NAME}]`;
    const had = Object.prototype.hasOwnProperty.call(globalThis, "chrome"), prev = globalThis.chrome;
    try {
        const sync = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test-config-key" };
        globalThis.chrome = {
            runtime: { id: "ext-id", lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => p },
            storage: {
                local: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {}, remove: async () => {} },
                sync: { get: async (d) => ({ ...(d ?? {}), ...sync }), set: async () => {} },
                session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
                onChanged: { listeners: [], addListener(f) { this.listeners.push(f); } },
            },
        };
        const { _setRegistryForTest } = await import("../src/sw/sw-secret-registry.ts");
        const { forStored } = await import("../src/sw/sw-scrub.ts");
        const { runAgentLoop } = await import("../src/agent/agent-loop.ts");
        _setRegistryForTest([{ name: NAME, value: SECRET }]);
        const emits = [];
        const tokenStore = new TokenStore();
        let turn = 0;
        await runAgentLoop("go", { tools: [{ name: "fetch_url" }], maxSteps: () => 3, tokenStore, toolTokens: true, runHash: "abc12345" }, {
            callModel: async () => (turn++ === 0 ? { content: "", tool_calls: [{ id: "c1", name: "fetch_url", arguments: { url: "https://x.example/t", token: true } }] } : { content: "done", tool_calls: [] }),
            approve: async () => true, autoApprove: () => null,
            buildMessages: (task) => [{ role: "user", content: task }],
            pushAssistant: (m, msg) => m.push({ role: "assistant", ...msg }),
            runTool: async () => ({ result: "| table |\n| --- |", renderOut: { type: "table", columns: [SECRET, "plain"], rows: [[SECRET, "ZQXPLAIN"]], rowCount: 1 } }),
            pushToolResult: (m, call, content) => m.push({ role: "tool", tool_call_id: call.id, content }),
            emit: (ev) => emits.push(ev),
            forModel: async (_n, r) => r,
            scrubText: (t) => t,
            scrubStored: forStored,
        });
        const done = emits.find((e) => e.tool === "fetch_url" && e.result != null);
        assert.ok(done, "the step's DONE event was emitted");
        assert.equal(JSON.stringify(done.renderOut).includes(SECRET), false, `the step event's renderOut carries the registered value: ${JSON.stringify(done.renderOut)}`);
        assert.deepEqual(done.renderOut.columns, [MARK, "plain"], "the step event's columns are not the marker and the plain column");
        assert.deepEqual(done.renderOut.rows, [[MARK, "ZQXPLAIN"]], "the step event's cells are not the marker and the plain cell");
        assert.equal(done.renderOut.rowCount, 1, "the step event's row count changed");
        assert.ok(done.token, "the step minted a pointer");
        const v = tokenStore.get(done.token);
        assert.ok(v && v.table, "the pointer kept no table");
        assert.equal(JSON.stringify(v.table).includes(SECRET), false, `the pointer's table carries the registered value: ${JSON.stringify(v.table)}`);
        assert.deepEqual(v.table.columns, [MARK, "plain"], "the pointer's table columns are not scrubbed");
        assert.deepEqual(v.table.rows, [[MARK, "ZQXPLAIN"]], "the pointer's table rows are not scrubbed");
        assert.equal(derefPipe(v, "out", "schema").includes(SECRET), false, "the pointer's schema carries the registered value");
    } finally {
        if (had) globalThis.chrome = prev; else delete globalThis.chrome;
    }
});

test("RED TEAM view table: a secret in a table reaches neither the compile answer, the saved record, the drawn view nor the fallback line", T, async () => {
    const SECRET = "sk_live_0123456789abcdef";
    const FAKE = "RDCTabcdefghijklmnopqrst";
    const forms = async () => [{ name: "pay", index: 0, find: SECRET, fake: FAKE }];
    const rawCols = [SECRET, "plain"], rawRows = [[SECRET, "ZQXPLAIN"]];
    const hRaw = tableHeld(rawCols, rawRows, { forms, run: RUN });
    const fakeTpl = `({ data }) => <Stack>{data.rows.map(r => <Text>{r.${FAKE}}</Text>)}</Stack>`;
    const rFake = await compileView(fakeTpl, hRaw.handle, hRaw.mint, hRaw.held);
    assert.ok(compiled(rFake), `control: a template naming the fake key compiles: ${compileAnswerText(rFake)}`);
    assert.equal(compileAnswerText(rFake).includes(SECRET), false, "the compile answer carries the secret");
    const recFake = await viewRecordOf(rFake, fakeTpl, hRaw.handle, 0, scrubOf(SECRET));
    assert.ok(recFake && !JSON.stringify(recFake).includes(SECRET), "the saved record is missing or carries the secret");
    // What the loop stores and the sidebar draws against is the forStored-scrubbed render: the row above proves,
    // through the real loop, that a table renderOut holding a registered value is scrubbed before the step event and
    // before the pointer note (agent-loop.ts scrubs tr.renderOut with scrubStored before either); the renderIn table
    // fields are proven the same way by tests/redteam-renderin-stored.test.mjs ("every In field that can hold page
    // text is scrubbed at the pending START and at the DONE"), and the Out render of an exec by
    // tests/secret-scrub-crossings.test.mjs ("an exec that printed a registered value leaves none of it in the Out
    // render the sidebar draws"). The registered value reads as its marker.
    const scrubbed = { columns: ["[REDACTED:pay]", "plain"], rows: [["[REDACTED:pay]", "ZQXPLAIN"]], rowCount: 1 };
    const outFake = drawViewEmbed(recFake, recFake.view.slice("@view:".length), scrubbed);
    assert.ok("why" in outFake && !("drawn" in outFake), "control: the fake-key view does not fit the scrubbed table and falls back");
    assert.equal(JSON.stringify(outFake).includes(SECRET), false, `the fallback line carries the secret: ${JSON.stringify(outFake)}`);
    // Recorded today, not asserted: drawViewEmbed handed an UNSCRUBBED table whose column name is the secret falls
    // back with the raw key list in its `why`. The sidebar path never holds that table (the scrub runs first).
    const plainTpl = "({ data }) => <Stack>{data.rows.map(r => <Text>{r.plain}</Text>)}</Stack>";
    const hScr = tableHeld(scrubbed.columns, scrubbed.rows, { forms, run: RUN });
    const rPlain = await compileView(plainTpl, hScr.handle, hScr.mint, hScr.held);
    assert.ok(compiled(rPlain), `control: a template naming the plain column compiles over the scrubbed table: ${compileAnswerText(rPlain)}`);
    const recPlain = await viewRecordOf(rPlain, plainTpl, hScr.handle, 0, scrubOf(SECRET));
    const outPlain = drawViewEmbed(recPlain, recPlain.view.slice("@view:".length), scrubbed, { cls: "verbatim" });
    assert.ok("drawn" in outPlain && !("why" in outPlain), `control: the plain-column view draws over the scrubbed table: ${outPlain.why}`);
    assert.equal(JSON.stringify(outPlain).includes(SECRET), false, "the drawn view carries the secret");
    assert.deepEqual(drawnLeaves(outPlain.drawn), ["ZQXPLAIN"], "the drawn view did not draw the plain cell");
    // In the sidebar: one of the two, never both, and the secret in neither the answer nor a fallback line.
    const idPlain = recPlain.view.slice("@view:".length);
    const w = await tableRun(`![p](@tool:${toolToken(RUN, 1)} | view:${idPlain})`, scrubbed, [recPlain], { task: "secret-plain" });
    const a = answerEl(w);
    assert.ok(a.querySelector(".view-drawn") && !a.querySelector(".view-fallback"), "the plain-column view did not draw alone");
    assert.equal(a.textContent.includes(SECRET), false, "the sidebar answer carries the secret");
    const idFake = recFake.view.slice("@view:".length);
    const w2 = await tableRun(`![p](@tool:${toolToken(RUN, 1)} | view:${idFake})`, scrubbed, [recFake], { task: "secret-fake" });
    const a2 = answerEl(w2);
    assert.ok(a2.querySelector(".view-fallback") && !a2.querySelector(".view-drawn"), "the fake-key view did not fall back alone");
    assert.equal(a2.textContent.includes(SECRET), false, "the sidebar fallback line carries the secret");
});

// --- J. a template inside an <Li>, the caps, duplicate columns, literal cells, short rows ---

test("RED TEAM view table: a template inside an <Li> draws table cells as verbatim leaves and literal words unmarked", T, async () => {
    const cols = ["name", "url"], rows = [["ZQXANA", "https://x.example/p"], ["ZQXBOB", "https://x.example/q"]];
    const tpl = "({ data }) => <List>{data.rows.map(r => <Li key={r.name}>{r.name} <Link href={r.url}>{r.url}</Link><Text>in text {r.name}</Text><Row><Text>{r.name}</Text></Row><Stack><Text>{r.name}</Text></Stack></Li>)}</List>";
    const h = tableHeld(cols, rows, { run: RUN });
    const r = await compileView(tpl, h.handle, h.mint, h.held);
    assert.ok(compiled(r), `the mixed <Li> template compiles: ${compileAnswerText(r)}`);
    const rec = await viewRecordOf(r, tpl, h.handle, 0, neutralScrub);
    const id = rec.view.slice("@view:".length);
    const w = await tableRun(`![p](@tool:${toolToken(RUN, 1)} | view:${id})`, { columns: cols, rows, rowCount: 2 }, [rec], { task: "li-mix" });
    const a = answerEl(w);
    const drawn = a.querySelector(".view-drawn");
    assert.ok(drawn && !a.querySelector(".view-fallback"), "the mixed <Li> view did not draw");
    assert.equal(drawn.querySelectorAll(".view-drawn").length, 0, "a drawn view nested inside the drawn view");
    assert.equal(drawn.querySelectorAll(".view-c").length, 0, "a table cell drew as computed, not verbatim");
    const vals = valuesDrawn(drawn);
    assert.equal(vals.length, 10, `each row draws five cells, got ${JSON.stringify(vals)}`);
    for (const [name, url] of rows) {
        assert.equal(vals.filter((v) => v === name).length, 4, `${name} was not drawn four times as a verbatim leaf`);
        assert.equal(vals.filter((v) => v === url).length, 1, `${url} was not drawn once as a verbatim leaf`);
    }
    assert.equal(vals.includes("in text") || vals.includes(" "), false, "a template word drew as a value leaf");
    assert.equal((drawn.textContent.match(/in text/g) ?? []).length, 2, "the template's literal words are not drawn literally");
    assert.equal(drawn.querySelectorAll("a.view-link").length, 2, "the two links did not draw");
    assert.deepEqual([...drawn.querySelectorAll("a.view-link")].map((e) => e.textContent), rows.map((r2) => r2[1]), "a link's label is not its cell");
});

test("RED TEAM view table: inside an <Li> the constructs a <Stack> refuses are refused alike, and the caps count <Li> nesting and iterations", T, async () => {
    const cols = ["name", "url"], rows = [["Ana", "https://x.example/p"], ["Bob", "https://x.example/q"]];
    const h = tableHeld(cols, rows);
    const LI = (b) => `({ data }) => <List>{data.rows.map(r => <Li>${b}</Li>)}</List>`;
    const ST = (b) => `({ data }) => <Stack>{data.rows.map(r => <Stack>${b}</Stack>)}</Stack>`;
    const same = [
        '<Link href={r.url}><Link href={r.url}>{r.url}</Link></Link>',
        "<Text><Text>{r.name}</Text></Text>",
        '<Text id="x">{r.name}</Text>',
        '<Row id="x"><Text>{r.name}</Text></Row>',
        '<Stack id="x"><Text>{r.name}</Text></Stack>',
        "<Bogus>{r.name}</Bogus>",
        '<Text>{"\u202eZQX"}</Text>',
        "<Text>\u202eZQX</Text>",
        "<Text>{r.toString()}</Text>",
    ];
    for (const b of same) {
        const li = errorsOf(LI(b)), st = errorsOf(ST(b));
        assert.ok(li.length && st.length, `control: ${JSON.stringify(b)} is refused in both contexts: li=${JSON.stringify(li)} st=${JSON.stringify(st)}`);
        assert.deepEqual(li, st, `the <Li> refusal differs from the <Stack> refusal for ${JSON.stringify(b)}`);
        assert.match(compileAnswerText(await compileView(LI(b), h.handle, h.mint, h.held)), /^not compiled/, `${JSON.stringify(b)} compiled inside an <Li>`);
    }
    const liInLi = errorsOf(LI("<Li><Text>{r.name}</Text></Li>"));
    const liInSt = errorsOf(ST("<Li><Text>{r.name}</Text></Li>"));
    assert.ok(liInLi.length && liInSt.length && liInLi.some((t) => t.includes(liInSt[0])), `<Li> in <Li> is not refused as <Li> in <Stack> is: ${JSON.stringify({ liInLi, liInSt })}`);
    const listLi = errorsOf(LI("<List><Li><Text>{r.name}</Text></Li></List>"));
    assert.ok(listLi.length && listLi.some((t) => t.includes("<List>")), `<List> in an <Li> is not refused by its sentence: ${JSON.stringify(listLi)}`);
    assert.deepEqual(errorsOf(ST("<List><Li><Text>{r.name}</Text></Li></List>")), [], "control: <List> in a <Stack> is allowed");
    const mapInLi = "({ data }) => <List>{data.rows.map(r => <Li>{data.rows.map(x => <Text>{x.name}</Text>)}</Li>)}</List>";
    assert.ok(errorsOf(mapInLi).length, "a direct .map inside an <Li> was not refused");
    const mapInRow = "({ data }) => <List>{data.rows.map(r => <Li><Row>{data.rows.map(x => <Text>{x.name}</Text>)}</Row></Li>)}</List>";
    const rRow = await compileView(mapInRow, h.handle, h.mint, h.held);
    assert.ok(compiled(rRow), `control: a .map inside a <Row> in an <Li> compiles: ${compileAnswerText(rRow)}`);
    assert.ok(compileAnswerText(rRow).includes("Row[Text per data.rows"), `the draws line does not show the inner map: ${compileAnswerText(rRow)}`);
    // The depth cap counts the Stack levels inside an <Li> as it does in a <Stack>.
    const liDepth = (n) => `({ data }) => <List>{data.rows.map(r => <Li>${"<Stack>".repeat(n)}<Text>{r.name}</Text>${"</Stack>".repeat(n)}</Li>)}</List>`;
    const stDepth = (n) => `({ data }) => <Stack><Stack>${"<Stack>".repeat(n)}<Text>{data.rows[0].name}</Text>${"</Stack>".repeat(n)}</Stack></Stack>`;
    let maxLi = 0, maxSt = 0;
    for (let n = 1; n <= VIEW_MAX_DEPTH + 2; n++) {
        if (compiled(await compileView(liDepth(n), h.handle, h.mint, h.held))) maxLi = n;
        if (compiled(await compileView(stDepth(n), h.handle, h.mint, h.held))) maxSt = n;
    }
    assert.ok(maxLi >= 1 && maxLi < VIEW_MAX_DEPTH + 2, `control: the depth boundary is inside the range, got ${maxLi}`);
    assert.equal(maxLi, maxSt, `the depth cap counts <Li> nesting differently from <Stack>: maxLi=${maxLi} maxSt=${maxSt}`);
    const big = tableHeld(["name"], Array.from({ length: 300 }, (_, i) => [`n${i}`]), { rowCount: 300 });
    const capped = await textOf(big, mapInRow);
    assert.match(capped, /^compiled/, `the 300-row template did not compile: ${capped.slice(0, 200)}`);
    assert.equal((capped.match(new RegExp(`\\(${VIEW_MAX_ITEMS} of 300\\)`, "g")) ?? []).length, 2, `each .map node inside the <Li> does not count ${VIEW_MAX_ITEMS} of 300: ${capped}`);
});

test("RED TEAM view table: duplicate columns keep every cell under its own key, in the spec's key names and in column order", () => {
    const { data } = bindTable({ columns: ["total", "total", "total.1", "total"], rows: [[1, 2, 3, 4]] });
    assert.deepEqual(data.columns, ["total", "total.2", "total.1", "total.3"], "the duplicate-column keys are not the spec's");
    const row = data.rows[0];
    assert.deepEqual(Object.keys(row), data.columns, "the row's own keys are not the bound columns in order");
    assert.equal(new Set(data.columns).size, 4, "two cells share one key");
    for (let j = 0; j < data.columns.length; j++) assert.equal(row[data.columns[j]], j + 1, `cell ${j} is not under its own key ${data.columns[j]}`);
    const again = bindTable({ columns: ["total", "total", "total.1", "total"], rows: [[1, 2, 3, 4]] });
    assert.deepEqual(again.data.columns, data.columns, "binding the same columns twice gave different keys");
    const control = bindTable({ columns: ["a", "b"], rows: [[1, 2]] });
    assert.deepEqual(control.data.columns, ["a", "b"], "control: unique column names are kept as written");
    assert.deepEqual(control.data.rows[0], { a: 1, b: 2 }, "control: unique columns bind to their cells");
});

test("RED TEAM view table: a cell's embed or markup syntax draws as literal text, never as a token, element or markup", T, async () => {
    const cells = ["@view:abc1234", "@tool:abcdef123 | view:abc1234", "**bold**", "<b>x</b>", "<img src=x onerror=alert(1)>", "{{x}}", "line1\nline2"];
    const cols = ["cell"], rows = cells.map((c) => [c]);
    const tpl = "({ data }) => <Stack>{data.rows.map(r => <Text>{r.cell}</Text>)}</Stack>";
    const h = tableHeld(cols, rows, { run: RUN });
    const r = await compileView(tpl, h.handle, h.mint, h.held);
    assert.ok(compiled(r), `control: the cell template compiles: ${compileAnswerText(r)}`);
    const rec = await viewRecordOf(r, tpl, h.handle, 0, neutralScrub);
    const id = rec.view.slice("@view:".length);
    const w = await tableRun(`![p](@tool:${toolToken(RUN, 1)} | view:${id})`, { columns: cols, rows, rowCount: rows.length }, [rec], { task: "literal-cells" });
    const a = answerEl(w);
    const drawn = a.querySelector(".view-drawn");
    assert.ok(drawn && !a.querySelector(".view-fallback"), "the literal-cell view did not draw");
    assert.deepEqual(valuesDrawn(drawn), cells, "a cell did not draw as its exact literal text");
    assert.equal(drawn.querySelectorAll(".view-drawn").length, 0, "a cell's embed syntax drew a nested view");
    assert.equal(drawn.querySelectorAll("img, b").length, 0, "a cell's markup drew an element");
    assert.equal(tokenIdsIn(drawn.textContent).size, 0, "a cell's embed syntax was read as a token id");
});

test("RED TEAM view table: a short row's missing cells are own null keys, never undefined and never a neighbour's cell", () => {
    const { data } = bindTable({ columns: ["a", "b"], rows: [[1]] });
    const row = data.rows[0];
    assert.deepEqual(Object.keys(row), ["a", "b"], "the short row does not carry both keys");
    assert.equal(Object.hasOwn(row, "b"), true, "the missing cell is not an own key");
    assert.equal(row.b, null, "the missing cell is not null");
    assert.equal(row.b === undefined, false, "the missing cell is undefined");
    assert.equal(row.a, 1, "the present cell changed");
    const control = bindTable({ columns: ["a", "b"], rows: [[1, 2]] });
    assert.deepEqual(control.data.rows[0], { a: 1, b: 2 }, "control: a full row binds its cells");
});
