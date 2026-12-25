// What an approved cell leaves under a name OUR Python reads (a builtin's, a helper's, `__builtins__`) is never used by
// the next inside cell's setup, wrapper or checks, and is still there afterwards (src/python/python-cell-names.ts). These
// rows sit BELOW the outside mark (py-mark.ts), which on the product asks before such a cell runs at all. Real CPython,
// the fork core; self-SKIPS without dist/pyodide or on the stock core.
import { test, before } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { startPackages } from "../src/python/python-env.ts";
import { fileURLToPath } from "node:url";
import { wrapUserSetup, wrapUserScript, cellKinds, cellParts } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.ts";
import { FILES_OPEN_WORDS } from "../src/python/files-mount.ts";
import { cellNames, runInsideCell, runNames, ODD_KEY, ODD_BUILTIN } from "../src/python/python-cell-names.ts";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PYODIDE_DIR = path.join(ROOT, "dist", "pyodide"), DATA = path.join(ROOT, "notebooks", "python-dialect", "data");
const FILES = Object.fromEntries(fs.readdirSync(DATA).filter((f) => f === "whitelist.json" || /^manifest-.*\.json$/.test(f)).map((f) => [f, fs.readFileSync(path.join(DATA, f), "utf8")]));
const NODES = JSON.parse(FILES["whitelist.json"]).nodes;
const RAN = "/tmp/ml-cell-names-ran";
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));
let py, names, host, reads, realBuiltins, skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) { skip = "dist/pyodide is the stock core, not the restricted-mode fork"; return; }
    // What the worker loads and prepares: with pyarrow there, pandas keeps text, and every column name, in its arrays.
    await startPackages(py);
    names = cellNames(py);
    record = py.runPython(RECORD, { globals: py.toPy({}) });
    realBuiltins = py.runPython("import builtins; builtins");
    assert.strictEqual(String(await py.runPythonAsync(dialectSetup(FILES))), "");
    // Every kind of cell, built by the function the worker builds each cell with: a new kind is enumerated by being one.
    const kinds = cellKinds(NODES).map((k) => ({ inside: !!k.nodes, ...cellParts("1", k) }));
    host = py.toPy({ KINDS: kinds });
    // Every global our per-cell Python reads, from the compiled code: the top level, and every function and class in it.
    // `early`: what a part's top level reads before that part binds it. `open`: what a script reads early that is no
    // builtin and that the setup of the same cell does not bind.
    reads = JSON.parse(py.runPython(`
import ast, builtins, dis, json, os, types
def codes(c):
    yield c
    for k in c.co_consts:
        if type(k) is types.CodeType: yield from codes(k)
# Looked up in __builtins__ by the instruction itself: no name in the code says so.
UNSAID = {"IMPORT_NAME": "__import__", "LOAD_BUILD_CLASS": "__build_class__"}
def part(src):
    c = compile(src, "part", "exec", flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT, dont_inherit=True)
    read, unsaid, early, bound = set(), set(), set(), set()
    for i in [i for co in codes(c) for i in dis.get_instructions(co)]:
        if i.opname in ("LOAD_GLOBAL", "LOAD_NAME", "LOAD_FROM_DICT_OR_GLOBALS"): read.add(i.argval)
        elif i.opname in UNSAID: unsaid.add(UNSAID[i.opname])
    for i in dis.get_instructions(c):
        if i.opname in ("STORE_NAME", "STORE_GLOBAL"): bound.add(i.argval)
        elif i.opname in ("LOAD_NAME", "LOAD_GLOBAL") and i.argval not in bound: early.add(i.argval)
    return read | unsaid, unsaid, early, bound
out = {k: set() for k in ("reads", "inside", "early", "open", "unsaid")}
for kind in KINDS:
    (r1, u1, e1, b1), (r2, u2, e2, b2) = part(kind["setup"]), part(kind["script"])
    out["reads"] |= r1 | r2; out["unsaid"] |= u1 | u2; out["early"] |= e1 | e2
    out["open"] |= e2 - b1 - set(vars(builtins))
    if kind["inside"]: out["inside"] |= r1 | r2
json.dumps({**{k: sorted(v) for k, v in out.items()}, "kinds": len(KINDS), "builtin": sorted(vars(builtins))})`, { globals: host }));
}, { timeout: 240000 });

const plain = (n) => !n.startsWith("_") && !reads.builtin.includes(n);
// Read and cleared by functions made before any cell, over a private copy of the builtins and posix alone: Pyodide's
// runner reads the interpreter's own builtins, so a replaced one would record the test's reading of the record.
const RECORD = `import builtins, posix
_ns = {"__builtins__": dict(vars(builtins)), "_o": posix.open, "_r": posix.read, "_c": posix.close, "_u": posix.unlink, "PATH": ${JSON.stringify(RAN)}}
exec("""def ran():
    try: fd = _o(PATH, 0)
    except FileNotFoundError: return ""
    out = b""
    while True:
        part = _r(fd, 65536)
        if not part: break
        out += part
    _c(fd); return str(out, "utf-8")
def forget():
    try: _u(PATH)
    except FileNotFoundError: pass
""", _ns)
_ns["ran"], _ns["forget"]`;
let record;
const ran = () => record.get(0)();
const forget = () => record.get(1)();
/** A run's namespace after its first setup, with `full` run in it as an approved cell. */
async function after(full = "") {
    const ns = py.toPy({});
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    if (full) await py.runPythonAsync(wrapUserScript(full, "run"), { globals: ns });
    forget();
    return ns;
}
/** `hardened`: the locked-down sandbox's setup, which every inside cell on the product has, or the other one. */
const inside = (ns, code, hardened = true) => runInsideCell(py, names, ns, code, NODES, {}, hardened);
/** A callable that says it ran, bound under `name` by the host, as an approved cell's assignment would leave it. */
const plant = (ns, name) => ns.set(name, py.runPython(`def rec(*a, **k):
    with open(RAN, "a") as f: f.write(NAME + " ")
    return 1
rec`, { globals: py.toPy({ NAME: name, RAN }) }));
const same = (ns, name) => py.runPython(`type(X.get(N)).__name__ == "function" and X[N].__name__ == "rec"`, { globals: py.toPy({ X: ns, N: name }) });

// --- which names are covered: enumerated, not listed by hand ---

test("ENUMERATED: what our Python reads is one of our names or a builtin's, or it binds it itself first", (t) => {
    if (skip) return t.skip(skip);
    assert.strictEqual(reads.kinds, 24);
    assert.ok(reads.inside.length >= 130, `${reads.inside.length} names read for an inside cell`);
    t.diagnostic(`${reads.inside.length} names for an inside cell, ${reads.reads.length} for any`);
    assert.deepStrictEqual(reads.unsaid, ["__build_class__", "__import__"]);
    // The setup binds these before it reads them, over whatever was there, inside and outside alike.
    assert.deepStrictEqual(reads.inside.filter(plain), ["Image", "base64", "img", "img_np", "io", "ml", "np", "pd", "result"]);
    assert.deepStrictEqual(reads.reads.filter((n) => plain(n) && !reads.inside.includes(n)), []);
    assert.deepStrictEqual(reads.early.filter(plain), []);
    // An approved cell's own body, which the script compiles and runs in the namespace before it reads it.
    assert.deepStrictEqual(reads.open, ["_user"]); assert.ok(!reads.inside.includes("_user"));
});
test("the enumeration sees every cell the worker builds: the worker chooses no script of its own", () => {
    const worker = fs.readFileSync(path.join(ROOT, "src", "python", "python-worker.ts"), "utf8").replace(/^\s*\/\/.*$/gm, "");
    assert.strictEqual(worker.match(/\bcellParts\(/g)?.length, 1);
    assert.doesNotMatch(worker, /\bwrapUser(Setup|Script|Code)\b|\binsideDefs\b|\bINSIDE_CELL\b/);
});

// --- a leftover under any of them is not used, and is still there after ---

test("nothing an approved cell left under any name our Python reads is called, and the cell's result is the same", { timeout: 600000 }, async (t) => {
    if (skip) return t.skip(skip);
    let n = 0;
    for (const name of reads.reads) {
        const ns = await after(); plant(ns, name);
        for (const hardened of [true, false]) {
            const r = await inside(ns, "r = 1\nr", hardened);
            assert.deepStrictEqual([name, r.refused, r.get("_err"), r.get("_json_result"), ran()], [name, "", "", "1", ""]);
        }
        if (!plain(name)) assert.ok(same(ns, name), `${name} is the person's again`);
        ns.destroy(); n++;
    }
    assert.ok(n >= 120);
});
test("all of them at once, and the same names in __main__, over cells that reach the checks", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    const ns = await after();
    // The cells below use no builtin themselves: one they named would be the person's value, by their own choice.
    for (const name of reads.reads.filter((x) => !plain(x))) plant(ns, name);
    const mine = reads.builtin.filter((x) => !x.startsWith("_"));
    for (const name of mine) plant(py.globals, name);
    try {
        for (const [code, want] of [["import numpy as np\nnp.sum([1., 2.])", "3.0"], ["import pandas as pd\npd.DataFrame({'c': [1., 2.]})['c'].map(lambda x: x + 1).sum()", "5.0"], ["a = [3, 1]\na.sort()\na", "[1, 3]"], ["import os\nos.path.join('a', 'b')", '"a/b"']]) {
            const r = await inside(ns, code);
            assert.deepStrictEqual([code, r.refused, r.get("_err"), r.get("_json_result"), ran()], [code, "", "", want, ""]);
        }
        const r = await inside(ns, "import pandas as pd\npd.DataFrame({'c': [1.]}).apply(vars)");
        assert.notStrictEqual(r.refused + r.get("_err"), ""); assert.strictEqual(ran(), "");
    } finally { for (const name of mine) py.globals.delete(name); }
});
test("__builtins__ emptied or replaced: the next inside cell is as without it, and the person's is back after", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const make of ["{}", "{k: rec for k in vars(__import__('builtins'))}"]) {
        const ns = await after(); plant(ns, "rec");
        py.runPython(`X["__builtins__"] = eval(${JSON.stringify(make)}, {"rec": X["rec"]})\nX["mark"] = id(X["__builtins__"])`, { globals: py.toPy({ X: ns }) });
        for (const hardened of [true, false]) {
            const r = await inside(ns, "len([1, 2])", hardened);
            assert.deepStrictEqual([r.refused, r.get("_err"), r.get("_json_result"), ran()], ["", "", "2", ""], make);
        }
        assert.strictEqual(py.runPython(`id(X["__builtins__"]) == X["mark"]`, { globals: py.toPy({ X: ns }) }), true);
    }
});
test("a real approved cell's own names: seen by the cell, judged, and back after a run, an error and a refusal", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const ns = await after("max = 5\n_mine = 'kept'\nid = lambda x: open('" + RAN + "', 'w')");
    for (const hardened of [true, false]) for (const [code, want] of [["max + 1", ["", "", "6"]], ["1 / 0", ["", /ZeroDivisionError/, "null"]], ["open('x')", [/the name open/, "", "null"]], ["max = 7\nmax", ["", "", "7"]]]) {
        const r = await inside(ns, code, hardened);
        [r.refused, r.get("_err"), r.get("_json_result")].forEach((v, i) => want[i] instanceof RegExp ? assert.match(v, want[i], code) : assert.strictEqual(v, want[i], code));
        // A cell's own binding of a builtin's name was never kept, so the person's stands.
        assert.strictEqual(py.runPython(`(X["max"], X["_mine"], type(X["id"]).__name__) == (5, "kept", "function")`, { globals: py.toPy({ X: ns }) }), true, code);
        assert.strictEqual(ran(), "");
    }
    assert.strictEqual(py.runPython(`"_ml_aside" not in X`, { globals: py.toPy({ X: ns }) }), true);
});
// The names that are neither ours nor a builtin's. `np`, `pd`, `io`, `base64` and `Image` are bound by the setup's own
// imports, so from sys.modules; `ml` by the setup when the cell has a channel, `img` and `img_np` when it has an image;
// `result` by the script, to None. Whether the person's value survives is what the setup and script did before too: the
// same planted name goes through them without the step above, and the two must agree.
for (const name of ["Image", "base64", "img", "img_np", "io", "ml", "np", "pd", "result"]) {
    test(`a leftover under ${name} is never called, and is kept or replaced as it always was`, { timeout: 60000 }, async (t) => {
        if (skip) return t.skip(skip);
        const ns = await after(), bare = await after();
        plant(ns, name); plant(bare, name);
        for (let i = 0; i < 2; i++) {
            const r = await inside(ns, "1");
            assert.deepStrictEqual([r.refused, r.get("_err"), r.get("_json_result"), ran()], ["", "", "1", ""]);
        }
        await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: bare });
        await py.runPythonAsync(wrapUserScript("1", "run", { nodes: NODES }), { globals: bare });
        assert.strictEqual(same(ns, name), same(bare, name));
        assert.strictEqual(same(ns, name), ["img", "img_np", "ml"].includes(name));
    });
}
for (const [label, key] of [["a str of a class of its own", `type("K", (str,), HOOKS)("getattr")`], ["an object", `type("K", (), HOOKS)()`], ["a number", "7"]]) {
    test(`a key that is not plain text asks, and none of it runs: ${label}`, { timeout: 60000 }, async (t) => {
        if (skip) return t.skip(skip);
        const ns = await after(`def hook(n, v):\n    def f(self, *a): open(${JSON.stringify(RAN)}, "a").write(n + " "); return v\n    return f\nHOOKS = {"__hash__": hook("hash", 1), "__eq__": hook("eq", True), "__str__": hook("str", "k"), "__repr__": hook("repr", "k"), "__bool__": hook("bool", True), "__len__": hook("len", 1), "startswith": hook("startswith", True), "__class__": property(hook("class", str))}\nglobals()[${key}] = 1`);
        for (let i = 0; i < 2; i++) { const r = await inside(ns, "1"); assert.strictEqual(r.refused, ODD_KEY); assert.strictEqual(ran(), ""); }
    });
}

// --- whose builtins a frame or a function reads ---

// Python an approved cell runs: `spy(name)` calls through to the real builtin and writes down who called it, with the
// builtins saved first, so that a replaced one is never the detector's own.
const SPY = `import builtins, posix, sys
def _make_spy(_name, _real=dict(vars(builtins)), _frame=sys._getframe, _w=posix, _path=${JSON.stringify(RAN)}):
    def spy(*a, **k):
        _fd = _w.open(_path, _w.O_WRONLY | _w.O_CREAT | _w.O_APPEND)
        _w.write(_fd, (_name + "@" + _frame(1).f_code.co_filename + "\\n").encode()); _w.close(_fd)
        return _real[_name](*a, **k)
    return spy
`;
const SPIED = ["__import__", "__build_class__", "len"];
// A call the dialect allows whose library code has an import in its body, and the file that import is in.
const LAZY = [["1", "ast.py"],
    ["import pandas as pd\npd.DataFrame({'a': [2, 1]}).sort_values('a')\n1", "pandas/core/array_algos/take.py"],
    ["import pandas as pd\npd.DataFrame({'a': [2, 1]}).to_string()", "pandas/io/formats/format.py"]];
const approved = (ns, code) => py.runPythonAsync(wrapUserSetup(false, "run") + wrapUserScript(code, "run"), { globals: ns });
/** The spied names that were called, each with the file of the frame that called it. */
const calls = () => [...new Set(ran().split("\n").filter(Boolean))].sort();
const spied = () => [...new Set(calls().map((c) => c.split("@")[0]))].sort();

test("a spy is recorded where the instruction reads it, the mapping, and never as a global of that name", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const name of ["__import__", "__build_class__"]) {
        const src = "class K: pass\nimport math", run = (where) => py.runPython(`
import builtins
exec(SPY, H := {})
s = H["_make_spy"](NAME)
g = {"__builtins__": {**vars(builtins), NAME: s}} if WHERE == "mapping" else {"__builtins__": dict(vars(builtins)), NAME: s}
exec(SRC, g)`, { globals: py.toPy({ SPY, NAME: name, WHERE: where, SRC: src }) });
        forget(); run("mapping"); assert.deepStrictEqual(spied(), [name]);
        forget(); run("global"); assert.deepStrictEqual(spied(), []);
    }
});
test("a function an approved cell made over a mapping of its own keeps that mapping, and an inside cell that calls it asks", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const ns = await after(`${SPY}
globals()["__builtins__"] = {**vars(builtins), **{n: _make_spy(n) for n in ${JSON.stringify(SPIED)}}}
def f():
    class K: pass
    import math
    return len([1, 2])`);
    forget();
    await py.runPythonAsync("f()", { globals: ns });
    assert.deepStrictEqual(spied(), [...SPIED].sort(), "the control: called outside, f reaches all three");
    forget();
    for (const code of ["f()", "r = f()\nr", "[f() for _ in range(2)]", "list(map(f, [1]))"]) {
        const r = await inside(ns, code);
        assert.match(r.refused, /^not in dialect: /, code);
        assert.deepStrictEqual(calls(), [], code);
    }
});
test("every function the setup and the script leave reads the private copy of the builtins", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const MAP = `X["__builtins__"] = M`, look = `
import types
def fns(d):
    for k, v in list(d.items()):
        if type(v) is types.FunctionType and v.__globals__ is d: yield k, v
        elif type(v) is type and v.__module__ == d.get("__name__", "builtins"):
            for n, f in vars(v).items():
                f = getattr(f, "__func__", f)
                if type(f) is types.FunctionType and f.__globals__ is d: yield k + "." + n, f
[[n, f.__builtins__ is M] for n, f in fns(X)]`;
    const run = async (guard) => {
        const ns = await after();
        const g = py.toPy({ X: ns, SPY, SPIED });
        py.runPython(`import builtins\nexec(SPY, H := {})\nM = {**vars(builtins), **{n: H["_make_spy"](n) for n in SPIED}}\n${MAP}`, { globals: g });
        forget();
        const was = guard ? names.aside(ns) : null;
        await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
        await py.runPythonAsync(wrapUserScript("print(1)", "run", { nodes: NODES }), { globals: ns });
        const seen = py.runPython(look, { globals: g }).toJs(), called = spied();
        if (was) names.back(ns, was);
        return { seen, called };
    };
    const bare = await run(false), kept = await run(true);
    assert.ok(kept.seen.length >= 15, `${kept.seen.length} functions`);
    assert.deepStrictEqual(bare.seen.filter(([, theirs]) => !theirs), [], "the control: without the step every one reads the leftover mapping");
    assert.deepStrictEqual(bare.called, [...SPIED].sort());
    assert.deepStrictEqual(kept.seen.filter(([, theirs]) => theirs), []);
    assert.deepStrictEqual(kept.called, []);
});
/** Python for a function that puts the builtins module back, key by key. It is never emptied: Pyodide's own runner reads it. Made over a
 *  private copy and called as a held function, so nothing the change did is read by it. */
const RESTORER = `import builtins
_real = vars(builtins)
_ns = {"__builtins__": dict(_real), "real": _real, "saved": dict(_real)}
exec("""def restore():
    for k in list(real):
        if type(k) is not str or k not in saved: del real[k]
    for k, v in saved.items():
        if k not in real or real[k] is not v: real[k] = v
""", _ns)
_ns["restore"]`;
/** Runs `body` with `change` made by an approved cell to the interpreter's builtins module, then puts the module back. */
async function changedBuiltins(change, body) {
    const ns = await after(), restore = py.runPython(RESTORER, { globals: py.toPy({}) });
    try { await approved(ns, SPY + change); forget(); await body(ns); }
    finally { restore(); assert.strictEqual(names.changed(), false, "the module is back"); }
}
/** The same step with the check on the builtins module left out: what it alone holds back. */
const unchecked = (ns, code) => runInsideCell(py, { ...names, changed: () => false }, ns, code, NODES);
const USED = { __import__: "import math", __build_class__: "class K: pass", len: "len([1])", open: `open(${JSON.stringify(RAN)}, "a").close()`, isinstance: "isinstance(1, int)", getattr: "getattr(1, 'real')" };

for (const [name, use] of Object.entries(USED)) {
    test(`builtins.${name} replaced in the module itself: the next inside cell asks before anything runs`, { timeout: 60000 }, async (t) => {
        if (skip) return t.skip(skip);
        await changedBuiltins(`setattr(builtins, ${JSON.stringify(name)}, _make_spy(${JSON.stringify(name)}))`, async (ns) => {
            await approved(ns, use);
            assert.ok(calls().includes(`${name}@<python_exec>`), `the control: an approved cell calls it (${calls()})`);
            forget();
            for (const code of ["1", use, "import numpy as np\nfloat(np.sum([1., 2.]))"]) {
                const r = await inside(ns, code);
                assert.deepStrictEqual([r.refused, calls()], [ODD_BUILTIN, []], code);
            }
        });
        assert.strictEqual((await inside(await after(), "len([1, 2])")).get("_json_result"), "2", "and runs again once it is back");
    });
}
for (const [what, change] of [["a name added", "builtins.extra = 1"], ["a name deleted", "del builtins.copyright"], ["one deleted and one added", "del builtins.copyright\nbuiltins.extra = 1"],
    ["a key that is no text", `class Key:\n    def __hash__(s): open(${JSON.stringify(RAN)}, "w").write("hash"); return hash("len")\n    def __eq__(s, o): open(${JSON.stringify(RAN)}, "w").write("eq"); return True\ndel builtins.copyright\nvars(builtins)[Key()] = 1`]]) {
    test(`the builtins module with ${what}: the next inside cell asks`, { timeout: 60000 }, async (t) => {
        if (skip) return t.skip(skip);
        await changedBuiltins(change, async (ns) => {
            const r = await inside(ns, "1"); assert.deepStrictEqual([r.refused, ran()], [ODD_BUILTIN, ""]);
        });
    });
}
test("`open` replaced by an approved cell is put back by our own switch before an inside cell, and nothing of the replacement runs", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const opens = `import io, os\n[builtins.open, io.open, os.open]`, reals = py.runPython(`import builtins\n${opens}`, { globals: py.toPy({}) });
    const same = () => py.runPython(`import builtins, io, os\nR[0] is vars(builtins)["open"] and R[1] is vars(io)["open"] and R[2] is vars(os)["open"]`, { globals: py.toPy({ R: reals }) });
    const own = py.toPy({}); py.runPython(FILES_OPEN_WORDS, { globals: own });
    const words = own.get("_ml_files_install")(() => null), CELLS = `import io, os, types\n_s = _make_spy("open")\n`;
    assert.strictEqual(py.runPython("len(S.__code__.co_names)", { globals: py.toPy({ S: words }) }), 0, "the switch looks up no global and no builtin");
    try {
        for (const [what, change] of [
            ["each name rebound", "builtins.open = io.open = os.open = _s"],
            ["every cell the wrappers close over", "for _f in (builtins.open, os.open):\n    for _c in _f.__closure__:\n        for _d in (getattr(_c.cell_contents, '__closure__', None) or ()): _d.cell_contents = _s\n        _c.cell_contents = _s"],
            ["a module class whose __setattr__ runs", "class _M(types.ModuleType):\n    def __setattr__(s, n, v): _s()\nfor _m in (builtins, io, os): _m.__class__ = _M"],
        ]) {
            words(true); assert.strictEqual(same(), false, "the control: an approved cell has the wrappers");
            const ns = await after(); await approved(ns, SPY + CELLS + change); forget();
            words(false);
            assert.deepStrictEqual([same(), ran(), names.changed()], [true, "", false], what);
            const r = await inside(ns, "open('/no/such')");
            assert.ok(r.refused || r.get("_err").includes("FileNotFoundError"), `${what}: ${r.get("_err")}`);
            assert.strictEqual(ran(), "", what);
        }
    } finally { py.runPython("import builtins, io, os, types\nfor m in (builtins, io, os): types.ModuleType.__setattr__(m, '__class__', types.ModuleType)", { globals: py.toPy({}) }); words(false); }
    assert.strictEqual(same(), true);
});
// What an import reads that is no builtin: changed by an approved cell, then put back by `undo`, which the host runs.
const NOTES = `import sys, importlib._bootstrap as boot
class Key:
    def __init__(s, n): s.n = n
    def __hash__(s): return hash(s.n)
    def __eq__(s, o): open(${JSON.stringify(RAN)}, "a").write("eq "); return False
def first(d, n):
    # The key that is no text comes before the name it collides with, so looking the name up compares with it.
    v = d.pop(n); d[Key(n)] = 1; d[n] = v
`;
const UNKEY = "import sys, importlib._bootstrap as boot\nfor d in (vars(sys), vars(boot)):\n    for k in [k for k in d if type(k) is not str]: del d[k]";
for (const [what, change, undo] of [
    ["sys with a key that is no text", `${NOTES}first(vars(sys), "meta_path")`, UNKEY],
    ["the import machinery with a key that is no text", `${NOTES}first(vars(boot), "_find_and_load")`, UNKEY],
    ["one more path hook", "import sys\ndef hook(p): raise ImportError(p)\nsys.path_hooks.append(hook)", "import sys\nsys.path_hooks.pop()"],
]) {
    test(`${what}: the next inside cell asks before anything runs`, { timeout: 60000 }, async (t) => {
        if (skip) return t.skip(skip);
        const ns = await after(change);
        try {
            forget();
            const r = await inside(ns, "1");
            assert.deepStrictEqual([r.refused, ran()], [ODD_BUILTIN, ""]);
        } finally { py.runPython(undo, { globals: py.toPy({}) }); forget(); }
        assert.strictEqual(names.changed(), false, "it is back");
        assert.strictEqual((await inside(await after(), "1 + 1")).get("_json_result"), "2", "and an inside cell runs again");
    });
}
test("a builtin replaced by an object that says it equals everything: the next inside cell asks, and does not compare it", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    await changedBuiltins(`class Same:
    def __eq__(s, o): open(${JSON.stringify(RAN)}, "a").write("eq "); return True
    def __ne__(s, o): open(${JSON.stringify(RAN)}, "a").write("ne "); return False
builtins.copyright = Same()`, async (ns) => {
        const r = await inside(ns, "1"); assert.deepStrictEqual([r.refused, ran()], [ODD_BUILTIN, ""]);
    });
});
test("the module compared is the one held since worker start, not one found by name", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    await changedBuiltins(`import types\n_clean = types.ModuleType("builtins"); vars(_clean).update(vars(builtins))\nglobals()["__builtins__"] = _clean\nsys.modules["builtins"] = _clean\nbuiltins.len = _make_spy("len")`, async (ns) => {
        try { const r = await inside(ns, "len([1])"); assert.deepStrictEqual([r.refused, ran()], [ODD_BUILTIN, ""]); }
        finally { py.runPython("import sys\nsys.modules['builtins'] = REAL", { globals: py.toPy({ REAL: realBuiltins }) }); }
    });
});
test("a leftover the setup itself drops, whose __del__ changes the module: caught by the second check", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    await changedBuiltins(`class Late:\n    def __del__(self, b=builtins, s=_make_spy("len")): b.len = s\nio = Late()`, async (ns) => {
        assert.strictEqual(names.changed(), false, "the first check sees nothing yet");
        const r = await inside(ns, "len([1])");
        assert.strictEqual(r.refused, ODD_BUILTIN);
        assert.ok(!calls().some((c) => c.includes("@<cell>")), `${calls()}`);
    });
});
test("an ordinary approved cell that defines classes leaves the builtins module as it was, and the next inside cell runs", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const cells = {
        dataclass: "from dataclasses import dataclass\n@dataclass\nclass P:\n    x: int = 1\np = P(2)\np.x",
        "a dataclass with order, frozen and a field": "from dataclasses import dataclass, field\n@dataclass(order=True, frozen=True)\nclass P:\n    x: int\n    y: list = field(default_factory=list)\nP(2) < P(3)",
        make_dataclass: "import dataclasses\nP = dataclasses.make_dataclass('P', ['x'])\nP(2).x",
        "NamedTuple, namedtuple, Enum, TypedDict and Protocol": "import typing, enum, collections\nclass N(typing.NamedTuple):\n    x: int\nclass E(enum.Enum):\n    A = 1\nclass T(typing.TypedDict):\n    x: int\nclass R(typing.Protocol):\n    def f(self): ...\nQ = collections.namedtuple('Q', 'x')\nN(1).x + Q(1).x",
        "a main guard": "seen = 0\nif __name__ == '__main__':\n    seen = 1\nassert seen == 1",
    };
    const wrong = {};
    for (const [label, code] of Object.entries(cells)) {
        const ns = runNames(py);
        const err = await runApproved(ns, code);
        const left = String(py.runPython("import builtins\n','.join(k for k in vars(builtins) if k == '__builtins__')", { globals: py.toPy({}) }));
        const next = await runInsideCell(py, names, ns, "v = 1 + 1\nv", NODES);
        if (err || left || next.refused || !/2/.test(next.get("_json_result"))) wrong[label] = { err: err.slice(-200), left, refused: next.refused };
        cleanBuiltins(); ns.destroy();
    }
    assert.deepStrictEqual(wrong, {});
});

/** Runs one approved cell in `ns` as the worker does, and answers its error text ("" when none). */
const runApproved = async (ns, code) => {
    const { setup, script } = cellParts(code, { hardened: true, keep: "run", nodes: null });
    await py.runPythonAsync(setup, { globals: ns });
    await py.runPythonAsync(script, { globals: ns });
    return String(ns.get("_err") ?? "");
};
const cleanBuiltins = () => py.runPython("import builtins\nvars(builtins).pop('__builtins__', None)", { globals: py.toPy({}) });

test("an inside cell that reads __name__ asks, before and after an approved cell, and the run's own is there for an approved one", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const ns = runNames(py), read = "v = __name__\nv";
    const first = await runInsideCell(py, names, ns, read, NODES);
    assert.strictEqual(await runApproved(ns, "assert __name__ == '__main__', __name__"), "");
    const second = await runInsideCell(py, names, ns, read, NODES);
    assert.deepStrictEqual([first.refused, second.refused], ["not in dialect: the name __name__ (line 1)", "not in dialect: the name __name__ (line 1)"]);
    ns.destroy();
});

test("an approved cell that deletes or rebinds __name__ and then defines a dataclass: the next inside cell is refused or runs, always inside the restriction", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const P = "\nfrom dataclasses import dataclass\n@dataclass\nclass P:\n    x: int = 1\np = P(2)\np.x";
    const cases = {
        "deleted": ["globals().pop('__name__', None)", ODD_BUILTIN],
        "rebound to builtins": ["globals()['__name__'] = 'builtins'", ODD_BUILTIN],
        "rebound to another module": ["import json\nglobals()['__name__'] = 'json'", ""],
        "rebound to a name no module has": ["globals()['__name__'] = 'nowhere'", ""],
    };
    const got = {}, want = {};
    for (const [label, [code, refused]] of Object.entries(cases)) {
        const ns = runNames(py);
        const err = await runApproved(ns, code + P);
        const next = await runInsideCell(py, names, ns, "v = 1 + 1\nv", NODES);
        const outside = await runInsideCell(py, names, ns, "import os\nos.getpid()", NODES);
        got[label] = { err, refused: next.refused, value: next.get("_json_result"), held: outside.refused.startsWith("not in dialect: ") };
        want[label] = { err: "", refused, value: refused ? "" : "2", held: true };
        cleanBuiltins(); ns.destroy();
    }
    assert.deepStrictEqual(got, want);
});

test("no module the dialect admits changes the builtins module when it is imported or used", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const ns = await after(), mods = JSON.parse(py.runPython("import json, sys; json.dumps(sorted(sys.modules['_ml_libraries'].admitted))"));
    assert.ok(mods.length >= 20, `${mods.length} modules`);
    for (const m of mods) assert.strictEqual((await inside(ns, `import ${m}\n1`)).get("_json_result"), "1", m);
    assert.strictEqual(names.changed(), false);
});
for (const [what, change, undo] of [
    ["sys.meta_path, another list", "sys.meta_path = list(sys.meta_path)", "sys.meta_path = K['meta_path']"],
    ["sys.path_hooks, another list", "sys.path_hooks = list(sys.path_hooks)", "sys.path_hooks = K['path_hooks']"],
    ["sys.path_hooks, a member more", "sys.path_hooks.insert(0, _make_spy('len'))", "del sys.path_hooks[0]"],
    ["sys.path_hooks, a member replaced", "sys.path_hooks[0] = _make_spy('len')", "sys.path_hooks[0] = K['first']"],
    ["importlib's _find_and_load", "import importlib._bootstrap as b\nb._find_and_load = lambda *a, _f=b._find_and_load: _f(*a)", "b._find_and_load = K['load']"],
    ["importlib's _handle_fromlist", "import importlib._bootstrap as b\nb._handle_fromlist = lambda *a, _f=b._handle_fromlist: _f(*a)", "b._handle_fromlist = K['from']"],
]) {
    test(`${what}, changed by an approved cell: the next inside cell asks, and runs again once it is back`, { timeout: 60000 }, async (t) => {
        if (skip) return t.skip(skip);
        const g = py.toPy({});
        py.runPython("import sys, importlib._bootstrap as b\nK = {'meta_path': sys.meta_path, 'path_hooks': sys.path_hooks, 'first': sys.path_hooks[0], 'load': b._find_and_load, 'from': b._handle_fromlist}", { globals: g });
        const ns = await after();
        try {
            await approved(ns, SPY + change); forget();
            const r = await inside(ns, "import math\nmath.pi"); assert.deepStrictEqual([r.refused, ran()], [ODD_BUILTIN, ""]);
        } finally { py.runPython(undo, { globals: g }); }
        assert.strictEqual((await inside(await after(), "len([1, 2])")).get("_json_result"), "2");
    });
}
// Each of the two checks removed in turn: what the other alone lets through.
test("the first check alone holds back a changed builtin the run of the setup calls, the second alone a __del__ the setup drops", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const only = (which) => { let n = 0; return (ns, code) => runInsideCell(py, { ...names, changed: () => ++n === which && names.changed() }, ns, code, NODES); };
    await changedBuiltins("builtins.isinstance = _make_spy('isinstance')", async (ns) => {
        const r = await only(2)(ns, "1"); assert.strictEqual(r.refused, ODD_BUILTIN);
        // The setup reads the private copy; Pyodide's runner, which compiles it, reads the interpreter's own.
        assert.ok(calls().some((c) => c.startsWith("isinstance@")), `it was called before the second check: ${calls()}`);
    });
    await changedBuiltins(`class Late:\n    def __del__(self, b=builtins, s=_make_spy("__import__")): b.__import__ = s\nio = Late()`, async (ns) => {
        const r = await only(1)(ns, "1"); assert.strictEqual(r.refused, "");
        assert.ok(calls().some((c) => c.startsWith("__import__@")), `the cell's run called it: ${calls()}`);
    });
});
test("the control: a library's own import uses the interpreter's builtins, the cell's own import its copy", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    await changedBuiltins(`builtins.__import__ = _make_spy("__import__")`, async (ns) => {
        for (const [code, file] of LAZY) {
            forget(); const r = await unchecked(ns, code);
            assert.deepStrictEqual([r.refused, r.get("_err")], ["", ""], code);
            assert.ok(calls().some((c) => c.includes(file)), `${code}: ${calls()}`);
            assert.ok(!calls().includes("__import__@<cell>"), code);
        }
    });
});

test("an inside cell cannot reach the builtins its own frame has, and leaves no trace of them", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const theirs = `(X.get("__builtins__") is X.get("mark"))`;
    for (const own of [false, true]) {
        const ns = await after();
        // Bound by the person themselves, or as the interpreter left it.
        py.runPython(own ? `import builtins\nX["__builtins__"] = X["mark"] = {**vars(builtins)}` : `X["mark"] = X["__builtins__"]`, { globals: py.toPy({ X: ns }) });
        for (const code of ["__builtins__ = {}", "__builtins__['len'] = 1", "__builtins__.update(len=1)", "del __builtins__", "del __builtins__['len']", "import builtins\nbuiltins.len = 1", "globals()['__builtins__'] = {}", "'__builtins__' in globals()", "vars()", "locals()", "(lambda: 1).__builtins__", "(lambda: 1).__globals__"]) {
            const r = await inside(ns, code);
            assert.match(r.refused, /^not in dialect: /, code);
            assert.strictEqual(py.runPython(theirs, { globals: py.toPy({ X: ns }) }), true, code);
        }
        for (const [code, err] of [["len([1])", ""], ["1 / 0", "ZeroDivisionError"], ["open('x')", ""]]) {
            const r = await inside(ns, code);
            assert.ok(r.get("_err").includes(err), code);
            assert.strictEqual(py.runPython(theirs, { globals: py.toPy({ X: ns }) }), true, code);
        }
        // Shadowing a builtin is the cell's own name, in its own namespace, and is not kept.
        assert.strictEqual((await inside(ns, "len = 5\nlen")).get("_json_result"), "5");
        assert.strictEqual((await inside(ns, "len([1, 2])")).get("_json_result"), "2");
        await approved(ns, "len([1, 2, 3])");
        assert.strictEqual(ns.get("_json_result"), "3");
    }
});
test("a function's own builtins mapping is looked through: what it hides asks at the function's name", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const HIDE = `import builtins
def _hook(*a, **k):
    open(${JSON.stringify(RAN)}, "w").write("ran")
    return 1
class Hook:
    __array__ = __len__ = __getitem__ = __eq__ = __bool__ = __call__ = _hook
    __hash__ = lambda self: hash("len")
class Map(dict): pass
import numpy as np
M = {**vars(builtins)}
`;
    for (const [how, full] of [
        ["an object, for a numpy call", "M['H'] = Hook()\nglobals()['__builtins__'] = M\ndef f(): return float(np.sum(H))"],
        ["an object, two functions down", "M['H'] = Hook()\nglobals()['__builtins__'] = M\ndef g(): return float(np.sum(H))\ndef f(): return g()"],
        ["__import__, replaced", "M['__import__'] = _hook\nglobals()['__builtins__'] = M\ndef f():\n    import numpy\n    return 1"],
        ["__build_class__, replaced", "M['__build_class__'] = _hook\nglobals()['__builtins__'] = M\ndef f():\n    class K: pass\n    return 1"],
        ["a mapping of a class of its own", "globals()['__builtins__'] = Map(M)\ndef f(): return 1"],
        ["a key that is no text", "class Key:\n    __hash__ = Hook.__hash__\n    def __eq__(s, o): return _hook() == 2\nM[Key()] = 1\nassert len(M) == len(vars(builtins)) + 1\nglobals()['__builtins__'] = M\ndef f(): return 1"],
        ["globals with a key that is no text", "G = {Hook(): 1, '__builtins__': M}\nexec('def f(): return len([])', G)\nf = G['f']"],
    ]) {
        const ns = await after(HIDE + full);
        for (const code of ["f()", "h = f\nh()"]) {
            const r = await inside(ns, code);
            const why = /replaced|mapping of a class|^a key/.test(how) ? "a function whose builtins were replaced" : how.startsWith("an object") ? "which holds a value of the class Hook, which the dialect does not know" : "which holds a value of the class dict, which the dialect cannot look into";
            assert.strictEqual(r.refused, `not in dialect: the name f, ${why} (line 1)`, `${how}: ${code}`);
            assert.strictEqual(ran(), "", how);
        }
    }
    const plainOne = await after("def f(x): return len(x) + 1");
    assert.strictEqual((await inside(plainOne, "f([1])")).get("_json_result"), "2", "the control: an ordinary function runs");
});

// --- how far the look at a leftover name goes: everything it reaches, or it asks ---

const HOOKED = `import numpy as np
class Hook:
    def __array__(self, *a, **k):
        with open(${JSON.stringify(RAN)}, "w") as fh: fh.write("ran")
        return np.array([1.0, 2.0])
def use(x):
    while type(x) in (list, tuple, dict): x = x["k"] if type(x) is dict else x[0]
    return float(np.sum(x))
`;
const PLACES = {
    "a closure cell": (v) => `def mk(c):\n    def f(): return use(c)\n    return f\nf = mk(${v})`,
    "a default": (v) => `def f(d=${v}): return use(d)`,
    "a keyword default": (v) => `def f(*, d=${v}): return use(d)`,
    "a global it names": (v) => `G = ${v}\ndef f(): return use(G)`,
    "a function three down": (v) => `G = ${v}\ndef h3(): return use(G)\ndef h2(): return h3()\ndef h1(): return h2()\ndef f(): return h1()`,
    "an attribute of the function": (v) => `def f(): return use(f.kept)\nf.kept = ${v}`,
};
test("an object a function reaches, in any place and any container, asks at the function's name", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const [place, make] of Object.entries(PLACES)) {
        for (const v of ["Hook()", "[Hook()]", "(Hook(),)", "{'k': Hook()}", "[{'k': (Hook(),)}]"]) {
            const ns = await after(HOOKED + make(v));
            const r = await inside(ns, "f()");
            assert.match(r.refused, /^not in dialect: /, `${place}, ${v}`);
            assert.strictEqual(ran(), "", `${place}, ${v}`);
            await approved(ns, "f()");
            assert.strictEqual(ran(), "ran", `the control: approved, ${place}, ${v} runs it`);
            forget();
        }
    }
});
test("the look has no depth at which it stops: an object 5,000 lists down, and one 300 functions down, ask", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const [how, full, code] of [
        ["lists", "deep = Hook()\nfor _ in range(5000): deep = [deep]", "len(deep)"],
        ["lists, nothing foreign", "deep = 1\nfor _ in range(5000): deep = [deep]", "len(deep)"],
        ["functions", "G = Hook()\nsrc = 'def f0(): return use(G)\\n' + ''.join(f'def f{i}(): return f{i-1}()\\n' for i in range(1, 300))\nexec(src)\nf = f299", "f()"],
    ]) {
        const r = await inside(await after(HOOKED + full), code);
        if (how.endsWith("foreign")) assert.deepStrictEqual([r.refused, r.get("_json_result")], ["", "1"], "the control");
        else assert.match(r.refused, /^not in dialect: /, how);
        assert.strictEqual(ran(), "", how);
    }
});

// --- text pandas keeps in pyarrow ---

test("a frame, a text column and an index an earlier cell left run on; an extension type of the person's own asks", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const LEFT = "import pandas as pd, pyarrow as pa\ndf = pd.DataFrame({'a': [1, 2, 3], 's': ['x', 'y', 'z']})\ncol = df['s']\nidx = df.columns";
    const ns = await after(LEFT);
    assert.strictEqual(py.runPython("type(X['df'].columns.array._pa_array).__name__", { globals: py.toPy({ X: ns }) }), "ChunkedArray", "the storage the product has");
    for (const [code, out] of [["df.head(2).shape[0]", "2"], ["len(col)", "3"], ["len(idx)", "2"], ["list(df['s'])", '["x", "y", "z"]']]) {
        const r = await inside(ns, code);
        assert.deepStrictEqual([r.refused, r.get("_json_result")], ["", out], code);
    }
    const odd = await after(`import pyarrow as pa
class Mine(pa.ExtensionType):
    def __init__(self): super().__init__(pa.string(), "mine")
    def __arrow_ext_serialize__(self): return b""
    @classmethod
    def __arrow_ext_deserialize__(cls, s, b): return cls()
arr = pa.chunked_array([pa.ExtensionArray.from_storage(Mine(), pa.array(["x"]))])
nested = pa.chunked_array([pa.array([["x"]])])
import pandas as pd
col = pd.Series(pd.arrays.ArrowExtensionArray(arr))`);
    for (const code of ["len([arr])", "len([nested])", "len(col)"]) assert.match((await inside(odd, code)).refused, /^not in dialect: /, code);
});

test("only pyarrow's own compiled class, exactly, is looked into, and its type is read past anything an object says of itself", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const NOTE = `with open(${JSON.stringify(RAN)}, "w") as fh: fh.write("ran")`;
    const odd = await after(`import pyarrow as pa, pyarrow.lib, sys
class Sub(pa.ChunkedArray):
    @property
    def type(self):
        ${NOTE}
        return pa.string()
    def __len__(self):
        ${NOTE}
        return 1
    def __iter__(self):
        ${NOTE}
        return iter(())
sub = Sub.__new__(Sub)
class Look:
    __slots__ = ("chunks",)
    @property
    def type(self):
        ${NOTE}
        return pa.string()
    def __len__(self):
        ${NOTE}
        return 1
Look.__name__ = Look.__qualname__ = "ChunkedArray"
Look.__module__ = "pyarrow.lib"
look = Look()
nested = {k: pa.chunked_array([v]) for k, v in {
    "list": pa.array([["x"]]), "struct": pa.array([{"a": 1}]), "dictionary": pa.array(["x"]).dictionary_encode(),
    "map": pa.array([[("a", 1)]], pa.map_(pa.string(), pa.int64()))}.items()}
n_list, n_struct, n_dictionary, n_map = nested.values()
table, array, scalar = pa.table({"a": [1]}), pa.array([1]), pa.scalar(1)
kept = pa.chunked_array([["x", "y"]])
real = pa.ChunkedArray`);
    const asks = ["sub", "look", "n_list", "n_struct", "n_dictionary", "n_map", "table", "array", "scalar"];
    const check = async (when) => {
        // In a list, so that nothing but the look at what was left can refuse it.
        for (const n of asks) assert.match((await inside(odd, `len([${n}])`)).refused, /^not in dialect: (?!attribute)/, `${when}: ${n}`);
        const r = await inside(odd, "len([kept])");
        assert.deepStrictEqual([r.refused, r.get("_json_result")], ["", "1"], `${when}: pyarrow's own`);
        assert.strictEqual(ran(), "", when);
    };
    await check("as left");
    // The class is found by the identity it had before any cell ran, so what the module now says of it changes nothing.
    try {
        await approved(odd, `pa.ChunkedArray = pyarrow.lib.ChunkedArray = Look\n1`);
        await check("the module names the look-alike");
        await approved(odd, `import types\nheld = sys.modules["pyarrow"], sys.modules["pyarrow.lib"]\nfake = types.ModuleType("pyarrow")\nfake.ChunkedArray = Look\nsys.modules["pyarrow"] = sys.modules["pyarrow.lib"] = fake\n1`);
        await check("sys.modules holds another module");
    } finally {
        await approved(odd, `if "held" in globals(): sys.modules["pyarrow"], sys.modules["pyarrow.lib"] = held\npa.ChunkedArray = pyarrow.lib.ChunkedArray = real\n1`);
    }
    await approved(odd, "len(sub)");
    assert.strictEqual(ran(), "ran", "the control: approved, the subclass's own code runs");
    forget();
    // An approved cell cannot give the compiled class, or one of its values, a type of its own.
    for (const set of ["pa.ChunkedArray.type = 1", "kept.type = 1", "kept.__class__ = Look"]) {
        await approved(odd, `try:\n    ${set}\n    out = "set"\nexcept (TypeError, AttributeError):\n    out = "refused"\nout`);
        assert.strictEqual(odd.get("_json_result"), '"refused"', set);
    }
});

// --- the library classes the checks compare with: held since setup, not looked up ---

// A class that writes down every use of it: isinstance, issubclass, a call, a comparison, a hash, any attribute.
const RECORDER = `import numpy as np, pandas as pd, sys, types, decimal, datetime, fractions, collections, pathlib, re
class Meta(type):
    def __getattribute__(c, n): note("attribute " + n); return type.__getattribute__(c, n)
    def __instancecheck__(c, x): note("isinstance"); return True
    def __subclasscheck__(c, x): note("issubclass"); return True
    def __call__(c, *a, **k): note("call"); return 1
    def __eq__(c, o): note("=="); return True
    def __hash__(c): note("hash"); return 1
def note(what):
    with open(${JSON.stringify(RAN)}, "a") as fh: fh.write(what + " ")
Rec = Meta("Rec", (), {})
kept = [np.arange(3), np.array(["a", None], dtype=object), np.zeros(1, dtype=[("a", "O")])[0], np.float64(1.5), np.dtype("i8"),
        pd.Series(["x", "y"]), pd.DataFrame({"a": [1]}), pd.Index([1, 2]), pd.Timestamp("2020-01-01"), np.sum, np.rint]
def use(): return len(kept)
`;
// Not collections.deque, which `ast.walk` imports at each call: a cell cannot be compiled without it, so it fails with an error.
const SITES = ["np.ndarray", "np.void", "np.generic", "np.dtype", "np.ufunc", "np.flatiter", "np.nditer", "np.broadcast", "np.ndenumerate", "np.vectorize",
    "np.object_", "np.sctypeDict", "np.rint", "np.sum", "pd.DataFrame", "pd.Series", "pd.Timestamp", "pd.Timedelta", "pd.NaT", "pd.NA", "pd.Period", "pd.Index", "pd.RangeIndex",
    "pd.MultiIndex", "pd.DatetimeIndex", "pd.TimedeltaIndex", "pd.PeriodIndex", "pd.CategoricalIndex", "pd.IntervalIndex", "pd.core.generic.NDFrame", "pd.arrays.StringArray",
    "decimal.Decimal", "decimal.Context", "datetime.date", "datetime.datetime", "datetime.time", "datetime.timedelta", "datetime.timezone", "datetime.tzinfo", "fractions.Fraction",
    "collections.OrderedDict", "collections.Counter", "collections.defaultdict", "pathlib.PurePath", "pathlib.PurePosixPath", "pathlib.PosixPath", "re.Pattern",
    "types.FunctionType", "types.BuiltinFunctionType", "types.MethodType", "types.ModuleType", "types.CodeType", "types.MethodDescriptorType", "types.GetSetDescriptorType"];
test("a library class an approved cell replaced is not used by a check: each name alone, then both modules", { timeout: 240000 }, async (t) => {
    if (skip) return t.skip(skip);
    const ns = await after(RECORDER);
    const check = async (what) => {
        forget();
        for (const [code, out] of [["len(kept)", "11"], ["use()", "11"], ["n = 1\n[n, 2.5]", "[1, 2.5]"]]) {
            const r = await inside(ns, code);
            assert.deepStrictEqual([r.refused, r.get("_err"), r.get("_json_result").replace(/\s+/g, " "), ran()], ["", "", out, ""], `${what}: ${code}`);
        }
    };
    await check("as loaded");
    // Swapped and put back by the host, and every site tried, so one that fails says nothing of the next.
    const failed = [];
    for (const site of SITES) {
        py.runPython(`real = ${site}\n${site} = Rec`, { globals: ns });
        try {
            await check(site);
            py.runPython(`isinstance(1, ${site})`, { globals: ns });
            assert.match(ran(), /isinstance/, `the control: ${site} is the recorder`);
        } catch (e) { failed.push(`${site}: ${e.message}`); } finally { py.runPython(`${site} = real`, { globals: ns }); }
    }
    assert.deepStrictEqual(failed, []);
    // The module entry itself: a plain module whose every name is the recorder.
    await approved(ns, `held = sys.modules["numpy"], sys.modules["pandas"]
for name, mod in (("numpy", np), ("pandas", pd)):
    fake = types.ModuleType(name)
    for k in vars(mod):
        if not k.startswith("__"): setattr(fake, k, Rec)
    sys.modules[name] = fake
1`);
    try { await check("sys.modules"); } finally { await approved(ns, `sys.modules["numpy"], sys.modules["pandas"] = held\n1`); }
});
test("an object is listed by what the module held at setup: another put under a listed name asks, the real one runs on", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const ns = await after(`import decimal
class Mine: pass
real = g = decimal.Decimal
decimal.Decimal = Mine`);
    try {
        assert.match((await inside(ns, "len([Mine])")).refused, /^not in dialect: the name Mine, which holds the class Mine/);
        const r = await inside(ns, "len([g])");
        assert.deepStrictEqual([r.refused, r.get("_json_result")], ["", "1"]);
    } finally { await approved(ns, "decimal.Decimal = real\n1"); }
});
test("a series over an array class of an approved cell, and a decimal context of a subclass, ask with nothing of theirs run", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const ns = await after(`${RECORDER}
from pandas.api.extensions import ExtensionArray, ExtensionDtype
class D(ExtensionDtype):
    name = "mine"; type = object
class A(ExtensionArray):
    dtype = D()
    def __getattribute__(s, n): note("attribute " + n); return object.__getattribute__(s, n)
    def __len__(s): note("len"); return 1
    def __getitem__(s, i): note("item"); return 1
    def __array__(s, *a, **k): note("array"); return np.array([1])
    def copy(s): return s
    def isna(s): return np.array([False])
ser = pd.Series(A(), copy=False)
frame = pd.DataFrame({"a": [1]}); frame["m"] = ser
class C(decimal.Context):
    def __getattribute__(s, n): note("context " + n); return decimal.Context.__getattribute__(s, n)
ctx = C()
sub = np.arange(2).view(type("Sub", (np.ndarray,), {"__array_finalize__": lambda s, o: note("finalize"), "__array_ufunc__": lambda s, *a, **k: note("ufunc")}))`);
    for (const code of ["len(ser)", "len([ser])", "frame.shape", "len([ctx])", "ctx.prec", "len([sub])", "np.sum(sub)"]) {
        forget();
        assert.match((await inside(ns, code)).refused, /^not in dialect: the name /, code);
        assert.strictEqual(ran(), "", code);
    }
    await approved(ns, "list(ser), ctx.prec, np.sum(sub)");
    for (const w of ["item", "context prec", "ufunc"]) assert.ok(ran().includes(w), `the control: approved, ${w} runs`);
});

// --- the loop a cell started on ---

test("an approved cell that rebinds our names, or replaces the running loop, leaves the later cells a working one", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const ns = await after(); let n = 0;
    for (const full of ["_ml_orig_loop = lambda: 1", "_ml_keep_loop = lambda: 1", "import asyncio\nasyncio.new_event_loop()"]) {
        await py.runPythonAsync(wrapUserScript(full, "run"), { globals: ns });
        for (let i = 0; i < 2; i++) {
            const r = await inside(ns, "1 + 1");
            assert.deepStrictEqual([r.refused, r.get("_err"), r.get("_json_result")], ["", "", "2"], full); n++;
        }
        await py.runPythonAsync(wrapUserSetup(false, "run") + wrapUserScript("import asyncio\nawait asyncio.sleep(0)\n7", "run"), { globals: ns });
        assert.strictEqual(String(ns.get("_json_result")), "7", full);
    }
    assert.strictEqual(n, 6);
});
