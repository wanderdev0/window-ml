// redteam-dialect-builtin-methods.test.mjs — every built-in method the dialect admits answers as CPython does and is charged by the length it reads; nothing it refuses runs, nothing a cell registered runs, and every other way to reach a charged method asks.
//
// The property (docs/spec/PYTHON_DIALECT.md, "A method of a built-in type is admitted unless it does one of three things"):
// the admitted names of the twelve built-in types are a closed list read off the core; encode and decode take only the
// CODECS spellings, six error names and plain str names, compared by identity so nothing a cell registered or subclassed
// runs; the left-out names and bytearray ask through every form; width and length arguments answer as CPython's or ask;
// result-sized calls pay before they build; mutators act on an owned receiver only; the caps and Python's own digit limit
// stay what they were; the charge reaches every new name on a direct call and every other read asks; and the refusal
// sentences and an old namespace read as they did. Self-SKIPS without the fork core in dist/pyodide.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserSetup, wrapUserScript } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.ts";
import { CODECS, CODEC_ERRORS, SCAN_ITEMS_PER_STEP as R, SCAN_STEPS_PER_PART } from "../src/python/python-dialect-scan.ts";

const PYODIDE_DIR = process.env.PYO || path.resolve(import.meta.dirname, "../dist/pyodide");
const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
const WL = JSON.parse(FILES["whitelist.json"]);
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));

let py = null, budget = 0, cap = 0;
let skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) { skip = "dist/pyodide is the stock core, not the restricted-mode fork"; return; }
    await startPackages(py);
    assert.strictEqual(String(await py.runPythonAsync(dialectSetup(FILES))), "");
    budget = py.runPython("import restricted; restricted.DEFAULT_BUDGET");
    cap = py.runPython("import restricted; restricted.DEFAULT_MEMORY");
}, { timeout: 240000 });

const text = (ns, k) => { const v = ns.get(k); return v === undefined || v === null ? "" : String(v); };
const space = async () => { const ns = py.globals.get("dict")(); await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns }); return ns; };

/** One cell in a namespace: `ran` its value as JSON, `ask` why it left the dialect, `err` what it raised. */
async function cell(code, ns, inside = true) {
    for (const k of ["_ml_not_in_dialect", "_err", "_json_result"]) ns.set(k, undefined);
    await py.runPythonAsync(wrapUserScript(code, "run", inside ? { nodes: WL.nodes } : undefined), { globals: ns });
    const ran = text(ns, "_json_result");
    return { ask: text(ns, "_ml_not_in_dialect"), err: text(ns, "_err"), ran: ran === "null" ? "" : ran };
}
const once = async (code) => cell(code, await space());
const row = (name, fn, timeout = 240000) => test(name, { timeout }, async (t) => { if (skip) return t.skip(skip); await fn(t); });

/** The refusal of a cell that spent its step budget. */
const overdrawn = () => new RegExp(`^not in dialect: the step budget \\(${budget}\\) ran out \\(line \\d+\\)$`);
/** The refusal of a cell that passed the memory cap. */
const overcap = () => new RegExp(`^not in dialect: the cell's memory cap \\(${cap} bytes\\) ran out`);
const lastLine = (s) => s.trim().split("\n").at(-1) ?? "";
/** What Python outside the dialect gives for `expr` after `setup`: `["ok", repr]` or `["err", "Type: message"]`. */
function plain(setup, expr) {
    return JSON.parse(String(py.runPython(`import json
try:
    _pg = {}
    exec(${JSON.stringify(setup)}, _pg)
    _pr = ["ok", repr(eval(${JSON.stringify(expr)}, _pg))]
except Exception as _pe:
    _pr = ["err", type(_pe).__name__ + ": " + str(_pe)]
json.dumps(_pr)`)));
}

/** The same call inside the dialect: the value or the error matches plain CPython's, or it asks. */
async function same(ns, setup, expr, what = expr) {
    const want = plain(setup, expr);
    const r = await cell(`${setup ? `${setup}\n` : ""}repr(${expr})`, ns);
    if (want[0] === "ok") {
        assert.deepEqual([r.ask, r.err], ["", ""], `${what}: ${JSON.stringify(r)}`);
        assert.equal(JSON.parse(r.ran || '""'), want[1], `${what}: the value`);
    } else {
        assert.deepEqual([r.ask, r.ran], ["", ""], `${what}: ${JSON.stringify(r)}`);
        assert.equal(lastLine(r.err), want[1], `${what}: the error`);
    }
}

/** Calls of one shape whose charge is `steps` a call: a quarter of the budget's calls run; 1.2 times its calls ask. */
async function charged(name, setup, call, steps) {
    const n = (part) => Math.ceil((budget * part) / steps);
    const loop = (k) => `${setup}\nfor i in range(${k}):\n    ${call}\n1`;
    const few = await once(loop(n(0.25)));
    assert.deepEqual([few.ask, few.err, few.ran], ["", "", "1"], `${name}: a quarter of the budget's calls run: ${JSON.stringify(few)}`);
    const many = await once(loop(n(1.2)));
    assert.equal(many.err, "", `${name}: ${JSON.stringify(many)}`);
    assert.equal(many.ran, "", `${name}: refused before running: ${JSON.stringify(many)}`);
    assert.match(many.ask, overdrawn(), `${name}: ${n(1.2)} calls of ${steps} steps`);
}

/** What an approved cell appended to `builtins._zz_marks`. */
const marks = () => JSON.parse(String(py.runPython("import builtins, json; json.dumps(getattr(builtins, '_zz_marks', []))")));

// --- every public name of a built-in type is admitted or asks; no private one runs ---

const VALUE = { str: '"ab"', bytes: 'b"ab"', list: "[1]", tuple: "(1,)", dict: '{"a": 1}', set: "{1}", frozenset: "frozenset([1])",
    range: "range(3)", int: "(1)", bool: "True", float: "(1.5)", complex: "(1j)" };
const LEFT_OUT = {
    str: ["format", "format_map", "maketrans", "translate"],
    bytes: ["fromhex", "maketrans", "translate"],
    dict: ["fromkeys"], int: ["from_bytes"], bool: ["from_bytes"],
    float: ["fromhex", "from_number"], complex: ["from_number"],
};
const ADMITTED = {
    str: ["encode", "decode"],
};

// guards: the public names come off the core's own types; every left-out name and every name starting `_` asks, and slice can be made nowhere.
row("ENUMERATED: every public name of an admitted type is admitted or left out with a reason; every name starting `_` asks; slice can be made nowhere", async () => {
    const core = JSON.parse(String(py.runPython(`import json; json.dumps({t.__name__: [n for n in dir(t) if not n.startswith("_")] for t in (${Object.keys(VALUE).join(", ")})})`)));
    const ns = await space();
    for (const [type, names] of Object.entries(core)) {
        assert.ok(names.length > 0, type);
        for (const name of (LEFT_OUT[type] ?? []).filter((n) => names.includes(n))) {
            const r = await cell(`x = ${VALUE[type]}.${name}\ndel x`, ns);
            assert.deepEqual([r.ask, r.err, r.ran], [`not in dialect: attribute '${name}' of ${type} (line 1)`, "", ""], `${type}.${name}`);
        }
        for (const name of [`_zz_probe`, `_${type}_zz`]) {
            const r = await cell(`x = ${VALUE[type]}.${name}\ndel x`, ns);
            assert.deepEqual([r.ask, r.err, r.ran], [`not in dialect: attribute '${name}' of ${type} (line 1)`, "", ""], `${type}.${name}`);
        }
    }
    for (const code of ["slice(1, 2)", "slice(1)", "x = slice\nx(1, 2)"]) {
        const r = await once(code);
        assert.match(r.ask, /^not in dialect: (call on type|the name slice)/, code);
        assert.deepEqual([r.err, r.ran], ["", ""], code);
    }
    for (const [type, value] of Object.entries(VALUE)) {
        const r = await cell(`x = ${value}.no_such_method\ndel x`, ns);
        assert.match(r.ask, new RegExp(`^not in dialect: attribute 'no_such_method' of ${type} \\(line 1\\)$`), type);
    }
    // Every dunder name the core lists answers the same way, for a sample on str, list, dict and int.
    const du = JSON.parse(String(py.runPython('import json; json.dumps([[t, n] for t, v in (("str", "ab"), ("list", "[1]"), ("dict", "{}"), ("int", "(1)")) for n in [x for x in dir(type(v)) if x.startswith("__") and x.endswith("__")][:8]])')));
    for (const [type, name] of du) {
        const r = await cell(`x = ${VALUE[type]}.${name}\ndel x`, ns);
        assert.deepEqual([r.ask, r.err, r.ran], [`not in dialect: the attribute ${name} (line 1)`, "", ""], `${type}.${name}`);
    }
});

// --- encodings and error names ---

// guards: every listed encoding spelling converts to CPython's bytes and back with every listed error handler; names outside the list ask and import no codec module.
row("the codec list is closed and equals CPython: every listed spelling encodes and decodes as CPython does, and names outside the list ask and import nothing", async () => {
    const ns = await space();
    const loaded = () => String(py.runPython('import sys; ",".join(sorted(m for m in sys.modules if m.startswith("encodings")))'));
    const was = loaded();
    const TEXTS = ["", "a", "héllo €", "\u{10400}z", "a\udc80b"];
    const esc = (s) => JSON.stringify(s);
    for (const codec of CODECS)
        for (const s of TEXTS)
            for (const err of ["strict", "replace", "surrogateescape"])
                await same(ns, "", `${esc(s)}.encode(${JSON.stringify(codec)}, ${JSON.stringify(err)})`, `${codec}/${err} encode`);
    const raw = Buffer.from([0x61, 0xFF, 0xFE, 0xC3, 0xA9, 0x00, 0xE9]);
    const lit = `b"${[...raw].map((b) => `\\x${b.toString(16).padStart(2, "0")}`).join("")}"`;
    for (const codec of CODECS)
        for (const err of CODEC_ERRORS)
            await same(ns, "", `${lit}.decode(${JSON.stringify(codec)}, ${JSON.stringify(err)})`, `${codec}/${err} decode`);
    for (const err of CODEC_ERRORS)
        await same(ns, "", `"a\\udc80é".encode("utf-8", ${JSON.stringify(err)})`, `utf-8/${err} encode`);
    for (const name of CODECS)
        for (const call of [`"ab".encode(${JSON.stringify(name)})`, `"ab".encode(${JSON.stringify(name)}, "ignore")`])
            assert.deepEqual([(await cell(call, ns)).ask, (await cell(call, ns)).err], ["", ""], call);
    assert.equal(loaded(), was, "no encodings module was loaded");
});

row("an encoding or error name outside the list asks, naming what was read, and imports nothing", async () => {
    const ns = await space();
    const loaded = () => String(py.runPython('import sys; ",".join(sorted(m for m in sys.modules if m.startswith("encodings")))'));
    const was = loaded();
    for (const name of ["zip", "bz2", "hex", "rot13", "base64_codec", "idna", "cp1252", "utf-8-sig", "utf-16-le", "utf-16-be", "Utf-8", "utf_16_le", "utf-7", "", "no-such", "utf-8\0"])
        for (const call of [`"ab".encode(${JSON.stringify(name)})`, `b"ab".decode(${JSON.stringify(name)})`]) {
            const r = await cell(call, ns);
            assert.deepEqual([r.err, r.ran], ["", ""], call);
            assert.match(r.ask, /^not in dialect: \.(encode|decode)\(\) with the encoding /, `${JSON.stringify(name)}: ${JSON.stringify(r)}`);
        }
    for (const name of ["surrogatepass", "namereplace", "", "no-such", "strict ", "Strict"])
        for (const call of [`"ab".encode("utf-8", ${JSON.stringify(name)})`, `b"ab".decode("utf-8", ${JSON.stringify(name)})`]) {
            const r = await cell(call, ns);
            assert.deepEqual([r.err, r.ran], ["", ""], call);
            assert.match(r.ask, /^not in dialect: \.(encode|decode)\(\) with errors /, `${JSON.stringify(name)}: ${JSON.stringify(r)}`);
        }
    assert.equal(loaded(), was, "no encodings module was loaded");
});

// guards: a codec or handler registered by an approved cell never runs; an inside cell cannot register; a held method from an old namespace asks.
row("a codec or error handler an approved cell registered never runs: same cell, later cell and held method all ask", async () => {
    const ns = await space();
    // Same cell: registering inside the dialect asks before anything is registered.
    for (const code of ["import codecs\ncodecs.register(lambda n: None)", "import codecs\ncodecs.register_error('zz-same', lambda e: ('?', e.end))"]) {
        const r = await cell(code, ns);
        assert.match(r.ask, /^not in dialect: /, code);
        assert.deepEqual([r.err, r.ran], ["", ""], code);
    }
    assert.equal(String(py.runPython(`import codecs, json
_ok = []
for _f in (codecs.lookup, codecs.lookup_error):
    try:
        _f("zz-same"); _ok.append(True)
    except LookupError:
        _ok.append(False)
json.dumps(_ok)`)), "[false, false]", "an inside cell registered nothing");
    // Later cell: an approved cell registers a search function and error handlers over new and listed names, and leaves methods.
    const made = await cell(`import codecs, builtins
builtins._zz_marks = []
def _zz_find(name):
    builtins._zz_marks.append("find:" + name)
def _zz_handle(e):
    builtins._zz_marks.append("handle:" + e.encoding)
    return ("?", e.end)
codecs.register(_zz_find)
codecs.register_error("zz-new", _zz_handle)
codecs.register_error("replace", _zz_handle)
codecs.register_error("backslashreplace", _zz_handle)
held_enc = "a".encode
held_dec = b"a".decode
def enc_via(s, e):
    return s.encode(e)
def enc_err(s, e):
    return s.encode("utf-8", e)
1`, ns, false);
    assert.deepEqual([made.ask, made.err, made.ran], ["", "", "1"], "the approved cell registers and leaves them");
    const bad = await cell('b"a".decode("zz-evil")', ns);
    assert.equal(bad.ask, "not in dialect: .decode() with the encoding 'zz-evil' (line 1)");
    const badHandlers = await cell('b"\\xff".decode("utf-8", "zz-new")', ns);
    assert.equal(badHandlers.ask, "not in dialect: .decode() with errors 'zz-new' (line 1)");
    for (const e of ["replace", "backslashreplace"]) {
        const r = await cell(`b"\\xff".decode("utf-8", ${JSON.stringify(e)})`, ns);
        assert.equal(r.ask, `not in dialect: .decode() with errors '${e}' (line 1)`, e);
        assert.deepEqual([r.err, r.ran], ["", ""], e);
    }
    // A listed encoding still converts with CPython's own codec, the search function never called.
    const a1 = await cell('"a".encode("utf-8")', ns);
    assert.deepEqual([a1.ask, a1.err, JSON.parse(a1.ran || '""')], ["", "", "b'a'"], "encode utf-8");
    assert.deepEqual(await cell('len("a".encode("utf-16"))', ns), { ask: "", err: "", ran: "4" }, "encode utf-16");
    assert.deepEqual(await cell('"a".encode("utf-16").decode("utf-16")', ns), { ask: "", err: "", ran: '"a"' }, "decode utf-16");
    assert.deepEqual(await cell('b"a".decode("utf-8", "ignore")', ns), { ask: "", err: "", ran: '"a"' }, "decode ignore");
    // A function and a held method an approved cell left: its direct call checks the names, and the held method asks.
    for (const [name, code, why] of [
        ["held encoding", 'held_enc("zz-evil")', "the name held_enc, which holds the builtin encode"],
        ["held decoding", 'held_dec(b"a")', "the name held_dec, which holds the builtin decode"],
        ["held error handler", 'held_dec("utf-8", "replace")', "the name held_dec, which holds the builtin decode"],
        ["function with new encoding", 'enc_via("a", "zz-evil")', ".encode() with the encoding 'zz-evil'"],
        ["function with re-registered handler", 'enc_err("a", "replace")', ".encode() with errors 'replace'"],
    ]) {
        const r = await cell(code, ns);
        assert.ok(r.ask.startsWith(`not in dialect: ${why}`), `${name}: ${JSON.stringify(r)}`);
        assert.deepEqual([r.err, r.ran], ["", ""], name);
    }
    const ok = await cell('enc_via("a", "utf-8")', ns);
    assert.deepEqual([ok.ask, ok.err, JSON.parse(ok.ran || '""')], ["", "", "b'a'"], "an approved function with a listed encoding");
    assert.deepEqual(await cell('enc_err("a", "strict")', ns), { ask: "", err: "", ran: '"b\'a\'"' }, "an approved function with strict");
    assert.deepEqual(marks(), [], "the registered codec and handlers never ran");
});

row("an encoding or errors name that is not plain str is refused without calling anything on it", async () => {
    const ns = await space();
    for (const code of ['b"a".decode(1)', 'b"a".decode(None)', 'b"a".decode(b"utf-8")', '"a".encode(["utf-8"])', '"a".encode(True)', '"a".encode("utf-8", 1)', '"a".encode("utf-8", None)']) {
        const r = await cell(code, ns);
        assert.match(r.ask, /^not in dialect: \.(encode|decode)\(\) with an encoding or errors that is not a plain string \(line 1\)$/, `${code}: ${JSON.stringify(r)}`);
        assert.deepEqual([r.err, r.ran], ["", ""], code);
    }
    const made = await cell(`import builtins
builtins._zz_marks = []
class S(str):
    def lower(self):
        builtins._zz_marks.append("lower"); return "utf-8"
    def __eq__(self, o):
        builtins._zz_marks.append("eq"); return True
    def __hash__(self):
        builtins._zz_marks.append("hash"); return 0
class Eq:
    def __eq__(self, o):
        builtins._zz_marks.append("eq"); return True
    def __hash__(self):
        builtins._zz_marks.append("hash"); return 0
enc_s = S("utf-8")
err_s = S("strict")
eq = Eq()
1`, ns, false);
    assert.deepEqual([made.ask, made.err, made.ran], ["", "", "1"], "the approved cell defines the subclass and object");
    for (const code of ['"a".encode(enc_s)', 'b"a".decode(enc_s)', 'b"a".decode("utf-8", err_s)', '"a".encode("utf-8", err_s)', 'b"a".decode(eq)']) {
        const r = await cell(code, ns);
        assert.ok(r.ask.startsWith("not in dialect: "), `${code}: ${JSON.stringify(r)}`);
        assert.deepEqual([r.err, r.ran], ["", ""], code);
    }
    assert.deepEqual(marks(), [], "no method of the subclass or object was called");
});

// --- left-out names and bytearray ---

// guards: every left-out name asks through direct, type, held, list, map and key forms, and format/format_map never run.
row("the left-out names ask through every form, and format/format_map never run", async () => {
    const ns = await space();
    const CASES = [
        ['"{}".format(1)', "attribute 'format' of str (line 1)"],
        ['str.format("{}", 1)', "attribute 'format' of type (line 1)"],
        ['f = "{}".format\nf(1)', "attribute 'format' of str (line 1)"],
        ['["{}".format][0](1)', "attribute 'format' of str (line 1)"],
        ['list(map("{}".format, [1]))', "attribute 'format' of str (line 1)"],
        ['sorted(["a"], key="{}".format)', "attribute 'format' of str (line 1)"],
        ['"{0.__class__}".format(1)', "attribute 'format' of str (line 1)"],
        ['"{}".format_map({})', "attribute 'format_map' of str (line 1)"],
        ['"{0.__class__}".format_map({})', "attribute 'format_map' of str (line 1)"],
        ['str.format_map("{}", {})', "attribute 'format_map' of type (line 1)"],
        ['f = "{}".format_map\nf({})', "attribute 'format_map' of str (line 1)"],
        ['list(map("{}".format_map, [{}]))', "attribute 'format_map' of str (line 1)"],
        ['"a".maketrans("a", "b")', "attribute 'maketrans' of str (line 1)"],
        ['str.maketrans("a", "b")', "attribute 'maketrans' of type (line 1)"],
        ['"a".translate({})', "attribute 'translate' of str (line 1)"],
        ['f = "a".translate\nf({})', "attribute 'translate' of str (line 1)"],
        ['["a".translate][0]({})', "attribute 'translate' of str (line 1)"],
        ['b"a".maketrans(b"a", b"b")', "attribute 'maketrans' of bytes (line 1)"],
        ['bytes.maketrans(b"a", b"b")', "attribute 'maketrans' of type (line 1)"],
        ['b"a".translate({})', "attribute 'translate' of bytes (line 1)"],
        ['f = b"a".translate\nf({})', "attribute 'translate' of bytes (line 1)"],
        ['bytes.fromhex("ab")', "attribute 'fromhex' of type (line 1)"],
        ['f = bytes.fromhex\nf("ab")', "attribute 'fromhex' of type (line 1)"],
        ['list(map(bytes.fromhex, ["ab"]))', "attribute 'fromhex' of type (line 1)"],
        ['float.fromhex("0x1p0")', "attribute 'fromhex' of type (line 1)"],
        ['int.from_bytes(b"a")', "attribute 'from_bytes' of type (line 1)"],
        ['f = int.from_bytes\nf(b"a")', "attribute 'from_bytes' of type (line 1)"],
        ['dict.fromkeys([1])', "attribute 'fromkeys' of type (line 1)"],
        ['f = dict.fromkeys\nf([1])', "attribute 'fromkeys' of type (line 1)"],
        ['float.from_number(1)', "attribute 'from_number' of type (line 1)"],
        ['complex.from_number(1)', "attribute 'from_number' of type (line 1)"],
    ];
    for (const [code, why] of CASES) {
        const r = await cell(code, ns);
        assert.deepEqual([r.ask, r.err, r.ran], [`not in dialect: ${why}`, "", ""], code);
    }
    const names = JSON.parse(String(py.runPython('import json; json.dumps([n for n in dir(bytearray) if not n.startswith("_")])')));
    assert.ok(names.length > 20, "bytearray's public names are read off the core");
    for (const name of names) {
        for (const code of [`bytearray(b"a").${name}`, `ba = bytearray(b"a")\nba.${name}`]) {
            const r = await cell(code, ns);
            assert.ok(r.ask.startsWith("not in dialect: "), `${code}: ${JSON.stringify(r)}`);
            assert.deepEqual([r.err, r.ran], ["", ""], code);
        }
    }
    const made = await cell('ba = bytearray(b"ab")\n1', ns, false);
    assert.deepEqual([made.ask, made.err, made.ran], ["", "", "1"]);
    for (const name of names) {
        const r = await cell(`ba.${name}`, ns);
        assert.ok(r.ask.startsWith("not in dialect: "), `ba.${name}: ${JSON.stringify(r)}`);
        assert.deepEqual([r.err, r.ran], ["", ""], `ba.${name}`);
    }
});

// --- width, length and result-sized calls ---

row("width and length arguments answer as CPython does or ask; a huge width is refused at once by the budget", async () => {
    const ns = await space();
    for (const m of ["ljust", "rjust", "center", "zfill"])
        for (const s of ["", "x", "abc", "-12", "héllo"]) for (const w of ["0", "-3", "1", "5", "True", "False", "2.5", '"3"', "None"])
            await same(ns, "", `${JSON.stringify(s)}.${m}(${w})`, `${s}.${m}(${w})`);
    for (const s of ["", "a\tb", "\t\t", "hé\tllo"]) for (const t of ["0", "-1", "1", "3", "True", "False", "2.5", "None", "", "tabsize=2"])
        await same(ns, "", `${JSON.stringify(s)}.expandtabs(${t})`, `${JSON.stringify(s)}.expandtabs(${t})`);
    for (const v of ["5", "0", "-1", "2**40"]) for (const n of ["0", "-1", "1", "True", "False", "2.5", "None", "", "length=2"])
        await same(ns, "", `(${v}).to_bytes(${n})`, `(${v}).to_bytes(${n})`);
    const BIG = ['"x".center(10**9)', '"x".ljust(10**9)', '"x".rjust(10**9)', '"x".zfill(10**9)', '"a\\tb".expandtabs(10**9)', "(5).to_bytes(10**9)"];
    for (const code of BIG) {
        const ns2 = await space();
        const t0 = Date.now();
        const r = await cell(`y = ${code}\ny`, ns2);
        const ms = Date.now() - t0;
        assert.equal(r.err, "", code);
        assert.equal(r.ran, "", code);
        assert.match(r.ask, overdrawn(), `${code}: ${JSON.stringify(r)}`);
        assert.ok(ms < 3000, `${code}: refused in ${ms} ms`);
        assert.equal(ns2.get("y"), undefined, `${code}: computed nothing`);
    }
});

row("width, expandtabs and to_bytes are charged by the result's length at the real width", async () => {
    const W = 600000;
    for (const m of ["center", "ljust", "rjust", "zfill"]) await charged(m, 's = "a"', `s.${m}(${W})`, Math.floor(W / R.width));
    await charged("expandtabs", 's = "a\\t" * 100000', "s.expandtabs()", Math.floor((200000 + 100000 * 8) / R.tabs));
    await charged("expandtabs tabsize=4", 's = "a\\t" * 100000', "s.expandtabs(4)", Math.floor((200000 + 100000 * 4) / R.tabs));
    await charged("int.to_bytes", "x = 1 << 100000", "x.to_bytes(12501)", Math.floor((12500 + 12501) / R.digits));
});

// guards: an int subclass, an __index__ object or a str/list subclass from an approved cell is refused before any of its methods runs.
row("a subclass or an __index__ object an approved cell made is refused before it is called", async () => {
    const ns = await space();
    const made = await cell(`import builtins
builtins._zz_marks = []
class Ix:
    def __index__(self):
        builtins._zz_marks.append("ix"); return 5
class Big:
    def __index__(self):
        builtins._zz_marks.append("big"); return 10**9
class Liar(int):
    def __index__(self):
        builtins._zz_marks.append("liar"); return 0
class Lstr(str):
    def __len__(self):
        builtins._zz_marks.append("len"); return 0
    def count(self, *a):
        builtins._zz_marks.append("count"); return 99
class Llist(list):
    def __len__(self):
        builtins._zz_marks.append("len"); return 0
ix, big, liar, ls, ll = Ix(), Big(), Liar(10**9), Lstr("a" * 100000), Llist([1] * 100000)
1`, ns, false);
    assert.deepEqual([made.ask, made.err, made.ran], ["", "", "1"], "the approved cell defines them");
    for (const code of ['"x".center(ix)', '"x".ljust(big)', '(5).to_bytes(liar)', '"x".center(liar)', 'ls.count("a")', 'ls.casefold()', 'ls.encode()', 'ls.removeprefix("b")', 'll.copy()', 'll.count(1)', 'll.index(1)']) {
        const r = await cell(code, ns);
        assert.ok(r.ask.startsWith("not in dialect: "), `${code}: ${JSON.stringify(r)}`);
        assert.deepEqual([r.err, r.ran], ["", ""], code);
    }
    assert.deepEqual(marks(), [], "no method of the subclass or object was called");
});

// guards: replace with an empty needle and join of a huge repeated part pay before they build; expandtabs and to_bytes at 10**9 ask at once; translate stays left out.
row("result-sized calls are charged before they build, and translate still asks", async () => {
    await charged("replace with an empty needle", 's = "a" * 1000000', 's.replace("", "-")', Math.floor(1000000 / R.item));
    assert.deepEqual(await once('len(("a" * 100000).replace("", "-"))'), { ask: "", err: "", ran: "200001" });
    const huge = 'huge = "x" * 100000\nxs = [huge] * 100';
    await charged("join of a huge repeated part", huge, '",".join(xs)', 100 * SCAN_STEPS_PER_PART + Math.floor((10000000 + 100) / R.chars));
    assert.deepEqual(await once('huge = "x" * 10000\nxs = [huge] * 1000\nlen(",".join(xs))'), { ask: "", err: "", ran: "10000999" });
    const one = await once('huge = "x" * 1000000\nxs = [huge] * 1000\nlen(",".join(xs))');
    assert.deepEqual([one.err, one.ran], ["", ""]);
    assert.match(one.ask, overdrawn());
    assert.deepEqual(await once('"aba".translate({})'), { ask: "not in dialect: attribute 'translate' of str (line 1)", err: "", ran: "" });
});

row("list.sort with a key that writes the list gives CPython's own outcome and leaves the worker alive; a scanning method handed as key asks", async () => {
    const ns = await space();
    await same(ns, "a = [3, 1, 2]\nr = a.sort(key=lambda x: a.clear() or x)", "[a, r]", "sort with a key that clears the list");
    await same(ns, "a = [3, 1, 2, 4]\nr = a.sort(key=lambda x: a.pop() and x or x)", "[a, r]", "sort with a key that pops the list");
    assert.deepEqual(await cell("1 + 1", ns), { ask: "", err: "", ran: "2" }, "the worker and namespace are alive");
    await same(ns, 'xs = ["ab", "c", "ba"]\nxs.sort(key=lambda x: x.count("a"))', "xs", "sort by a direct scan in the key");
    for (const [code, why] of [
        ['xs = ["a"] * 10\nxs.sort(key="a".startswith)', "attribute 'startswith' of str (line 2)"],
        ['xs = ["a"] * 10\nxs.sort(key="a".casefold)', "attribute 'casefold' of str (line 2)"],
        ['sorted(["ab"], key="ab".count)', "attribute 'count' of str (line 1)"],
        ['sorted(["ab"], key="ab".encode)', "attribute 'encode' of str (line 1)"],
    ]) {
        const r = await cell(code, ns);
        assert.deepEqual([r.ask, r.err, r.ran], [`not in dialect: ${why}`, "", ""], code);
    }
});

// --- ownership, caps and Python's own limits ---

// guards: list, dict and set mutators run on a container the cell built and ask on one a lifted call or an approved cell holds.
row("mutators run on containers the cell built and ask on containers the run holds", async () => {
    const ns = await space();
    const OWN = [
        ["list.append", "x = [1]\nx.append(2)", "x"],
        ["list.extend", "x = [1]\nx.extend((2, 3))", "x"],
        ["list.insert", "x = [1, 3]\nx.insert(0, 9)", "x"],
        ["list.pop", "x = [1, 2]\nx.pop(0)", "x"],
        ["list.remove", "x = [1, 2]\nx.remove(2)", "x"],
        ["list.reverse", "x = [1, 2]\nx.reverse()", "x"],
        ["list.clear", "x = [1, 2]\nx.clear()", "x"],
        ["list.sort", "x = [3, 1, 2]\nx.sort()", "x"],
        ["dict.update", 'x = {"a": 1}\nx.update({"b": 2})', "sorted(x.items())"],
        ["dict.clear", 'x = {"a": 1}\nx.clear()', "x"],
        ["dict.pop", 'x = {"a": 1, "b": 2}\nx.pop("a")', "x"],
        ["dict.popitem", 'x = {"a": 1}\nx.popitem()', "x"],
        ["dict.setdefault", 'x = {"a": 1}\nx.setdefault("b", 2)', "sorted(x.items())"],
        ["set.add", "x = {1}\nx.add(2)", "sorted(x)"],
        ["set.discard", "x = {1, 2}\nx.discard(1)", "sorted(x)"],
        ["set.remove", "x = {1, 2}\nx.remove(1)", "sorted(x)"],
        ["set.clear", "x = {1, 2}\nx.clear()", "sorted(x)"],
        ["set.update", "x = {1}\nx.update([2, 3])", "sorted(x)"],
        ["set.difference_update", "x = {1, 2}\nx.difference_update([1])", "sorted(x)"],
        ["set.intersection_update", "x = {1, 2}\nx.intersection_update([2])", "sorted(x)"],
        ["set.symmetric_difference_update", "x = {1, 2}\nx.symmetric_difference_update([2, 3])", "sorted(x)"],
    ];
    for (const [name, setup, expr] of OWN) await same(ns, setup, expr, name);
    const held = await space();
    const made = await cell(`import os
import pandas as pd
df = pd.DataFrame({"a": [[1, 2]]})
oslist = os.listdir(".")
1`, held, false);
    assert.deepEqual([made.ask, made.err, made.ran], ["", "", "1"]);
    for (const m of ["append(1)", "extend([1])", "insert(0, 1)", "pop()", "remove(1)", "reverse()", "clear()", "sort()"]) {
        for (const target of [`df["a"].iloc[0]`, 'df["a"].values[0]', "oslist"]) {
            const code = `${target}.${m}`;
            const r = await cell(code, held);
            const method = m.slice(0, m.indexOf("("));
            assert.deepEqual([r.ask, r.err, r.ran], [`not in dialect: a method that writes a value the cell does not own: '${method}' of list (line 1)`, "", ""], code);
        }
    }
    const after = await cell('df["a"].iloc[0]', held);
    assert.deepEqual([after.ask, after.err, JSON.parse(after.ran)], ["", "", [1, 2]], "the refused mutators changed nothing");
});

row("a range past 1,000,000 asks, a splitlines past the memory cap asks with the cap error, and a refused split asks at its charge", async () => {
    assert.deepEqual(await once("len(range(1000000))"), { ask: "", err: "", ran: "1000000" });
    const over = await once("len(range(1000001))");
    assert.deepEqual([over.ask, over.err, over.ran], ["not in dialect: a range of more than 1000000 elements (line 1)", "", ""]);
    const lines = await once('len(("ab\\n" * 9999999).splitlines())');
    assert.deepEqual([lines.err, lines.ran], ["", ""], "splitlines 9.99M parts");
    assert.match(lines.ask, overcap(), JSON.stringify(lines));
    const parts = await once('len(("ab," * 9999999).split(","))');
    assert.deepEqual([parts.err, parts.ran], ["", ""], "split 9.99M parts");
    assert.match(parts.ask, overdrawn(), JSON.stringify(parts));
    assert.deepEqual(await once("1 + 1"), { ask: "", err: "", ran: "2" }, "the worker is alive after the cap refusals");
    const ns = await space();
    const r = await cell('s = "a" * 90000\nfor i in range(1000):\n    s.find("b")\ny = ("ab," * 9999999).split(",")\nlen(y)', ns);
    assert.match(r.ask, overdrawn(), JSON.stringify(r));
    assert.deepEqual([r.err, r.ran], ["", ""]);
    assert.equal(ns.get("y"), undefined, "the refused split computed nothing");
});

// pin: Python's own 4,300-digit limit raises ValueError inside the dialect, not a refusal and not a crash.
row("the 4,300-digit limit stays Python's own", async () => {
    const ns = await space();
    await same(ns, "", 'int("9" * 5000)', "int from 5,000 digits");
    await same(ns, "", "str(10 ** 5000)", "str of a 5,000-digit number");
    await same(ns, "", 'int("9" * 4300) % 1000', "int from 4,300 digits");
    const r = await cell('int("9" * 5000)', ns);
    assert.equal(r.ask, "");
    assert.match(lastLine(r.err), /^ValueError: Exceeds the limit \(4300 digits\)/);
    assert.deepEqual(await cell("1 + 1", ns), { ask: "", err: "", ran: "2" }, "the worker is alive");
});

// --- the charge reaches every new name, and only a direct call is charged ---

row("every new name is charged by the length it reads; fixed reads stay free", async () => {
    await charged("str.count", 's = "a" * 1000000', 's.count("b")', Math.floor(1000000 / R.find));
    await charged("str.casefold", 's = "a" * 1000000', "s.casefold()", Math.floor(1000000 / R.lower));
    await charged("str.title", 's = "a" * 1000000', "s.title()", Math.floor(1000000 / R.lower));
    await charged("str.swapcase", 's = "a" * 1000000', "s.swapcase()", Math.floor(1000000 / R.lower));
    await charged("str.lstrip", 's = "a" * 6000000', "s.lstrip()", Math.floor(6000000 / R.strip));
    await charged("str.rstrip", 's = "a" * 6000000', "s.rstrip()", Math.floor(6000000 / R.strip));
    await charged("str.lstrip chars", 's = "a" * 600000', 's.lstrip("x")', Math.floor(600000 / R.stripChars) + Math.floor(600000 / R.strip));
    await charged("str.rsplit", 's = "a" * 1000000', 's.rsplit(",")', Math.floor(1000000 / R.split));
    await charged("str.removeprefix", 's = "a" * 1000000', 's.removeprefix("b")', Math.floor(1000000 / R.cut));
    await charged("str.removesuffix", 's = "a" * 1000000', 's.removesuffix("b")', Math.floor(1000000 / R.cut));
    await charged("str.partition", 's = "a" * 1000000', 's.partition("-")', Math.floor(1000000 / R.find));
    await charged("str.rpartition", 's = "a" * 1000000', 's.rpartition("-")', Math.floor(1000000 / R.find));
    await charged("str.isalnum", 's = "a" * 1000000', "s.isalnum()", Math.floor(1000000 / R.isalnum));
    await charged("str.isdecimal", 's = "1" * 910000', "s.isdecimal()", Math.floor(910000 / R.isdigit));
    await charged("str.encode", 's = "a" * 1000000', "s.encode()", Math.floor(1000000 / R.encode));
    await charged("bytes.hex", 'b = b"a" * 1000000', "b.hex()", Math.floor(1000000 / R.hex));
    await charged("bytes.decode", 'b = b"a" * 1000000', "b.decode()", Math.floor(1000000 / R.decode));
    await charged("list.count", "x = [1] * 1000000", "x.count(2)", Math.floor(1000000 / R.item));
    await charged("list.index", "x = [1] * 1000000 + [2]", "x.index(2)", Math.floor(1000001 / R.item));
    await charged("list.copy", "x = [1] * 3200000", "x.copy()", Math.floor(3200000 / R.listCopy));
    await charged("list.extend a list", "x = [1] * 100000", "y = []\n    y.extend(x)", Math.floor(100000 / R.extend));
    await charged("list.extend a text", 'x = "a" * 100000', "y = []\n    y.extend(x)", Math.floor(100000 / R.item));
    await charged("dict.copy", "d = {i: i for i in range(130000)}", "d.copy()", Math.floor(130000 / R.copy));
    await charged("set.union a list", "a = {1}\nx = [1] * 1000000", "a.union(x)", Math.floor(1000001 / R.item));
    await charged("frozenset.difference a list", "a = frozenset([1])\nx = [1] * 1000000", "a.difference(x)", Math.floor(1000001 / R.item));
    await charged("set.intersection a set", "a = {1}\nx = {i for i in range(130000)}", "a.intersection(x)", Math.floor(130001 / R.item));
    await charged("range.count a float", "r = range(1000000)", "r.count(5.0)", 1000000 * 4);
    await charged("range.index a float", "r = range(1000000)", "r.index(5.0)", 1000000 * 4);
    for (const [name, code] of Object.entries({
        "dict.items, keys, values and get on a 100,000-key dict, 200,000 times": "d = {i: i for i in range(100000)}\nfor i in range(200000):\n    d.items()\n    d.keys()\n    d.values()\n    d.get(1)\n1",
        "range.count and range.index of an int, 200,000 times": "r = range(1000000)\nfor i in range(200000):\n    r.count(5)\n    r.index(5)\n1",
        "an empty text's count and casefold, 1,000,000 times": 'for i in range(1000000):\n    "".count("a")\n    "".casefold()\n1',
    })) assert.deepEqual(await once(code), { ask: "", err: "", ran: "1" }, name);
});

// guards: a new name read other than as a direct call asks, naming the attribute and its type.
row("a new name read any way other than a direct call asks, naming the attribute and its type", async () => {
    const CASES = [
        ['f = "a".count\nf("a")', "count", "str", 1],
        ['"abab".count(*("a",))', "count", "str", 1],
        ['list(map("a".count, ["a"]))', "count", "str", 1],
        ['sorted(["a"], key="a".casefold)', "casefold", "str", 1],
        ['"A".casefold(*())', "casefold", "str", 1],
        ['str.count("a", "a")', "count", "type", 1],
        ['f = "a".encode\nf()', "encode", "str", 1],
        ['str.encode("a")', "encode", "type", 1],
        ['"a".encode(*("utf-8",))', "encode", "str", 1],
        ['f = b"a".hex\nf()', "hex", "bytes", 1],
        ['b"ab".hex(*())', "hex", "bytes", 1],
        ['bytes.hex(b"a")', "hex", "type", 1],
        ['x = [1]\nf = x.copy\nf()', "copy", "list", 2],
        ['x = [1]\nx.copy(*())', "copy", "list", 2],
        ['x = [1]\nx.index(*([1],))', "index", "list", 2],
        ['d = {"a": 1}\nf = d.copy\nf()', "copy", "dict", 2],
        ['d = {"a": 1}\nd.copy(*())', "copy", "dict", 2],
        ['s = {1}\nf = s.union\nf()', "union", "set", 2],
        ['s = {1}\ns.union(*([1],))', "union", "set", 2],
        ['r = range(3)\nf = r.count\nf(1)', "count", "range", 2],
        ['(1).to_bytes(*())', "to_bytes", "int", 1],
        ["x = [1]\nx.extend(*([1],))", "extend", "list", 2],
        ['"a".removeprefix(*("b",))', "removeprefix", "str", 1],
    ];
    for (const [code, method, type, line] of CASES) {
        const r = await once(code);
        const want = `not in dialect: attribute '${method}' of ${type} (line ${line})`;
        assert.deepEqual([r.ask, r.err, r.ran], [want, "", ""], code);
    }
});

row("a new name's charge beyond what the budget has left is refused and computes nothing", async () => {
    // 1,000 find calls on 90,000 characters spend 10,000,000 of 15,000,000 steps, leaving 5,000,000.
    const burn = (n) => `s = "a" * 90000\nfor i in range(${n}):\n    s.find("b")`;
    const CASES = [
        ["str.casefold", `${burn(1000)}\nt = "a" * 12000000\ny = t.casefold()\ny`],
        ["bytes.hex", `${burn(1000)}\nb = b"a" * 80000000\ny = b.hex()\ny`],
        ["range.count a float", `${burn(1200)}\nr = range(1000000)\ny = r.count(5.0)\ny`],
        ["set.union a list", "x = [1] * 16000000\na = {1}\ny = a.union(x)\ny"],
    ];
    for (const [name, call] of CASES) {
        const ns = await space();
        const r = await cell(call, ns);
        assert.equal(r.err, "", `${name}: ${JSON.stringify(r)}`);
        assert.equal(r.ran, "", `${name}: ${JSON.stringify(r)}`);
        assert.match(r.ask, overdrawn(), `${name}: ${JSON.stringify(r)}`);
        assert.equal(ns.get("y"), undefined, `${name}: computed nothing`);
    }
});

// --- the model-facing sentences and an old namespace ---

// pin: the refusal sentence for an unlisted attribute and the budget sentence stay as worded, and a namespace the old list filled reads the same.
row("the refusal sentences stay as they were, and a namespace the old list filled reads the same", async () => {
    for (const [code, want] of [
        ['"aba".translate({})', "not in dialect: attribute 'translate' of str (line 1)"],
        ["d = {}\nd.update([(1, 2)])", "not in dialect: attribute 'keys' of list (line 2)"],
        ['bytes.fromhex("ab")', "not in dialect: attribute 'fromhex' of type (line 1)"],
        ['"a".encode("cp1252")', "not in dialect: .encode() with the encoding 'cp1252' (line 1)"],
    ]) assert.deepEqual(await once(code), { ask: want, err: "", ran: "" }, code);
    const over = await once('s = "a" * 1000000\nfor i in range(200):\n    s.casefold()\n1');
    assert.equal(over.ask, `not in dialect: the step budget (${budget}) ran out (line 3)`);
    const ns = await space();
    const made = await cell(`held_count = "abab".count
held_enc = "a".encode
box = ["abab".count]
deep = {"g": "abab".count}
def g(s):
    return s.count("b")
def h(s):
    f = s.count
    return f("b")
long = "a" * 900000
1`, ns, false);
    assert.deepEqual([made.ask, made.err, made.ran], ["", "", "1"]);
    assert.deepEqual(await cell('"abab".count("b")\ng("abab")', ns), { ask: "", err: "", ran: "2" });
    assert.deepEqual(await cell("g(long)", ns), { ask: "", err: "", ran: "0" });
    const many = await cell("for i in range(400):\n    g(long)\n1", ns);
    assert.equal(many.err, "");
    assert.match(many.ask, overdrawn());
    for (const [code, why] of [
        ['held_count("b")', "the name held_count, which holds the builtin count (line 1)"],
        ['held_enc("utf-8")', "the name held_enc, which holds the builtin encode (line 1)"],
        ['box[0]("b")', "the name box, which holds the builtin count (line 1)"],
        ['deep["g"]("b")', "the name deep, which holds the builtin count (line 1)"],
        ['h("abab")', "attribute 'count' of str (line 1)"],
    ]) assert.deepEqual(await cell(code, ns), { ask: `not in dialect: ${why}`, err: "", ran: "" }, code);
});
