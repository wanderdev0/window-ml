// records-sources.test.mjs — ml.table over a JSON list of records, by source: a fetched body, a file, a pointer and a list in hand.

import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { table, tableSurvey } from "../src/ml/ml-table.ts";
import { _hoistTable, hoistTables } from "../src/ml/ml-python.ts";
import { DerefText } from "../src/tools/deref-read.ts";
import { mlFetchCache } from "../src/ml/ml-fetch-cache.ts";
import { workerTableRead } from "../src/sw/worker-tools.ts";
import { fetchKey } from "../src/fetch-canon.ts";
import { tableAnswerBytes } from "../src/python/table-answer.ts";
import { evalReadonly, NotInDialect, Denied, ResourceStop } from "../src/readonly-exec.ts";

const TEXT = '[{"id":1,"name":"a"},{"id":2,"ok":true}]';
const COLUMNS = ["id", "name", "ok"], ROWS = [[1, "a", null], [2, null, true]];
const LONG = '[{"id":9007199254740993}]';
let n = 0;
/** A fetched JSON body as a cache holds it, under a URL no other test uses. */
function json(text, extra = {}) {
    const url = `https://a.example/${++n}.json`;
    return { url, status: 200, ok: true, type: "json", contentType: "application/json", text, ...(extra.truncated ? {} : { json: JSON.parse(text) }), ...extra };
}
const cached = (text, extra) => { const r = json(text, extra); mlFetchCache.set(r.url, r); return r; };
const code = (message) => { const m = /Use (ml\.table\(.*\))(?:, which|\.(?: |$))/.exec(message); assert.ok(m, message); return m[1]; };
const runJs = (js, names) => new (Object.getPrototypeOf(async function () { /* its constructor */ }).constructor)(...Object.keys(names), `return await ${js}`)(...Object.values(names));

// --- a fetched body ---

test("page: a fetched list of records is a table of its own, by URL and by result, and an edit does not reach the cache", async () => {
    const r = cached(TEXT);
    for (const src of [r.url, r]) {
        const t = await table.call({}, src);
        assert.deepEqual([t.columns, t.rows], [COLUMNS, ROWS]);
        t.rows[0][0] = 99;
        assert.equal(r.json[0].id, 1);
    }
});

test("page: a body that was cut, an option and a JSON body that is no list are refused", async () => {
    await assert.rejects(table.call({}, cached("[{", { truncated: true }).url), /not read whole/);
    for (const o of [{ raw: true }, { delimiter: "," }, { header: false }]) await assert.rejects(table.call({}, cached(TEXT).url, o), /do not apply/);
    await assert.rejects(table.call({}, cached("[]").url), /the list is empty/);
});

test("page: the code a refusal suggests runs and keeps every digit", async () => {
    const r = cached(LONG), ml = { table: (s, o) => table.call(ml, s, o), fetch: async () => r };
    const e = await ml.table(r.url).catch((x) => x);
    assert.deepEqual((await runJs(code(e.message), { ml })).rows, [["9007199254740993"]]);
});

test("a page-started cell reads the same table, and its refusal ends at the reason", async () => {
    const a = await _hoistTable.call({}, cached(TEXT).url);
    assert.deepEqual([a.source.kind, a.data], ["fetch", { kind: "rows", columns: COLUMNS, rows: ROWS }]);
    await assert.rejects(_hoistTable.call({}, cached(LONG).url), (e) => /too large to keep exactly here\.$/.test(e.message));
});

test("a body that was cut is refused as not read whole in every host, ahead of the options", async () => {
    const whole = (url) => `ml.table("${url}"): it was not read whole, so nothing from it was used: the JSON was cut at the size a fetch reads.`;
    const r = cached("[{", { truncated: true });
    await assert.rejects(table.call({}, r.url, { raw: true }), { message: whole(r.url) });
    const [hoisted] = await hoistTables({ _hoistTable }, `df = ml.table("${r.url}")`);
    assert.equal(hoisted.error, whole(r.url));
    await assert.rejects(workerTableRead(ctx(r), r.url, {}, deps()), { message: whole(r.url) });
});

test("a page-started cell's raw on a JSON body is refused, not ignored", async () => {
    const r = cached(TEXT);
    const [hoisted] = await hoistTables({ _hoistTable }, `df = ml.table("${r.url}", raw=True)`);
    assert.equal(hoisted.error, `ml.table("${r.url}"): it is JSON, which names its own fields and types, so raw, delimiter and header do not apply. Drop them.`);
    assert.equal(hoisted.answer, undefined);
});

// --- a pointer, in the page's JavaScript ---

/** The page's `ml` over one JSON pointer, answering what `ml.dereference` answers. */
const holding = (text) => ({ dereference: async () => new DerefText(text, { id: "abc1234", tool: "exec", kind: "json", step: 1 }, async () => { throw new Error("no pipe"); }) });

test("page: a pointer to a JSON list of records reads as its table", async () => {
    const t = await table.call(holding(TEXT), "@tool:abc1234");
    assert.deepEqual([t.columns, t.rows], [COLUMNS, ROWS]);
});

test("page: options on a JSON pointer are refused", async () => {
    await assert.rejects(table.call(holding(TEXT), "@tool:abc1234", { delimiter: "," }),
        { message: 'ml.table("@tool:abc1234"): it is JSON, which names its own fields and types, so raw, delimiter and header do not apply. Drop them.' });
});

// --- a run's cell: a URL and a pointer ---

const ctx = (r) => ({ tabId: 1, tabUrl: () => "https://a.example/p", cache: new Map(r ? [[fetchKey(r.url), r]] : []) });
const deps = (more = {}) => ({ holds: async () => true, stored: async () => { throw new Error("not stored"); }, file: () => ({ error: "none" }), sheet: async () => {}, stopped: () => false, lang: "python", ...more });
const pointer = (value, meta = {}) => () => ({ value, meta: { id: "abc1234", tool: "exec", kind: "json", step: 1, ...meta } });

test("worker: a URL, a whole pointer and a stored pointer read the same table", async () => {
    const r = json(TEXT);
    assert.deepEqual((await workerTableRead(ctx(r), r.url, {}, deps())).data, { kind: "rows", columns: COLUMNS, rows: ROWS });
    assert.deepEqual((await workerTableRead(ctx(), "@tool:abc1234", {}, deps({ deref: pointer(TEXT) }))).data.rows, ROWS);
    assert.deepEqual((await workerTableRead(ctx(), "@tool:abc1234", {}, deps({ deref: pointer("[{", { value: "k" }), stored: async () => TEXT }))).data.rows, ROWS);
});

test("worker: a pointer that was cut, or whose stored value another run holds, is refused with nothing of it", async () => {
    await assert.rejects(workerTableRead(ctx(), "@tool:abc1234", {}, deps({ deref: pointer('[{"k":"SECRETISH') })), (e) => /whole JSON value/.test(e.message) && !/SECRETISH/.test(e.message));
    let read = 0;
    await assert.rejects(workerTableRead(ctx(), "@tool:abc1234", {}, deps({ deref: pointer("[{", { value: "k" }), holds: async () => false, stored: async () => { read++; return TEXT; } })), /not held by this run/);
    assert.equal(read, 0);
});

test("worker: a Python cell is given code that names the source; the JavaScript sandbox, whose ml.table takes no list, the reason alone", async () => {
    const r = json(LONG), said = async (src, more) => (await workerTableRead(ctx(r), src, {}, deps(more)).catch((e) => e)).message;
    assert.match(await said(r.url), /After `import json`, use pd\.DataFrame\(json\.loads\(ml\.fetch\("https:[^"]+"\)\["text"\]\)\), which keeps every digit\.$/);
    assert.match(await said("@tool:abc1234", { deref: pointer(LONG) }), /json\.loads\(\(await ml\.dereference\("@tool:abc1234"\)\)\["text"\]\)/);
    const noted = `${LONG}\n\n(ml.sh waited 12 s for the person to approve.)`;
    assert.doesNotMatch(await said("@tool:abc1234", { deref: pointer(noted) }), /json\.loads|import json/, "the note is in what the cell reads, so the code would fail");
    const read = await workerTableRead(ctx(), "@tool:abc1234", {}, deps({ deref: pointer(`${TEXT}\n\n(ml.sh waited 12 s for the person to approve.)`) }));
    assert.deepEqual([read.data.columns, read.data.rows], [COLUMNS, ROWS], "a note to the model is not part of the value");
    const large = `[{"id":9007199254740993,"pad":"${"x".repeat(90000)}"}${`,{"pad":"${"x".repeat(90000)}"}`.repeat(12)}]`;
    assert.match(await said("@tool:abc1234", { deref: pointer("[{", { value: "k" }), stored: async () => large }), /every digit|whole number/);
    assert.doesNotMatch(await said("@tool:abc1234", { deref: pointer("[{", { value: "k" }), stored: async () => large }), /json\.loads/, "past the wire's cap the cell is handed a pointer, not the text");
    for (const [src, more] of [[r.url, {}], ["@tool:abc1234", { deref: pointer(LONG) }]]) {
        const reason = await said(src, { lang: "js", ...more });
        assert.match(reason, /9007199254740993|every digit|whole number/, "the reason is there");
        assert.doesNotMatch(reason, /Use ml\.table|JSON\.parse|import json/, "and no code");
    }
});

// --- a file, by its content ---

const enc = (s) => new TextEncoder().encode(s).buffer;
const PATH = "/files/attached/f1/s.json";
const file = (text, data = {}, source = {}) => tableAnswerBytes({ seq: 4, value: { source: { kind: "file", label: PATH, ...source }, data: { kind: "file", path: PATH, ...data } } },
    { file: async () => (typeof text === "string" ? enc(text) : text), stored: async () => { throw new Error("no"); }, forms: async () => [] }).then((x) => x.answer);

test("file: a whole JSON text is records, with a BOM and leading blanks too", async () => {
    for (const text of [TEXT, `\ufeff${TEXT}`, `\n  ${TEXT}\n`]) assert.deepEqual((await file(text)).value.data, { kind: "rows", columns: COLUMNS, rows: ROWS });
});

test("file: every form that is not JSON as a whole is read as it was", async () => {
    const old = [
        ["a,b\n1,2\n", { delimiter: "," }], ["a\tb\n1\t2\n", { delimiter: "\t" }], ["a;b\n1;2\n", { delimiter: ";" }], ["a|b\n1|2\n", { delimiter: "|" }],
        ["1,2\n3,4\n", { delimiter: ",", headerless: true }], ['a,b\n"x\ny",2\n', { delimiter: "," }], ["\ufeffa,b\n1,2\n", { delimiter: "," }], ["[a,b\n1,2\n", { delimiter: "," }],
    ];
    let read = 0;
    for (const [text, want] of old) {
        const { format, delimiter, headerless } = (await file(text)).value.data;
        assert.deepEqual({ format, delimiter, headerless }, { format: "csv", headerless: undefined, ...want }, JSON.stringify(text));
        read++;
    }
    for (const magic of ["PAR1", "ARROW1"]) {
        const b = enc(`${magic}${"\0".repeat(20)}${magic}`);
        assert.match((await file(b)).value.data.format, /^(parquet|arrow-file)$/);
        read++;
    }
    assert.equal(read, 10);
});

test("file: UPGRADE, a CSV that is also one JSON list was read before; it is refused now, and its delimiter reads it", async () => {
    assert.match((await file("[1,2\n,3]")).error.message, /item 1 is a number, not a record/);
    assert.equal((await file("[1,2\n,3]", { delimiter: "," })).value.data.format, "csv");
});

test("file: open is suggested only where the cell has it, and never for a file named by its pointer", async () => {
    assert.match((await file(LONG, {}, { opens: true })).error.message, /json\.loads\(open\("\/files\/attached\/f1\/s\.json"\)\.read\(\)\)/);
    for (const source of [{}, { opens: true, label: "@file:f1" }]) {
        const { message } = (await file(LONG, {}, source)).error;
        assert.match(message, /too large to keep exactly here\.$/);
        if (source.label) assert.ok(!message.includes("s.json"));
    }
    assert.match((await file(TEXT, { raw: true })).error.message, /do not apply/);
});

test("file: raw or header on a JSON file is refused, whichever way header is set", async () => {
    for (const data of [{ raw: true }, { header: false }, { header: true }])
        assert.equal((await file(TEXT, data)).error.message, `ml.table("${PATH}"): it is JSON, which names its own fields and types, so raw, delimiter and header do not apply. Drop them.`);
});

// --- a JSON file's values and field names are masked after parsing ---

const HELD = "sesame-registered-1", FAKE = "RDCTabcdefghijklmno";
const FORMS = [{ name: "REG", index: 0, find: HELD, fake: FAKE }];
const u = (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`;
/** The value as JSON may spell it: as written, with every character escaped, and with every third one escaped. */
const SPELLED = [HELD, [...HELD].map(u).join(""), [...HELD].map((c, i) => (i % 3 ? c : u(c))).join("")];
const heldFile = (text, { source = {}, forms = async () => FORMS } = {}) => tableAnswerBytes({ seq: 4, value: { source: { kind: "file", label: PATH, ...source }, data: { kind: "file", path: PATH } } },
    { file: async () => enc(text), stored: async () => { throw new Error("no"); }, forms }).then((x) => x.answer);

test("file: a registered value is masked in a cell, a column, a refusal and its code, however the JSON spells it", async () => {
    assert.equal(HELD.length, FAKE.length);
    for (const k of SPELLED) {
        assert.equal(JSON.parse(`"${k}"`), HELD);
        assert.deepEqual((await heldFile(`[{"k":"a ${k} b"}]`)).value.data, { kind: "rows", columns: ["k"], rows: [[`a ${FAKE} b`]] });
        assert.deepEqual((await heldFile(`[{"${k}":1}]`)).value.data, { kind: "rows", columns: [FAKE], rows: [[1]] });
        const long = (await heldFile(`[{"${k}":9007199254740993}]`)).error.message;
        assert.match(long, new RegExp(`because "${FAKE}" holds a whole number`));
        const nested = (await heldFile(`{"${k}":[{"a":1}]}`, { source: { opens: true } })).error.message;
        assert.match(nested, new RegExp(`Its lists of records: "${FAKE}" \\(1\\)\\. After .*\\["${FAKE}"\\]`));
        for (const said of [long, nested]) assert.ok(!said.includes(HELD));
    }
});

test("file: two names that read the same once masked keep the last one's value", async () => {
    for (const k of SPELLED) assert.deepEqual((await heldFile(`[{"${FAKE}":1,"b":2,"${k}":3}]`)).value.data, { kind: "rows", columns: [FAKE, "b"], rows: [[3, 2]] });
});

test("file: a JSON file is withheld when the registered secrets cannot be read", async () => {
    assert.deepEqual(await heldFile(TEXT, { forms: async () => { throw new Error("gone"); } }),
        { seq: 4, error: { code: "Failed", message: "ml.table: the registered secrets could not be read, so this read is withheld." } });
});

// --- a list in hand, and the read-only dialect ---

const dom = new JSDOM("<p>x</p>");
const survey = (js, page = {}) => {
    const ml = { getModel: () => page.value };
    ml.table = (s, o) => table.call(ml, s, o);
    ml._tableSurvey = (s) => tableSurvey.call(ml, s);
    ml.fetch = async () => page.value;
    return evalReadonly(js, dom.window.document, ml);
};
const asks = (e) => e instanceof NotInDialect || e instanceof Denied;
afterEach(() => { delete globalThis.location; });

test("a list in hand is a table of its own; a refusal's code runs on it", async () => {
    const rows = JSON.parse(TEXT), t = await table.call({}, rows);
    t.rows[0][0] = 99;
    assert.deepEqual([t.columns, rows[0].id], [COLUMNS, 1]);
    const nested = [{ owner: { login: "a" } }], ml = { table: (v) => table.call({}, v) };
    const e = await ml.table(nested).catch((x) => x);
    assert.deepEqual((await runJs(code(e.message), { ml, rows: nested })).rows, [["a"]]);
});

test("a list in hand takes no options", async () => {
    await assert.rejects(table.call({}, JSON.parse(TEXT), { raw: true }),
        { message: "ml.table: it is JSON, which names its own fields and types, so raw, delimiter and header do not apply. Drop them." });
});

test("dialect: the check of a list's records spends the step budget, so a long list of empty ones halts", async () => {
    // 1,024 records with no fields: building the list takes about 100 steps, and nothing but the check charges one a record.
    const js = "const r = {}; let a = [r]; for (const i of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) a = a.concat(a); return ml.table(a);";
    const ml = { table: (s, o) => table.call(ml, s, o) };
    ml._tableSurvey = (s) => tableSurvey.call(ml, s);
    await assert.rejects(evalReadonly(js, dom.window.document, ml, undefined, { stepBudget: 600 }), (e) => e instanceof ResourceStop);
});

test("dialect: records the script built are read with no ask", async () => {
    assert.deepEqual((await survey(`const t = await ml.table([1, 2].map((i) => ({ id: i, sq: i * i }))); return t.col("sq");`)).value, [1, 4]);
});

test("dialect: a list, a record or a value the script did not build asks, and ml.table runs no code of the page", async () => {
    // Naming a record (`p[0]`) is a read the script makes before the call; what the call itself reads is judged by each
    // trap's stack.
    const ran = [], seen = (name) => (...a) => { ran.push(new Error(name).stack); return Reflect[name](...a); };
    const traps = Object.fromEntries(["get", "ownKeys", "getOwnPropertyDescriptor", "getPrototypeOf", "has"].map((k) => [k, seen(k)]));
    const hostile = new Proxy({ id: 1 }, traps);
    const getter = [Object.defineProperty({ id: 1 }, "x", { enumerable: true, get: () => { ran.push(new Error("get x").stack); return 1; } })];
    const cases = [
        ["return ml.table(p);", [hostile]], ["return ml.table(p);", new Proxy([{ id: 1 }], traps)], ["return ml.table(p);", getter], ["return ml.table([p[0]]);", getter],
        ["return ml.table([{ id: 1 }, p[0]]);", [hostile]], ["return ml.table([p[0]]);", [hostile]], ["return ml.table([{ id: p[0] }]);", [hostile]],
    ];
    for (const [js, value] of cases) {
        dom.window.document.held = value;
        await assert.rejects(survey(js.replace(/\bp\b/g, "document.held")), (e) => asks(e) && /did not build/.test(e.message), js);
    }
    delete dom.window.document.held;
    assert.deepEqual(ran.filter((stack) => /ownRecords|preflight|ml-table|records-table|convertingArgsAreData/.test(stack)), []);
    assert.ok(ran.length, "the traps do record");
});

test("dialect: a copy of the page's list still holds the page's records, so it asks", async () => {
    for (const l of ["p.slice()", "p.map((x) => x)", "[].concat(p)", "p.filter(() => true)", "[p].flat()", "[...p]", "[p.at(0)]", "[p].at(0)"]) {
        dom.window.document.held = [{ id: 1 }];
        await assert.rejects(survey(`return ml.table(${l.replace(/\bp\b/g, "document.held")});`), (e) => asks(e) && /did not build/.test(e.message), l);
    }
    delete dom.window.document.held;
});
