// python-dialect-bound.test.mjs — the names a cell inside the Python dialect keeps, updates and deletes: the same as after
// approval, for a name bound at any depth of a top-level statement (#2745).
//
// The real python-worker.ts under a fake `self` with the real Pyodide in Node (`dist/pyodide/`, self-SKIPS without it).
import { test, before, after } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { armFileGuard } from "./helpers-fileguard.mjs";

// The same gap python-bench-stop's header names: `before()` boots real Pyodide and can block this thread, where
// no test timeout can fire. Armed at module load so the boot is covered (helpers-fileguard.mjs).
const disarmFileGuard = armFileGuard({ label: "python-dialect-bound" });

const DIST = path.resolve(import.meta.dirname, "../dist");
const hasPyodide = fs.existsSync(path.join(DIST, "pyodide", "pyodide.mjs"));
const skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

let shim = null;
const posted = [];
let handler = null;
let nextId = 1;

before(async () => {
    if (!hasPyodide) return;
    // Pyodide in Node wants a filesystem path where the worker hands it a URL, so the worker is pointed at a stand-in
    // `pyodide/pyodide.mjs` that forwards to the real one with the path (nothing else about the runtime is faked).
    shim = fs.mkdtempSync(path.join(os.tmpdir(), "wml-worker-"));
    fs.mkdirSync(path.join(shim, "pyodide"));
    fs.writeFileSync(path.join(shim, "pyodide", "pyodide.mjs"),
        `import { loadPyodide as real } from ${JSON.stringify(pathToFileURL(path.join(DIST, "pyodide", "pyodide.mjs")).href)};\n` +
        `export const loadPyodide = (o) => real({ ...o, indexURL: ${JSON.stringify(path.join(DIST, "pyodide") + "/")}, packageBaseUrl: ${JSON.stringify(path.join(DIST, "pyodide") + "/")} });\n`);
    // Inherits the realm's intrinsics: the TypeScript loader reads them off `self` when it compiles the worker's imports.
    globalThis.self = Object.assign(Object.create(globalThis), {
        name: "readonly",
        location: { href: pathToFileURL(shim + "/").href },
        postMessage: (m) => { posted.push(m); },
        addEventListener: (type, fn) => { if (type === "message") handler = fn; },
    });
    await import("../src/python/python-worker.ts");
}, { timeout: 180000 });

after(() => {
    disarmFileGuard();
    if (shim) fs.rmSync(shim, { recursive: true, force: true });
});

/** Post one cell the way the offscreen document does and wait for the worker's answer to it. */
async function cell(code, extra = {}) {
    const id = nextId++;
    handler({ data: { id, code, image: null, hardened: true, tables: null, ...extra } });
    for (let i = 0; i < 6000; i++) {
        const done = posted.find((m) => m.id === id && typeof m.ok === "boolean");
        if (done) return done;
        await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("no answer for cell " + id);
}

const T = { skip, timeout: 180000 };
let n = 0;

let prelude = null;   // what a run's namespace holds before any cell: the harness's names
/** The run's own names and their values, read by a later approved cell. */
async function left(run) {
    prelude ??= new Set(Object.keys(await all(`prelude${++n}`)));
    return Object.fromEntries(Object.entries(await all(run)).filter(([k]) => !prelude.has(k)));
}
async function all(run) {
    const r = await cell("{k: repr(v) for k, v in sorted(globals().items()) if k[:1] != '_'}", { run });
    assert.equal(r.ok, true, r.error);
    return Object.fromEntries(Object.entries(r.value).map(([k, v]) => [k, v.replace(/ at 0x[0-9a-f]+/, "")]));
}

/** Run the cells in a fresh run, inside or approved: how each ended, and the names left after the last. */
async function play(cells, inside) {
    const run = `bound${++n}`, ends = [];
    for (const c of cells) {
        const r = await cell(c, { run, ...(inside ? { inside: true, libraries: [] } : {}) });
        assert.equal(r.notInDialect, undefined, `${c}: ${r.notInDialect}`);
        ends.push(r.ok ? JSON.stringify(r.value) : String(r.error).trim().split("\n").at(-1));
    }
    return { ends, names: await left(run) };
}

// --- every statement that binds, against Python's own compiler ---

/** One source or more for every statement class of Python's `ast`, and for the expressions that bind. */
const STATEMENTS = {
    FunctionDef: ["def f(a, b=(c := 1), *d, e=(g := 2), **h) -> int:\n    j = 1\n    global k\n    k = 2", "@(dec := print)\ndef f(): pass", "def f[T](a: T): pass"],
    AsyncFunctionDef: ["async def f(a=(b := 1)):\n    c = 1"],
    ClassDef: ["class A((B := object), metaclass=(M := type)):\n    x = 1\n    def y(self): z = 1", "class A[T]: pass"],
    Return: ["return_ = 1"], Delete: ["del a", "del a, (b, c)", "del a.b, c[0]"],
    Assign: ["a = b = 1", "a, (b, *c) = d", "a.b = c[0] = 1", "a[(b := 1)] = 2", "a = [b for b in c]", "a = lambda b=(c := 1): (d := 2)"],
    TypeAlias: [], AugAssign: ["a += 1", "a.b += 1"], AnnAssign: ["a: int = (b := 1)"],
    For: ["for a in b:\n    c = 1\nelse:\n    d = 1", "for a, (b, c) in d:\n    for e in f:\n        g = 1", "for a.b in c: pass"],
    AsyncFor: [], While: ["while (a := 1):\n    b = 1\nelse:\n    c = 1"],
    If: ["if a:\n    b = 1\nelif c:\n    d = 1\nelse:\n    import e\n    del f\n    def g(): h = 1"],
    With: ["with a as b, c as (d, e):\n    f = 1", "with a: pass"], AsyncWith: [],
    Match: ["match a:\n    case [b, *c]: d = 1\n    case {'k': e, **f}: pass\n    case int(g) | str(g): pass\n    case A(x=h) as i if (j := 1): pass\n    case _: k = 1"],
    Raise: ["raise (a := ValueError) from (b := None)"], Assert: ["assert (a := 1), (b := 2)"],
    Try: ["try:\n    a = 1\nexcept (b := ValueError) as c:\n    d = 1\nexcept TypeError:\n    e = 1\nelse:\n    f = 1\nfinally:\n    g = 1"],
    TryStar: ["try:\n    a = 1\nexcept* ValueError as b:\n    c = 1"],
    Import: ["import a.b.c, d as e, f.g as h"], ImportFrom: ["from a import b, c as d", "from . import e"],
    Global: [], Nonlocal: [], Expr: ["(a := 1)", "[(a := b) for b in c if (d := b)]", "{b: [(e := x) for x in b] for b in c}", "f((a := 1), *[(b := 2)])", "(lambda: (z := 1))()", "f'{(a := 1)}'"],
    Pass: ["pass"], Break: [], Continue: [],
};
/** The classes with no source above, each with why. */
const NO_SOURCE = {
    TypeAlias: "a type statement: not in the dialect", AsyncFor: "only inside an async def, whose body is its own scope", AsyncWith: "the same as AsyncFor",
    Global: "refused at the check", Nonlocal: "a syntax error at the top level", Break: "binds nothing", Continue: "binds nothing",
};

test("ENUMERATED: for every statement kind, the names bound are those Python's own compiler stores or deletes in a module", T, async () => {
    const { DIALECT_BOUND } = await import("../src/python/python-dialect-bound.ts");
    const r = await cell(`${DIALECT_BOUND}
import ast, dis, json
bound = _ml_bound_names(ast)
kinds = sorted(c.__name__ for c in ast.stmt.__subclasses__())
rows = []
for kind, sources in json.loads(${JSON.stringify(JSON.stringify(STATEMENTS))}).items():
    for src in sources:
        stmt, = ast.parse(src).body
        ops = dis.get_instructions(compile(src, "<t>", "exec"))
        want = sorted({i.argval for i in ops if i.opname in ("STORE_NAME", "DELETE_NAME", "STORE_GLOBAL") and i.argval[:2] != "__"})
        rows.append([kind, src, sorted(x.id for x in bound(stmt)), want])
[kinds, rows]`, { run: `oracle${++n}` });
    assert.equal(r.ok, true, r.error);
    const [kinds, rows] = r.value;
    assert.deepEqual(Object.keys(STATEMENTS).sort(), kinds, "Python gained or lost a statement kind: give it a source or a reason");
    assert.deepEqual(Object.entries(STATEMENTS).filter(([, s]) => !s.length).map(([k]) => k).sort(), Object.keys(NO_SOURCE).sort());
    assert.ok(rows.length > 35);
    for (const [kind, src, got, want] of rows) {
        // `x: int = 1` keeps today's rule: the fork cannot declare an annotated name global.
        assert.deepEqual(got, kind === "AnnAssign" ? want.filter((k) => k !== "a") : want, `${kind}: ${src}`);
    }
});

// --- inside keeps what approval keeps ---

/** Runs of cells that stay inside the dialect, by what they are about. */
const RUNS = {
    "a new name from a loop body": ["for i in [1, 2]:\n    t = i\nt", "[i, t]"],
    "an existing name set in an if": ["best = 1", "if True:\n    best = 99\nbest", "best"],
    "an existing name updated in a loop": ["total = 0", "for k in [1, 2]:\n    total += k\ntotal", "total"],
    "else branches": ["if False:\n    a = 1\nelse:\n    b = 2\nfor i in []:\n    c = 1\nelse:\n    d = 3\n[b, d]", "[b, d]"],
    "a branch not taken and a loop with no pass keep the old value": ["a = 1\nb = 2", "if False:\n    a = 5\nfor i in []:\n    b = 6\n[a, b]", "[a, b]"],
    "a branch not taken makes no name": ["if False:\n    z = 1"],
    "nested blocks": ["for i in [1, 2]:\n    if i > 1:\n        for j in [5]:\n            deep = i * j\ndeep", "[i, j, deep]"],
    "unpacking in a block": ["for p in [(1, [2, 3])]:\n    a, (b, *c) = p\n[a, b, c]", "[a, b, c]"],
    "an import in a block": ["if True:\n    import numpy as m\n    from numpy import array as arr\nint(m.sum(arr([1, 2])))", "int(m.sum(arr([4])))"],
    "a def in a block": ["if True:\n    def twice(x):\n        inner = x * 2\n        return inner\ntwice(2)", "twice(3)"],
    "a name set before the break": ["for i in [1, 2, 3]:\n    if i == 2:\n        hit = i\n        break\nhit", "[i, hit]"],
    "del at the top level": ["a = [1]\nb = [2]", "del b", "a"],
    "del of several names, and set again": ["a = 1\nb = 2\nc = 3", "del a, (b, c)\nc = 4\nc", "c"],
    "del in a block": ["a = 1\nb = 2", "for i in [1]:\n    del a\nif False:\n    del b\nb"],
    "del of a name the cell set": ["t = 1\ndel t"],
    "a comprehension's own name is not kept": ["x = 1", "if True:\n    y = [x for x in [7, 8]]\ny", "[x, y]"],
    "a def's own name is not kept": ["def f():\n    own = 1\n    for own2 in [1]:\n        pass\n    return own\nf()"],
    "a name read before the block that sets it": ["v = 1", "w = v\nif True:\n    v = 2\n[w, v]", "[w, v]"],
};

for (const [about, cells] of Object.entries(RUNS)) {
    test(`inside and approved leave the same names: ${about}`, T, async () => {
        const inside = await play(cells, true), approved = await play(cells, false);
        assert.deepEqual(inside.names, approved.names);
        assert.deepEqual(inside.ends, approved.ends);
    });
}

// pin: an inside cell that raises keeps no name, at the top level or in a block; after approval it keeps those set before
// the error. A difference of its own, older than this rule.
test("an inside cell that raises keeps none of its names, bound in a block or not", T, async () => {
    for (const code of ["a = 10\n[][1]", "for i in [1]:\n    a = 10\n    [][1]", "del a\n[][1]"]) {
        const run = `raise${++n}`;
        await cell("a = 1", { run, inside: true, libraries: [] });
        const r = await cell(code, { run, inside: true, libraries: [] });
        assert.match(String(r.error), /IndexError/);
        assert.deepEqual(await left(run), { a: "1" }, code);
    }
});

// --- what a block-bound name may hold ---

test("a value that is not data asks when a block binds it, as at the top level", T, async () => {
    for (const code of ["it = iter([1])", "if True:\n    it = iter([1])", "for i in [1]:\n    it = iter([1])"]) {
        const r = await cell(code, { run: `data${++n}`, inside: true, libraries: [] });
        assert.match(String(r.notInDialect), /^not in dialect: /, code);
    }
});

test("a refused cell leaves a block-bound and a deleted name as they were", T, async () => {
    const run = `ref${++n}`;
    await cell("a = 1\nb = 2", { run, inside: true, libraries: [] });
    const r = await cell("if True:\n    a = 5\ndel b\neval('1')", { run, inside: true, libraries: [] });
    assert.ok(r.notInDialect);
    const late = await cell("if True:\n    a = 5\ndel b\nit = iter([1])", { run, inside: true, libraries: [] });
    assert.ok(late.notInDialect, "refused only after it ran to its end");
    assert.deepEqual(await left(run), { a: "1", b: "2" });
});

test("a name an approved cell left holding a callable asks when a block of the cell sets it, whatever the branch", T, async () => {
    const run = `held${++n}`;
    await cell("import socket\nh = socket.create_connection", { run });
    const r = await cell("if False:\n    h = 1\nh", { run, inside: true, libraries: [] });
    assert.match(String(r.notInDialect), /the name h, which/);
});
