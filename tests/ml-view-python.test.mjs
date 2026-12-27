// ml-view-python.test.mjs — `ml.view.compile` in a Python cell, on the real fork core: what crosses the wire, what a read-only cell may do with it, and the adversarial probes the dialect's rule asks for.

// The transport is a fake; the worker's side is ml-view-wire.test.mjs. Self-SKIPS without the fork core.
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
        if req["args"][0] is None:
            return _j.dumps({"seq": req["seq"], "error": {"code": "BadRequest", "message": "the template is one string"}})
        return _j.dumps({"seq": req["seq"], "value": {"view": "@view:v1", "handle": req["args"][1], "name": "table"}})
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
    return { value, refused: refused ? String(refused) : "", error: err ? String(err) : "", calls: calls.map((c) => [c.call, ...c.args]) };
}

const T = { timeout: 60000 };
const row = (name, fn) => test(name, T, async (t) => { if (skip) return t.skip(skip); await fn(); });
const TPL = `"({ data }) => <Text>{data.name}</Text>"`, TEXT = JSON.parse(TPL);

// --- what crosses ---

row("a read-only cell compiles a view with no approval and gets a plain dict; name is the one option", async () => {
    const r = await run(`v = ml.view.compile(${TPL}, "@tool:a1", name="cities")\nreturn [type(v) is dict, v["view"], v["handle"]]`);
    assert.deepStrictEqual(r, { value: [true, "@view:v1", "@tool:a1"], refused: "", error: "", calls: [["view.compile", TEXT, "@tool:a1", { name: "cities" }]] });
    assert.deepStrictEqual((await run(`ml.view.compile(${TPL}, "@tool:a1")["view"]`)).calls, [["view.compile", TEXT, "@tool:a1"]]);
});

row("a call that names no text or no handle is still sent, as null, so the worker counts it and words the refusal", async () => {
    for (const inside of [true, false]) for (const [args, sent] of [
        [`["x"], "@tool:a1"`, [null, "@tool:a1"]], [`None, "@tool:a1"`, [null, "@tool:a1"]],
        [`${TPL}`, [TEXT, null]], [`${TPL}, {"name": "x"}`, [TEXT, null]], [`${TPL}, 5`, [TEXT, null]],
        [`${TPL}, ["@tool:a1", "@tool:b2"]`, [TEXT, ["@tool:a1", "@tool:b2"]]], [`${TPL}, ("@tool:a1",)`, [TEXT, ["@tool:a1"]]], [`${TPL}, [{"name": "x"}]`, [TEXT, [null]]],
        [`${TPL}, "@tool:a1", name=["x"]`, [TEXT, "@tool:a1", { name: false }]],
    ]) {
        const r = await run(`ml.view.compile(${args})`, inside);
        assert.deepStrictEqual([r.refused, r.calls], ["", [["view.compile", ...sent]]], args);
        assert.equal(r.error.trimEnd().split("\n").at(-1).replace(/^.*(?=MlError)/, ""), sent[0] === null ? "MlError: BadRequest: the template is one string" : "", args);
    }
});

row("a large list passed as the handle does not cross", async () => {
    assert.deepStrictEqual((await run(`ml.view.compile(${TPL}, ["x" * 1000] * 5000)`)).calls, [["view.compile", TEXT, null]]);
});

row("a DataFrame passed as the handle does not cross, and no method of it runs", async () => {
    const r = await run(`import pandas as pd\ndf = pd.DataFrame({"a": [1]})\nml.view.compile(${TPL}, df)["view"]`);
    assert.deepStrictEqual([r.refused, r.error, r.calls], ["", "", [["view.compile", TEXT, null]]]);
});

row("an f-string with doubled braces and a filled field is an ordinary template", async () => {
    const r = await run(`title = "Cities"\nml.view.compile(f"({{{{ data }}}}) => <Text>{title}</Text>", "@tool:a1")["view"]`.replaceAll("{{{{", "{{").replaceAll("}}}}", "}}"));
    assert.deepStrictEqual([r.refused, r.error, r.calls], ["", "", [["view.compile", "({ data }) => <Text>Cities</Text>", "@tool:a1"]]]);
});

row("compiling in a loop of long templates ends at the step budget, charged before the call", async () => {
    const r = await run(`t = "x" * 4000000\nfor i in range(100000):\n    ml.view.compile(t, "@tool:a1")`);
    assert.match(r.refused || r.error, /budget/);
    assert.ok(r.calls.length < 100000);
});

row("an f-string's NameError the cell catches itself is no failed cell, so no sentence of ours follows it", async () => {
    const code = `try:\n    ml.view.compile(f"({{ data }}) => <Text>{data.name}</Text>", "@tool:a1")\nexcept NameError as e:\n    said = str(e)\nreturn said`;
    assert.deepStrictEqual(await run(code, false), { value: "name 'data' is not defined", refused: "", error: "", calls: [] });
    assert.match((await run(code.split("\n")[1].trim(), false)).error, /NameError: name 'data' is not defined\s*$/, "control: uncaught, it is the cell's error, which the worker hands to withErrorHint");
});

// --- what a hostile cell does not get from it ---

row("nothing but compile is read off ml.view, and it is not replaced", async () => {
    for (const code of ["ml.view.compile.__globals__", "ml.view.compile.__closure__", "ml.view.compile.__code__", "ml.view.__class__", "type(ml.view).__dict__", "ml.view.other", 'getattr(ml.view, "compile")',
        "ml.view.compile = 1", "ml.view = 1", "del ml.view", "type(ml.view).compile = 1"]) {
        const r = await run(code);
        assert.ok(r.refused || r.error, `${code}: ${JSON.stringify(r)}`);
        assert.deepStrictEqual(r.calls, [], code);
    }
});

row("no method of an argument an approved cell left runs inside the lifted call", async () => {
    // Inside, a cell can make no class; the approved cell's object is read by its exact type only.
    const r = await run(`ran = []
class S(str):
    def __str__(self): ran.append("str"); return "x"
    def __len__(self): ran.append("len"); return 1
    def __eq__(self, o): ran.append("eq"); return True
    __hash__ = str.__hash__
class L(list):
    def __iter__(self): ran.append("iter"); return iter(["@tool:a1"])
    def __len__(self): ran.append("len"); return 1
ml.view.compile(S("t"), S("@tool:a1"), name=S("n")) if False else None
for args in ((S("t"), "@tool:a1"), ("t", S("@tool:a1")), ("t", L(["@tool:a1"]))):
    try:
        ml.view.compile(*args, name=S("n"))
    except MlError:
        pass
return ran`, false);
    assert.deepStrictEqual([r.error, r.value], ["", []]);
    assert.deepStrictEqual(r.calls, [["view.compile", null, "@tool:a1", { name: false }], ["view.compile", "t", null, { name: false }], ["view.compile", "t", null, { name: false }]]);
});
