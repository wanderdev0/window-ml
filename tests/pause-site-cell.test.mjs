// pause-site-cell.test.mjs — where a python_exec cell is when it makes an `ml` call, as the facade reports it to the wire
// (src/python/ml-facade.ts, `site`). Under real CPython, through the real cell wrapper (`wrapUserScript`), so the line
// shift of the wrapper's prefix and its four-space indent are both in play. The call's span is a DISPLAY hint: the
// request carries it beside `seq`, `call` and `args`, 1-based lines and 0-based columns in the cell's own text, in UTF-16
// units. Self-skips without dist/pyodide.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserSetup, wrapUserScript, injectInputs } from "../src/python/python-runtime.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));
const skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

let py = null;
let wireMaker = null;
before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    await startPackages(py);
    wireMaker = py.runPython(`
import json as _j
def _fake(record):
    async def send(raw):
        record(raw)
        return _j.dumps({"seq": _j.loads(raw)["seq"], "value": {"code": 0}})
    return send
_fake
`, { globals: py.toPy({}) });
}, { timeout: 180000 });

/** Run one cell on the full path with a transport that answers every call; returns the requests it received, decoded. */
async function run(code) {
    const ns = py.globals.get("dict")();
    const sent = [];
    injectInputs(ns, null, undefined);
    const send = wireMaker((raw) => sent.push(JSON.parse(raw)));
    ns.set("_ml_send", send);
    send.destroy();
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    await py.runPythonAsync(wrapUserScript(code, "run", null), { globals: ns });
    const err = ns.get("_err");
    ns.destroy();
    assert.equal(err ? String(err) : undefined, undefined, "the cell ran");
    return sent;
}

/** The span of `needle` in `code`: 1-based lines, 0-based UTF-16 columns, the end exclusive. */
function spanOf(code, needle) {
    const at = (i) => { const before = code.slice(0, i).split("\n"); return { line: before.length, col: before[before.length - 1].length }; };
    const i = code.indexOf(needle);
    assert.ok(i >= 0, `the cell holds ${needle}`);
    const a = at(i), b = at(i + needle.length);
    return { line: a.line, col: a.col, endLine: b.line, endCol: b.col };
}

// --- the call's own span, in the cell's coordinates ---

test("a call in a loop reports the call, line and columns, every time it is made", { skip }, async () => {
    const code = `for i in range(3):\n    x = await ml.sh.run(["echo", "a"])`;
    const sent = await run(code);
    assert.equal(sent.length, 3);
    const want = spanOf(code, `ml.sh.run(["echo", "a"])`);
    assert.deepEqual(want, { line: 2, col: 14, endLine: 2, endCol: 38 }, "the expectation itself");
    for (const r of sent) assert.deepEqual(r.site, want);
    assert.deepEqual(Object.keys(sent[0]).sort(), ["args", "call", "seq", "site"]);
});

test("a call in the middle of a line reports its own span, not the line and not the statement", { skip }, async () => {
    const code = `def f(v):\n    return 1\ny = 1 + f(await ml.sh.run(["echo"]))`;
    const [r] = await run(code);
    assert.deepEqual(r.site, spanOf(code, `ml.sh.run(["echo"])`));
    assert.deepEqual(r.site, { line: 3, col: 16, endLine: 3, endCol: 35 });
});

test("a call that spans two lines reports both ends", { skip }, async () => {
    const code = `r = await ml.sh.run(\n    ["echo", "a"])`;
    const [r] = await run(code);
    assert.deepEqual(r.site, spanOf(code, `ml.sh.run(\n    ["echo", "a"])`));
    assert.deepEqual(r.site, { line: 1, col: 10, endLine: 2, endCol: 18 });
});

test("a call inside a function the cell defined reports that function's line", { skip }, async () => {
    const code = `async def go():\n    return await ml.sh.run(["echo"])\nr = await go()`;
    const [r] = await run(code);
    assert.deepEqual(r.site, spanOf(code, `ml.sh.run(["echo"])`));
    assert.equal(r.site.line, 2);
});

test("the cell's trailing expression, which the wrapper turns into a return, keeps its span", { skip }, async () => {
    const code = `a = 1\nawait ml.sh.run(["echo"])`;
    const [r] = await run(code);
    assert.deepEqual(r.site, spanOf(code, `ml.sh.run(["echo"])`));
});

test("columns count UTF-16 units, not the bytes CPython reports: a non-ASCII character earlier on the line does not shift them", { skip }, async () => {
    const code = `s = "é"; r = await ml.sh.run(["echo", "é"])`;
    const [r] = await run(code);
    assert.deepEqual(r.site, spanOf(code, `ml.sh.run(["echo", "é"])`));
});

test("two calls started on one line each carry their own span", { skip }, async () => {
    const code = `import asyncio\na, b = await asyncio.gather(ml.sh.run(["one"]), ml.sh.run(["two"]))`;
    const sent = await run(code);
    assert.equal(sent.length, 2);
    assert.deepEqual(sent.map((r) => r.site), [spanOf(code, `ml.sh.run(["one"])`), spanOf(code, `ml.sh.run(["two"])`)]);
});

// --- what the call's variables held ---

/** The values the only call of `code` reported, as an object. */
const valuesOf = async (code) => Object.fromEntries((await run(code)).at(-1).site.values?.map((v) => [v.name, v.text]) ?? []);

test("plain values are reported as they are at the call, and a container by its first three items, one level", { skip }, async () => {
    const code = `i, f, s, no, yes = 3, 1.5, 'a "b"\\né', None, True
urls = ["u0", "u1", "u2", "u3", "u4"]
d, t, one, deep, empty = {"k": 1}, (1, 2), (1,), [[1], {}, {"a": 1}], []
await ml.sh.run([i, f, s, no, yes, urls, d, t, one, deep, empty, gone if False else 1])
i = 9`;
    assert.deepEqual(await valuesOf(code), {
        i: "3", f: "1.5", s: '"a \\"b\\"\\né"', no: "None", yes: "True", urls: '["u0", "u1", "u2", … 2 more]',
        d: '{"k": 1}', t: "(1, 2)", one: "(1,)", deep: "[[…], {}, {…}]", empty: "[]",
    });
});

test("nothing of the cell's runs to report a value: an object is its type's name", { skip }, async () => {
    const code = `ran = []
class Meta(type):
    @property
    def __name__(cls): ran.append("name"); return "no"
class Odd(metaclass=Meta):
    def __repr__(self): ran.append("repr"); return "no"
    def __str__(self): ran.append("str"); return "no"
    def __len__(self): ran.append("len"); return 1
    def __iter__(self): ran.append("iter"); return iter([])
    def __class__(self): ran.append("class")
class Kid(list):
    def __iter__(self): ran.append("iter"); return iter([])
class Word(str):
    def __getitem__(self, k): ran.append("item"); return "no"
odd, kid, word, items = Odd(), Kid([1]), Word("w"), [Odd()]
await ml.sh.run([1 if odd is kid is word is items else 2])
await ml.sh.run([len(ran), type(odd) is None, kid is None, word is None, items is None])`;
    const sent = await run(code);
    assert.deepEqual(Object.fromEntries(sent[0].site.values.map((v) => [v.name, v.text])), { odd: "Odd", kid: "Kid", word: "Word", items: "[Odd]" });
    assert.equal(sent[1].args[0][0], 0, "no method ran");
});

test("a function's own variables come before the cell's, and a comprehension's is read", { skip }, async () => {
    assert.deepEqual(await valuesOf(`x = 1\nasync def go(y):\n    x = 2\n    return await ml.sh.run([x, y])\nawait go(5)`), { x: "2", y: "5" });
    assert.equal((await valuesOf(`xs = [4]\nr = [await ml.sh.run([q]) for q in xs]`)).q, "4");
});

test("a long value stops at 400 UTF-16 units with no closing quote, and a name with no value is left out", { skip }, async () => {
    const v = await valuesOf(`long, wide = "x" * 1000, "\\U0001F600" * 300\nawait ml.sh.run([long, wide, print is None])`);
    assert.equal(v.long, `"${"x".repeat(399)}`);
    assert.ok(v.wide.length === 399 && !v.wide.endsWith('"'), String(v.wide.length));
    assert.deepEqual(Object.keys(v), ["long", "wide"]);
});

test("only the call's own names are read, and a call with none says nothing of values", { skip }, async () => {
    const [r] = await run(`secret, a = "s", 1\nb = secret; await ml.sh.run([a]); c = b`);
    assert.deepEqual(r.site.values, [{ name: "a", text: "1" }]);
    const [q] = await run(`await ml.sh.run(["echo"])`);
    assert.equal("values" in q.site, false);
});
