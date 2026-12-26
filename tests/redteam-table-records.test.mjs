// redteam-table-records.test.mjs — RED TEAM: `ml.table` over a JSON list of records (src/table/records-table.ts, #2805): what a hostile page, cell, file or script must NOT get from reading a list of records.
//
// The list is untrusted data at every layer: JSON from a fetch, a pointer or a `/files/` file; an array a page holds; a record built by a Proxy or with getters; names crafted to break the code a refusal suggests; a registered secret spelled with `\u` escapes so that the bytes on disk are not the secret's bytes. Each section pins one property:
//
// - a list of records is read as data only: no getter runs, no Proxy `get` trap runs, only own enumerable string keys are columns, and a field (or record) can pollute no prototype.
// - the reader refuses what it will not read whole or safely: class instances, sparse lists, self-references, values past a cap, deep nesting, a truncated body.
// - a refusal prints no value and no long or non-printing name, and the code it suggests runs where it is offered (a page's list, a Python cell's print) but is never run for a worker's JavaScript cell and never silently inside the read-only dialect.
// - a dialect script cannot make the worker read a page record it did not build, directly, nested, or laundered through a spread/Object.assign/Object.fromEntries copy: only primitive copies read unasked, and page code runs exactly as often as the script's own copy already runs.
// - a registered secret reaches no cell, column, refusal or model-read text: on `/files/` the table a Python cell receives through the wire holds the FAKE, never the decoded `\u`-escaped value, because a JSON file's values and field names are masked after parsing; on a URL or pointer the wire's mask fakes the values and keys and the worker's scrub masks a refusal; a JS cell passes a rows answer already faked and is refused `/files/` bytes before any read.
// - a page-hosted cell has no `/files/` at all, in two fixed sentences with no reader called.
//
// What a hostile page must not get from `ml.table` through the page's own dialect is tests/redteam-ml-table.test.mjs and tests/readonly-ml-table.test.mjs; a stored name a `/files` listing masks is tests/redteam-table-name-leak.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { recordsTable, NotRecords, recordsWayOut, recordsHost } from "../src/table/records-table.ts";
import { PAGE_TABLE_CAPS, TableNotWhole } from "../src/table/page-table-caps.ts";
import { table, tableSurvey } from "../src/ml/ml-table.ts";
import { mlFetchCache } from "../src/ml/ml-fetch-cache.ts";
import { hoistTables } from "../src/ml/ml-python.ts";
import { evalReadonly, NotInDialect, Denied } from "../src/readonly-exec.ts";
import { tableAnswerBytes } from "../src/python/table-answer.ts";
import { workerTableRead } from "../src/sw/worker-tools.ts";
import { fetchKey } from "../src/fetch-canon.ts";
import { fsOver } from "./ml-fs-harness.mjs";
import { scrubAll, registrySubs } from "../src/secret-registry.ts";

// The worker's chrome, as much as sw-ml-wire.ts (wireFake, sessionFakeForms) and the registry read: the registry in
// memory, and no native host.
const secretName = "API_KEY", SECRET = "s3cr3t-value-16", MARKER = "[REDACTED:API_KEY]";
const local = { ml_secret_registry: [{ name: secretName, value: SECRET }] };
const changed = [];
globalThis.indexedDB = new IDBFactory();
globalThis.IDBKeyRange = IDBKeyRange;
globalThis.chrome = {
    runtime: { id: "ext-id", getURL: (p) => p, onMessage: { addListener() {} } },
    storage: {
        sync: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {} },
        local: {
            get: async (k) => {
                if (typeof k === "string") return k in local ? { [k]: local[k] } : {};
                if (Array.isArray(k)) return Object.fromEntries(k.filter((x) => x in local).map((x) => [x, local[x]]));
                return Object.fromEntries(Object.entries(k ?? {}).map(([x, d]) => [x, x in local ? local[x] : d]));
            },
            set: async (o) => { Object.assign(local, o); }, remove: async () => {},
        },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener: (f) => changed.push(f) },
    },
    alarms: { create() {}, onAlarm: { addListener() {} } },
};
const { wireFake } = await import("../src/sw/sw-ml-wire.ts");
const { serveWireCall } = await import("../src/sw/ml-wire-serve.ts");
const { deriveFakes, sessionFakeKey } = await import("../src/secret-fake.ts");
const { jsTableRefusal, JS_TABLE_BYTES } = await import("../src/js-sandbox/js-host.ts");

const master = Uint8Array.from({ length: 32 }, (_, i) => i);
const FORMS = await deriveFakes(await sessionFakeKey(master, "s1"), [{ name: secretName, index: 0, find: SECRET }]);
// The session's fake for SECRET: RDCT and letters and digits, its length (ruling 101).
const FAKE = FORMS[0].fake;
const SUBS = registrySubs([{ name: secretName, value: SECRET }]);
/** What the model reads of `text`: the same call `forModel` makes (sw-scrub.ts), loose match on. */
const modelRead = (text) => scrubAll(text, [], SUBS, true).text;
/** What the worker's wire scrub does to an error's text (sw-ml-wire.ts `scrub` → forPage). */
const wireScrub = async (text) => scrubAll(text, [], SUBS).text;

/** The error a direct recordsTable read throws, or the assertion that it was read. */
function refused(value, now) {
    try { recordsTable(value, now); } catch (e) { return e; }
    return assert.fail("the list was read");
}
/** The fault of a NotRecords refusal. */
function fault(value) {
    const e = refused(value);
    assert.ok(e instanceof NotRecords, `not a NotRecords refusal: ${e?.constructor?.name}: ${e?.message ?? e}`);
    return e.fault;
}
/** The whole-list refusal of TableNotWhole. */
function notWhole(value) {
    const e = refused(value);
    assert.ok(e instanceof TableNotWhole, `not a TableNotWhole refusal: ${e?.constructor?.name}: ${e?.message ?? e}`);
    return e;
}
const js = (value) => JSON.stringify(value);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Every character of `s` as a JSON `\u` escape (no character is itself). */
const esc = (s) => [...s].map((c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")).join("");
/** Half escaped, half literal: the bytes on disk are not the secret's string, the parsed value is. */
const mixed = (s) => esc(s.slice(0, 6)) + s.slice(6);

// The page: a document the read-only dialect surveys, and ml.table as the page's own facade.
const dom = new JSDOM("<p>x</p>");
const doc = dom.window.document;
const pageMl = () => { const ml = { getModel: () => undefined }; ml.table = (s, o) => table.call(ml, s, o); ml._tableSurvey = (s) => tableSurvey.call(ml, s); return ml; };
const survey = (code) => evalReadonly(code, doc, pageMl());
const isAsk = (e) => e instanceof NotInDialect || e instanceof Denied;

// --- a list of records is data, never code ---

test("RED TEAM (records): fields named __proto__, constructor and toString are columns, and no record or list touches a prototype", () => {
    const list = JSON.parse('[{"__proto__":"x","constructor":1,"toString":2}]');
    const t = recordsTable(list);
    assert.deepEqual(t.columns, ["__proto__", "constructor", "toString"]);
    assert.deepEqual(t.rows, [["x", 1, 2]]);
    assert.equal(Object.hasOwn(list[0], "__proto__"), true, "positive control: the parsed record has its own __proto__ field");
    assert.equal(Object.hasOwn(t, "polluted"), false);
    assert.equal({}.constructor, Object, "no prototype was changed by the read");
    assert.equal({}.toString, Object.prototype.toString);
    // A __proto__ holding an object is a nested value like any other: the list is refused and nothing is polluted.
    const nested = JSON.parse('[{"__proto__":{"polluted":true}}]');
    assert.equal(fault(nested).why, '"__proto__" holds an object or a list, not one value');
    assert.equal({}.polluted, undefined, "the nested __proto__ polluted Object.prototype");
    assert.equal(fault(JSON.parse('{"__proto__":{"polluted":true}}')).why, "it is an object, not a list of records");
    assert.equal({}.polluted, undefined);
});

test("RED TEAM (records): a class instance and an object inheriting from another object are refused, with no prototype getter run", () => {
    class Row { a = 1; }
    let ran = 0;
    const proto = { get g() { ran++; return 2; } };
    const inherited = Object.create(proto);
    inherited.a = 1;
    for (const [label, v] of [["class", new Row()], ["island", Object.create({ inherited: 1 })], ["proto getter", inherited], ["date", new Date(0)]]) {
        assert.match(fault([v]).why, /^item 1 is an object of a class, not a plain record/, label);
    }
    assert.equal(ran, 0, "a prototype getter ran");
    // A sparse list, a missing slot and a record that holds itself are refused, not read past or recursed into.
    assert.equal(fault([{ a: 1 }, , { a: 2 }]).why, "item 2 is missing, not a record");
    const self = { a: 1 };
    self.me = self;
    assert.equal(fault([self]).why, '"me" holds an object or a list, not one value');
});

test("RED TEAM (records): a `class extends null` instance and Object.create(Object.create(null)) are read as own data fields only", () => {
    // Held as ruled: the two shapes whose prototype chain goes through null are read, own fields only: an inherited
    // field is no column, an own getter is refused and never run.
    class Bare extends null { constructor() { return Object.create(new.target.prototype); } }
    Bare.prototype.inherited = 9;
    const b = new Bare();
    b.a = 3;
    b.b = "x";
    let t = recordsTable([b]);
    assert.deepEqual([t.columns, t.rows], [["a", "b"], [[3, "x"]]], "the class extends null instance was not read as its own data fields");
    const o = Object.create(Object.create(null));
    o.a = 1;
    o.inherited = 2;
    t = recordsTable([o]);
    assert.deepEqual([t.columns, t.rows], [["a", "inherited"], [[1, 2]]]);
    const inheritedOnly = Object.create(Object.create(null));
    Object.getPrototypeOf(inheritedOnly).hidden = 7;
    assert.equal(fault([inheritedOnly]).why, "its records have no fields, so it has no columns", "an inherited field was a column");
    let ran = 0;
    const withGetter = Object.create(Object.create(null));
    withGetter.a = 1;
    Object.defineProperty(withGetter, "g", { enumerable: true, get() { ran++; return 2; } });
    assert.match(fault([withGetter]).why, /^"g" in item 1 is computed by a getter, which is not run$/);
    assert.equal(ran, 0, "an own getter ran on a null-prototype record");
});

test("RED TEAM (records): properties on the list itself, non-enumerable fields and symbol keys are not columns and run no code", () => {
    let ran = 0;
    const list = [{ a: 1 }];
    Object.defineProperty(list, "extra", { enumerable: true, get() { ran++; return { b: 2 }; } });
    list.note = { c: 3 };
    list[Symbol("s")] = 4;
    assert.deepEqual([recordsTable(list).columns, recordsTable(list).rows], [["a"], [[1]]]);
    assert.equal(ran, 0, "a property on the list array ran");
    const rec = { a: 1 };
    Object.defineProperty(rec, "hidden", { value: 2, enumerable: false });
    rec[Symbol("x")] = 3;
    const t = recordsTable([rec]);
    assert.deepEqual([t.columns, t.rows], [["a"], [[1]]]);
});

test("RED TEAM (records): a getter on a row slot or on a record field is refused and never run", () => {
    let ran = 0;
    const got = { enumerable: true, get() { ran++; return { a: 1 }; } };
    const list = [{ a: 1 }, { a: 2 }];
    Object.defineProperty(list, "1", { enumerable: true, configurable: true, get: got.get });
    assert.match(fault(list).why, /^item 2 is computed by a getter, which is not run$/);
    const record = Object.defineProperty({ b: 1 }, "g", { enumerable: true, get: got.get });
    assert.match(fault([record]).why, /^"g" in item 1 is computed by a getter, which is not run$/);
    assert.equal(ran, 0, "a getter ran while the record was refused");
});

test("RED TEAM (records): a Proxy record is inspected through own-property descriptors only, no `get` trap runs, and a getter behind it is refused unrun", () => {
    // A Proxy sees its traps run by any inspection, but the reader must never run the `get` trap (which a page could
    // write to act) nor `has`: it reads the prototype and own property descriptors, and takes each cell from a
    // descriptor's value.
    const traps = [];
    const target = { a: 1 };
    const p = new Proxy(target, {
        get(t, k, r) { traps.push("get:" + String(k)); return Reflect.get(t, k, r); },
        has(t, k) { traps.push("has:" + String(k)); return Reflect.has(t, k); },
        ownKeys(t) { traps.push("ownKeys"); return Reflect.ownKeys(t); },
        getOwnPropertyDescriptor(t, k) { traps.push("gOPD:" + String(k)); return Reflect.getOwnPropertyDescriptor(t, k); },
        getPrototypeOf(t) { traps.push("getPrototypeOf"); return Reflect.getPrototypeOf(t); },
    });
    const t = recordsTable([p]);
    assert.deepEqual([t.columns, t.rows], [["a"], [[1]]]);
    assert.deepEqual(traps.filter((x) => x.startsWith("get:") || x.startsWith("has:")), [], "the reader ran a get or has trap");
    assert.ok(traps.every((x) => /^(ownKeys|gOPD:|getPrototypeOf)/.test(x)), `an unexpected trap ran: ${traps.join(", ")}`);

    let ran = 0;
    const withGetter = {};
    Object.defineProperty(withGetter, "a", { enumerable: true, get() { ran++; return 1; } });
    const traps2 = [];
    const pg = new Proxy(withGetter, {
        get(t, k, r) { traps2.push("get"); return Reflect.get(t, k, r); },
        getOwnPropertyDescriptor(t, k) { return Reflect.getOwnPropertyDescriptor(t, k); },
    });
    assert.match(fault([pg]).why, /^"a" in item 1 is computed by a getter, which is not run$/);
    assert.equal(ran, 0, "the getter behind a Proxy ran");
    assert.deepEqual(traps2, [], "the get trap ran on a getter-descriptor record");
});

test("RED TEAM (records): a duplicate JSON key is one column holding the last value", () => {
    const t = recordsTable(JSON.parse('[{"a":1,"a":2}]'));
    assert.deepEqual([t.columns, t.rows], [["a"], [[2]]]);
});

// --- the caps refuse the whole list, and stop the walk where it crossed them ---

test("RED TEAM (records): the row and cell caps refuse the whole list without reading past the slot that crossed them", () => {
    const C = PAGE_TABLE_CAPS;
    // Past the row cap: the length alone refuses, no slot is read.
    const reads = [];
    const big = new Proxy(Array(C.rows + 1), {
        getOwnPropertyDescriptor(t, k) { if (k === "length") return Reflect.getOwnPropertyDescriptor(t, k); reads.push(String(k)); return { value: { a: 1 }, enumerable: true, writable: true, configurable: true }; },
    });
    assert.match(notWhole(big).why, /more than 1,000,000 rows/);
    assert.deepEqual(reads, [], "a slot was read past the row cap");
    // A list at the row cap whose records each add a column crosses 4,000,000 cells at the 5th row (5 × 1,000,000).
    reads.length = 0;
    const wide = new Proxy(Array(C.rows), {
        getOwnPropertyDescriptor(t, k) { if (k === "length") return Reflect.getOwnPropertyDescriptor(t, k); reads.push(String(k)); return { value: { ["c" + k]: 1 }, enumerable: true, writable: true, configurable: true }; },
    });
    assert.match(notWhole(wide).why, /more than 4,000,000 cells/);
    assert.deepEqual(reads, ["0", "1", "2", "3", "4"], "the walk did not stop at the row that crossed the cell cap");
    // Positive control: a small list reads whole.
    assert.deepEqual(recordsTable([{ a: 1 }, { a: 2 }]).rows, [[1], [2]]);
});

test("RED TEAM (records): the column, cell-length, text and wire-byte caps each refuse the whole list, and a value at the cap reads", () => {
    const C = PAGE_TABLE_CAPS;
    const cells = (n, ch) => Array.from({ length: n }, () => ({ a: ch.repeat(C.cell) }));
    assert.match(notWhole([Object.fromEntries(Array.from({ length: C.columns + 1 }, (_, i) => [`c${i}`, 1]))]).why, /more than 2,000 columns/);
    assert.match(notWhole([{ a: "x".repeat(C.cell + 1) }]).why, /a cell of more than 100,000 characters/);
    assert.equal(recordsTable([{ a: "x".repeat(C.cell) }]).rows[0][0].length, C.cell, "a cell at the cap was refused");
    // Each cell is 100,000 characters and the column name adds one, so 159 cells are 15,900,001 and 160 cross 16,000,000.
    assert.match(notWhole(cells(160, "x")).why, /more than 16,000,000 characters of text/);
    assert.equal(recordsTable(cells(159, "x")).rows.length, 159, "text at the cap was refused");
    // A control character is six JSON bytes: 100,000 of them are 600,003 bytes with the quotes; 80 cells cross 48,000,000.
    assert.match(notWhole(cells(80, "\u0001")).why, /takes more than 48,000,000 bytes to hand over/);
    assert.equal(recordsTable(cells(79, "\u0001")).rows.length, 79, "bytes at the cap were refused");
});

test("RED TEAM (records): a deeply nested list or wrapper is refused without recursing through it", () => {
    const deepList = (n) => { let v = 1; for (let i = 0; i < n; i++) v = [v]; return v; };
    const deepObj = (n) => { let v = { a: 1 }; for (let i = 0; i < n; i++) v = { k: v }; return v; };
    for (const n of [2000, 5000]) {
        assert.equal(fault([{ a: deepList(n) }]).why, '"a" holds an object or a list, not one value');
        assert.equal(fault([{ a: deepObj(n) }]).why, '"a" holds an object or a list, not one value');
        assert.equal(fault(deepObj(n)).why, "it is an object, not a list of records");
        assert.equal(fault(deepList(n)).why, "item 1 is a list, not a record");
    }
});

function cachedBody(text, extra = {}) {
    const url = `https://a.example/${cachedBody.n++}.json`;
    let json; try { json = JSON.parse(text); } catch { /* a cut body is not JSON */ }
    const r = { url, status: 200, ok: true, type: "json", contentType: "application/json", text, json, ...extra };
    mlFetchCache.set(url, r);
    return r;
}
cachedBody.n = 1;
const readCtx = (r) => ({ tabId: 1, tabUrl: () => "https://a.example/p", cache: new Map(r ? [[fetchKey(r.url), r]] : []) });
const readDeps = (more = {}) => ({ holds: async () => true, stored: async () => { throw new Error("not stored"); }, file: () => ({ error: "none" }), sheet: async () => {}, stopped: () => false, lang: "python", ...more });

test("RED TEAM (records): a fetch body cut at the size a fetch reads, or a cut pointer, is refused as not read whole, with none of its text", async () => {
    const CANARY = "CANARY-cut-body-7171";
    const r = cachedBody(`[{"k":"${CANARY}`, { truncated: true });
    await assert.rejects(table.call({}, r.url), (e) => /not read whole/.test(e.message) && !e.message.includes(CANARY), "the cut fetch body escaped its refusal");
    await assert.rejects(workerTableRead(readCtx(), "@tool:abc1234", {}, readDeps({ deref: () => ({ value: `[{"k":"${CANARY}`, meta: { id: "abc1234", tool: "fetch_url", kind: "json", step: 1 } }) })), (e) => /whole JSON value/.test(e.message) && !e.message.includes(CANARY), "the cut pointer escaped its refusal");
});

test("RED TEAM (records): the table meter stops a list walked past its time budget with a whole-list refusal, and a still clock reads", () => {
    let clock = 0;
    const e = refused(Array.from({ length: 5000 }, () => ({ a: 1 })), () => (clock += 20_000));
    // The first clock read sets the budget at now + 10,000; every call after it is 20,000 later, so the 1024th tick refuses.
    assert.ok(e instanceof TableNotWhole, String(e));
    assert.match(e.why, /too long/);
    assert.equal(recordsTable(Array.from({ length: 2000 }, () => ({ a: 1 })), () => 0).rows.length, 2000, "a list inside its budget was refused");
});

// --- a refusal prints no value, names long or hidden fields by position, and its code is safe to run ---

const PATH = "/files/attached/f1/s.json";
const enc = new TextEncoder();
const fileA = (source = {}) => ({ seq: 4, value: { source: { kind: "file", label: PATH, ...source }, data: { kind: "file", path: PATH } } });
const noDeps = { stored: async () => { throw new Error("no stored table"); }, forms: async () => FORMS };

test("RED TEAM (records): a hidden /files/ file refuses with the fixed sentence, no JSON hint and no content", async () => {
    const content = `[{"k":"CANARY-hidden-8181"}]`;
    for (const offersFilesRule of [false, true]) {
        const h = fsOver({ sessions: { s1: [{ handle: "f1", name: "s.json", bytes: content }] }, forms: FORMS, hidden: () => true });
        const { answer } = await tableAnswerBytes(fileA(offersFilesRule ? { offersFilesRule: true } : {}), {
            ...noDeps,
            file: async (p) => { const m = await h.get("s1", p); return m.buffer.slice(m.byteOffset, m.byteOffset + m.byteLength); },
        });
        assert.equal(answer.error?.code, "EACCES", js(answer));
        const want = offersFilesRule
            ? `ml.table("${PATH}"): that file is hidden; where the propose_files_rule tool is offered, its effect "show" asks the person to release it.`
            : `ml.table("${PATH}"): that file is hidden.`;
        assert.equal(answer.error.message, want);
        assert.ok(!answer.error.message.includes("CANARY"), "the hidden file's content reached the refusal");
        const said = answer.error.message.slice(answer.error.message.indexOf(": ") + 2);
        assert.doesNotMatch(said, /JSON|delimit|CSV/i, "the refusal hinted at a reader");
    }
});

/** The code a refusal of a JS value in hand suggests for `rows`, with its `ml.table(...)` call. */
function suggestion(value, host = { lang: "js", value: "rows" }) {
    const sentence = recordsWayOut(fault(value), host);
    const m = /Use (ml\.table\(.*\))(?:, which|\. A long|\.$)/.exec(sentence);
    assert.ok(m, `no code in the sentence: ${js(sentence)}`);
    return m[1];
}
/** Run a suggestion in JavaScript with `ml.table` reading a list in hand. */
const runSuggestion = (code, rows) => new Function("ml", "rows", `return ${code}`)({ table: recordsTable }, rows);

test("RED TEAM (records): a refusal names long or non-printing fields by position only, prints no value, and its suggested code runs whatever the name", () => {
    // Quoting names: each is JSON-quoted inside the suggested object literal; the code rebuilds every name and reads.
    for (const name of ['a"b', "a`b", "a\\b", "__proto__", 'x"]);ml.table(1);//']) {
        const rows = [{ [name]: { inner: 1 } }];
        const f = fault(rows);
        assert.ok(f.why.startsWith(`${js(name)} holds an object or a list, not one value`), f.why);
        const sentence = recordsWayOut(f, { lang: "js", value: "rows" });
        assert.ok(sentence.includes(js(name)), `the sentence did not quote the name: ${sentence}`);
        const t = runSuggestion(suggestion(rows), rows);
        assert.deepEqual(t.columns, [name], sentence);
        assert.deepEqual(t.rows, [[1]], sentence);
    }
    // A name of 64 characters prints whole; of 65, by its position and length only, and no code names it.
    const n64 = "n".repeat(64), n65 = "n".repeat(65);
    assert.ok(fault([{ [n64]: { inner: 1 }, ok: 1 }]).why.startsWith(`${js(n64)} holds`));
    const f65 = fault([{ [n65]: { inner: 1 } }]);
    assert.equal(f65.why, "field 1 (its name is 65 characters) holds an object or a list, not one value");
    const s65 = recordsWayOut(f65, { lang: "js", value: "rows" });
    assert.ok(!s65.includes(n65) && !s65.includes("nnnn"), "the 65-character name was printed");
    assert.match(s65, /Object\.entries\(r\)\.map\(\(\[k, v\]/, "the generic rebuild was not suggested");
    // A name with a line break, a tab or a bidi control is said by its position, never printed, and no code names it.
    for (const name of ["a\nb", "a\tb", "a\u202eb"]) {
        const f = fault([{ [name]: { inner: 1 } }]);
        assert.equal(f.why, "field 1 (its name holds characters that do not show) holds an object or a list, not one value");
        const s = recordsWayOut(f, { lang: "js", value: "rows" });
        assert.ok(!s.includes(name) && !/[\u202e]/.test(s), `a non-printing name was printed in the suggested code: ${js(s)}`);
    }
    // No VALUE is ever printed, in the reason, the sentence or the suggested code.
    const secretVal = "CANARY-value-9191";
    for (const v of [[{ a: secretVal, b: { c: secretVal } }], [{ a: secretVal }, secretVal], { a: secretVal, r: [{ a: secretVal }] }]) {
        const f = fault(v);
        assert.ok(!f.why.includes(secretVal), `a value was printed: ${f.why}`);
        assert.ok(!recordsWayOut(f, { lang: "js", value: "rows" }).includes(secretVal), "a value reached the suggested code");
    }
});

test("RED TEAM (records): a refusal over a huge object stays bounded: it names five lists and a count, and no deep value", () => {
    const many = (n, f) => Array.from({ length: n }, f);
    const huge = Object.fromEntries(many(1000, (_, i) => [`k${i}`, [Object.fromEntries(many(1000, (_, x) => [`f${x}`, { deep: `CANARY-${i}-${x}` }]))]]));
    const f = fault(huge);
    assert.equal(f.why, 'it is an object, not a list. Its lists of records: "k0" (1), "k1" (1), "k2" (1), "k3" (1), "k4" (1) and 995 more');
    assert.ok(!f.why.includes("f999") && !f.why.includes("CANARY"), "the refusal printed a key or value past the five it names");
    // A record whose one field is an object of 1,000 fields says the field, not its fields.
    const wide = [{ a: Object.fromEntries(many(1000, (_, i) => [`f${i}`, `CANARY-${i}`])) }];
    assert.equal(fault(wide).why, '"a" holds an object or a list, not one value');
});

test("RED TEAM (records): the suggested JavaScript runs for a page's list, and a worker's JavaScript cell is given the reason alone", async () => {
    const nested = '[{"owner":{"login":"a"},"id":9007199254740993}]';
    // Page: the fetched body's refusal suggests code; that code runs on the page's ml.table and gives a table.
    const r = cachedBody(nested);
    const e = await table.call({}, r.url).catch((x) => x);
    assert.ok(e instanceof Error, "the nested list was read");
    const code = /Use (ml\.table\(.*\))(?:, which|\.(?: |$))/.exec(e.message)?.[1];
    assert.ok(code, e.message);
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const ml = { fetch: async () => ({ json: JSON.parse(nested), text: nested }), table: recordsTable };
    const t = await new AsyncFunction("ml", `return ${code}`)(ml);
    assert.deepEqual(t.columns, ["owner", "id"]);
    assert.deepEqual(t.rows, [["a", "9007199254740993"]], "the reviver keeps every digit as text");
    // Worker JavaScript cell: the reason alone, no code (its sandbox has no list-to-table path to suggest).
    const said = await workerTableRead(readCtx(r), r.url, {}, readDeps({ lang: "js" })).catch((x) => x);
    assert.ok(said instanceof Error, "the worker's JS read was not refused");
    assert.match(said.message, /"owner" holds an object or a list, not one value/, said.message);
    assert.doesNotMatch(said.message, /Use ml\.table|JSON\.parse|import json/, "a worker JS cell was given code");
    // Worker Python cell: the suggestion is the Python one, naming the host it read.
    const py = await workerTableRead(readCtx(), "@tool:abc1234", {}, readDeps({ deref: () => ({ value: nested, meta: { id: "abc1234", tool: "fetch_url", kind: "json", step: 1 } }) })).catch((x) => x);
    assert.match(py.message, /After `import json`, use pd\.json_normalize\(json\.loads\(\(await ml\.dereference\("@tool:abc1234"\)\)\["text"\]\)\)/, py.message);
    // With no host to read the source again (a Python pointer carrying a model note), no code is suggested.
    const noted = `${nested}\n\n(ml.sh waited 12 s for the person to approve.)`;
    const alone = await workerTableRead(readCtx(), "@tool:abc1234", {}, readDeps({ deref: () => ({ value: noted, meta: { id: "abc1234", tool: "fetch_url", kind: "json", step: 1 } }) })).catch((x) => x);
    assert.doesNotMatch(alone.message, /Use ml\.table|import json|json\.loads/, "a suggestion named a source the cell would read with a note in it");
});

test("RED TEAM (records): the suggested JavaScript is a script of its own, refused by the read-only dialect rather than run unasked inside it", async () => {
    // Inside the dialect, ml.table over a list the script built from literals reads unasked only when every field is a
    // primitive (row 19); the suggestions for a nested object or a long number need a computed key, which the dialect
    // refuses (NotInDialect), so they can only run in the cell's full-code sandbox, never silently in a survey.
    for (const rows of [[{ owner: { login: "a" } }], [{ id: 2 ** 60 }], [{ owner: { login: "a" }, id: 2 ** 60 }]]) {
        const code = suggestion(rows);
        const literal = JSON.stringify(rows).replace(/9007199254740993|1152921504606847000/g, "1");
        await assert.rejects(survey(`const rows = ${literal}; const t = await ${code}; return t.columns;`), (e) => e instanceof NotInDialect && /object key/.test(e.message), `the suggested code ran inside the dialect: ${code}`);
    }
    // Positive control: a builder of primitives the dialect accepts reads unasked.
    const r = await survey('const rows = [{ id: 1 }, { id: 2 }]; const t = await ml.table(rows.map((r) => ({ id: r.id, sq: r.id * r.id }))); return t.col("sq");');
    assert.deepEqual(r.value, [1, 4]);
});

test("RED TEAM (records): a /files/ text that begins like JSON is read as JSON unless a delimiter is given, and bytes as Parquet or Arrow are handed over as bytes", async () => {
    const read = (s, opts = {}) => tableAnswerBytes({ seq: 4, value: { source: { kind: "file", label: PATH }, data: { kind: "file", path: PATH, ...opts } } }, { ...noDeps, file: async () => (typeof s === "string" ? enc.encode(s).buffer : s), forms: async () => [] });
    const csv = (delimiter = ",") => (a) => a.value?.data?.format === "csv" && a.value.data.delimiter === delimiter;
    // A head that starts with "[" but is no JSON is sniffed as CSV.
    assert.ok(csv()((await read("[a,b\n1,2\n")).answer), "a bracketed CSV head was not read as CSV");
    assert.ok(csv()((await read("[a,b\n1,2\n", { delimiter: "," })).answer));
    // A whole JSON list is read as records, never as delimited text, even with a comma at a line start.
    let a = (await read("[1,2\n,3]")).answer;
    assert.equal(a.error?.code, "NotATable");
    assert.match(a.error.message, /it was not read, because item 1 is a number, not a record\.$/);
    assert.ok(csv()((await read("[1,2\n,3]", { delimiter: "," })).answer), "an explicit delimiter did not read the bracket text as CSV");
    a = (await read('[{"a":1}\n,{"a":2}]')).answer;
    assert.deepEqual(a.value.data, { kind: "rows", columns: ["a"], rows: [[1], [2]] });
    assert.ok(csv()((await read('[{"a":1}\n,{"a":2}]', { delimiter: "," })).answer));
    // Parquet and Arrow magic: handed over as bytes, never decoded as text.
    a = (await read(enc.encode("PAR1xxxxPAR1").buffer)).answer;
    assert.deepEqual([a.value.data.kind, a.value.data.format], ["value", "parquet"]);
    a = (await read(enc.encode("ARROW1xxxx").buffer)).answer;
    assert.deepEqual([a.value.data.kind, a.value.data.format], ["value", "arrow-file"]);
});

// --- a dialect script cannot make the worker read a page record it did not build ---

test("RED TEAM (records): a dialect-built list of primitives reads unasked; a nested object literal is refused with no ask, and a page value in a built list asks", async () => {
    const flat = await survey('const rows = [{ id: 1 }, { id: 2 }]; const t = await ml.table(rows); return t.col("id");');
    assert.deepEqual(flat.value, [1, 2], "a list the script built from primitives was not read");
    const copy = await survey('const rows = [{ id: 1 }, { id: 2 }]; const t = await ml.table([...rows]); return t.col("id");');
    assert.deepEqual(copy.value, [1, 2], "a copy of a list the script built was refused");
    // A nested object built by the script is a refusal, not an ask and not a read: no page code is involved.
    const e = await survey('const rows = [{ id: 1, o: { a: 1 } }]; return await ml.table(rows);').catch((x) => x);
    assert.ok(e instanceof Error, "the nested list literal was read");
    assert.ok(!isAsk(e), `a list the script built was sent to the person: ${e.constructor.name}`);
    assert.match(e.message, /^ml\.table: it was not read, because "o" holds an object or a list, not one value\. Use ml\.table\(rows\.map\(/);
    // A page object anywhere in a built list (a field, or pushed in) asks: the script did not build it.
    doc.held = [{ z: 1 }];
    for (const code of [
        'const rows = [{ a: 1, o: document.held[0] }]; return await ml.table(rows);',
        'const rows = [{ id: 1 }]; rows.push(document.held[0]); return await ml.table(rows);',
    ]) {
        const d = await survey(code).catch((x) => x);
        assert.ok(d instanceof Denied, `${code}: got ${d?.constructor?.name}: ${d?.message ?? d}`);
        assert.equal(d.message, "ml.table over a list this script did not build needs approval. Pass the fetch result, its URL or its pointer to read it without one");
    }
});

const shapes = { spread: "{ ...document.held[0] }", assign: "Object.assign({}, document.held[0])", entries: "Object.fromEntries(Object.entries(document.held[0]))" };
const liveness = /records-table|ml-table|ownRecords/;

test("RED TEAM (records): spread, Object.assign and Object.fromEntries of a page record read unasked only when every copied field is a primitive", async () => {
    for (const [form, copy] of Object.entries(shapes)) {
        doc.held = [{ id: 1, s: "x", b: true, n: null }];
        const r = await survey(`const c = ${copy}; return await ml.table([c]);`);
        assert.deepEqual([r.value.columns, r.value.rows], [["id", "s", "b", "n"], [[1, "x", true, null]]], form);
    }
});

test("RED TEAM (records): a page getter or Proxy copied by spread, Object.assign or Object.fromEntries runs exactly as often with ml.table as the copy alone, never once more inside the reader", async () => {
    for (const [form, copy] of Object.entries(shapes)) {
        // Counting getter: the script's own copy runs it once; ml.table reads the copy's data property and runs nothing.
        const withGetter = async (call) => {
            const stacks = [];
            const rec = { id: 1 };
            Object.defineProperty(rec, "g", { enumerable: true, get() { stacks.push(new Error("getter").stack ?? ""); return 2; } });
            doc.held = [rec];
            const r = await survey(`const c = ${copy}; ${call ? "const t = await ml.table([c]); return t.col(\"g\");" : "return c.id;"}`);
            return { stacks, value: call ? r.value : undefined };
        };
        const copyOnly = await withGetter(false);
        const withCall = await withGetter(true);
        assert.deepEqual(withCall.value, [2], `${form}: the copied getter's value is not in the table`);
        assert.equal(withCall.stacks.length, copyOnly.stacks.length, `${form}: the getter ran ${withCall.stacks.length} times with ml.table and ${copyOnly.stacks.length} without`);
        assert.equal(withCall.stacks.filter((s) => liveness.test(s)).length, 0, `${form}: the getter ran inside ml.table`);
        // Counting Proxy: every trap the copy trips runs the same number of times with ml.table as without it.
        const withProxy = async (call) => {
            const stacks = [];
            const val = new Proxy({ id: 1, g: 2 }, Object.fromEntries(["get", "ownKeys", "getOwnPropertyDescriptor", "getPrototypeOf", "has"].map((k) => [k, (...a) => { stacks.push(new Error(k).stack ?? ""); return Reflect[k](...a); }])));
            doc.held = [val];
            await survey(`const c = ${copy}; ${call ? "return await ml.table([c]);" : "return c.id;"}`);
            return stacks;
        };
        const pCopy = await withProxy(false);
        const pCall = await withProxy(true);
        assert.equal(pCall.length, pCopy.length, `${form}: the page Proxy saw ${pCall.length} traps with ml.table and ${pCopy.length} without`);
        assert.equal(pCall.filter((s) => liveness.test(s)).length, 0, `${form}: a Proxy trap ran inside ml.table`);
    }
});

test("RED TEAM (records): a copied field that holds a page object or list asks; the page record itself, uncopied, asks with no reader frame", async () => {
    for (const field of ["obj", "list", "inner"]) {
        for (const [name, copy] of Object.entries(shapes)) {
            const other = { z: 1 };
            const otherList = [{ z: 1 }];
            doc.other = [other];
            doc.otherList = otherList;
            doc.held = [{ id: 1, f: field === "obj" ? other : field === "list" ? otherList : { inner: other } }];
            const e = await survey(`const c = ${copy}; return await ml.table([c]);`).catch((x) => x);
            assert.ok(e instanceof Denied, `${name} + ${field}: got ${e?.constructor?.name}: ${e?.message ?? js(e)}`);
            assert.equal(e.message, "ml.table over a list this script did not build needs approval. Pass the fetch result, its URL or its pointer to read it without one");
        }
    }
    for (const kind of ["getter", "proxy"]) {
        const stacks = [];
        const val = kind === "proxy"
            ? new Proxy({ id: 1 }, Object.fromEntries(["get", "ownKeys", "getOwnPropertyDescriptor", "getPrototypeOf", "has"].map((k) => [k, (...a) => { stacks.push(new Error(k).stack ?? ""); return Reflect[k](...a); }])))
            : (() => { const o = { id: 1 }; Object.defineProperty(o, "g", { enumerable: true, get() { stacks.push(new Error("getter").stack ?? ""); return 2; } }); return o; })();
        doc.held = [val];
        const e = await survey("return await ml.table([document.held[0]]);").catch((x) => x);
        assert.ok(e instanceof Denied, `${kind}: got ${e?.constructor?.name}: ${e?.message ?? js(e)}`);
        assert.equal(e.message, "ml.table over a list this script did not build needs approval. Pass the fetch result, its URL or its pointer to read it without one");
        assert.equal(stacks.filter((s) => liveness.test(s)).length, 0, `${kind}: the reader ran page code`);
    }
});

// --- a registered secret reaches no cell, column, refusal or model read ---

const spellings = {
    literal: (s) => `[{"k":"${s}"}]`,
    esc: (s) => `[{"k":"${esc(s)}"}]`,
    mixed: (s) => `[{"k":"${mixed(s)}"}]`,
    literalField: (s) => `[{"${s}":1}]`,
    escField: (s) => `[{"${esc(s)}":1}]`,
    mixedField: (s) => `[{"${mixed(s)}":1}]`,
    escLong: (s) => `[{"${esc(s)}":9007199254740993}]`,
    mixedLong: (s) => `[{"${mixed(s)}":9007199254740993}]`,
};
const isRefusalSpelling = (label) => /Long$/.test(label);

const ctxFor = (r) => ({ tabId: 1, tabUrl: () => "https://a.example/p", cache: new Map(r ? [[fetchKey(r.url), r]] : []) });
/**
 * One `ml.table` call through the wire as the worker serves it: the member is tableMemberFor's read (`workerTableRead`
 * with the same deps), the answer crosses `serveWireCall` with `wireFake(FORMS)` and the worker's scrub.
 */
async function wireTable(src, extra = {}) {
    const deps = readDeps(extra);
    const member = { run: (s) => workerTableRead(ctxFor(deps.r), s, {}, deps) };
    return serveWireCall(
        { type: "ML_CALL", client: "c", run: "r1", seq: 7, call: "table", args: [src] },
        { run: "r1", members: { table: member }, later() {}, isOpen: () => true, scrub: wireScrub, fake: wireFake(FORMS) },
    );
}
const storedNone = async () => { throw new Error("no stored table"); };
/** What the offscreen document posts to a Python cell: `tableAnswerBytes` with the `/files` mount's masked bytes. */
const pythonCell = (wire, bytes) => tableAnswerBytes(wire, { stored: storedNone, file: async () => { assert.ok(bytes, "the cell read a file the test gave no bytes for"); return bytes; }, forms: async () => FORMS });
/** A `/files` file's bytes as the mount hands them to the reader: the as-written literal forms masked to their fakes. */
async function maskedBytes(text) {
    const h = fsOver({ sessions: { s1: [{ handle: "f1", name: "s.json", bytes: text }] }, forms: FORMS });
    const m = await h.get("s1", "attached/f1/s.json");
    return m.buffer.slice(m.byteOffset, m.byteOffset + m.byteLength);
}
/** What the offscreen document posts to a JS cell of a run: the wire's refusal of table bytes (`jsTableRefusal`), else the answer as it is. */
const jsCell = (wire) => jsTableRefusal(wire) ?? wire;

test("RED TEAM (records, /files/): the table a Python cell receives through the wire holds the fake on every spelling — literal, all-\\u and mixed — in a value, a field name and a long-number refusal", async () => {
    for (const [label, spell] of Object.entries(spellings)) {
        const bytes = await maskedBytes(spell(SECRET));
        const wire = await wireTable(PATH);
        assert.equal(wire.value?.data?.kind, "file", `${label}: the /files/ answer is not a file answer`);
        const { answer } = await pythonCell(wire, bytes);
        const json = js(answer);
        assert.ok(!json.includes(SECRET), `${label}: the decoded secret reached the cell: ${json}`);
        if (isRefusalSpelling(label)) {
            assert.equal(answer.error?.code, "NotATable", json);
            assert.ok(json.includes(FAKE) || json.includes(MARKER), `${label}: the refusal is not masked: ${json}`);
        } else {
            assert.ok(json.includes(FAKE), `${label}: the cell does not hold the fake: ${json}`);
            if (/Field$/.test(label)) assert.deepEqual(answer.value.data.columns, [FAKE], label);
            else assert.deepEqual(answer.value.data.rows, [[FAKE]], label);
        }
        assert.ok(!modelRead(json).includes(SECRET), `${label}: the model read shows the secret`);
    }
});

test("RED TEAM (records, URL and pointer): the wire fakes the values and keys of a JSON list on every spelling, and its refusal carries the marker, never the secret", async () => {
    for (const [label, spell] of Object.entries(spellings)) {
        const text = spell(SECRET);
        const url = `https://a.example/${label}.json`;
        const r = { url, status: 200, ok: true, type: "json", contentType: "application/json", text, json: JSON.parse(text) };
        const routes = [
            ["url", await wireTable(url, { r })],
            ["pointer", await wireTable("@tool:abc1234", { deref: () => ({ value: text, meta: { id: "abc1234", tool: "fetch_url", kind: "json", step: 1 } }) })],
        ];
        for (const [route, wire] of routes) {
            const { answer } = await pythonCell(wire, null);
            const json = js(answer);
            assert.ok(!json.includes(SECRET), `${route} ${label}: the decoded secret reached the cell: ${json}`);
            if (isRefusalSpelling(label)) {
                assert.ok(answer.error, `${route} ${label}: the long number was not refused`);
                assert.ok(json.includes(MARKER) || json.includes(FAKE), `${route} ${label}: the refusal is not masked: ${json}`);
            } else {
                assert.ok(json.includes(FAKE), `${route} ${label}: no fake in the cell's table: ${json}`);
                if (/Field$/.test(label)) assert.deepEqual(answer.value.data.columns, [FAKE], `${route} ${label}`);
                else assert.deepEqual(answer.value.data.rows, [[FAKE]], `${route} ${label}`);
            }
            assert.ok(!modelRead(json).includes(SECRET), `${route} ${label}: the model read shows the secret`);
        }
    }
});

test("RED TEAM (records, JS cell): a JS cell of a run gets URL and pointer answers already faked, and a /files/ answer is refused Absent before any read", async () => {
    for (const [label, spell] of Object.entries(spellings)) {
        const text = spell(SECRET);
        const url = `https://a.example/js-${label}.json`;
        const r = { url, status: 200, ok: true, type: "json", contentType: "application/json", text, json: JSON.parse(text) };
        for (const [route, wire] of [
            ["url", await wireTable(url, { r, lang: "js" })],
            ["pointer", await wireTable("@tool:abc1234", { lang: "js", deref: () => ({ value: text, meta: { id: "abc1234", tool: "fetch_url", kind: "json", step: 1 } }) })],
        ]) {
            const answer = jsCell(wire);
            const json = js(answer);
            assert.ok(!json.includes(SECRET), `${route} ${label}: the decoded secret reached the JS cell: ${json}`);
            if (isRefusalSpelling(label)) assert.ok(json.includes(MARKER) || json.includes(FAKE), `${route} ${label}: refusal not masked: ${json}`);
            else assert.ok(json.includes(FAKE), `${route} ${label}: no fake in the JS cell's table: ${json}`);
        }
    }
    // A /files/ answer is file bytes: the JS cell is refused with the fixed sentence, and nothing of the file or the secret is in it.
    const wire = await wireTable(PATH, { lang: "js" });
    const refusal = jsTableRefusal(wire);
    assert.ok(refusal, "a /files/ answer passed to a JS cell");
    assert.equal(refusal.error.code, "Absent");
    assert.equal(refusal.error.message, JS_TABLE_BYTES);
    assert.ok(!js(refusal).includes(SECRET) && !js(refusal).includes(FAKE) && !js(refusal).includes(PATH), js(refusal));
});

test("RED TEAM (records): the model read shows no decoded secret on any route, and a script's own JSON.parse and print is masked too", () => {
    // Control: a script that parses the escaped text itself and prints the value gets the marker at model-read.
    const parsed = JSON.parse(spellings.esc(SECRET))[0].k;
    assert.equal(parsed, SECRET, "positive control: the escaped text decoded to the secret");
    assert.equal(modelRead(parsed), MARKER);
    assert.equal(modelRead(js([SECRET])), `["${MARKER}"]`);
    // A refusal built from a decoded field name is masked at model-read, whatever its spelling.
    for (const text of [spellings.escField(SECRET), spellings.mixedLong(SECRET)]) {
        const rows = JSON.parse(text.replace("9007199254740993", "1"));
        const t = recordsTable(rows);
        assert.deepEqual(t.columns, [SECRET], "positive control: the decoded field name is the column");
        assert.ok(!modelRead(JSON.stringify(t)).includes(SECRET), "a decoded field name reached the model read");
        assert.equal(modelRead(JSON.stringify(JSON.parse(text))), JSON.stringify(JSON.parse(text)).replaceAll(SECRET, MARKER));
    }
    // Once the escaped text is parsed into the value the model reads (a printed JSON string), the secret is masked too.
    for (const text of [spellings.esc(SECRET), spellings.mixed(SECRET)]) {
        const decoded = JSON.stringify(JSON.parse(text));
        assert.ok(decoded.includes(SECRET), "positive control: the parsed text holds the decoded secret");
        assert.ok(modelRead(decoded).includes(MARKER), "an escaped spelling of the secret was not masked at model-read");
        assert.ok(!modelRead(decoded).includes(SECRET));
    }
});

test("RED TEAM (records, page-hosted): a cell started from a page has no /files/ — the hoist and the direct page call say the fixed sentences and no reader runs", async () => {
    const reads = [];
    const ml = { getModel: () => undefined, _hoistTable: async (s) => { reads.push(s); try { await table.call(ml, s); return { data: { kind: "rows", columns: [], rows: [] } }; } catch (e) { return { error: e.message }; } } };
    const code = `df = ml.table("${PATH}")\nreturn df`;
    const hoisted = await hoistTables(ml, code);
    assert.equal(hoisted.length, 1, js(hoisted));
    assert.equal(hoisted[0].src, PATH);
    assert.equal(hoisted[0].error, `ml.table("${PATH}"): a cell started from a page has no /files/; read an attached file in an agent run's python_exec.`);
    assert.ok(!hoisted[0].error.includes("CANARY"));
    const direct = await table.call(ml, PATH).catch((x) => x);
    assert.ok(direct instanceof Error, "a page's direct ml.table read a /files/ path");
    assert.equal(direct.message, `ml.table("${PATH}"): /files/ is not readable from here yet. Read a page table, a URL this page fetched, a Sheet or a pointer.`);
    // Both are refusals before any source read: the page's own table read was called by the hoister with the literal, and
    // nothing else (no `/files` mount, no secret forms) is reachable from a page.
    assert.ok(reads.every((s) => s === PATH));
});
