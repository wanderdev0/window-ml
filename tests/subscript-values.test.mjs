// subscript-values.test.mjs — what the sandbox sends for a subscript in a waiting call's arguments (`urls[i]`): the element
// by position or by key, and nothing for one it cannot read (ml-facade.ts, `_held`; docs/spec/ML_WIRE.md, "What the call's
// variables held"). Under real CPython through the real wrapper; self-skips without dist/pyodide. What a hostile cell must
// not get: tests/redteam-inline-values-subscripts.test.mjs. The worker's half: tests/pause-values.test.mjs.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserSetup, wrapUserScript, injectInputs } from "../src/python/python-runtime.ts";
import { askValuesIn, sentSiteOf } from "../src/ask-values.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const skip = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs")) ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";
let py = null, wire = null;
before(async () => {
    if (skip) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    await startPackages(py);
    wire = py.runPython(`
import json as _j
def _w(rec):
    async def send(raw):
        rec(raw)
        return _j.dumps({"seq": _j.loads(raw)["seq"], "value": {"code": 0}})
    return send
_w`, { globals: py.toPy({}) });
}, { timeout: 240000 });

/** What the ask of each call of this cell keeps: name to text, the sandbox's half and the worker's. */
async function kept(code) {
    const ns = py.globals.get("dict")(), sent = [];
    injectInputs(ns, null, undefined);
    ns.set("_ml_send", wire((raw) => { sent.push(JSON.parse(raw)); }));
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    await py.runPythonAsync(wrapUserScript(code, "run", null), { globals: ns });
    const err = ns.get("_err");
    ns.destroy();
    assert.equal(err ? String(err) : null, null, code);
    return sent.map((r) => { const s = sentSiteOf(r.site); return Object.fromEntries((askValuesIn(code, s, s?.values) ?? []).map((v) => [v.name, v.text])); });
}

test("the element is shown by position and by key, from either end, through three steps, and in an f-string", { skip }, async () => {
    assert.deepEqual(await kept(`urls = ["a", "b"]
i = 1
row = {"url": ("x", [7, 8]), 1: None}
async def go(near):
    await ml.sh.run([near[-1], row["url"][1][0]])
await ml.sh.run([urls[i]])
await ml.sh.run([urls[-2], f"{row['url']}"])
await go(urls)`), [
        { "urls[i]": '"b"', i: "1" },
        { "urls[-2]": '"a"', "row['url']": '("x", […])' },
        { "near[-1]": '"b"', 'row["url"][1][0]': "7" },
    ]);
});

test("a missing key, a place out of range, four steps and a function give nothing for the subscript, and the names still show", { skip }, async () => {
    assert.deepEqual(await kept(`a, d, i = [1], {"k": 1, 2: len}, 1
def t(*x): return "t"
deep = [[[[5]]]]
await ml.sh.run([t(lambda: a[i])])
await ml.sh.run([t(lambda: a[-2])])
await ml.sh.run([t(lambda: d["no"])])
await ml.sh.run([t(d[2])])
await ml.sh.run([deep[0][0][0][0]])`), [
        { a: "[1]", i: "1" }, { a: "[1]" }, { d: '{"k": 1, 2: builtin_function_or_method}' },
        { d: '{"k": 1, 2: builtin_function_or_method}' }, { deep: "[[…]]" },
    ]);
});

test("a key equal to the index but of another type gives nothing for the subscript, though Python finds it", { skip }, async () => {
    assert.deepEqual(await kept(`d, e, f = {True: "t"}, {1.0: "f"}, {1: "i"}
await ml.sh.run([d[1]])
await ml.sh.run([e[1]])
await ml.sh.run([f[1]])`), [{ d: '{True: "t"}' }, { e: '{1.0: "f"}' }, { "f[1]": '"i"' }]);
});

test("the values are as they are when the call is made, not as its arguments read them", { skip }, async () => {
    assert.deepEqual(await kept(`a = [1, 2]
await ml.sh.run([str(a[0]), a.reverse()])
await ml.sh.run([str(a[0]), a.clear()])`), [{ "a[0]": "2" }, { a: "[]" }]);
});

test("the dicts of one call's subscripts are walked for 10,000 entries in all: past that a subscript gives nothing", { skip }, async () => {
    // The last key of d is its 6,000th entry: one walk to it leaves 4,000, so a second dict of 6,000 is not walked, and one of 3 is.
    assert.deepEqual(await kept(`d = {k: k for k in range(6000)}
e, s = dict(d), {"a": 1, "b": 2, "c": 3}
await ml.sh.run([d[5999], e[5999], s["c"]])
await ml.sh.run([d[0], e[5999]])`), [
        { "d[5999]": "5999", 's["c"]': "3", e: '{0: 0, 1: 1, 2: 2, … 5997 more}' },
        { "d[0]": "0", "e[5999]": "5999" },
    ]);
});

test("hundreds of missing keys of one large dict spend the 10,000 and no more", { skip }, async () => {
    // d is walked twice, 8,000 entries, and then no longer fits: a dict of the 2,000 left is still walked, one of 2,001 is not.
    const missing = Array.from({ length: 300 }, (_, n) => `lambda: d["m${n}"]`).join(", ");
    for (const [size, shown] of [[2000, true], [2001, false]]) {
        const [values] = await kept(`d, s = {k: k for k in range(4000)}, {k: k for k in range(${size})}
def t(*x): return "t"
await ml.sh.run([t(${missing}), s[0]])`);
        assert.equal("s[0]" in values, shown, `a dict of ${size} after the missing keys`);
        assert.equal("s" in values, !shown);
    }
});

test("a float index of a dict gives nothing for the subscript, though the dict has that key", { skip }, async () => {
    assert.deepEqual(await kept(`d, x = {1.5: "v"}, 1.5
await ml.sh.run([d[x]])`), [{ d: '{1.5: "v"}', x: "1.5" }]);
});

test("a subscript spelled in more than 64 characters is not sent, and the names still show", { skip }, async () => {
    const name = "n".repeat(40), key = (n) => "k".repeat(n);
    const shown = await kept(`${name}, i = {"${key(20)}": 1, "${key(21)}": 2}, 7
await ml.sh.run([${name}["${key(20)}"], str(i)])
await ml.sh.run([${name}["${key(21)}"], str(i)])`);
    assert.deepEqual(shown.map((v) => Object.keys(v)), [[`${name}["${key(20)}"]`, "i"], [name, "i"]]);
});
