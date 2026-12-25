// ml-tasks-readonly-python.test.mjs — `ml.tasks.tail` in a read-only Python cell, on the real fork core (`_ml_table_inside`, python-runtime.ts): the one member admitted, and the adversarial probes the dialect's rule asks for.

// `wait` and `cancel` are on no list, so the gate refuses them before the wire; the wire's own refusal is ml-tasks-wire.test.mjs.
// Self-SKIPS without the fork core, as python-dialect-inside.test.mjs does.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserSetup, wrapUserScript, injectInputs } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide"), DATA = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"].map((f) => [f, fs.readFileSync(path.join(DATA, f), "utf8")]));
const NODES = JSON.parse(FILES["whitelist.json"]).nodes;
let py = null, wire = null, skip = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs")) ? "" : "no dist/pyodide";

before(async () => {
    if (skip) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) { skip = "the stock core"; return; }
    await startPackages(py);
    assert.strictEqual(String(await py.runPythonAsync(dialectSetup(FILES))), "");
    wire = py.runPython(`
import json as _j
def _w(record):
    async def send(raw):
        req = _j.loads(raw)
        record(raw)
        if req["args"][0] == "gone":
            return _j.dumps({"seq": req["seq"], "error": {"code": "UnknownTask", "message": 'this run has no task "gone".'}})
        return _j.dumps({"seq": req["seq"], "value": {"id": req["args"][0], "status": "running", "text": "line 1"}})
    return send
_w`, { globals: py.toPy({}) });
}, { timeout: 240000 });

/** One cell in a fresh namespace, inside the dialect or approved, and the calls that reached the wire. */
async function run(code, inside = true) {
    const ns = py.globals.get("dict")(), calls = [];
    injectInputs(ns, null, undefined);
    ns.set("_ml_send", wire((raw) => calls.push(JSON.parse(raw))));
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    await py.runPythonAsync(wrapUserScript(code, "run", inside ? { nodes: NODES } : null), { globals: ns });
    const refused = inside ? ns.get("_ml_not_in_dialect") : undefined, err = ns.get("_err"), jr = ns.get("_json_result");
    let value; try { value = JSON.parse(jr); } catch { value = jr; }
    ns.destroy();
    return { value, refused: refused ? String(refused) : "", error: err ? String(err) : "", calls: calls.map((c) => c.call) };
}

// --- what a read-only cell reads with it ---

test("a read-only cell tails a task with no approval, and an unknown id is an error, with no approval asked", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const r = await run(`r = ml.tasks.tail("t1", lines=5)\nreturn [r["status"], r["text"]]`);
    assert.deepStrictEqual(r, { value: ["running", "line 1"], refused: "", error: "", calls: ["tasks.tail"] });
    const g = await run(`ml.tasks.tail("gone")`);
    assert.strictEqual(g.refused, "", "a failed call is an error, not a reason to ask");
    assert.match(g.error, /UnknownTask: this run has no task "gone"\./);
});

test("lines is a whole number above 0, said by the facade before anything is sent, read-only or approved", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const inside of [true, false]) for (const lines of ["0", "-1", "True", "2.5", '"5"']) {
        const r = await run(`ml.tasks.tail("t1", lines=${lines})`, inside);
        assert.match(r.error, /TypeError: ml\.tasks\.tail: lines is a whole number above 0/, `${lines}: ${JSON.stringify(r)}`);
        assert.deepStrictEqual([r.calls, r.refused], [[], ""], lines);
    }
});

// --- wait and cancel ask, however they are spelled, with nothing sent ---

test("wait and cancel ask in every spelling and never reach the wire", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const n of ["wait", "cancel"]) for (const code of [
        `ml.tasks.${n}("t1")`, `t = ml.tasks\nt.${n}("t1")`, `f = ml.tasks.${n}\nf("t1")`, `getattr(ml.tasks, "${n}")("t1")`,
        `type(ml.tasks).${n}("t1")`, `type(ml.tasks).__dict__["${n}"]("t1")`, `ml.tasks.tail.__globals__`, `ml.tasks.tail.__closure__`,
        `list(map(ml.tasks.${n}, ["t1"]))`, `try:\n    ml.tasks.${n}("t1")\nexcept BaseException:\n    pass`,
    ]) {
        const r = await run(code);
        assert.ok(r.refused, `${code}: ran, ${JSON.stringify(r)}`);
        assert.deepStrictEqual(r.calls, [], code);
    }
    assert.deepStrictEqual((await run(`ml.tasks.wait("t1")`, false)).calls, ["tasks.wait"], "the control: approved, it is sent");
});

// --- what a hostile cell does not get from tail ---

test("the member is not replaced, and no method of an argument the cell made runs inside the lifted call", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const code of [`ml.tasks.tail = 1`, `ml.tasks = 1`, `type(ml.tasks).tail = 1`, `del ml.tasks.tail`]) {
        const r = await run(code);
        assert.ok(r.refused || r.error, code);
    }
    for (const arg of [`["t1"]`, `{"a": 1}`, `None`, `"t1", lines=True`, `"t1", lines="5"`, `"t1", lines=[1]`]) {
        const r = await run(`ml.tasks.tail(${arg})`);
        assert.ok(r.refused || /TypeError/.test(r.error), `${arg}: ${JSON.stringify(r)}`);
        assert.deepStrictEqual(r.calls, [], arg);
    }
    const s = await run(`class S(str):\n    pass\nml.tasks.tail(S("t1"))`);
    assert.ok(s.refused || s.error);
    assert.deepStrictEqual(s.calls, []);
});
