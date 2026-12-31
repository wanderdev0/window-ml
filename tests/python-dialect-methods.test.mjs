// python-dialect-methods.test.mjs — every public method of the built-in types: runs inside and answers as Python does, or asks for a stated reason.
//
// The names are read off the shipped core's own types, so a method a later Python adds fails here until someone sorts it.
// What a scan is charged is tests/python-dialect-scan.test.mjs. Self-SKIPS without the fork core in dist/pyodide.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserSetup, wrapUserScript } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.js";
import { CODECS, CODEC_ERRORS, FIXED_METHODS, SCAN_METHODS } from "../src/python/python-dialect-scan.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
const WL = JSON.parse(FILES["whitelist.json"]);

let py = null, skip = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs")) ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";
before(async () => {
    if (skip) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) { skip = "dist/pyodide is the stock core, not the restricted-mode fork"; return; }
    await startPackages(py);
    assert.strictEqual(String(await py.runPythonAsync(dialectSetup(FILES))), "");
}, { timeout: 240000 });

const text = (ns, k) => { const v = ns.get(k); return v === undefined || v === null ? "" : String(v); };
const space = async () => { const ns = py.globals.get("dict")(); await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns }); return ns; };

/** One cell in a namespace: `ran` its value as JSON, `ask` why it left the dialect, `err` what it raised. */
async function cell(code, ns, inside = true) {
    for (const k of ["_ml_not_in_dialect", "_err", "_json_result"]) ns.set(k, undefined);
    await py.runPythonAsync(wrapUserScript(code, "run", inside ? { nodes: WL.nodes } : undefined), { globals: ns });
    return { ask: text(ns, "_ml_not_in_dialect"), err: text(ns, "_err").trim().split("\n").at(-1), ran: text(ns, "_json_result") };
}
const row = (name, fn, timeout = 120000) => test(name, { timeout }, async (t) => { if (skip) return t.skip(skip); await fn(t); });

// --- every public name of every type ---

const BY_NAME = "reads attributes and items by names inside a string";
const OFF_CLASS = "called on the class, which gives a cell no attributes";
const TABLE = "reads a table whose values may be of any length";
/** The public names a cell may not use, with why. */
const LEFT_OUT = {
    str: { format: BY_NAME, format_map: BY_NAME, maketrans: TABLE, translate: TABLE },
    bytes: { fromhex: OFF_CLASS, maketrans: TABLE, translate: TABLE },
    dict: { fromkeys: OFF_CLASS },
    int: { from_bytes: OFF_CLASS }, bool: { from_bytes: OFF_CLASS },
    float: { fromhex: OFF_CLASS, from_number: OFF_CLASS }, complex: { from_number: OFF_CLASS },
};
/** A value of each type, for reading a left-out name off. */
const VALUE = { str: '"ab"', bytes: 'b"ab"', list: "[1]", tuple: "(1,)", dict: '{"a": 1}', set: "{1}", frozenset: "frozenset([1])", range: "range(3)",
    int: "(1)", bool: "True", float: "(1.5)", complex: "(1j)" };

row("ENUMERATED: every public name of a built-in type is admitted, or left out with a reason", async () => {
    const core = JSON.parse(String(py.runPython(`import json; json.dumps({t.__name__: [n for n in dir(t) if not n.startswith("_")] for t in (${Object.keys(VALUE).join(", ")})})`)));
    for (const [type, names] of Object.entries(core)) {
        const here = [...SCAN_METHODS[type], ...FIXED_METHODS[type], ...(type === "list" ? ["sort"] : [])];
        assert.equal(new Set(here).size, here.length, `${type}: a name is in both lists`);
        assert.deepEqual([...here, ...Object.keys(LEFT_OUT[type] ?? {})].sort(), names.sort(), type);
    }
    assert.ok(core.str.length > 40 && core.bytes.length > 40, "the enumeration is broken");
});

row("every left-out name asks, off a value and off its type; bytearray gives none", async () => {
    const ns = await space();
    for (const [type, names] of Object.entries(LEFT_OUT))
        for (const name of Object.keys(names))
            for (const [on, of] of [[VALUE[type], type], [type, "type"]]) {
                const r = await cell(`x = ${on}.${name}\ndel x`, ns);
                assert.match(r.ask, new RegExp(`'${name}' of ${of}`), `${on}.${name}: ${JSON.stringify(r)}`);
            }
    assert.notEqual((await cell('bytearray(b"a").append(1)', ns)).ask, "");
});

row("a name on neither list asks on every type, whether the type has it or not", async () => {
    const ns = await space();
    for (const type of Object.keys(VALUE))
        for (const name of ["no_such_method", "__reduce__", "__getattribute__"]) {
            assert.ok(![...SCAN_METHODS[type], ...FIXED_METHODS[type]].includes(name));
            const r = await cell(`x = ${VALUE[type]}\ny = x.${name}\ndel y`, ns);
            assert.match(r.ask, new RegExp(`'?${name}'?`), `${type}.${name}: ${JSON.stringify(r)}`);
        }
});

// --- the same answer as Python ---

const TEXTS = ["", "a", "abcABC 12", "  a\tb\nc  ", "x-ba-ab-x", "\u00df\u0130\u01c5 \u0663", "\u{10400}a", "ab,".repeat(400), "\udc80"];
/** The calls to try for each text method; a method not here is called with nothing. */
const TEXT_ARGS = {
    ...Object.fromEntries(["center", "ljust", "rjust"].map((m) => [m, ["0", "-3", "1", "20", "True", '20, T("*")', '20, T("**")', "2.5", ""]])),
    zfill: ["0", "-3", "20", "True", "2.5"], expandtabs: ["", "0", "-1", "3", "tabsize=2", "True"],
    ...Object.fromEntries(["count", "find", "index", "rfind", "rindex"].map((m) => [m, ['T("a")', 'T("")', 'T("ba"), 2', 'T("a"), 1, 4', 'T("zz")', "1.5"]])),
    ...Object.fromEntries(["startswith", "endswith"].map((m) => [m, ['T("a")', '(T("x"), T("a"))', "()", 'T(""), 1', "1"]])),
    ...Object.fromEntries(["partition", "rpartition"].map((m) => [m, ['T("-")', 'T("ba")', 'T("")', "1"]])),
    ...Object.fromEntries(["removeprefix", "removesuffix"].map((m) => [m, ['T("a")', 'T("")', 'T("x-")', "1"]])),
    ...Object.fromEntries(["strip", "lstrip", "rstrip"].map((m) => [m, ["", "None", 'T("a x")', "1"]])),
    ...Object.fromEntries(["split", "rsplit"].map((m) => [m, ["", 'T("-")', 'T("-"), 1', "None, 1", 'sep=T(","), maxsplit=2', 'T("")']])),
    splitlines: ["", "True", "keepends=True"], replace: ['T("a"), T("bb")', 'T(""), T("-")', 'T("ab"), T(""), 1', "1, 2"],
    join: ['[T("a"), T("b")]', "[]", '(T("a"),)', "[1]", 'T("ab")'],
    encode: ["", '"ascii", "replace"', '"latin-1", errors="xmlcharrefreplace"', '"utf-16"', 'errors="surrogateescape"'],
    decode: ["", '"ascii", "backslashreplace"', '"latin-1"', 'encoding="utf-8", errors="ignore"', '"utf-16"'],
    hex: ["", '":"', '":", 2'],
};
/** Calls on the other types: [setup, expression]. */
const CALLS = {
    list: ["copy()", "count(2)", 'count("a")', "index(2)", "index(9)", "index(2, 1)", "pop()", "pop(0)", "pop(9)", "remove(2)", "remove(9)", "reverse()", "clear()", "append(4)", "insert(0, 9)",
        "insert(-9, 9)", "extend([4, 5])", "extend((4,))", 'extend("ab")', "extend(range(3))", "extend(4)", "sort()"].map((c) => ["x = [3, 2, 1, 2]", c]),
    tuple: ["count(2)", "index(2)", "index(9)", "index(2, 2)"].map((c) => ["x = (3, 2, 1, 2)", c]),
    dict: ["copy()", "clear()", 'get("a")', 'get("z", 5)', 'pop("a")', 'pop("z")', 'pop("z", 0)', "popitem()", 'setdefault("z", 3)', 'setdefault("a")', 'update({"b": 9})', "keys()", "values()", "items()"]
        .map((c) => ['x = {"a": 1, "b": 2}', c]),
    set: ["add(5)", "add(1)", "add([1])", "discard(1)", "discard(9)", "remove(1)", "remove(9)", "clear()", "copy()", "update([7], (8,))", "difference([1], {2})", "intersection([1, 2])", "union([5], [6])", "union()",
        "symmetric_difference([1, 9])", "isdisjoint([9])", "issubset([1, 2, 3, 4])", "issuperset({1})", "difference_update([1])", "intersection_update([1, 2])", "symmetric_difference_update([1, 9])", "union(5)"]
        .map((c) => ["x = {1, 2, 3}", c]).concat([["x = {1}", "pop()"], ["x = set()", "pop()"]]),
    frozenset: ["copy()", "difference([1], {2})", "intersection([1, 2])", "union([5])", "symmetric_difference([1, 9])", "isdisjoint([9])", "issubset([1, 2, 3])", "issuperset([1])"].map((c) => ["x = frozenset([1, 2, 3])", c]),
    range: ["count(3)", "count(2.0)", "index(3)", "index(4.0)", "index(99)", "start", "stop", "step"].map((c) => ["x = range(1, 9)", c]).concat([["x = range(9, 1, -2)", "index(5.0)"]]),
    int: ["(5)", "(-5)", "(0)", "(10**40)"].flatMap((v) => ["bit_count()", "bit_length()", "conjugate()", "as_integer_ratio()", "is_integer()", "real", "imag", "numerator", "denominator", "to_bytes()", "to_bytes(20)",
        'to_bytes(3, "little", signed=True)', "to_bytes(length=2)", "to_bytes(-1)", "to_bytes(True)"].map((c) => [`x = ${v}`, c])),
    bool: ["bit_count()", "bit_length()", "conjugate()", "as_integer_ratio()", "is_integer()", "real", "imag", "numerator", "denominator", "to_bytes()"].map((c) => ["x = True", c]),
    float: ["(1.5)", "(-2.0)", 'float("inf")', 'float("nan")'].flatMap((v) => ["hex()", "is_integer()", "as_integer_ratio()", "conjugate()", "real", "imag"].map((c) => [`x = ${v}`, c])),
    complex: ["conjugate()", "real", "imag"].map((c) => ["x = 1 - 2j", c]),
};
for (const type of ["str", "bytes"])
    CALLS[type] = SCAN_METHODS[type].flatMap((m) => TEXTS.filter((s) => type === "str" || s !== "\udc80").flatMap((s) => (TEXT_ARGS[m] ?? [""]).map((a) => {
        const lit = (t) => type === "str" ? t : `b${t}`;
        const of = (t) => type === "str" ? JSON.stringify(t) : "b" + JSON.stringify([...Buffer.from(t)].map((b) => String.fromCharCode(b)).join("")).replace(/[\x80-\xff]/g, (c) => `\\x${c.charCodeAt(0).toString(16)}`);
        return [`x = ${of(s)}`, `${m}(${a.replace(/T\(("[^"]*")\)/g, (_, t) => lit(t))})`];
    })));

for (const type of Object.keys(CALLS))
    row(`${type}: every admitted method answers inside as Python does outside, errors included`, async () => {
        const tried = new Set(CALLS[type].map(([, c]) => /^\w+/.exec(c)[0]));
        for (const m of [...SCAN_METHODS[type], ...FIXED_METHODS[type]]) assert.ok(tried.has(m), `${type}.${m} has no call here`);
        const ns = await space();
        // The value of a call, beside what it leaves of its receiver.
        const shown = (call) => `repr([x.${call}, ${type === "set" ? "sorted(x)" : "x"}])`;
        const plain = JSON.parse(String(py.runPython(`
import json
def _plain(_todo):
    _out = []
    for _setup, _shown in _todo:
        _ns = {}
        exec(_setup, _ns)
        try:
            _out.append([eval(_shown, _ns), ""])
        except Exception as _e:
            _out.append(["", f"{type(_e).__name__}: {_e}"])
    return json.dumps(_out)
_plain(json.loads(${JSON.stringify(JSON.stringify(CALLS[type].map(([setup, call]) => [setup, shown(call)])))}))`)));
        // The calls that answer go many to a cell; one that raises gets a cell of its own.
        const answers = [], raises = [];
        CALLS[type].forEach(([setup, call], i) => (plain[i][1] ? raises : answers).push({ setup, call, want: plain[i][0], err: plain[i][1] }));
        for (let i = 0; i < answers.length; i += 40) {
            const part = answers.slice(i, i + 40);
            const r = await cell(`out = []\n${part.map((c) => `${c.setup}\nout.append(${shown(c.call)})`).join("\n")}\nout`, ns);
            assert.deepEqual([r.ask, r.err], ["", ""], part.map((c) => `${c.setup}; ${c.call}`).join("\n"));
            JSON.parse(r.ran).forEach((v, k) => assert.equal(v, part[k].want, `${part[k].setup}; ${part[k].call}`));
        }
        for (const { setup, call, err } of raises) {
            const r = await cell(`${setup}\n${shown(call)}`, ns);
            assert.deepEqual([r.ask, r.err], ["", err], `${setup}; ${call}`);
        }
    });

// pin: Python words this error with the method's own __qualname__, a name no cell may read, so the cell asks instead of showing the error.
row("a call with too few arguments, where Python's error names the method, asks", async () => {
    for (const c of ['"a".zfill()', '"a".lower(1)']) assert.match((await cell(c, await space())).ask, /attribute '__qualname__' of method_descriptor/, c);
});

// --- encodings and error names ---

row("an encoding or errors name outside the list asks and imports nothing; every listed spelling converts", async () => {
    const ns = await space();
    const loaded = () => String(py.runPython('import sys; ",".join(sorted(m for m in sys.modules if m.startswith("encodings")))'));
    const was = loaded();
    for (const name of CODECS)
        assert.deepEqual(await cell(`"ab".encode(${JSON.stringify(name)}).decode(${JSON.stringify(name)})`, ns), { ask: "", err: "", ran: '"ab"' }, name);
    // Every other way to write a listed name: its case, and - against _ against nothing.
    const variants = CODECS.flatMap((c) => [c, c.replace(/[-_]/g, ""), c.replace(/[-_]/g, "_"), c.replace(/_/g, "-"), c.replace(/[-_]/g, " "), `${c} `, `${c}\0`])
        .flatMap((c) => [c, c.toLowerCase(), c.toUpperCase(), c[0].toUpperCase() + c.slice(1).toLowerCase()]);
    const others = [...new Set(variants)].filter((c) => !CODECS.includes(c));
    assert.ok(others.length > 40, `${others.length} other spellings`);
    for (const name of others) assert.match((await cell(`b"ab".decode(${JSON.stringify(name).replace("\\u0000", "\\x00")})`, ns)).ask, /with the encoding /, JSON.stringify(name));
    for (const name of ["utf-16-le", "utf-16-be", "zip", "bz2", "hex", "rot13", "base64_codec", "idna", "cp1252", "utf-8-sig", "", "utf-7", "no-such"])
        for (const call of [`"ab".encode("${name}")`, `b"ab".decode("${name}")`]) assert.match((await cell(call, ns)).ask, /with the encoding /, call);
    for (const e of CODEC_ERRORS) assert.equal((await cell(`"ab".encode("utf-8", "${e}")`, ns)).ran !== "", true, e);
    for (const e of ["surrogatepass", "namereplace", "", "no-such"]) assert.match((await cell(`"ab".encode("utf-8", "${e}")`, ns)).ask, /with errors /, e);
    for (const c of ['"ab".encode(1)', '"ab".encode("utf-8", None)']) assert.match((await cell(c, ns)).ask, /an encoding or errors that is not a plain string/, c);
    assert.equal(loaded(), was, "a codec module was imported");
});

row("a codec or an error handler an approved cell registered is never called", async () => {
    const ns = await space();
    assert.equal((await cell(`import codecs, builtins
builtins._zz_ran = []
def _find(name):
    builtins._zz_ran.append(name)
def _handle(e):
    builtins._zz_ran.append("handler")
    return ("?", e.end)
codecs.register(_find)
codecs.register_error("zz-new", _handle)
_zz_was = codecs.lookup_error("backslashreplace")
codecs.register_error("backslashreplace", _handle)`, ns, false)).err, "");
    for (const c of CODECS) assert.deepEqual(await cell(`"a\\xe9".encode("${c}", "replace").decode("${c}", "replace")[0]`, ns), { ask: "", err: "", ran: '"a"' }, c);
    assert.match((await cell('b"a".decode("zz-evil")', ns)).ask, /with the encoding 'zz-evil'/);
    assert.match((await cell('b"\\xff".decode("utf-8", "zz-new")', ns)).ask, /with errors 'zz-new'/);
    assert.match((await cell('b"\\xff".decode("utf-8", "backslashreplace")', ns)).ask, /with errors 'backslashreplace'/);
    assert.equal(String(py.runPython('import builtins, codecs; r = repr(builtins._zz_ran); codecs.unregister; r')), "[]");
    await cell('codecs.register_error("backslashreplace", _zz_was)\ncodecs.unregister(_find)', ns, false);
});

row("a refused name is quoted at 40 characters at most, with what cannot be seen written out and its quotes unable to end the quoting", async () => {
    const ns = await space();
    const said = async (py_) => { const r = await cell(`b"a".decode(${py_})`, ns); assert.match(r.ask, /^not in dialect: \.decode\(\) with the encoding .* \(line 1\)$/, py_); return r.ask.slice(44, -9); };
    assert.equal(await said('"cp1252"'), "'cp1252'");
    assert.equal(await said('"x" * 40'), `'${"x".repeat(40)}'`);
    assert.equal(await said('"x" * 40 + "y"'), `'${"x".repeat(40)}'`);
    assert.equal(await said('"a\\nb\\x00\\u202ec\\u200bd\\x1b"'), "'a\\nb\\x00\\u202ec\\u200bd\\x1b'");
    assert.equal(await said('"a\' (line 9)"'), `"a' (line 9)"`);
    assert.equal(await said('"a\' \\"b"'), `'a\\' "b'`);
    assert.equal((await cell('"a".encode("utf-8", "surrogatepass")', ns)).ask, "not in dialect: .encode() with errors 'surrogatepass' (line 1)");
});

// --- a namespace the previous version's cells filled ---

row("UPGRADE: what cells left before these names were admitted still answers: a function that calls one runs and pays, a held method asks", async () => {
    const ns = await space();
    // Under the old list `count` and `decode` asked, so only an approved cell could leave these.
    assert.equal((await cell('def g(s):\n    return s.count("b")\nheld = "abab".count\nraw = b"ab"\nlong = "a" * 900000', ns, false)).err, "");
    assert.deepEqual(await cell('[g("abab"), raw.decode()]', ns), { ask: "", err: "", ran: '[2, "ab"]' });
    assert.notEqual((await cell('held("b")', ns)).ask, "");
    assert.match((await cell("for i in range(400):\n    g(long)\n1", ns)).ask, /budget/);
});

// --- a value the cell does not own ---

row("a method that writes asks on a value the cell does not own, and runs on one it built", async () => {
    const ns = await space();
    await cell('import pandas as pd\nrows = [1, 2]\nseen = {1}\nd = {"a": 1}\ndf = pd.DataFrame({"a": [[1, 2]]})', ns, false);
    for (const c of ['df["a"].iloc[0].insert(0, 9)', 'df["a"].values[0].pop()', 'df["a"].values[0].extend([1])'])
        assert.notEqual((await cell(c, ns)).ask, "", c);
    assert.deepEqual(await cell("xs = [1]\nxs.insert(0, 2)\nxs.extend((3,))\nxs.pop(0)\nxs", ns), { ask: "", err: "", ran: "[1, 3]" });
});
