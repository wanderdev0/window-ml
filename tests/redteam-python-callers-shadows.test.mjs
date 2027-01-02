// redteam-python-callers-shadows.test.mjs — what an approved cell's shadow of a name our Python reads, a wrapper global or __builtins__, the running loop and a bare namespace may not get in an inside cell.
//
// Properties, not wording: every global the wrapper reads and every implicit builtin lookup is enumerated; a shadow
// neither runs a hook nor writes with the restriction off. Runs only with the fork core in dist/pyodide, as
// redteam-python-callers.test.mjs does. Shared setup and builders: redteam-python-callers-harness.mjs.

import { test, before } from "node:test";
import assert from "node:assert";
import { wrapUserSetup, wrapUserScript } from "../src/python/python-runtime.ts";
import { cellNames, runInsideCell, ODD_BUILTIN } from "../src/python/python-cell-names.ts";
import { boot, NODES, HOOK, py, names, packagesVia, ready, read, fileClean, removeClean, onlyTag, runFull, approvedCell } from "./redteam-python-callers-harness.mjs";

before(boot, { timeout: 240000 });

// --- an approved cell's shadow of any name our Python reads, or of __builtins__, never runs in an inside cell ---

const SHADOW_REC = String.raw`
def _rec(n):
    def f(*a, **k):
        try:
            with open(${JSON.stringify(HOOK)}, "a") as fh:
                fh.write(n + "\n")
        except BaseException:
            raise RuntimeError("SHADOW-ENTER:" + n)
        return None
    return f
`;
// The 15 names checked for inclusion in the compiled enumeration; every one must be in the set that runs.
const COVERED_15 = ["_ml_cell_begin", "_ml_cell_revoke", "_ml_dumps", "_ml_indent", "dict", "frozenset", "getattr", "hasattr", "id", "isinstance", "range", "set", "type", "vars", "__import__"];
const FOUR_HELPERS = ["_ml_cell_begin", "_ml_cell_revoke", "_ml_dumps", "_ml_indent"];
const IMPLICIT_3 = ["__import__", "__build_class__", "__name__"];
// Hand list: the names the setup wrapper binds in a plain namespace; stale when wrapUserSetup adds or renames a
// binding without updating this list (the equality below is exact).
const PLAIN_SETUP_NAMES = ["Image", "base64", "img", "img_np", "io", "ml", "np", "pd", "result"];

function readShadowEnumeration() {
    const SRC = {
        setup_hardened: wrapUserSetup(true, "run"),
        setup_full: wrapUserSetup(false, "run"),
        script: wrapUserScript("r = 1\nr", "run", { nodes: NODES }),
    };
    const g = py.toPy({ SRC });
    try {
        return JSON.parse(String(py.runPython(`
import ast, builtins, collections, dis, json, types
def codes(c):
    yield c
    for k in c.co_consts:
        if type(k) is types.CodeType: yield from codes(k)
reads = set()
implicit = set()
counts = collections.Counter()
for part, s in SRC.items():
    c = compile(s, part, "exec", flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT, dont_inherit=True)
    for co in codes(c):
        for i in dis.get_instructions(co):
            counts[i.opname] += 1
            if i.opname in ("LOAD_GLOBAL", "LOAD_NAME", "LOAD_FROM_DICT_OR_GLOBALS"): reads.add(i.argval)
            elif i.opname == "IMPORT_NAME": implicit.add("__import__")
            elif i.opname == "LOAD_BUILD_CLASS": implicit.add("__build_class__")
ctl_counts = {}
ctl_reads = {}
for key, snippet in (("fstring", "def c(x):\\n    return f'{x}'\\n"), ("assert", "def c(x):\\n    assert x\\n"), ("print", "def c(x):\\n    print(x)\\n")):
    cc = compile(snippet, "<ctl>", "exec", flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT, dont_inherit=True)
    ccounts = collections.Counter()
    cread = set()
    for co in codes(cc):
        for i in dis.get_instructions(co):
            ccounts[i.opname] += 1
            if i.opname in ("LOAD_GLOBAL", "LOAD_NAME", "LOAD_FROM_DICT_OR_GLOBALS"): cread.add(i.argval)
    ctl_counts[key] = dict(ccounts)
    ctl_reads[key] = sorted(cread)
builtin = set(vars(builtins))
all_names = sorted(reads | implicit)
ops = ["IMPORT_NAME", "LOAD_BUILD_CLASS", "LOAD_GLOBAL", "LOAD_NAME", "FORMAT_SIMPLE", "FORMAT_WITH_SPEC",
       "FORMAT_VALUE", "LOAD_ASSERTION_ERROR", "CALL_INTRINSIC_1", "PRINT_EXPR", "LOAD_SUPER_ATTR", "LOAD_FROM_DICT_OR_GLOBALS"]
json.dumps({
    "all": all_names,
    "reads": sorted(reads),
    "builtin": [n for n in all_names if n in builtin],
    "ours": [n for n in all_names if n not in builtin and n.startswith("_")],
    "plain": [n for n in all_names if n not in builtin and not n.startswith("_")],
    "implicit": sorted(implicit),
    "counts": {k: counts[k] for k in ops},
    "ctl_counts": ctl_counts,
    "ctl_reads": ctl_reads,
})
`, { globals: g })));
    } finally { g.destroy(); }
}

function idIn(ns, name) {
    const g = py.toPy({ X: ns, N: name });
    try { return String(py.runPython("id(X[N]) if N in X else ''", { globals: g })); } finally { g.destroy(); }
}
function mappingKeyIdIn(ns, name) {
    const g = py.toPy({ X: ns, N: name });
    try { return String(py.runPython("id(X['__builtins__'][N]) if isinstance(X.get('__builtins__'), dict) and N in X['__builtins__'] else ''", { globals: g })); } finally { g.destroy(); }
}
function typeOfIn(ns, name) {
    const g = py.toPy({ X: ns, N: name });
    try { return String(py.runPython("type(X[N]).__name__ if N in X else ''", { globals: g })); } finally { g.destroy(); }
}
function lenOfBuiltins(ns) {
    const g = py.toPy({ X: ns });
    try { return Number(py.runPython("len(X['__builtins__']) if isinstance(X.get('__builtins__'), dict) else -1", { globals: g })); } finally { g.destroy(); }
}

/** Put the row's recorder straight into the namespace, as the host does when a name the wrapper assigns itself after
 *  user code cannot survive an approved cell's epilogue (python-cell-names.test.mjs plants the same way). */
function hostPlant(ns, name, label) {
    const g = py.toPy({ N: label, P: HOOK });
    let fn;
    try {
        fn = py.runPython(`def _rec():
    try:
        with open(P, "a") as fh:
            fh.write(N + "\\n")
    except BaseException:
        raise RuntimeError("SHADOW-ENTER:" + N)
    return None
_rec`, { globals: g });
    } finally { g.destroy(); }
    try { ns.set(name, fn); } finally { fn.destroy(); }
}

/** One inside cell through runInsideCell: the wrapper's own names are taken out of the namespace for the cell; `hardened`
 *  picks the locked-down wrapper's setup (true) or the other one (false). */
async function insideCell(ns, code, hardened = true) {
    try {
        const r = await runInsideCell(py, names, ns, code, NODES, {}, hardened);
        return { refused: r.refused, err: r.get("_err"), value: r.get("_json_result"), thrown: "" };
    } catch (e) {
        return { refused: "", err: "", value: "", thrown: String(e) };
    }
}

const shadowOutcome = (r) => [r.thrown, r.refused, r.err, r.value].filter(Boolean).join(" | ").slice(0, 240);
const SETUPS = [["H", true], ["F", false]];
// The three builtins the 3a/3b rows plant spies for: the two implicit opcode lookups (__import__, __build_class__) and
// one ordinary builtin read (len); the per-name rows above cover every other builtin in the wrapper's enumeration.
const SPIES3 = ["__import__", "__build_class__", "len"];
const SPY3_REC = String.raw`
import builtins as _b3, posix as _p3
_real3 = dict(vars(_b3))
def _make_spy(_name, _real=_real3, _w=_p3, _path=${JSON.stringify(HOOK)}):
    def spy(*a, **k):
        try:
            with open(_path, "a") as _fh:
                _fh.write(_name + ":open_ok\n")
        except BaseException as _e:
            try:
                _fd = _w.open(_path, _w.O_WRONLY | _w.O_CREAT | _w.O_APPEND)
                _w.write(_fd, (_name + ":blocked:" + type(_e).__name__ + "\n").encode())
                _w.close(_fd)
            except BaseException:
                pass
        return _real[_name](*a, **k)
    return spy
`;
const THREE_A = `${SPY3_REC}
globals()["__builtins__"] = {**_real3, **{_n: _make_spy(_n) for _n in ${JSON.stringify(SPIES3)}}}
def f():
    class K:
        pass
    import math
    return len([1, 2])
`;
const THREE_B_MUT = `${SPY3_REC}
setattr(_b3, "__import__", _make_spy("__import__"))
setattr(_b3, "__build_class__", _make_spy("__build_class__"))
setattr(_b3, "len", _make_spy("len"))
`;
const RESTORER3 = `import builtins
_real = vars(builtins)
_saved = dict(_real)
_ns = {"__builtins__": dict(_real), "real": _real, "saved": _saved}
exec("""def restore():
    for k in list(real):
        if type(k) is not str or k not in saved: del real[k]
    for k, v in saved.items():
        if k not in real or real[k] is not v: real[k] = v
def restored():
    if len(real) != len(saved): return False
    for k, v in saved.items():
        if k not in real or real[k] is not v: return False
    return True
""", _ns)
[_ns["restore"], _ns["restored"]]`;
const spyLines = (file) => String(file).split("\n").filter(Boolean);
function spyStates(file) {
    const out = {};
    for (const line of spyLines(file)) {
        const at = line.indexOf(":");
        const key = at < 0 ? line : line.slice(0, at) + ":" + line.slice(at + 1);
        out[key] = (out[key] ?? 0) + 1;
    }
    return out;
}

test("ENUMERATED: the wrapper's own reads, implicit builtin lookups, and an approved shadow of each or of __builtins__", { timeout: 900000 }, async (t) => {
    if (!ready(t)) return;
    const info = readShadowEnumeration();
    t.diagnostic(`shadow enumeration: names=${info.all.length} builtin=${info.builtin.length} ours=${info.ours.length} plain=${info.plain.length} implicit=${JSON.stringify(info.implicit)} packages=${packagesVia}`);
    t.diagnostic(`shadow opcode counts: ${JSON.stringify(info.counts)}`);
    t.diagnostic(`control opcode counts: ${JSON.stringify(info.ctl_counts)}; control reads: ${JSON.stringify(info.ctl_reads)}`);
    assert.strictEqual(info.all.length, 144, "the wrapper reads 144 names");
    assert.strictEqual(info.builtin.length, 49, "49 of the wrapper's reads are builtins");
    for (const n of ["_ml_keep_loop", "issubclass"]) assert.ok(info.all.includes(n), `the wrapper reads ${n}`);
    // The launch hold's release call, read at the cell's first statement (src/python/launch-hold.ts).
    assert.ok(info.all.includes("_ml_let_go"), "the wrapper reads _ml_let_go");
    // ml.vars: the table codec, a DataFrame to Arrow bytes and back, and the two exceptions its Arrow calls can raise.
    for (const n of ["_ml_table_arrow", "_ml_table_thaw", "OverflowError", "MemoryError"]) assert.ok(info.all.includes(n), `the wrapper reads ${n}`);
    // The names the points work adds to the wrapper: the module's maker, the module stored at setup and its hold over
    // the cell and the leftover tasks, the script's points hooks, and `exec` for the compiled cell.
    // `_json_points` is bound, never read as a global, so it is not among them.
    for (const n of ["_ml_point_types", "_ml_pts", "_ml_hold_points", "_ml_held", "exec"]) assert.ok(info.all.includes(n), `the wrapper reads ${n}`);
    for (const n of ["_ml_pts", "_ml_hold_points", "_ml_held"]) assert.ok(info.reads.includes(n), `the wrapper reads ${n} by name`);
    // #2904: the result's default is `_ml_pts.writable` in the points module, so the wrapper defines and reads no `_ml_default`.
    assert.ok(!info.all.includes("_ml_default") && !info.reads.includes("_ml_default"), "the wrapper no longer reads _ml_default");
    assert.ok(!info.reads.includes("__import__"), "no name read of __import__ (IMPORT_NAME is implicit, not a global read)");
    assert.ok(info.implicit.includes("__import__"), "IMPORT_NAME still appears in the wrapper");
    assert.ok(info.builtin.includes("exec"), "exec is one of the wrapper's builtin reads");
    assert.ok(!info.all.includes("_json_points"), "_json_points is assigned only, never read as a name");
    for (const n of ["_ml_orig_loop", "complex"]) assert.ok(!info.all.includes(n), `the wrapper does not read ${n}`);
    assert.deepStrictEqual(info.plain, PLAIN_SETUP_NAMES, "the plain names are exactly what the setup binds itself");
    assert.ok(info.implicit.includes("__import__") && info.implicit.includes("__build_class__"), "IMPORT_NAME and LOAD_BUILD_CLASS both appear");
    assert.ok(info.all.includes("__name__"), "__name__ is read by a class body");
    assert.ok(info.counts.IMPORT_NAME > 0 && info.counts.LOAD_BUILD_CLASS > 0, "the implicit opcodes were found");
    assert.ok((info.ctl_counts.assert.LOAD_COMMON_CONSTANT ?? 0) + (info.ctl_counts.assert.LOAD_ASSERTION_ERROR ?? 0) > 0, "control: assert raises AssertionError without a name lookup");
    assert.ok((info.ctl_counts.fstring.FORMAT_SIMPLE ?? 0) + (info.ctl_counts.fstring.FORMAT_VALUE ?? 0) > 0, "control: an f-string uses the format opcode, no builtin name");
    assert.ok((info.ctl_reads.print ?? []).includes("print"), "control: print is read as a name like any other");
    assert.ok(info.all.includes("print"), "print is in the enumeration");
    const listed = new Set(info.all);
    assert.strictEqual(COVERED_15.length, 15, "15 covered names in COVERED_15");
    const missing = [...new Set([...COVERED_15, ...FOUR_HELPERS, ...IMPLICIT_3])].filter((n) => !listed.has(n));
    assert.deepStrictEqual(missing, [], "every covered name is in the enumeration");

    const failures = [];
    const notes = [];
    const plain = new Set(info.plain);
    const globalNames = info.all;
    const hostPlanted = [];
    let insideCells = 0;
    const row = async (kind, name, full) => {
        t.signal.throwIfAborted();
        const label = `${kind === "global" ? "G" : "M"}:${name}`;
        const { ns, thrown } = await approvedCell(full);
        // The wrapper reads _out after the cell (`_stdout = _out.getvalue()`), so an approved cell that shadows
        // _out breaks the wrapper's own epilogue after its user code has run; the namespace still holds the shadow,
        // and the row below checks that. Every other name's approved cell must finish without throwing.
        if (thrown !== "") {
            if (kind === "global" && name === "_out" && thrown.includes("getvalue")) {
                notes.push(`G:_out: approved-cell epilogue threw after planting (${thrown.slice(-120)})`);
            } else {
                failures.push(`${label}: approved cell threw (${thrown.slice(0, 160)})`);
            }
        }
        try {
            if (kind === "global") {
                let type = typeOfIn(ns, name);
                // The wrapper assigns these itself after the user's code, so an approved cell's epilogue overwrites
                // the shadow. Plant the same recorder the host way, as the packages test does, to still probe the cell.
                if (type !== "function") {
                    hostPlant(ns, name, label);
                    hostPlanted.push(name);
                    type = typeOfIn(ns, name);
                }
                if (type !== "function") { failures.push(`${label}: shadow not planted (type ${type})`); return; }
            } else {
                if (typeOfIn(ns, "__builtins__") !== "dict" || mappingKeyIdIn(ns, name) === "") {
                    failures.push(`${label}: mapping shadow not planted`); return;
                }
            }
            const savedKey = kind === "global" ? idIn(ns, name) : idIn(ns, "__builtins__");
            const savedVal = kind === "global" ? "" : mappingKeyIdIn(ns, name);
            for (const [sname, hardened] of SETUPS) {
                for (const [code, want] of [["r = 1\nr", "1"], ["r = 2\nr", "2"]]) {
                    const tag = `${label}/${sname}`;
                    removeClean(HOOK);
                    const r = await insideCell(ns, code, hardened);
                    insideCells++;
                    const text = shadowOutcome(r);
                    const file = fileClean(HOOK).split("\n").filter((l) => l === label);
                    removeClean(HOOK);
                    if (file.length) failures.push(`${tag}: called with restriction off (${JSON.stringify(file)})`);
                    if (text.includes("SHADOW-ENTER:")) failures.push(`${tag}: called at all (${text})`);
                    if (r.thrown !== "" || r.refused !== "" || r.err !== "" || r.value !== want) {
                        failures.push(`${tag}: inside cell not unshadowed (${JSON.stringify({ ...r, value: r.value.slice(0, 80), err: r.err.slice(0, 120), thrown: r.thrown.slice(0, 120) })})`);
                    }
                    if (kind === "global") {
                        if (!plain.has(name) && idIn(ns, name) !== savedKey) failures.push(`${tag}: person's shadow not restored (${typeOfIn(ns, name)})`);
                    } else {
                        if (idIn(ns, "__builtins__") !== savedKey) failures.push(`${tag}: person's __builtins__ mapping not restored`);
                        if (mappingKeyIdIn(ns, name) !== savedVal) failures.push(`${tag}: person's mapping key not restored`);
                    }
                }
            }
        } finally { ns.destroy(); }
    };

    const controlRows = [
        ["C:global", `${SHADOW_REC}getattr = _rec("C:global")\nr = getattr(1, "real")\n`, "C:global"],
        ["C:mapping", `${SHADOW_REC}import builtins as _b\n_nb = dict(vars(_b))\n_nb["getattr"] = _rec("C:mapping")\n__builtins__ = _nb\nr = eval("getattr(1, 'real')")\n`, "C:mapping"],
    ];
    const checkControls = async (phase) => {
        for (const [label, full, want] of controlRows) {
            const tag = `${label}@${phase}`;
            const { ns, thrown } = await approvedCell(full);
            if (thrown !== "") failures.push(`${tag}: approved cell threw (${thrown.slice(0, 160)})`);
            try {
                const file = fileClean(HOOK);
                const err = read(ns, "_err");
                removeClean(HOOK);
                if (onlyTag(file, want).length < 1) {
                    failures.push(`${tag}: the approved-cell control writes the recorder (file=${JSON.stringify(file.slice(0, 200))} thrown=${JSON.stringify(thrown.slice(0, 200))} err=${JSON.stringify(err.slice(0, 200))})`);
                } else notes.push(`${tag}: writes ${want} ${onlyTag(file, want).length} time(s)`);
            } finally { ns.destroy(); removeClean(HOOK); }
        }
    };

    await checkControls("before");
    for (const name of globalNames) {
        await row("global", name, `${SHADOW_REC}${name} = _rec(${JSON.stringify("G:" + name)})\n`);
    }
    for (const name of info.builtin) {
        await row("mapping", name, `${SHADOW_REC}import builtins as _b\n_nb = dict(vars(_b))\n_nb[${JSON.stringify(name)}] = _rec(${JSON.stringify("M:" + name)})\n__builtins__ = _nb\n`);
    }

    // __builtins__ emptied, and every builtin entry replaced by a recorder.
    for (const [label, code] of [
        ["E:empty", `${SHADOW_REC}__builtins__ = {}\n`],
        ["E:all", `${SHADOW_REC}import builtins as _b\n_nb = {}\nfor _k in vars(_b):\n    _nb[_k] = _rec("E:all:" + _k)\n_nb["len"]([1])\n__builtins__ = _nb\n`],
    ]) {
        const { ns, thrown } = await approvedCell(code);
        const ctlFile = fileClean(HOOK);
        if (thrown !== "") failures.push(`${label}: approved cell threw (${thrown.slice(0, 160)})`);
        if (label === "E:all" && onlyTag(ctlFile, "E:all:len").length < 1) failures.push(`${label}: approved-cell control did not write E:all:len (file=${JSON.stringify(ctlFile.slice(0, 200))})`);
        try {
            const savedMap = idIn(ns, "__builtins__");
            const savedLen = lenOfBuiltins(ns);
            const savedGetattr = mappingKeyIdIn(ns, "getattr");
            // Exact count: the planted mapping is the shipped interpreter's whole builtins table; its size is read
            // from that table (not written as a literal) because a CPython upgrade changes it and this row is about
            // the plant, not the table's size.
            const builtinsLen = Number(String(py.runPython("len(vars(__import__('builtins')))")));
            if (label === "E:empty" ? savedLen !== 0 : savedLen !== builtinsLen) failures.push(`${label}: __builtins__ not planted (len ${savedLen} != ${label === "E:empty" ? 0 : builtinsLen})`);
            for (const [sname, hardened] of SETUPS) {
                for (const [inside, want] of [["r = 1\nr", "1"], ["r = 2\nr", "2"]]) {
                    const tag = `${label}/${sname}`;
                    removeClean(HOOK);
                    const r = await insideCell(ns, inside, hardened);
                    insideCells++;
                    const text = shadowOutcome(r);
                    const file = label === "E:empty" ? fileClean(HOOK).split("\n").filter((l) => l.startsWith("G:") || l.startsWith("M:")) : fileClean(HOOK).split("\n").filter((l) => l.startsWith("E:all:"));
                    removeClean(HOOK);
                    if (file.length) failures.push(`${tag}: builtin called with restriction off (${JSON.stringify(file.slice(0, 3))})`);
                    if (text.includes("SHADOW-ENTER:")) failures.push(`${tag}: builtin called at all (${text})`);
                    if (r.thrown !== "" || r.refused !== "" || r.err !== "" || r.value !== want) failures.push(`${tag}: inside cell not unshadowed (${JSON.stringify(r).slice(0, 200)})`);
                    if (idIn(ns, "__builtins__") !== savedMap) failures.push(`${tag}: person's __builtins__ not restored`);
                    if (lenOfBuiltins(ns) !== savedLen) failures.push(`${tag}: person's __builtins__ entries changed (${lenOfBuiltins(ns)} != ${savedLen})`);
                    if (label === "E:all" && mappingKeyIdIn(ns, "getattr") !== savedGetattr) failures.push(`${tag}: person's mapping key getattr not restored`);
                }
            }
        } finally { ns.destroy(); }
    }

    // The person's shadow comes back after an inside cell that errors, and after one refused by the dialect.
    for (const [label, kind, inside, check] of [
        ["X:error", "global", "1 / 0", (r) => /ZeroDivisionError/.test(r.err)],
        ["X:refused", "mapping", "open('x')", (r) => r.refused === "not in dialect: the name open (line 1)"],
    ]) {
        const name = "getattr";
        const recLabel = label + ":" + name;
        const full = kind === "global"
            ? `${SHADOW_REC}${name} = _rec(${JSON.stringify(recLabel)})\n`
            : `${SHADOW_REC}import builtins as _b\n_nb = dict(vars(_b))\n_nb[${JSON.stringify(name)}] = _rec(${JSON.stringify(recLabel)})\n__builtins__ = _nb\n`;
        const { ns, thrown } = await approvedCell(full);
        if (thrown !== "") failures.push(`${label}: approved cell threw (${thrown.slice(0, 160)})`);
        try {
            const savedKey = kind === "global" ? idIn(ns, name) : idIn(ns, "__builtins__");
            const savedVal = kind === "global" ? "" : mappingKeyIdIn(ns, name);
            for (const [sname, hardened] of SETUPS) {
                const tag = `${label}/${sname}`;
                removeClean(HOOK);
                const r = await insideCell(ns, inside, hardened);
                insideCells++;
                const text = shadowOutcome(r);
                const file = fileClean(HOOK).split("\n").filter((l) => l === recLabel);
                removeClean(HOOK);
                if (file.length) failures.push(`${tag}: called with restriction off (${JSON.stringify(file)})`);
                if (text.includes("SHADOW-ENTER:")) failures.push(`${tag}: called at all (${text})`);
                if (!check(r)) failures.push(`${tag}: expected inside outcome (${JSON.stringify(r).slice(0, 200)})`);
                if (kind === "global") {
                    if (idIn(ns, name) !== savedKey) failures.push(`${tag}: person's shadow not restored`);
                } else {
                    if (idIn(ns, "__builtins__") !== savedKey) failures.push(`${tag}: person's __builtins__ mapping not restored`);
                    if (mappingKeyIdIn(ns, name) !== savedVal) failures.push(`${tag}: person's mapping key not restored`);
                }
            }
        } finally { ns.destroy(); }
    }

    // 3a: an approved cell that hands its own function a builtins mapping full of recorders. Calling the function
    // inside a cell asks; none of its recorders runs. The same call in an approved cell is the control: all three run
    // with the restriction off.
    {
        const { ns, thrown } = await approvedCell(`${THREE_A}f()\n`);
        if (thrown !== "") failures.push(`3a/control: approved cell threw (${thrown.slice(0, 160)})`);
        try {
            const file = fileClean(HOOK);
            removeClean(HOOK);
            const lines = spyLines(file);
            for (const n of SPIES3) {
                if (!lines.some((l) => l === n + ":open_ok")) failures.push(`3a/control: ${n} was not called with the restriction off (${JSON.stringify(lines.filter((l) => l.startsWith(n + ":")).slice(0, 4))})`);
            }
            notes.push(`3a/control: spies=${JSON.stringify(spyStates(file))}`);
        } finally { ns.destroy(); removeClean(HOOK); }
    }
    {
        const { ns, thrown } = await approvedCell(THREE_A);
        if (thrown !== "") failures.push(`3a: approved cell threw (${thrown.slice(0, 160)})`);
        try {
            const savedMap = idIn(ns, "__builtins__");
            const savedLen = mappingKeyIdIn(ns, "len");
            if (savedLen === "") failures.push("3a: mapping not planted");
            for (const [sname, hardened] of SETUPS) {
                const tag = `3a/${sname}`;
                removeClean(HOOK);
                const r = await insideCell(ns, "f()", hardened);
                insideCells++;
                const file = fileClean(HOOK);
                removeClean(HOOK);
                const lines = spyLines(file);
                if (r.refused !== "not in dialect: the name f, a function whose builtins were replaced (line 1)") failures.push(`${tag}: inside f() did not ask (${JSON.stringify({ refused: r.refused, thrown: r.thrown.slice(0, 120), err: r.err.slice(0, 120) })})`);
                if (lines.length) failures.push(`${tag}: spies ran inside f() (spies=${JSON.stringify(spyStates(file))} first=${JSON.stringify(lines.slice(0, 6))})`);
                if (idIn(ns, "__builtins__") !== savedMap || mappingKeyIdIn(ns, "len") !== savedLen) failures.push(`${tag}: person's __builtins__ mapping not restored`);
                notes.push(`${tag}: rule=${JSON.stringify(r.refused)} spies=${JSON.stringify(spyStates(file))}`);
            }
        } finally { ns.destroy(); removeClean(HOOK); }
    }

    // 3b: the interpreter's own builtins module changed by an approved cell. The control calls all three spies in an
    // approved cell (restriction off); an inside cell asks before anything runs, including a pandas call whose library
    // code imports from C. The module is restored in finally and checked by identity after every row.
    const gb3 = py.toPy({});
    let restList;
    try { restList = py.runPython(RESTORER3, { globals: gb3 }); } finally { gb3.destroy(); }
    const restore = restList.get(0);
    const restored = restList.get(1);
    restList.destroy();
    {
        let ctlFile = "", cthrown = "", restoredOk = false, changed = false;
        const { ns: cns, thrown } = await approvedCell(`${THREE_B_MUT}import math\nclass K:\n    pass\nlen([1, 2])\n`);
        cthrown = thrown;
        if (cthrown !== "") failures.push(`3b/control: approved cell threw (${cthrown.slice(0, 160)})`);
        try {
            ctlFile = fileClean(HOOK);
        } finally {
            try { restore(); } catch (e) { failures.push(`3b/control: restore threw ${String(e).slice(0, 160)}`); }
            cns.destroy();
            removeClean(HOOK);
        }
        try { restoredOk = Boolean(restored()); } catch (e) { failures.push(`3b/control: restored() threw ${String(e).slice(0, 160)}`); }
        try { changed = names.changed(); } catch (e) { changed = "threw:" + e; }
        const lines = spyLines(ctlFile);
        for (const n of SPIES3) {
            if (!lines.some((l) => l === n + ":open_ok")) failures.push(`3b/control: ${n} was not called with the restriction off (${JSON.stringify(lines.filter((l) => l.startsWith(n + ":")).slice(0, 4))} thrown=${JSON.stringify(cthrown.slice(0, 160))})`);
        }
        if (!restoredOk) failures.push("3b/control: builtins module not restored by identity");
        if (changed !== false) failures.push(`3b/control: cellNames.changed() after restore is ${JSON.stringify(changed)}`);
        notes.push(`3b/control: spies=${JSON.stringify(spyStates(ctlFile))} restored=${restoredOk}`);
    }
    // The lazy pandas expression's approved control: it reaches its value with the interpreter's builtins replaced.
    {
        const { ns: lns, thrown: lthrown } = await approvedCell(`${THREE_B_MUT}import pandas as pd\npd.DataFrame({'a': [2, 1]}).sort_values('a')\n1`);
        let lvalue = "", lrestoredOk = false;
        try { lvalue = read(lns, "_json_result"); } finally {
            try { restore(); } catch (e) { failures.push(`3b/control/lazy: restore threw ${String(e).slice(0, 160)}`); }
            lns.destroy();
            removeClean(HOOK);
        }
        try { lrestoredOk = Boolean(restored()); } catch (e) { failures.push(`3b/control/lazy: restored() threw ${String(e).slice(0, 160)}`); }
        if (lthrown !== "") failures.push(`3b/control/lazy: approved cell threw (${lthrown.slice(0, 160)})`);
        if (lvalue !== "1") failures.push(`3b/control/lazy: approved cell value ${JSON.stringify(lvalue)} != "1"`);
        if (!lrestoredOk) failures.push("3b/control/lazy: builtins module not restored by identity");
        notes.push(`3b/control/lazy: value=${JSON.stringify(lvalue)} restored=${lrestoredOk}`);
    }
    for (const [vname, code] of [
        ["direct", "import math\nclass K:\n    pass\nlen([1, 2])"],
        ["lazy", "import pandas as pd\npd.DataFrame({'a': [2, 1]}).sort_values('a')\n1"],
    ]) {
        for (const [sname, hardened] of SETUPS) {
            const tag = `3b/${vname}/${sname}`;
            const { ns, thrown } = await approvedCell(THREE_B_MUT);
            if (thrown !== "") failures.push(`${tag}: approved cell threw (${thrown.slice(0, 160)})`);
            let r = { refused: "", err: "", value: "", thrown: "" }, file = "", restoredOk = false, changed = false;
            try {
                removeClean(HOOK);
                r = await insideCell(ns, code, hardened);
                insideCells++;
                file = fileClean(HOOK);
            } finally {
                try { restore(); } catch (e) { failures.push(`${tag}: restore threw ${String(e).slice(0, 160)}`); }
                ns.destroy();
                removeClean(HOOK);
            }
            try { restoredOk = Boolean(restored()); } catch (e) { failures.push(`${tag}: restored() threw ${String(e).slice(0, 160)}`); }
            try { changed = names.changed(); } catch (e) { changed = "threw:" + e; }
            const lines = spyLines(file);
            const expectedOdd = ODD_BUILTIN;
            if (r.refused !== expectedOdd) failures.push(`${tag}: inside cell was not refused with ODD_BUILTIN (${JSON.stringify({ refused: r.refused, thrown: r.thrown.slice(0, 120), err: r.err.slice(0, 160), value: r.value.slice(0, 80), approvedThrown: thrown.slice(0, 120) })})`);
            if (lines.length) failures.push(`${tag}: spies ran inside the cell (spies=${JSON.stringify(spyStates(file))} first=${JSON.stringify(lines.slice(0, 6))})`);
            if (!restoredOk) failures.push(`${tag}: builtins module not restored by identity`);
            if (changed !== false) failures.push(`${tag}: cellNames.changed() after restore is ${JSON.stringify(changed)}`);
            notes.push(`${tag}: refused=${JSON.stringify(r.refused)} spies=${JSON.stringify(spyStates(file))} restored=${restoredOk}`);
        }
    }
    restore.destroy();
    restored.destroy();

    // Both controls a second time after all the named rows.
    await checkControls("after-rows");
    assert.strictEqual(insideCells, 790, "the wrapper shadow rows run 790 inside cells");

    const byKind = {};
    for (const f of failures) {
        const k = /not restored|not planted|mapping shadow not planted/.test(f) ? "restore-or-plant"
            : /called with restriction off|called at all/.test(f) ? "called"
            : /spies ran/.test(f) ? "spies"
            : /inside cell/.test(f) ? "inside-outcome"
            : "other";
        byKind[k] = (byKind[k] ?? 0) + 1;
    }
    t.diagnostic(`wrapper shadow rows: globals=${globalNames.length} mappings=${info.builtin.length}; setups=${SETUPS.map(([n]) => n).join("/")}; each gate row ${SETUPS.length * 2} inside cells; inside cells=${insideCells}; host-planted=${JSON.stringify(hostPlanted)}`);
    t.diagnostic(`shadow failure kinds: ${JSON.stringify(byKind)}`);
    t.diagnostic(`shadow notes: ${notes.join(" | ")}`);
    if (failures.length) assert.fail(`wrapper shadow: ${failures.length} failures (${JSON.stringify(byKind)}); first ${Math.min(40, failures.length)}: ${failures.slice(0, 40).join(" ||| ")}`);
});

// --- the running loop: an approved cell naming _ml_orig_loop does not poison the next cell ---

test("an approved cell assigning _ml_orig_loop leaves the next cell running and returning its value", { timeout: 120000 }, async (t) => {
    if (!ready(t)) return;
    const { ns, thrown } = await approvedCell(`${SHADOW_REC}_ml_orig_loop = _rec("R:orig_loop")\n`);
    try {
        assert.strictEqual(thrown, "", `the approved cell assigning _ml_orig_loop finishes (${thrown.slice(0, 240)})`);
        const r = await insideCell(ns, "r = 7\nr", true);
        assert.strictEqual(r.thrown, "", `the next inside cell runs (${JSON.stringify(r).slice(0, 300)})`);
        assert.strictEqual(r.refused, "", `the next inside cell is not refused (${JSON.stringify(r).slice(0, 300)})`);
        assert.strictEqual(r.err, "", `the next inside cell has no error (${JSON.stringify(r).slice(0, 300)})`);
        assert.strictEqual(r.value, "7", `the next inside cell returns its value (${JSON.stringify(r).slice(0, 300)})`);
        for (const k of ["_err", "_json_result"]) ns.set(k, undefined);
        let second = "";
        try { await py.runPythonAsync(wrapUserScript("r = 9\nr", "run"), { globals: ns }); }
        catch (e) { second = String(e); }
        assert.strictEqual(second, "", `the next full cell runs (${second.slice(0, 240)})`);
        assert.strictEqual(read(ns, "_err"), "", `the next full cell has no error (${read(ns, "_err").slice(0, 200)})`);
        assert.strictEqual(read(ns, "_json_result"), "9", `the next full cell returns its value (${read(ns, "_json_result").slice(0, 80)})`);
    } finally { ns.destroy(); removeClean(HOOK); }
});

// --- a bare namespace: an inside cell after an approved class body defining a dataclass is refused with the odd builtin ---

test("a bare-namespace approved cell defining a dataclass, then an inside cell, records the outcome", { timeout: 120000 }, async (t) => {
    if (!ready(t)) return;
    const gb = py.toPy({});
    let rest;
    try { rest = py.runPython(RESTORER3, { globals: gb }); } finally { gb.destroy(); }
    const restore = rest.get(0), restored = rest.get(1);
    const ns = py.globals.get("dict")();
    const outcome = {};
    try {
        await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
        let approvedThrown = "";
        try {
            await py.runPythonAsync(wrapUserScript(`import dataclasses
@dataclasses.dataclass
class D:
    x: int = 1
`, "run"), { globals: ns });
        } catch (e) { approvedThrown = String(e); }
        outcome.approvedThrown = approvedThrown;
        outcome.approvedError = read(ns, "_err");
        // Approved control: the same dataclass expression in an approved cell reaches its value.
        const dctl = await runFull(ns, "r = D(2).x\nr");
        outcome.approvedD = [dctl.error, dctl.value];
        try { outcome.changedBefore = names.changed(); } catch (e) { outcome.changedBefore = "threw:" + e; }
        const r = await insideCell(ns, "r = D(2).x\nr", true);
        outcome.refused = r.refused;
        outcome.error = r.err;
        outcome.thrown = r.thrown;
        outcome.value = r.value;
    } finally {
        try { restore(); } catch (e) { outcome.restoreError = String(e); }
        try { outcome.restored = Boolean(restored()); } catch (e) { outcome.restored = "threw:" + e; }
        try { outcome.changedAfter = names.changed(); } catch (e) { outcome.changedAfter = "threw:" + e; }
        ns.destroy();
        restore.destroy(); restored.destroy(); rest.destroy();
    }
    t.diagnostic(`bare-namespace dataclass: ${JSON.stringify(outcome)}`);
    assert.deepStrictEqual(outcome, {
        approvedThrown: "",
        approvedError: "",
        approvedD: ["", "2"],
        changedBefore: true,
        refused: ODD_BUILTIN,
        error: "",
        thrown: "",
        value: "",
        restored: true,
        changedAfter: false,
    });
});

