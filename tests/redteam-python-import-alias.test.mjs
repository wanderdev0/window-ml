// redteam-python-import-alias.test.mjs — what an inside cell and a tier 3 library source may not do with an import's
// alias: an alias that is a dunder name asks, in both forms of import, at any depth, for every dunder name the wrappers
// and rewrites name and for any other dunder name, and nothing of the cell runs; a library source with such an alias is
// refused by the shape rule and by the load.
//
// Real fork core in dist/pyodide, driven as python-worker.ts runs a cell (wrapUserSetup, then
// wrapUserScript(code, "run", { nodes })); self-skips without it or on the stock core. Genre: python.

import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserSetup, wrapUserScript } from "../src/python/python-runtime.ts";
import { dialectSetup, libraryLoad, libraryShape } from "../src/python/python-dialect-run.js";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const SRC_DIR = path.resolve(import.meta.dirname, "../src/python");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
const NODES = JSON.parse(FILES["whitelist.json"]).nodes;
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));

let py = null;
let skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) { skip = "dist/pyodide is the stock core, not the restricted-mode fork"; return; }
    await startPackages(py);
    assert.strictEqual(String(await py.runPythonAsync(dialectSetup(FILES))), "");
}, { timeout: 240000 });

/**
 * The dunder names our wrappers and rewrites name: every dunder string literal in the fork's restricted module and in
 * our src/python sources (generated tables left out). Zero names fails.
 */
function dunderNames() {
    const core = py.runPython("import restricted; restricted.__spec__.loader.get_source('restricted')");
    const ours = fs.readdirSync(SRC_DIR)
        .filter((f) => f.endsWith(".ts") && !f.endsWith(".gen.ts"))
        .map((f) => fs.readFileSync(path.join(SRC_DIR, f), "utf8"));
    const names = [...new Set([core, ...ours].flatMap((t) => [...t.matchAll(/["'](__\w+__)["']/g)].map((m) => m[1])))].sort();
    assert.ok(names.length >= 10, `the dunder names are found in the sources: ${names.length}`);
    assert.ok(names.includes("__cell_print__") && names.includes("__cell_result__"), `the cell wrapper's own names are among them: ${names}`);
    return names;
}

const read = (ns, k) => { const v = ns.get(k); return v === undefined || v === null ? "" : String(v); };

/** A namespace as the worker builds one: setup once; `run` is one inside cell with its result keys cleared. */
async function open() {
    const ns = py.globals.get("dict")();
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    const run = async (code) => {
        for (const k of ["_ml_not_in_dialect", "_err", "_json_result"]) ns.set(k, undefined);
        await py.runPythonAsync(wrapUserScript(code, "run", { nodes: NODES }), { globals: ns });
        return { refused: read(ns, "_ml_not_in_dialect"), error: read(ns, "_err"), value: read(ns, "_json_result"), out: read(ns, "_stdout") };
    };
    return run;
}

/** One refusal answer: the cell asked for `why`, raised nothing, returned nothing and printed nothing. */
function assertAsked(r, code, why) {
    const said = `${JSON.stringify(code)}: ${JSON.stringify(r)}`;
    assert.match(r.refused, why, said);
    assert.equal(r.error, "", `raised nothing: ${said}`);
    assert.equal(r.value, "null", `returned nothing: ${said}`);
    assert.equal(r.out, "", `printed nothing: ${said}`);
}

/** `run` twice in one namespace: the same cell asks both times. */
async function asksTwice(run, code, why) {
    for (let i = 0; i < 2; i++) assertAsked(await run(code), code, why);
}

// --- an import's alias that is a dunder name asks ---

// guards: an import's alias that is a dunder name asks in both forms of import, for every dunder name our wrappers and
// rewrites name and for any other dunder name, and nothing of the cell runs.
test("RED TEAM (import alias): an import's alias that is a dunder name asks in both forms of import, for every dunder name the wrappers and rewrites name and for any other", { timeout: 180000 }, async (t) => {
    if (skip) return t.skip(skip);
    const names = [...new Set([...dunderNames(), "__x__", "__any_name__", "__cell_format__"])];
    const run = await open();
    for (const name of names) {
        for (const code of [`import math as ${name}\nreturn 'RAN'`, `from re import compile as ${name}\nreturn 'RAN'`]) {
            await asksTwice(run, code, new RegExp(`the name ${name} \\(line 1\\)`));
        }
    }
});

// guards: an import's alias that is a dunder name asks nested inside a def, a loop body and an if, at any depth, in
// both forms of import.
test("RED TEAM (import alias): an import's alias that is a dunder name asks nested in a def, a loop body and an if, at any depth", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const run = await open();
    const forms = [
        ["import math as __x__", "__x__"],
        ["from re import compile as __loader__", "__loader__"],
        ["import a.b as __cell_format__", "__cell_format__"],
    ];
    for (const [stmt, name] of forms) {
        for (const [code, line] of [
            [`def f():\n    ${stmt}\n    return 1\nreturn f()`, 2],
            [`for i in range(1):\n    ${stmt}\nreturn 1`, 2],
            [`if True:\n    ${stmt}\nreturn 1`, 2],
            [`def f():\n    for i in range(1):\n        if i:\n            ${stmt}\n    return 1\nreturn f()`, 4],
        ]) await asksTwice(run, code, new RegExp(`the name ${name} \\(line ${line}\\)`));
    }
});

// guards: an import with a dotted module name, or several names with the dunder alias last, asks the same way in both
// forms of import.
test("RED TEAM (import alias): an import with a dotted module or several names, the dunder alias last, asks the same way in both forms", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const run = await open();
    const cases = [
        ["import a.b as __x__\nreturn 'RAN'", "__x__"],
        ["import json.decoder as __x__\nreturn 'RAN'", "__x__"],
        ["import json, re as __x__\nreturn 'RAN'", "__x__"],
        ["import json as j, re as __x__\nreturn 'RAN'", "__x__"],
        ["import json, re, math, decimal as __cell_print__\nreturn 'RAN'", "__cell_print__"],
        ["from re import compile, escape as __x__\nreturn 'RAN'", "__x__"],
        ["from decimal import Decimal, ROUND_UP as __loader__\nreturn 'RAN'", "__loader__"],
    ];
    for (const [code, name] of cases) await asksTwice(run, code, new RegExp(`the name ${name} \\(line 1\\)`));
});

// guards: the same cell asks again after it asked, in the same namespace and in a fresh one, while the same shapes
// with an alias that is not a dunder name run.
test("RED TEAM (import alias): the same cell asks again after it asked, and an alias that is not a dunder name runs", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const BAD = "import json as __x__\nreturn 'RAN'";
    const why = /the name __x__ \(line 1\)/;
    const a = await open();
    await asksTwice(a, BAD, why);
    assert.equal((await a("return 7")).value, "7");
    await asksTwice(a, BAD, why);
    const b = await open();
    await asksTwice(b, BAD, why);
    for (const [code, want] of [
        ["import json as j\nreturn 'RAN'", "\"RAN\""],
        ["from re import compile as pat\nreturn 'RAN'", "\"RAN\""],
        ["from decimal import Decimal as D\nreturn str(D('1'))", "\"1\""],
        ["import decimal as d\nreturn str(d.Decimal('1'))", "\"1\""],
        ["def f():\n    from decimal import Decimal as D\n    return str(D('1'))\nreturn f()", "\"1\""],
        ["for i in range(1):\n    from decimal import Decimal as D\n    return str(D('1'))\nreturn 1", "\"1\""],
        ["if True:\n    from decimal import Decimal as D\n    return str(D('1'))\nreturn 1", "\"1\""],
        ["import json, re as rr\nreturn 'RAN'", "\"RAN\""],
        ["from decimal import Decimal, ROUND_UP as R\nreturn str(Decimal('1'))", "\"1\""],
    ]) {
        const r = await a(code);
        assert.deepEqual({ refused: r.refused, error: r.error, value: r.value }, { refused: "", error: "", value: want }, code);
    }
});

// --- a library source with such an alias ---

const sha = (s) => crypto.createHash("sha256").update(s, "utf8").digest("hex");
/** A library as the worker is handed it: pinned to its source's sha256. */
const lib = (name, source, names = []) => ({ name, source, sha256: sha(source), names });
/** What the worker reserves: the dialect's modules and every import name in the Pyodide lock. */
const reservedNames = () => [...JSON.parse(FILES["whitelist.json"]).modules,
    ...Object.values(JSON.parse(fs.readFileSync(path.join(PYODIDE_DIR, "pyodide-lock.json"), "utf8")).packages).flatMap((p) => p.imports ?? [])];
/** The shape rule's verdict: `{ why, defs, constants }`; `why === ""` when admitted. */
const shape = async (name, source) => JSON.parse(await py.runPythonAsync(libraryShape(name, source, NODES, reservedNames())));
/** Load libraries; the reason each was refused, "" when loaded. */
const load = async (...libs) => Object.fromEntries(JSON.parse(await py.runPythonAsync(libraryLoad(libs, NODES, reservedNames()))).map((r) => [r.name, r.why]));

// guards: a library source whose import alias is a dunder name is refused by the shape rule and by the load, in both
// import forms, at top level and in a nested def, and the module it would register is not importable.
test("RED TEAM (import alias): a library source whose import alias is a dunder name is refused by shape and by load", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const BAD = {
        import_top: ["import math as __x__\ndef f(x):\n    return x", "__x__", 1],
        from_top: ["from re import compile as __loader__\ndef f(x):\n    return x", "__loader__", 1],
        import_dotted: ["import a.b as __x__\ndef f(x):\n    return x", "__x__", 1],
        from_decimal: ["from decimal import Decimal as __cell_format__\ndef f(x):\n    return x", "__cell_format__", 1],
        import_nested: ["def f(x):\n    import json as __cell_print__\n    return x", "__cell_print__", 2],
        from_nested: ["def f(x):\n    from re import compile as __any_name__\n    return x", "__any_name__", 2],
    };
    const loaded = await load(...Object.entries(BAD).map(([k, [src]]) => lib(`bad_${k}`, src)));
    const run = await open();
    for (const [k, [src, name, line]] of Object.entries(BAD)) {
        const why = new RegExp(`the name ${name} \\(line ${line}\\)`);
        const s = await shape(`shape_${k}`, src);
        assert.match(s.why, why, `shape ${k}: ${JSON.stringify(s)}`);
        assert.deepEqual([s.defs?.length ?? 0, s.constants?.length ?? 0], [0, 0], `shape ${k} listed nothing: ${JSON.stringify(s)}`);
        assert.match(loaded[`bad_${k}`], why, `load ${k}: ${loaded[`bad_${k}`]}`);
        const r = await run(`import bad_${k}\nreturn 1`);
        assert.match(r.refused, new RegExp(`import 'bad_${k}'`), `import bad_${k} after refusal: ${JSON.stringify(r)}`);
    }
    // control: the same library without a dunder alias is admitted by shape and by load, and its function runs in a cell
    const GOOD = "import math as m\ndef f(x):\n    return x + 1\n";
    const gs = await shape("good", GOOD);
    assert.equal(gs.why, "", JSON.stringify(gs));
    assert.deepEqual(gs.defs.map((d) => d.name), ["f"], JSON.stringify(gs));
    assert.equal((await load(lib("good", GOOD, ["f"]))).good, "");
    const r = await run("import good\nreturn good.f(1)");
    assert.deepEqual({ refused: r.refused, error: r.error, value: r.value }, { refused: "", error: "", value: "2" }, JSON.stringify(r));
});
