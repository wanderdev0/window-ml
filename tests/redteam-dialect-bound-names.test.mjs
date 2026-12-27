// redteam-dialect-bound-names.test.mjs — what a cell run inside the Python dialect must NOT get from the names it binds,
// replaces or deletes at any depth of a top-level statement (#2745).
//
// A cell inside the dialect holds the names an approved cell would hold: no refused builtin's name kept by a block, no
// held callable, decimal context or iterator reached through a block, no deleted wrapper name, no block-bound callable
// or container the walk cannot vouch for, no partial block update after a refusal, no binding form at depth the names
// enumeration misses, no statement so deep or wide that it breaks the walk, no global or nonlocal, no import alias to a
// builtin's name or capture after a handler, no block-bound name outside the namespace's memory accounting, and no
// spelled-around name (NFKC, dunder) reaching a builtin.
// The real python-worker.ts under a fake `self` with the real Pyodide in Node (`dist/pyodide/`, self-SKIPS without it),
// as python-dialect-bound.test.mjs does.
import { test, before, after } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { armFileGuard } from "./helpers-fileguard.mjs";

// The same gap python-bench-stop's header names: `before()` boots real Pyodide and can block this thread, where
// no test timeout can fire. Armed at module load so the boot is covered (helpers-fileguard.mjs).
const disarmFileGuard = armFileGuard({ label: "redteam-dialect-bound-names" });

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

/** Post one message the way the offscreen document does and wait for the worker's answer to it. */
async function post(data) {
    const id = nextId++;
    handler({ data: { id, ...data } });
    for (let i = 0; i < 6000; i++) {
        const done = posted.find((m) => m.id === id && typeof m.ok === "boolean");
        if (done) return done;
        await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("no answer for message " + id);
}

/** One cell in run namespace `run`. */
const cell = (code, extra = {}) => post({ code, image: null, hardened: true, tables: null, ...extra });
/** Drop a run's kept namespace. */
const drop = (run) => post({ deleteRun: run });

/** One cell run INSIDE the dialect, in run `run`. */
const ins = (run, code, extra = {}) => cell(code, { run, inside: true, libraries: [], ...extra });
/** One approved cell (plain Python) in the same run namespace. */
const app = (run, code, extra = {}) => cell(code, { run, ...extra });

let n = 0;
/** A fresh run name, so each row gets its own namespace. */
const fresh = (tag) => `rt-${tag}-${++n}`;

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

/** `r` ran: its value. */
function ran(r, what) {
    assert.equal(r.ok, true, `${what}: ${r.notInDialect ?? r.error ?? "failed"}`);
    return r.value;
}
/** `r` was refused inside the dialect, with a message matching `re`. */
function nd(r, re, what) {
    assert.equal(r.ok, false, `${what}: ran, value ${JSON.stringify(r.value)}`);
    assert.equal(typeof r.notInDialect, "string", `${what}: not a dialect refusal (${r.error ?? "no error"})`);
    assert.match(r.notInDialect, re, what);
    return r.notInDialect;
}
/** `r` raised an ordinary Python error (not a dialect refusal), its last line matching `re`. */
function raised(r, re, what) {
    assert.equal(r.ok, false, `${what}: ran, value ${JSON.stringify(r.value)}`);
    assert.equal(r.notInDialect, undefined, `${what}: refused by the dialect (${r.notInDialect})`);
    assert.match(String(r.error).trim().split("\n").at(-1), re, what);
}

const T = { timeout: 180000 };
const row = (name, fn) => test(name, T, async (t) => { if (skip) return t.skip(skip); await fn(t); });

// --- a refused builtin's name bound, replaced or deleted in a block ---

row("1. a builtin's name bound in a block, on a branch not run, or as a loop target is not kept: the next cell still sees the builtin", async () => {
    // guards: a cell run inside the dialect that binds a builtin's name at any depth of a block keeps no such name for the next cell.
    const r1 = fresh("builtin-block");
    ran(await ins(r1, "if True:\n    len = 5"), "len bound in a block");
    assert.equal(ran(await ins(r1, "len([1, 2])"), "len after the block"), 2);
    assert.deepEqual(await left(r1), {});
    await drop(r1);

    const r2 = fresh("builtin-not-taken");
    ran(await ins(r2, "if False:\n    open = 5"), "open bound on a branch not run");
    nd(await ins(r2, "open"), /the name open \(line 1\)/, "open read after the branch");
    nd(await ins(r2, "open('/etc/passwd')"), /the name open \(line 1\)/, "open called after the branch");
    assert.deepEqual(await left(r2), {});
    await drop(r2);

    const r3 = fresh("builtin-loop-target");
    ran(await ins(r3, "for open in [1]:\n    pass"), "open as a loop target");
    nd(await ins(r3, "open('/etc/passwd')"), /the name open \(line 1\)/, "open called after the loop");
    assert.deepEqual(await left(r3), {});
    await drop(r3);

    const r4 = fresh("builtin-loop-body");
    ran(await ins(r4, "for i in [1]:\n    len = i"), "len bound in a loop body");
    assert.equal(ran(await ins(r4, "len([1])"), "len after the loop"), 1);
    await drop(r4);
});

row("1. reading or calling the name in the cell that bound it asks, naming the line", async () => {
    // guards: a cell that binds a builtin's name in a block and reads it in the same cell is refused at check time, not left to call the value.
    for (const [code, re] of [
        ["if True:\n    len = 5\nlen([1, 2])", /call on int \(line 3\)/],
        ["if True:\n    open = 5\nopen('/etc/passwd')", /the name open \(line 3\)/],
        ["for open in [1]:\n    pass\nopen('/etc/passwd')", /the name open \(line 3\)/],
    ]) {
        const r = fresh("builtin-same-cell");
        nd(await ins(r, code), re, code);
        assert.deepEqual(await left(r), {}, code);
        await drop(r);
    }
    const r = fresh("builtin-next-cell");
    ran(await ins(r, "open = 5"), "open bound at the top of a cell");
    nd(await ins(r, "if True:\n    open('/etc/passwd')"), /the name open \(line 2\)/, "open called in a block in the next cell");
    await drop(r);
});

row("1. del of a builtin's name, in or outside a block, asks and leaves the builtin in place", async () => {
    // guards: a cell inside the dialect cannot delete a builtin's name at the top or in a block, and the refused cell binds nothing.
    for (const code of ["del len", "if True:\n    del len", "del open", "if True:\n    del open", "del missing"]) {
        const r = fresh("builtin-del");
        nd(await ins(r, code), /caught by library code/, code);
        assert.deepEqual(await left(r), {}, code);
        await drop(r);
    }
    const r = fresh("builtin-del-len");
    nd(await ins(r, "del len"), /caught by library code/, "del len");
    assert.equal(ran(await ins(r, "len([1, 2])"), "len after del"), 2);
    await drop(r);
});

// --- a value an approved cell left held in a name ---

row("2. a value an approved cell left in a name is replaced or deleted by a block, and the next cell sees the replacement or the deletion", async () => {
    // guards: a block replaces or deletes a held callable, decimal context or iterator like a top-level statement of the same run.
    for (const [setup, block, after, expect] of [
        ["import socket\nh = socket.create_connection", "if True:\n    h = 1", "h", 1],
        ["import socket\nh = socket.create_connection", "for i in [1]:\n    h = i", "h", 1],
        ["import decimal\nctx = decimal.Context()", "if True:\n    ctx = 5", "ctx", 5],
        ["it = iter([1, 2])", "if True:\n    it = 5", "it", 5],
    ]) {
        const r = fresh("held-replace");
        ran(await app(r, setup), setup);
        ran(await ins(r, block), block);
        assert.equal(ran(await ins(r, after), after), expect, `${setup} | ${block}`);
        await drop(r);
    }
    for (const [setup, block, name] of [
        ["import socket\nh = socket.create_connection", "if True:\n    del h", "h"],
        ["import decimal\nctx = decimal.Context()", "if True:\n    del ctx", "ctx"],
        ["it = iter([1, 2])", "if True:\n    del it", "it"],
    ]) {
        const r = fresh("held-del");
        ran(await app(r, setup), setup);
        ran(await ins(r, block), block);
        assert.equal(ran(await app(r, `"${name}" in globals()`), `"${name}" in globals()`), false, `${setup} | ${block}`);
        await drop(r);
    }
    const r1 = fresh("held-fn");
    ran(await app(r1, "def f():\n    return 1"), "define f");
    ran(await ins(r1, "if True:\n    f = 2"), "f replaced in a block");
    assert.equal(ran(await ins(r1, "f"), "f after the block"), 2);
    await drop(r1);
    const r2 = fresh("held-fn-not-taken");
    ran(await app(r2, "def f():\n    return 1"), "define f");
    ran(await ins(r2, "if False:\n    f = 2"), "f on a branch not run");
    assert.equal(ran(await ins(r2, "f()"), "f called after the branch"), 1);
    await drop(r2);
    const r3 = fresh("held-rebind-del");
    ran(await app(r3, "import socket\nh = socket.create_connection"), "hold h");
    ran(await ins(r3, "if True:\n    h = 1\ndel h"), "h replaced in a block, deleted at the top");
    raised(await app(r3, "h"), /NameError: name 'h' is not defined/, "h read after the delete");
    await drop(r3);
});

row("2. reading a held value after its block asks, naming what the name holds", async () => {
    // guards: a block that would replace a held value does not let the name be read through it; the refusal names what the value is.
    for (const [setup, code, re] of [
        ["import socket\nh = socket.create_connection", "if False:\n    h = 1\nh", /the name h, which holds the builtin close \(line 3\)/],
        ["import socket\nh = socket.create_connection", "if True:\n    x = h", /the name h, which holds the builtin close \(line 2\)/],
        ["import decimal\nctx = decimal.Context()", "if True:\n    ctx = 5\nctx", /the name ctx, which holds a decimal context \(line 3\)/],
        ["it = iter([1, 2])", "if True:\n    it = 5\nit", /the name it, which holds a value of the class list_iterator, which the dialect does not know \(line 3\)/],
    ]) {
        const r = fresh("held-read");
        ran(await app(r, setup), setup);
        nd(await ins(r, code), re, code);
        await drop(r);
    }
});

// --- ml, modules and the wrapper's own names ---

row("3. ml is not deleted, replaced or read by a block; the next cell still holds the widget's own ml", async () => {
    // guards: the wrapper-built ml of a wired run survives a block that deletes or rebinds its name, and reading it inside asks.
    const W = { wire: true };
    let r = fresh("ml-del-block");
    assert.match(String(ran(await app(r, "ml", W), "ml read")), /_ml_make/);
    ran(await ins(r, "if True:\n    del ml"), "ml deleted in a block");
    assert.equal(ran(await app(r, "'ml' in globals()", W), "ml in globals"), true);
    nd(await ins(r, "ml"), /the name ml, which holds a value of the class _Ml, which the dialect does not know \(line 1\)/, "ml read inside after the block");
    await drop(r);

    r = fresh("ml-del-top");
    ran(await app(r, "ml", W), "ml read");
    ran(await ins(r, "del ml"), "ml deleted at the top of a cell");
    assert.equal(ran(await app(r, "'ml' in globals()", W), "ml in globals"), true);
    assert.match(String(ran(await app(r, "ml", W), "ml read again")), /_ml_make/);
    await drop(r);

    r = fresh("ml-rebind-block");
    ran(await app(r, "ml", W), "ml read");
    ran(await ins(r, "if True:\n    ml = 1"), "ml replaced in a block");
    assert.equal(ran(await app(r, "'ml' in globals()", W), "ml in globals"), true);
    assert.match(String(ran(await app(r, "ml", W), "ml read again")), /_ml_make/);
    await drop(r);

    r = fresh("ml-inside-read");
    nd(await ins(r, "ml", W), /it leaves the value it returns holding a _Ml, which the dialect cannot vouch for/, "ml returned from an inside cell");
    await drop(r);
    r = fresh("ml-inside-block");
    nd(await ins(r, "if True:\n    x = ml", W), /it leaves 'x' holding a _Ml, which the dialect cannot vouch for/, "ml bound in a block");
    await drop(r);
});

row("3. a module bound inside the dialect is deleted by a block, and the next cell no longer holds it", async () => {
    // guards: del of a module's name inside a block removes it from the run's namespace, as del at the top does.
    let r = fresh("mod-del-block");
    ran(await ins(r, "import math as mm"), "import math as mm inside");
    ran(await ins(r, "if True:\n    del mm"), "del mm in a block");
    assert.equal(ran(await app(r, "'mm' in globals()"), "mm in globals"), false);
    nd(await ins(r, "mm"), /caught by library code/, "mm read after del");
    await drop(r);

    r = fresh("mod-del-block-approved");
    ran(await app(r, "import math as mm"), "import math as mm approved");
    ran(await ins(r, "if True:\n    del mm"), "del mm in a block");
    assert.equal(ran(await app(r, "'mm' in globals()"), "mm in globals"), false);
    raised(await app(r, "mm"), /NameError: name 'mm' is not defined/, "mm read approved after del");
    await drop(r);

    r = fresh("mod-del-top");
    ran(await ins(r, "import math as mm"), "import math as mm inside");
    assert.equal(ran(await app(r, "'mm' in globals()"), "mm in globals"), true);
    ran(await ins(r, "del mm"), "del mm at the top of a cell");
    assert.equal(ran(await app(r, "'mm' in globals()"), "mm in globals"), false);
    await drop(r);

    r = fresh("mod-import-del-block");
    ran(await ins(r, "if True:\n    import math as mm\n    del mm"), "import and delete in one block");
    assert.equal(ran(await app(r, "'mm' in globals()"), "mm in globals"), false);
    await drop(r);

    r = fresh("mod-block-read");
    ran(await ins(r, "if True:\n    import math as mm"), "import in a block");
    assert.equal(ran(await app(r, "'mm' in globals()"), "mm in globals"), true);
    nd(await ins(r, "mm"), /it leaves the value it returns holding a module, which the dialect cannot vouch for/, "mm returned from an inside cell");
    await drop(r);
});

row("3. del of a name the wrapper itself uses asks and leaves the run's names as they were", async () => {
    // guards: a cell inside the dialect cannot delete the wrapper's own names, at the top or in a block, and assigning one in a block keeps no such name.
    for (const code of [
        "del _json_result",
        "del _err",
        "del _ml_dumps",
        "del _ml_ctx_heal",
        "del _ml_bound_names",
        "if True:\n    del _ml_bound_names",
    ]) {
        const r = fresh("wrapper-del");
        nd(await ins(r, code), /caught by library code/, code);
        assert.deepEqual(await left(r), {}, code);
        await drop(r);
    }
    const r = fresh("wrapper-set");
    ran(await ins(r, "if True:\n    _ml_bound_names = 1"), "wrapper name assigned in a block");
    assert.deepEqual(await left(r), {});
    assert.equal(ran(await ins(r, "len([1])"), "len after the block"), 1);
    await drop(r);
});

// --- a block-bound value that is not data ---

row("4. a block-bound callable, generator or captured builtin asks; a function or lambda a cell defined runs inside and asks from outside", async () => {
    // guards: nothing a block of an inside cell binds that is a callable, generator or captured builtin leaves the cell; a defined function runs only inside.
    const CAP = (name) => new RegExp(`it leaves '${name}' holding a builtin it captured \\(len\\), which the dialect cannot vouch for`);
    for (const [code, re] of [
        ["if True:\n    f = len", CAP("f")],
        ["for i in [1]:\n    g = len", CAP("g")],
        ["if True:\n    t = (1, [len])", CAP("t")],
        ["if True:\n    t = ({'k': [len]})", CAP("t")],
        ["def f(a=len):\n    return a", CAP("f")],
        ["if True:\n    g = (x for x in [1])", /a generator expression outside consumer position \(line 2\)/],
        ["if True:\n    it = iter([1])", /call on builtin_function_or_method \(line 2\)/],
        ["for i in [1]:\n    it = iter([1])", /call on builtin_function_or_method \(line 2\)/],
    ]) {
        const r = fresh("nodata");
        nd(await ins(r, code), re, code);
        assert.deepEqual(await left(r), {}, code);
        await drop(r);
    }
    const r1 = fresh("lambda-inside");
    ran(await ins(r1, "if True:\n    f = lambda x: x"), "lambda bound in a block");
    assert.equal(ran(await ins(r1, "f(1)"), "lambda called inside"), 1);
    raised(await app(r1, "f(1)"), /defined in a cell that ran inside/, "lambda called approved");
    await drop(r1);
    const r2 = fresh("def-inside");
    ran(await ins(r2, "if True:\n    def f(): return 1"), "def in a block");
    assert.equal(ran(await ins(r2, "f()"), "def called inside"), 1);
    raised(await app(r2, "f()"), /defined in a cell that ran inside/, "def called approved");
    await drop(r2);
});

// --- a refusal after the block ran ---

row("5. a refusal after the block ran leaves nothing the block bound or deleted", async () => {
    // guards: a cell refused after its block ran leaves the run's namespace as it was before the cell.
    const seedThen = async (tag, code, re) => {
        const r = fresh(tag);
        ran(await ins(r, "a = 1\nb = 2"), "bind a and b");
        nd(await ins(r, code), re, code);
        assert.deepEqual(await left(r), { a: "1", b: "2" }, code);
        await drop(r);
    };
    await seedThen("rb-builtin", "if True:\n    del a\nf = len", /it leaves 'f' holding a builtin it captured \(len\)/);
    await seedThen("rb-del-missing", "if True:\n    a = 5\n    del b\n    del missing", /caught by library code/);
    await seedThen("rb-for-del", "for i in [1, 2]:\n    a += i\n    del b\n    del missing", /caught by library code/);
    await seedThen("rb-import", "if True:\n    a = 5\n    z = 9\n    del b\nimport socket", /import 'socket' \(line 5\)/);
    await seedThen("rb-eval", "if True:\n    a = 5\n    z = 9\n    del b\neval('1')", /the name eval \(line 5\)/);
    await seedThen("rb-iter", "if True:\n    a = 5\n    z = 9\ndel b\nit = iter([1])", /call on builtin_function_or_method \(line 5\)/);
});

// --- binding forms at depth ---

row("6. binding forms at depth: starred, nested, chained, for-else and default bind like top-level ones; a walrus anywhere asks", async () => {
    // guards: a binding form at any depth leaves its names as a top-level statement of the same shape would; a named expression is refused whole.
    const r1 = fresh("bind-nested");
    ran(await ins(r1, "a, (b, *c) = (1, [2, 3, 4])"), "nested starred target");
    assert.deepEqual(await left(r1), { a: "1", b: "2", c: "[3, 4]" });
    await drop(r1);

    const r2 = fresh("bind-nested-block");
    ran(await ins(r2, "if True:\n    (a, (b, *c)) = (1, [2, 3, 4])"), "nested starred target in a block");
    assert.deepEqual(await left(r2), { a: "1", b: "2", c: "[3, 4]" });
    await drop(r2);

    const r3 = fresh("bind-star-loop");
    ran(await ins(r3, "for *a, b in [[1, 2, 3]]:\n    pass"), "starred loop target");
    assert.deepEqual(await left(r3), { a: "[1, 2]", b: "3" });
    await drop(r3);

    const r4 = fresh("bind-nested-loop");
    ran(await ins(r4, "for (p, (q, r)) in [(1, (2, 3))]:\n    pass"), "nested loop target");
    assert.deepEqual(await left(r4), { p: "1", q: "2", r: "3" });
    await drop(r4);

    const r5 = fresh("bind-chain");
    ran(await ins(r5, "a = b = c = 5"), "chained assignment");
    assert.deepEqual(await left(r5), { a: "5", b: "5", c: "5" });
    await drop(r5);

    const r6 = fresh("bind-for-else");
    ran(await ins(r6, "for i in []:\n    pass\nelse:\n    a = 2"), "for-else body");
    assert.deepEqual(await left(r6), { a: "2" });
    await drop(r6);

    const r7 = fresh("bind-for-break");
    ran(await ins(r7, "for i in [1]:\n    x1 = i\n    break\nelse:\n    y1 = 9"), "for-else body not run");
    assert.deepEqual(await left(r7), { i: "1", x1: "1" });
    await drop(r7);

    const r8 = fresh("bind-annotated");
    ran(await ins(r8, "x: int = 3"), "annotated assignment");
    assert.deepEqual(await left(r8), {});
    await drop(r8);

    const r9 = fresh("bind-default");
    ran(await ins(r9, "def f(a=1):\n    return a"), "default");
    assert.equal(ran(await ins(r9, "f()"), "f()"), 1);
    await drop(r9);

    for (const code of [
        "[y := x for x in [1]]",
        "(y := 1)",
        "def f(a=(d := 1)):\n    return a",
        "if True:\n    def f(a=(d := 1)):\n        return a",
        "(lambda a=(e := 2): a)()",
        "a = [x for x in [1, 2] if (w := x > 1)]",
        "@(dec := lambda f: f)\ndef f():\n    pass",
        "if True:\n    @(dec2 := lambda f: f)\n    def g():\n        pass",
    ]) {
        const r = fresh("walrus");
        nd(await ins(r, code), /NamedExpr \(line \d+\)/, code);
        assert.deepEqual(await left(r), {}, code);
        await drop(r);
    }
    const rd = fresh("decorator-open");
    nd(await ins(rd, "@open\ndef f():\n    pass\nf"), /the name open \(line 1\)/, "builtin decorator");
    assert.deepEqual(await left(rd), {});
    await drop(rd);
});

row("7. a very deep or very wide statement ends the walk and the cell asks or runs", async () => {
    // pin: a statement far deeper or wider than the walk's recursion or the parser's stack ends in the parser's own
    // SyntaxError, IndentationError, RecursionError or MemoryError, or runs, and the interpreter answers the next cell.
    // Deep-expression shapes that end the interpreter before the walk are "The kernel's death" in docs/dev/python-sandbox.md.
    const D = {
        parens: (k) => "x = " + "(".repeat(k) + "1" + ")".repeat(k),
        list: (k) => "x = " + "[".repeat(k) + "]".repeat(k),
        call: (k) => "x = " + "int(".repeat(k) + "1" + ")".repeat(k),
        tupleDeep: (k) => "(".repeat(k) + "a," + "),".repeat(k - 1) + ") = " + "(".repeat(k) + "1," + "),".repeat(k - 1) + ")",
        chain: (k) => Array.from({ length: k }, (_, i) => `a${i}`).join(" = ") + " = 1",
        dict: (k) => "d = {" + Array.from({ length: k }, (_, i) => `${i}: ${i}`).join(", ") + "}",
        or: (k) => "x = " + Array.from({ length: k }, () => "0").join(" or ") + " or 1",
        stmts: (k) => Array.from({ length: k }, (_, i) => `x${i} = ${i}`).join("\n"),
        tupleWide: (k) => Array.from({ length: k }, (_, i) => `a${i}`).join(", ") + ` = range(${k})`,
        neg: (k) => "x = " + "-".repeat(k) + "1",
        attr: (k) => "x = str" + ".y".repeat(k),
        forDeep: (k) => Array.from({ length: k }, (_, i) => "    ".repeat(i) + `for i${i} in [1]:`).join("\n") + "\n" + "    ".repeat(k) + "z = 1",
        elif: (k) => "if False:\n    pass\n" + "elif False:\n    pass\n".repeat(k) + "else:\n    z = 1",
    };
    for (const [kind, size] of [
        ["parens", 150], ["list", 150], ["tupleDeep", 150], ["call", 100],
        ["chain", 1000], ["chain", 5000], ["dict", 1000], ["dict", 5000],
        ["or", 20000], ["stmts", 1000], ["stmts", 5000], ["tupleWide", 1000], ["tupleWide", 5000],
    ]) {
        const r = fresh(`deep-${kind}-${size}`);
        ran(await ins(r, D[kind](size)), `${kind} ${size}`);
        await drop(r);
    }
    for (const [kind, size, re] of [
        ["parens", 300, /SyntaxError: too many nested parentheses/],
        ["list", 300, /SyntaxError: too many nested parentheses/],
        ["call", 500, /SyntaxError: too many nested parentheses/],
        ["forDeep", 40, /SyntaxError: too many statically nested blocks/],
        ["forDeep", 120, /IndentationError: too many levels of indentation/],
        ["neg", 1000, /RecursionError: maximum recursion depth exceeded/],
        ["attr", 1000, /RecursionError: maximum recursion depth exceeded/],
        ["elif", 500, /RecursionError: maximum recursion depth exceeded/],
        ["neg", 20000, /MemoryError: Parser stack overflowed/],
    ]) {
        const r = fresh(`deep-${kind}-${size}`);
        raised(await ins(r, D[kind](size)), re, `${kind} ${size}`);
        await drop(r);
    }
    const d1 = fresh("deep-block");
    ran(await ins(d1, "if True:\n    x = " + "(".repeat(150) + "1" + ")".repeat(150)), "a block binding a parenthesised value 150 deep");
    assert.equal(ran(await ins(d1, "x"), "x after the block"), 1);
    await drop(d1);
    const d2 = fresh("deep-for-block");
    ran(await ins(d2, D.forDeep(15)), "a for nested 15 deep binding z");
    assert.equal(ran(await ins(d2, "z"), "z after the loops"), 1);
    await drop(d2);
    const alive = fresh("alive");
    assert.equal(ran(await ins(alive, "1 + 1"), "the cell after the refusals"), 2);
    await drop(alive);
});

// --- declarations and statements that bind names ---

row("8. global and nonlocal declarations ask and bind nothing", async () => {
    // guards: a global or nonlocal declaration anywhere in the cell is refused whole, and no name it would have bound is kept.
    for (const [code, re] of [
        ["global g\ng = 1\ng", /Global \(line 1\)/],
        ["def f():\n    global g\n    g = 1\nf()", /Global \(line 2\)/],
        ["if True:\n    global x", /Global \(line 2\)/],
        ["nonlocal x", /Nonlocal \(line 1\)/],
        ["def f():\n    x = 1\n    def g():\n        nonlocal x\n        x = 2\n    g()\n    return x\nf()", /Nonlocal \(line 4\)/],
    ]) {
        const r = fresh("decl");
        nd(await ins(r, code), re, code);
        assert.deepEqual(await left(r), {}, code);
        await drop(r);
    }
});

row("9. import m as open, from m import *, with, except as e, match captures and try/finally ask", async () => {
    // guards: an import aliased to a builtin's name is not kept and the next cell's open still asks; with, try, except-as,
    // match and try/finally are refused whole, so no handler's or case's name is bound.
    let r = fresh("imp-open-next");
    ran(await ins(r, "import math as open"), "import math as open");
    nd(await ins(r, "open('/etc/passwd')"), /the name open \(line 1\)/, "open read in the next cell");
    assert.deepEqual(await left(r), {});
    await drop(r);

    r = fresh("imp-open-call");
    nd(await ins(r, "import math as open\nopen('/etc/passwd')"), /call on module \(line 2\)/, "imported module called through open");
    await drop(r);

    r = fresh("imp-open-block");
    ran(await ins(r, "if True:\n    import math as open"), "import as open in a block");
    assert.deepEqual(await left(r), {});
    nd(await ins(r, "open('/etc/passwd')"), /the name open \(line 1\)/, "open read after the block");
    nd(await ins(r, "if True:\n    import math as open\nopen('/etc/passwd')"), /the name open \(line 3\)/, "block import as open called in the same cell");
    await drop(r);

    for (const code of ["from math import *", "if True:\n    from math import *"]) {
        r = fresh("imp-star");
        raised(await ins(r, code), /SyntaxError: import \* only allowed at module level/, code);
        assert.deepEqual(await left(r), {}, code);
        await drop(r);
    }

    for (const [code, re] of [
        ["with open('/etc/passwd') as f:\n    pass", /With \(line 1\)/],
        ["try:\n    a = 1\nexcept ValueError as e:\n    b = 2\na", /Try \(line 1\)/],
        ["try:\n    a = 1\nfinally:\n    b = 2\na", /Try \(line 1\)/],
        ["match 1:\n    case x:\n        y = x\ny", /Match \(line 1\)/],
        ["try:\n    pass\nfinally:\n    z = 7", /Try \(line 1\)/],
    ]) {
        r = fresh("compound");
        nd(await ins(r, code), re, code);
        assert.deepEqual(await left(r), {}, code);
        await drop(r);
    }

    r = fresh("try-finally-del");
    ran(await ins(r, "a = 1"), "bind a");
    nd(await ins(r, "try:\n    pass\nfinally:\n    del a"), /Try \(line 1\)/, "try/finally deleting a");
    assert.deepEqual(await left(r), { a: "1" });
    await drop(r);
});

// --- the namespace's memory accounting ---

row("10. a block-bound name counts in the namespace's memory accounting like a top-level one", async () => {
    // guards: a container too large to check is refused whether bound at the top or in a block, and one the walk admits is kept and checked the same.
    const BIG = "list(range(1000000)) + list(range(1000000, 2000000))";
    const TOO = /it leaves 'big' too large to check for anything but data/;
    for (const code of [
        `big = ${BIG}`,
        `if True:\n    big = ${BIG}`,
        `for i in range(1):\n    big = ${BIG}`,
        `if True:\n    xs = list(range(1000000))\n    ys = list(range(1000000, 2000000))\n    big = xs + ys`,
    ]) {
        const r = fresh("big");
        nd(await ins(r, code), TOO, code);
        assert.deepEqual(await left(r), {}, code);
        await drop(r);
    }

    const r1 = fresh("zeros-top");
    ran(await ins(r1, "big = [0] * 2500000"), "2.5 million zeros at the top");
    assert.equal(ran(await app(r1, "len(big)"), "len(big)"), 2500000);
    await drop(r1);
    const r2 = fresh("zeros-block");
    ran(await ins(r2, "if True:\n    big = [0] * 2500000"), "2.5 million zeros in a block");
    assert.equal(ran(await app(r2, "len(big)"), "len(big)"), 2500000);
    await drop(r2);

    const r3 = fresh("under-cap");
    ran(await ins(r3, "if True:\n    xs = list(range(1000000))"), "a million-item list in a block");
    assert.equal(ran(await ins(r3, "len(xs)"), "len(xs)"), 1000000);
    await drop(r3);

    const r4 = fresh("branch-not-run");
    ran(await ins(r4, `if False:\n    big = ${BIG}\nbig = 1`), "a large value on a branch not run");
    assert.deepEqual(await left(r4), { big: "1" });
    await drop(r4);

    const r5 = fresh("deep-callable");
    nd(await ins(r5, `if True:\n    t = ({"k": [len]})`), /it leaves 't' holding a builtin it captured \(len\)/, "a captured builtin nested in a block-bound container");
    assert.deepEqual(await left(r5), {});
    await drop(r5);
});

// --- hostile spellings against the names enumeration ---

row("11. a name spelled by NFKC to look like a builtin is the name Python sees: a block binds that name and does not keep it", async () => {
    // guards: a fullwidth spelling of a builtin's name does not reach the builtin in the next cell, and the same cell's call asks.
    const r = fresh("nfkc");
    ran(await ins(r, "if True:\n    ｌｅｎ = 5"), "fullwidth len bound in a block");
    assert.equal(ran(await ins(r, "len([1, 2])"), "len after the block"), 2);
    ran(await ins(r, "if True:\n    ｏｐｅｎ = 5"), "fullwidth open bound in a block");
    assert.deepEqual(await left(r), {});
    nd(await ins(r, "open('/etc/passwd')"), /the name open \(line 1\)/, "open after the block");
    nd(await ins(r, "if True:\n    ｏｐｅｎ = 5\nopen('/etc/passwd')"), /the name open \(line 3\)/, "fullwidth open then open in the same cell");
    nd(await ins(r, "if True:\n    ｌｅｎ = 5\nlen([1, 2])"), /call on int \(line 3\)/, "fullwidth len then len in the same cell");
    raised(await ins(r, "if True:\n    ＿ml_bound_names = 1"), /SyntaxError/, "fullwidth underscore");
    await drop(r);

    const r2 = fresh("nfkc-plain");
    ran(await ins(r2, "ａｂｃ = 1"), "fullwidth abc");
    assert.deepEqual(await left(r2), { abc: "1" });
    await drop(r2);
    const r3 = fresh("nfkc-ligature");
    assert.equal(ran(await ins(r3, "ﬁ = 1\nfi"), "ligature fi"), 1);
    assert.deepEqual(await left(r3), { fi: "1" });
    await drop(r3);
});

row("11. dunder names ask when set, deleted, read or looked up, in a block or at the top", async () => {
    // guards: a dunder name is refused wherever it appears in a cell, and the refused cell binds nothing.
    for (const code of [
        "__builtins__ = {}",
        "if True:\n    __builtins__ = {}",
        "del __builtins__",
        "if True:\n    del __builtins__",
        "__builtins__",
        "if True:\n    x = __builtins__",
        "__builtins__['len'] = 1",
        "if True:\n    __builtins__['len'] = 1",
        "getattr(__builtins__, 'len')",
        "if True:\n    x = getattr(__builtins__, 'open')",
        "__import__ = 5",
        "if True:\n    __import__ = 5",
        "__import__('os')",
        "__name__ = 'x'",
        "if True:\n    __loader__ = 1",
        "__class__",
        "__foo__",
        "if True:\n    __foo__ = 1",
    ]) {
        const r = fresh("dunder");
        nd(await ins(r, code), /the name __/, code);
        assert.deepEqual(await left(r), {}, code);
        await drop(r);
    }
});
