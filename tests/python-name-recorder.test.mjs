// python-name-recorder.test.mjs — the comparison of a namespace before and after a cell, on its own in the real Pyodide:
// it runs no code of a value or a key, and says when the namespace changed between two cells.
//
// name-record.ts called directly, without the worker around it (tests/python-name-record.test.mjs has that), because the
// worker's own wrapper reads some values itself. Self-SKIPS without `dist/pyodide/`.

import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { nameRecorder, NAME_WALK_MAX } from "../src/python/name-record.ts";

const DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const skip = fs.existsSync(path.join(DIR, "pyodide.mjs")) ? false : "run `npm run build` with the Pyodide core in place";
const T = { skip, timeout: 120000 };
let py;
before(async () => {
    if (skip) return;
    const { loadPyodide } = await import(pathToFileURL(path.join(DIR, "pyodide.mjs")).href);
    py = await loadPyodide({ indexURL: DIR + "/" });
}, { timeout: 120000 });

/** One cell as the worker frames it: the host's writes, the start, the script, the end, the close. */
function runCell(rec, ns, code, host = "") {
    const watch = rec.open(ns);
    if (host) py.runPython(host, { globals: ns });
    watch.start();
    py.runPython(code, { globals: ns });
    const got = watch.end(code);
    watch.close();
    return got;
}

// --- what the comparison runs ---

test("no hook of a value or of a key runs", T, () => {
    const rec = nameRecorder(py), ns = py.toPy({});
    py.runPython(`
log = []
def _note(n, r):
    def f(s, *a):
        log.append(n)
        return r(s, *a) if callable(r) else r
    return f
class V:
    __eq__ = _note("eq", True); __ne__ = _note("ne", True); __hash__ = _note("hash", 1); __bool__ = _note("bool", True)
    __repr__ = _note("repr", "V"); __str__ = _note("str", "V"); __len__ = _note("len", 1); __index__ = _note("index", 1)
    __getattribute__ = _note("getattribute", object.__getattribute__)
    __class__ = property(_note("class", int))
    __del__ = _note("del", None)
class K(str):
    __eq__ = _note("keq", str.__eq__); __hash__ = _note("khash", str.__hash__); __getitem__ = _note("kget", "x")
    __getattribute__ = _note("kgetattribute", str.__getattribute__)
v = V()
globals()[K("odd")] = V()
`, { globals: ns });
    const logged = () => py.runPython("list(log)", { globals: ns }).toJs();
    assert.ok(logged().length > 0, "positive control: the hooks do record");
    runCell(rec, ns, "0");
    // Emptied through a list held outside the namespace: a lookup by name in a dict with an odd key can run that key's code.
    const log = ns.get("log");
    log.clear();
    const watch = rec.open(ns);
    watch.start();
    const got = watch.end("v");
    watch.close();
    assert.deepEqual(log.toJs(), []);
    assert.deepEqual(got, { set: [], gone: [] });
    log.destroy(); rec.forget(ns); ns.destroy();
});

// --- unsure ---

test("a change from outside between two cells sets unsure once; what the host writes before the start never does", T, () => {
    const rec = nameRecorder(py), ns = py.toPy({});
    assert.deepEqual(runCell(rec, ns, "a = [1]"), { set: ["a"], gone: [] });
    assert.deepEqual(runCell(rec, ns, "b = [1]", "ml = [2]"), { set: ["b"], gone: [] });
    py.runPython("a = [9]", { globals: ns });
    assert.deepEqual(runCell(rec, ns, "c = [1]"), { set: ["c"], gone: [], unsure: true });
    assert.deepEqual(runCell(rec, ns, "d = [1]"), { set: ["d"], gone: [] });
    rec.forget(ns);
    py.runPython("a = [8]", { globals: ns });
    assert.deepEqual(runCell(rec, ns, "e = [1]"), { set: ["e"], gone: [] }, "a forgotten namespace starts afresh");
    ns.destroy();
});

test("a namespace past the walk limit has no record, and the first one under it again is unsure of nothing", T, () => {
    const rec = nameRecorder(py), ns = py.toPy({});
    assert.equal(runCell(rec, ns, `for i in range(${NAME_WALK_MAX} + 1): globals()['k%d' % i] = i`), undefined);
    assert.equal(runCell(rec, ns, "for k in [k for k in globals() if k[:1] == 'k']: del globals()[k]"), undefined);
    assert.deepEqual(runCell(rec, ns, "z = [1]"), { set: ["z"], gone: [] });
    rec.forget(ns); ns.destroy();
});
