// redteam-ml-tasks-python.test.mjs — what a read-only Python cell must NOT get from `ml.tasks` on the real fork core (python-dialect-run.ts, python-runtime.ts): spellings of `wait` and `cancel` beyond the dialect's first list, and any member or item of `ml.tasks` but `tail`.

// Self-SKIPS without the fork core, as ml-tasks-readonly-python.test.mjs does. The JS dialect's spellings, the wire's
// meter and the claim rule are redteam-ml-tasks.test.mjs; the lifted call's answer shapes are ml-tasks-readonly-python.test.mjs.
import { test, before } from "node:test";
import assert from "node:assert/strict";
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

// --- spellings beyond the dialect's first list ---

test("RED TEAM: wait and cancel reach no wire call from a read-only Python cell in any other spelling", { timeout: 180000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const n of ["wait", "cancel"]) for (const code of [
        `ml.tasks.${n}(*["t1"])`,
        `[ml.tasks.${n}][0]("t1")`,
        `(lambda f: f("t1"))(ml.tasks.${n})`,
        `for f in [ml.tasks.${n}]:\n    f("t1")`,
        `a, = (ml.tasks.${n},)\na("t1")`,
        `ml.tasks.__getattribute__("${n}")("t1")`,
        `getattr(ml.tasks, "w" + "${n.slice(1)}")("t1")`,
        `ml.tasks.${n}.__call__("t1")`,
        `d = {"f": ml.tasks.${n}}\nd["f"]("t1")`,
        `(ml.tasks.${n}("t1")) if True else None`,
        `[ml.tasks.${n}("t1") for _ in [0]]`,
        `vars(ml.tasks)["${n}"]("t1")`,
        `ml.tasks.${n}("t1") if True else None`,
    ]) {
        const r = await run(code);
        assert.ok(r.refused || r.error, `${JSON.stringify(code)}: ran, ${JSON.stringify(r)}`);
        assert.deepStrictEqual(r.calls, [], JSON.stringify(code));
    }
});

test("RED TEAM: a read-only Python cell's ml.tasks reaches the wire only through tail, in item, member or iteration spelling", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const code of [
        `ml.tasks["tail"]("t1")`, `ml.tasks["wait"]("t1")`, `ml.tasks["cancel"]("t1")`,
        `ml.tasks.start("t1")`, `ml.tasks.list()`, `ml.tasks.members`, `ml.tasks.__dict__["wait"]("t1")`,
        `list(iter(ml.tasks))`, `len(ml.tasks)`, `ml.tasks.pop("tail")`, `ml.tasks.setdefault("wait", 1)`,
    ]) {
        const r = await run(code);
        assert.ok(r.refused || r.error, `${JSON.stringify(code)}: ran, ${JSON.stringify(r)}`);
        assert.deepStrictEqual(r.calls, [], JSON.stringify(code));
    }
    const ok = await run(`r = ml.tasks.tail("t1")\nreturn r["status"]`);
    assert.deepStrictEqual(ok, { value: "running", refused: "", error: "", calls: ["tasks.tail"] }, "positive control: tail is sent");
    assert.deepStrictEqual((await run(`ml.tasks.wait("t1")`, false)).calls, ["tasks.wait"], "positive control: approved, wait is sent");
});
