// ml-vars-readonly-python.test.mjs — `ml.vars` in a read-only Python cell: admitted on the real fork core (`_ml_table_inside`, python-runtime.ts), with the
// adversarial probes the dialect's rule asks for, and what becomes of its changes when the cell ends (`settleCellVars`, sw-python.ts).

// The rows on the core SKIP themselves without it, as python-dialect-inside.test.mjs does. The rows on the worker need none.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserSetup, wrapUserScript, injectInputs } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.ts";
import { runOn } from "./isolated-harness.mjs";
import { wireCall } from "./ml-wire-harness.mjs";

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
    kept = {}
    async def send(raw):
        req = _j.loads(raw)
        record(raw)
        call, args = req["call"], req["args"]
        value = None
        if call == "vars.set": kept[args[0]] = args[1]
        elif call == "vars.keys": value = sorted(kept)
        elif call == "vars.delete": kept.pop(args[0], None)
        elif call == "vars.get":
            if args[0] not in kept: return _j.dumps({"seq": req["seq"], "error": {"code": "NotFound", "message": "ml.vars has no such name."}})
            value = kept[args[0]]
        return _j.dumps({"seq": req["seq"], "value": value})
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

// --- what a read-only cell does with it ---

test("a read-only cell sets, lists, reads and deletes with no approval, and a missing name is the cell's own error", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const r = await run(`ml.vars.set("rows", [{"a": 1}, None])\nml.vars.set("raw", b"\\x01")\nrows = [*ml.vars.get("rows"), 2]\nml.vars.delete("raw")\nreturn [rows, ml.vars.keys()]`);
    assert.deepStrictEqual([r.value, r.refused, r.error], [[[{ a: 1 }, null, 2], ["rows"]], "", ""]);
    const none = await run(`return ml.vars.get("raw")`);
    assert.match(none.error, /no such name/);
    assert.strictEqual(none.refused, "");
});

// --- what a hostile cell does not get ---

test("the members are not replaced or looked behind, and no method of a value the cell made runs in the lifted call", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const code of [`ml.vars.get = 1`, `ml.vars = 1`, `type(ml.vars).set = 1`, `del ml.vars.get`, `ml.vars.set.__globals__`, `ml.vars.set.__closure__`, `type(ml.vars).__dict__["set"]("a", 1)`, `ml.vars.clear()`]) {
        const r = await run(code);
        assert.ok(r.refused || r.error, code);
        assert.deepStrictEqual(r.calls, [], code);
    }
    for (const v of [`lambda: 1`, `float("nan")`, `{1: 2}`, `{1, 2}`, `2 ** 60`, `ml`, `ml.vars.get`, `type(ml)`]) {
        const r = await run(`ml.vars.set("a", ${v})`);
        assert.ok(r.refused || /TypeError/.test(r.error), `${v}: ${JSON.stringify(r)}`);
        assert.deepStrictEqual(r.calls, [], v);
    }
    const s = await run(`class S(str):\n    pass\nml.vars.set(S("a"), 1)`);
    assert.ok(s.refused || s.error);
    assert.deepStrictEqual(s.calls, []);
});

test("a value that shares its parts is billed as it is copied, so it stops at the budget or the size, not after it", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const r = await run(`d = ["x"]\nfor _ in range(40): d = [d, d]\nml.vars.set("a", d)`);
    assert.ok(r.refused || r.error, JSON.stringify(r));
    assert.deepStrictEqual(r.calls, []);
});

// --- in the worker: what becomes of a cell's changes ---

const HT = { timeout: Number(process.env.ML_VARS_T) || 60000 };
const cell = (code) => ({ name: "python_exec", args: { code } });
const KEYS = () => `return await ml.vars.keys();`;

/** A run of Python cells played by the sandbox fake: `plays[code](call)` makes the cell's wire calls and answers for it. */
async function cells(plays, steps, over = {}) {
    let bg;
    const play = async (msg) => {
        const call = (name, ...args) => wireCall(bg, msg.wire, name, args);
        return await (plays[msg.code] ?? (() => ({ ok: true, value: null, stdout: "" })))(call, msg);
    };
    return runOn("readonly", steps, { fetches: [], pyInside: play, onPyRun: play, onBg: (b) => { bg = b; }, configExtra: { autoApprovePython: true }, ...over });
}

test("a cell that ends inside the dialect keeps its changes, an error of its own included", HT, async () => {
    const seen = [];
    const r = await cells({
        one: async (call) => { seen.push(await call("vars.set", "a", [1])); seen.push(await call("vars.get", "a")); return { ok: true, value: "1", stdout: "" }; },
        two: async (call) => { await call("vars.set", "b", 1); return { ok: false, stdout: "", error: "ValueError: x" }; },
    }, [cell("one"), cell("two"), KEYS]);
    assert.deepStrictEqual([seen[0].error, seen[1].value], [undefined, [1]]);
    assert.deepStrictEqual(JSON.parse(r.results[2]), ["a", "b"], r.results.join("\n---\n"));
});

test("a cell that leaves the dialect has set nothing: its approved run starts from what the run held", HT, async () => {
    const seen = [];
    const r = await cells({
        out: async (call, msg) => {
            seen.push([!!msg.inside, (await call("vars.keys")).value]);
            await call("vars.set", msg.inside ? "tried" : "ran", 1);
            return msg.inside ? { ok: false, stdout: "", notInDialect: "not in dialect: import 'os' (line 1)" } : { ok: true, value: null, stdout: "" };
        },
    }, [cell("out"), KEYS]);
    assert.deepStrictEqual(seen, [[true, []], [false, []]]);
    assert.deepStrictEqual(JSON.parse(r.results[1]), ["ran"]);
});

test("a cell the sandbox gave no result for keeps nothing, and a call after its end is refused", HT, async () => {
    let late;
    const r = await cells({
        dies: async (call) => { late = call; await call("vars.set", "a", 1); throw new Error("the sandbox went away"); },
    }, [cell("dies"), KEYS]);
    assert.deepStrictEqual(JSON.parse(r.results[1]), []);
    assert.ok((await late("vars.set", "b", 1)).error);
});
