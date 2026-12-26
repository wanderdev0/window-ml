// tool-answer.test.mjs — what a tool's return value reads as, over every shape a `run` can return.

import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { NO_VALUE, NOT_WRITABLE, answerText } from "../src/tools/tool-answer.ts";
import { executeTool } from "../src/tools/tool-exec.ts";

const cycle = () => { const o = { a: 1 }; o.self = o; return o; };
class Fare { constructor() { this.total = 42; } }
class Empty {}

/** A page whose words are selected, for the values only a document makes. */
const { window: page } = new JSDOM('<p id="p">forty-two fares</p><a href="https://fares.example/mon">mon</a>');
/** A range over the paragraph's text. */
const range = () => { const r = page.document.createRange(); r.selectNodeContents(page.document.getElementById("p")); return r; };
/** An instance JSON sees nothing in, whose `toString` is `f`. */
const withText = (f) => new (class { toString() { return f(); } })();

/** Every shape a tool may return: its name, a maker (a fresh value per route) and the exact text it reads as. */
const SHAPES = [
    ["text", () => "forty-two", "forty-two"],
    ["empty text", () => "", ""],
    ["a text content", () => ({ content: "forty-two" }), "forty-two"],
    ["a text content beside other keys", () => ({ content: "forty-two", total: 42, rows: ["a"] }), "forty-two"],
    ["a content that is not text", () => ({ content: 42 }), '{"content":42}'],
    ["an object", () => ({ total: 42, rows: ["a", "b"] }), '{"total":42,"rows":["a","b"]}'],
    ["an object from another realm", () => vm.runInNewContext("({ total: 42 })"), '{"total":42}'],
    ["an empty object", () => ({}), "{}"],
    ["an empty object of another realm", () => vm.runInNewContext("({})"), "{}"],
    ["an empty object with no prototype", () => Object.create(null), "{}"],
    ["an array", () => [[1, 2], [3]], "[[1,2],[3]]"],
    ["an empty array", () => [], "[]"],
    ["an instance of a class", () => new Fare(), '{"total":42}'],
    ["a date", () => new Date(0), '"1970-01-01T00:00:00.000Z"'],
    ["keys JSON leaves out", () => ({ a: 1, b: undefined, c() {} }), '{"a":1}'],
    ["a number", () => 42, "42"],
    ["NaN", () => NaN, "NaN"],
    ["a boolean", () => false, "false"],
    ["null", () => null, "null"],
    ["a BigInt", () => 10n, "10"],
    ["an Error", () => new Error("no fares"), "Error: no fares"],
    ["an Error of another realm", () => vm.runInNewContext('new TypeError("no fares")'), "TypeError: no fares"],
    ["nothing", () => undefined, "The tool ran and returned no value."],
    ["a function", () => () => 1, "The tool ran. It returned no value that can be written as text or JSON."],
    ["a symbol", () => Symbol("s"), NOT_WRITABLE],
    ["a cycle", cycle, NOT_WRITABLE],
    ["an object holding a BigInt", () => ({ n: 10n }), NOT_WRITABLE],
    ["a getter that throws", () => ({ get total() { throw new Error("page words"); } }), NOT_WRITABLE],
    ["a content getter that throws", () => ({ get content() { throw new Error("page words"); } }), NOT_WRITABLE],
    ["a toJSON that throws", () => ({ toJSON() { throw new Error("page words"); } }), NOT_WRITABLE],
    ["a toJSON that returns nothing", () => ({ toJSON() {} }), NOT_WRITABLE],
    ["a Map", () => new Map([["a", 1]]), NOT_WRITABLE],
    ["a Set", () => new Set([1]), NOT_WRITABLE],
    ["a DOMException", () => new DOMException("no fares", "NotFoundError"), "NotFoundError: no fares"],
    ["a DOMException with a field of its own", () => Object.assign(new DOMException("no fares", "NotFoundError"), { day: "mon" }), "NotFoundError: no fares"],
    ["a RegExp", () => /a+b/g, "/a+b/g"],
    ["a URLSearchParams", () => new URLSearchParams({ day: "mon", n: 3 }), "day=mon&n=3"],
    ["a selection", () => { const s = page.getSelection(); s.removeAllRanges(); s.addRange(range()); return s; }, "forty-two fares"],
    ["an empty selection", () => { const s = page.getSelection(); s.removeAllRanges(); return s; }, NOT_WRITABLE],
    ["a Range", range, "forty-two fares"],
    ["an <a> element", () => page.document.querySelector("a"), "https://fares.example/mon"],
    ["another element", () => page.document.getElementById("p"), NOT_WRITABLE],
    ["an instance with its own text and nothing JSON can see", () => withText(() => "forty-two"), "forty-two"],
    ["an own text that is not a string", () => withText(() => 7), NOT_WRITABLE],
    ["an own text that reads [object X]", () => withText(() => "[object X]"), NOT_WRITABLE],
    ["an instance with its own text and a field", () => new (class { total = 42; toString() { return "forty-two"; } })(), '{"total":42}'],
    ["an instance whose own text throws", () => withText(() => { throw new Error("page words"); }), NOT_WRITABLE],
    ["an instance with nothing JSON can see", () => new Empty(), NOT_WRITABLE],
];

// --- the exact text of every shape ---

test("the two fixed sentences, word for word", () => {
    assert.equal(NO_VALUE, "The tool ran and returned no value.");
    assert.equal(NOT_WRITABLE, "The tool ran. It returned no value that can be written as text or JSON.");
});

test("a top-level call reads every shape as its exact text", async () => {
    for (const [name, make, text] of SHAPES) {
        const tool = { name: "fares", description: "", parameters: { type: "object", properties: {} }, run: () => make() };
        assert.equal((await executeTool(tool, {})).result, text, name);
    }
});

test("the shared conversion gives every shape its exact text", () => {
    for (const [name, make, text] of SHAPES) {
        assert.equal(answerText(make()).text, text, name);
    }
});

// --- what is read, and how often ---

test("every property is read once and a value serialised once, a content that is not text included", () => {
    const seen = [];
    const value = { get content() { seen.push("content"); return seen.length === 1 ? 7 : "SECOND"; }, get total() { seen.push("total"); return 42; } };
    assert.deepEqual(answerText(value), { text: '{"content":7,"total":42}', fromContent: false });
    assert.deepEqual(seen, ["content", "total"]);
    let reads = 0;
    assert.equal(answerText({ get content() { reads++; throw new Error("page words"); } }).text, NOT_WRITABLE);
    assert.equal(answerText(Object.freeze({ content: 7 })).text, '{"content":7}');
    assert.equal(reads, 1);
    let n = 0;
    assert.equal(answerText({ toJSON() { n++; return { n }; } }).text, '{"n":1}');
    assert.equal(n, 1);
});

test("an own text is taken once, and that string is the answer", () => {
    let n = 0;
    assert.equal(answerText(withText(() => ++n === 1 ? "forty-two" : "SECOND")).text, "forty-two");
    assert.equal(n, 1);
});

test("a top-level call reads the content once, text or not", async () => {
    for (const [first, text] of [["forty-two", "forty-two"], [7, '{"content":7}']]) {
        let reads = 0;
        const run = () => ({ get content() { return ++reads === 1 ? first : "SECOND"; } });
        assert.equal((await executeTool({ name: "fares", description: "", parameters: { type: "object", properties: {} }, run }, {})).result, text);
        assert.equal(reads, 1);
    }
});

test("a JSON.stringify that answers something other than text gives the sentence", () => {
    const real = JSON.stringify;
    try {
        for (const bad of [undefined, 7, { toString: () => "x" }]) {
            JSON.stringify = () => bad;
            const got = answerText({ a: 1 }).text;
            JSON.stringify = real;
            assert.equal(got, NOT_WRITABLE);
        }
    } finally { JSON.stringify = real; }
});
