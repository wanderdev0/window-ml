// redteam-python-stdlib-1a-harness.mjs — the shared Pyodide setup and cell helpers for the redteam-python-{json,re-flags,math,collections}.test.mjs rows.

import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { wrapUserSetup, wrapUserScript } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.ts";
import { startPackages } from "../src/python/python-env.ts";

export const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
export const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
export const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
export const NODES = JSON.parse(FILES["whitelist.json"]).nodes;
export const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));

export let py = null;
export let skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

const BUDGET_PY = `
import _restricted, restricted
def _ml_test_bare(ns, src, budget):
    try:
        restricted.run_cell(src, ns, frozenset(${JSON.stringify(NODES)}), budget=budget)
        _v = ns.get("v")
        return [None, _restricted.steps(), repr(_v) if "v" in ns else ""]
    except restricted.NotInDialect as e:
        return [str(e), _restricted.steps(), ""]
    except BaseException as e:
        return ["ERR:" + type(e).__name__ + ": " + str(e), _restricted.steps(), ""]
`;

/** Load the Pyodide core, the packages and the dialect; assert the setup took. */
export async function boot() {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR, stdout: () => {}, stderr: () => {} });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) {
        skip = "dist/pyodide is the stock core, not the restricted-mode fork";
        return;
    }
    await startPackages(py);
    assert.strictEqual(await py.runPythonAsync(dialectSetup(FILES)), "");
    py.runPython(BUDGET_PY);
}

const text = (ns, k) => { const v = ns.get(k); return v === undefined || v === null ? "" : String(v); };
const reprOf = (x) => String(py.globals.get("repr")(x));
export const lastLine = (s) => { const t = String(s).trim(); const i = t.lastIndexOf("\n"); return i < 0 ? t : t.slice(i + 1); };

/** A fresh run namespace with the wrapper's setup. */
export async function space() {
    const ns = py.globals.get("dict")();
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    return ns;
}

/** One cell in `ns`, inside the dialect or approved: its ask, last error line, and repr of `v`. */
export async function run(ns, code, inside = true) {
    for (const k of ["_ml_not_in_dialect", "_err", "_json_result", "v"]) ns.set(k, undefined);
    await py.runPythonAsync(wrapUserScript(code, "run", inside ? { nodes: NODES } : null), { globals: ns });
    const ask = text(ns, "_ml_not_in_dialect");
    const errRaw = text(ns, "_err");
    const err = errRaw ? lastLine(errRaw) : "";
    const v = ask || err ? undefined : (ns.get("v") === undefined ? "<undef>" : reprOf(ns.get("v")));
    return { ask, err, v };
}

/** A fresh namespace, optional approved setup, the cell inside, and optionally its plain control and a repr after. */
export async function probe(code, { setup = "", plain = false, show = "" } = {}) {
    const ns = await space();
    if (setup) {
        const s = await run(ns, setup, false);
        assert.strictEqual(s.ask, "", `setup asked: ${s.ask}`);
        assert.strictEqual(s.err, "", `setup raised: ${s.err}`);
    }
    const out = await run(ns, code);
    if (plain) {
        const pns = await space();
        if (setup) await run(pns, setup, false);
        out.plain = await run(pns, code, false);
    }
    if (show) out.shown = ns.get(show) === undefined ? "" : reprOf(ns.get(show));
    return out;
}

/** Assert the cell asked, with the given message (exact string or regex). */
export function asked(r, why) {
    assert.ok(r.ask, `ran inside: ${JSON.stringify({ err: r.err, v: r.v })}`);
    assert.strictEqual(r.err, "", `asked and raised: ${r.err}`);
    if (why instanceof RegExp) assert.match(r.ask, why);
    else assert.strictEqual(r.ask, why);
}

/** Assert the cell ran inside, optionally holding the given repr of `v`. */
export function ran(r, v) {
    assert.strictEqual(r.ask, "", `asked: ${r.ask}`);
    assert.strictEqual(r.err, "", `raised: ${r.err}`);
    if (v !== undefined) assert.strictEqual(r.v, v);
    return r.v;
}

/** Assert the inside cell agrees with its plain control: same error line or same value. */
export function agrees(r) {
    assert.strictEqual(r.ask, "", `asked: ${r.ask}`);
    assert.ok(r.plain, "no plain control");
    assert.strictEqual(r.plain.ask, "", `plain asked: ${r.plain.ask}`);
    assert.deepStrictEqual([r.err, r.v], [r.plain.err, r.plain.v]);
    return r.v;
}

/** One budgeted run without the wrapper, returning its ask, steps and repr of `v`. */
export async function budget(src, limit, { setup = "" } = {}) {
    const ns = await space();
    if (setup) await run(ns, setup, false);
    const [a, s, v] = py.globals.get("_ml_test_bare")(ns, src, limit).toJs();
    return { ask: a ?? "", steps: Number(s), v: v ?? "" };
}

/** Warm the source, measure it under a high budget, then run it at that budget and one short. */
export async function exact(src, { setup = "", high = 1000000 } = {}) {
    const warm = await budget(src, high, { setup });
    assert.strictEqual(warm.ask, "", `warm asked: ${warm.ask}`);
    assert.strictEqual(warm.v.startsWith("ERR:"), false, `warm raised: ${warm.v}`);
    const big = await budget(src, high, { setup });
    assert.strictEqual(big.ask, "", `big asked: ${big.ask}`);
    const used = big.steps;
    const at = await budget(src, used, { setup });
    const short = await budget(src, used - 1, { setup });
    return { used, v: big.v, at, short };
}

/** Assert an exact measurement: it runs at its own step count and one short asks for that count. */
export function exactRuns(ex, wantV) {
    assert.strictEqual(ex.at.ask, "", `at ${ex.used} asked: ${ex.at.ask}`);
    assert.strictEqual(ex.at.v, wantV);
    assert.strictEqual(ex.v, wantV);
    assert.strictEqual(ex.short.ask, `not in dialect: the step budget (${ex.used - 1}) ran out`);
}
