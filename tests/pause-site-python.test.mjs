// pause-site-python.test.mjs — where a python_exec cell is when it makes an `ml` call, as the facade reports it to the wire
// (src/python/ml-facade.ts, `site`). Under real CPython, through the real cell wrapper (`wrapUserScript`), so the line
// shift of the wrapper's prefix and its four-space indent are both in play. The call's span is a DISPLAY hint: the
// request carries it beside `seq`, `call` and `args`, 1-based lines and 0-based columns in the cell's own text, in UTF-16
// units. Self-skips without dist/pyodide.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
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
    // The cell's prelude imports these, as python.test.mjs loads them.
    await py.loadPackage(["numpy", "pillow", "pandas", "beautifulsoup4", "html5lib", "sympy"]);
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
