// records-table.test.mjs — a JSON list of records as a table: what is one, what is refused, and that the code a refusal suggests works.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { NotRecords, codeLiteral, recordsTable, recordsWayOut } from "../src/table/records-table.ts";
import { PAGE_TABLE_CAPS, TableNotWhole } from "../src/table/page-table-caps.ts";

/** The refusal a value gets. */
function fault(value) {
    try { recordsTable(value); } catch (e) { assert.ok(e instanceof NotRecords, String(e)); return e.fault; }
    return assert.fail("it was read");
}

// --- a list of records is a table ---

test("the columns are every name in the order first seen, a missing or null field is null, and nothing is cast", () => {
    const t = recordsTable(JSON.parse('[{"b":"007","a":1},{"a":null,"c":true},{"b":"","c":false,"a":-2.5}]'));
    assert.deepEqual(t.columns, ["b", "a", "c"]);
    assert.deepEqual(t.rows, [["007", 1, null], [null, null, true], ["", -2.5, false]]);
    assert.deepEqual(t.shape, [3, 3]);
    assert.ok(!t.truncated);
});

test("a field named __proto__, constructor or toString is a column like any other", () => {
    const t = recordsTable(JSON.parse('[{"__proto__":"x","constructor":1},{"toString":2}]'));
    assert.deepEqual(t.columns, ["__proto__", "constructor", "toString"]);
    assert.deepEqual(t.rows, [["x", 1, null], [null, null, 2]]);
});

test("the answer shares no array with the list, and an undefined field is a missing one", () => {
    const list = [{ a: 1, b: undefined }], t = recordsTable(list);
    t.rows[0][0] = 9;
    assert.equal(list[0].a, 1);
    assert.deepEqual([t.columns, t.rows[0][1]], [["a", "b"], null]);
    assert.deepEqual(recordsTable([Object.assign(Object.create(null), { a: 1 })]).rows, [[1]]);
});

// --- what is refused ---

test("a value that is not a list of plain records is refused by its kind and place", () => {
    class Row { a = 1; }
    for (const [value, why] of [
        [[], /^the list is empty, so it has no columns$/], [[{}, {}], /^its records have no fields, so it has no columns$/],
        [[{ a: 1 }, 3], /^item 2 is a number, not a record$/], [[[1, 2]], /^item 1 is a list, not a record$/],
        [[null], /^item 1 is null, not a record$/], [[{ a: 1 }, , { a: 2 }], /^item 2 is missing, not a record$/],
        [[new Row()], /^item 1 is an object of a class/], [[Object.create({ a: 1 })], /^item 1 is an object of a class/], [[new Date(0)], /^item 1 is an object of a class/],
        [7, /^it is a number, not a list of records$/], ["x", /^it is text, not/], [null, /^it is null, not/], [{ a: 1 }, /^it is an object, not a list of records$/],
        [[{ a: JSON.parse("1e400") }], /^"a" in item 1 is not a finite number$/], [[{ a: NaN }], /not a finite number$/],
        [[{ a: 1n }], /^"a" in item 1 is a bigint, which a cell cannot hold$/], [[{ a() {} }], /is a function, which a cell cannot hold$/],
    ]) assert.match(fault(value).why, why);
});

test("a getter is refused and never run, on the list and on a record", () => {
    let ran = 0;
    const got = { enumerable: true, get() { ran++; return { a: 1 }; } };
    assert.match(fault([Object.defineProperty({}, "a", got)]).why, /^"a" in item 1 is computed by a getter/);
    assert.match(fault(Object.defineProperty([], "0", got)).why, /^item 1 is computed by a getter/);
    assert.match(fault(Object.defineProperty({}, "results", got)).why, /^it is an object, not a list of records$/);
    assert.equal(ran, 0);
});

test("a list Proxy is read through its descriptors: no get trap runs, for the list or for a list inside an object", () => {
    const got = [], seen = (list) => new Proxy(list, { get(t, k, r) { got.push(String(k)); return Reflect.get(t, k, r); } });
    assert.deepEqual(recordsTable(seen([{ a: 1 }, { a: 2 }])).rows, [[1], [2]]);
    assert.match(fault({ results: seen([{ a: 1 }, { a: 2 }]) }).why, /"results" \(2\)/);
    assert.match(fault(seen([])).why, /^the list is empty/);
    assert.deepEqual(got, []);
});

test("a getter on a field that is not enumerable is not run, and the record is read without the field", () => {
    let ran = 0;
    const record = Object.defineProperty({ a: 1 }, "b", { enumerable: false, get() { ran++; return 2; } });
    const t = recordsTable([record]);
    assert.deepEqual([t.columns, t.rows, ran], [["a"], [[1]], 0]);
});

test("symbol-keyed fields and a list's own extra keys are not columns", () => {
    const t = recordsTable(Object.assign([{ a: 1, [Symbol("s")]: 2 }], { extra: 3 }));
    assert.deepEqual([t.columns, t.rows], [["a"], [[1]]]);
});

test("a whole number of 2^53 or more is refused on either side of zero, and one below it is read", () => {
    for (const v of [2 ** 53, -(2 ** 53), 6.02e23, JSON.parse("9007199254740993")]) assert.deepEqual(fault([{ id: v }]).long, [{ name: "id", at: 0 }]);
    assert.deepEqual(recordsTable([{ id: 2 ** 53 - 1 }, { id: 1.5 }]).rows, [[2 ** 53 - 1], [1.5]]);
});

test("nested fields and long numbers are said together", () => {
    const f = fault([{ id: 2 ** 60, owner: { login: "a" }, tags: ["x"] }]);
    assert.equal(f.why, '"owner", "tags" hold an object or a list, not one value, and "id" holds a whole number too large to keep exactly here');
});

test("an object names the lists of records it holds, five at most", () => {
    assert.equal(fault({ total: 9, results: [{ a: 1 }, { a: 2 }], ids: [1] }).why, 'it is an object, not a list. Its lists of records: "results" (2)');
    const many = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`k${i}`, [{}]]));
    assert.match(fault(many).why, /"k4" \(1\) and 2 more$/);
});

test("a refusal prints no value, and no name that is long or does not show", () => {
    const secret = "hunter2-value", long = "n".repeat(65), hidden = "a\u202eb";
    for (const v of [[{ a: secret, b: { c: secret } }], [{ a: secret }, secret], { a: secret, r: [{ a: secret }] }]) assert.ok(!fault(v).why.includes(secret));
    assert.match(fault([{ ok: 1, [long]: {} }]).why, /^field 2 \(its name is 65 characters\) holds/);
    for (const name of [hidden, "a\nb", "a\tb", "\ud800", "a\u200bb"]) assert.match(fault([{ [name]: {} }]).why, /^field 1 \(its name holds characters that do not show\) holds/);
});

// --- limits ---

test("each limit of a table refuses the whole list", () => {
    const C = PAGE_TABLE_CAPS, over = (v, why) => assert.throws(() => recordsTable(v), (e) => e instanceof TableNotWhole && why.test(e.why));
    over(new Array(C.rows + 1), /more than 1,000,000 rows/);
    over([Object.fromEntries(Array.from({ length: C.columns + 1 }, (_, i) => [`c${i}`, 1]))], /more than 2,000 columns/);
    over([{ a: "x".repeat(C.cell + 1) }], /a cell of more than 100,000 characters/);
    assert.equal(recordsTable([{ a: "x".repeat(C.cell) }]).rows.length, 1);
    // Every record with a name of its own: the rectangle passes the cell limit long before the list ends.
    let read = 0;
    const list = Array.from({ length: 3000 }, (_, i) => new Proxy({ [`c${i}`]: 1 }, { ownKeys(t) { read++; return Reflect.ownKeys(t); } }));
    over(list, /more than 4,000,000 cells/);
    assert.equal(read, 1334);
    let clock = 0;
    assert.throws(() => recordsTable(Array.from({ length: 2000 }, () => ({ a: 1 })), () => (clock += 20_000)), (e) => /too long/.test(e.why));
});

test("a field a record does not have counts toward the bytes a table may take", () => {
    // 2,000 names, one record each: 30 MB of text that fits, and 3,998,000 blank cells of 5 bytes each that do not.
    const list = Array.from({ length: PAGE_TABLE_CAPS.columns }, (_, i) => ({ [`c${i}`]: "\u0001".repeat(2500) }));
    assert.throws(() => recordsTable(list), (e) => e instanceof TableNotWhole && /takes more than 48,000,000 bytes/.test(e.why));
});

// --- the code a refusal suggests, run ---

const HOSTILE = ['a"]);x=1;//', "it's", "back\\slash", "${x}", "__proto__", "é😀"];
const run = (code, env) => new Function(...Object.keys(env), `return ${code}`)(...Object.values(env));
const suggested = (said) => /Use (ml\.table\(.*\))(?:, which|\. A long|\.$)/.exec(said)[1];

test("the JavaScript suggested for a list in hand and for a JSON text gives a table, whatever the names", () => {
    const ml = { table: recordsTable };
    const cases = [
        '[{"id":9007199254740993,"n":1},{"id":null},{"n":2}]', '[{"owner":{"login":"a","x":[1]}},{"owner":null},{}]', '[{"owner":{"login":"a"}},{"owner":"b"}]',
        '[{"tags":["x"],"id":9007199254740993}]', '[{"v":{"a":1}},{"v":9007199254740993}]', '[{"o":{"a":1}},{"o":{"b":2}}]',
        JSON.stringify([Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`n${i}`, { a: i }]))]), JSON.stringify([{ ["n".repeat(70)]: [1], id: 2 ** 60 }]),
        ...HOSTILE.map((h) => JSON.stringify([{ z: 1 }]).replace('"z":1', `${JSON.stringify(h)}:{${JSON.stringify(h)}:9007199254740993,"k":[1]}`)),
    ];
    for (const text of cases) for (const host of [{ lang: "js", value: "rows" }, { lang: "js", value: "rows", text: "text" }]) {
        const rows = JSON.parse(text), code = suggested(recordsWayOut(fault(rows), host));
        const t = run(code, { ml, rows, text });
        assert.equal(t.rows.length, rows.length, code);
        assert.deepEqual(t.columns, recordsColumns(rows), code);
    }
});
const recordsColumns = (rows) => [...new Set(rows.flatMap(Object.keys))];

test("with the JSON text at hand every digit of a long number is kept", () => {
    const text = '[{"id":9007199254740993}]', f = fault(JSON.parse(text));
    assert.deepEqual(run(suggested(recordsWayOut(f, { lang: "js", value: "rows", text: "text" })), { ml: { table: recordsTable }, text }).rows, [["9007199254740993"]]);
});

test("an object's suggestion reads the list it names", () => {
    for (const key of HOSTILE) {
        const body = JSON.parse(`{${JSON.stringify(key)}:[{"a":1}]}`);
        assert.deepEqual(run(suggested(recordsWayOut(fault(body), { lang: "js", value: "body" })), { ml: { table: recordsTable }, body }).rows, [[1]]);
    }
});

test("a refusal no code gets past suggests none", () => {
    for (const v of [[], [1], 7, { a: 1 }, [{ a: NaN }], { ["n".repeat(65)]: [{ a: 1 }] }]) assert.equal(recordsWayOut(fault(v), { lang: "python", text: "t" }), "");
});

test("a literal is the same string in both languages, and a text that would differ gets none", () => {
    const names = [...HOSTILE, "/a/b", "\u00a0"];
    const back = JSON.parse(execFileSync("python3", ["-I", "-c", `import json,sys;print(json.dumps([${names.map((s) => codeLiteral(s)).join(",")}]))`], { encoding: "utf8" }));
    assert.deepEqual(back, names);
    for (const s of ["\ud800", "a\u2028", "a\n", "x".repeat(1001)]) assert.equal(codeLiteral(s), null);
});
