// python-putback.test.mjs — a refused inside cell's working directory and environment never reach the next cell, whatever interrupts the put-back.
//
// A refused inside cell (NotInDialect at run time, or a binding that is not data) has its cwd and os.environ put back
// so that its approved rerun, and any next cell, start from what was there. These rows cut that at EVERY line and every
// occurrence of a line, from the refusal to the _put_back() call and inside _put_back (a sys.monitoring LINE callback
// raising KeyboardInterrupt, the lines recorded from an uncut run, never sampled), then read what the next full cell
// and the next inside cell see: the cwd, each environ key the cell touched, sys.path, and as the control the decimal
// context (python-ctx-slot.test.mjs). What the put-back does not cover, by design, has its own rows. Self-SKIPS without
// the fork core in dist/pyodide, as python-ctx-slot does.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserSetup, wrapUserScript } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
const NODES = JSON.parse(FILES["whitelist.json"]).nodes;
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));

let py = null, ns = null, hook = null;
let skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

// The test's own monitoring tool, in a dict of its own. Armed when _ml_inside_run starts (before run_cell, under which a
// callback's own reads would be gated), or when `fn` itself starts (the wrapper's heal, before any of the cell's code):
// LINE events go on for `fn`'s code, that function's own or a nested function's from its constants, and PY_START goes off. "record" lists the lines run; "raise" raises KeyboardInterrupt at the
// hit-th run of `line`.
const HOOK = /* python */ `
import sys
M = sys.monitoring
T = 5
H = {}
def _start(code, off):
    if H and code.co_name in ("_ml_inside_run", H["fn"]):
        M.set_events(T, 0)
        if H["fn"] == code.co_name:
            M.set_local_events(T, code, M.events.LINE)
        for k in code.co_consts:
            if type(k) is type(code) and k.co_name == H["fn"]:
                M.set_local_events(T, k, M.events.LINE)
def _line(code, ln):
    h = H
    if not h or code.co_name != h["fn"]:
        return
    if h["fire"] == "record":
        h["lines"].append(ln)
        return
    if ln == h["line"]:
        h["n"] += 1
        if h["n"] == h["hit"] + 1:
            h["fired"] = True
            M.set_local_events(T, code, 0)
            raise KeyboardInterrupt
def arm(fn, fire, line=0, hit=0):
    H.clear()
    H.update(fn=fn, fire=fire, line=line, hit=hit, n=0, fired=False, lines=[])
    if M.get_tool(T) is None:
        M.use_tool_id(T, "putback test")
        M.register_callback(T, M.events.PY_START, _start)
        M.register_callback(T, M.events.LINE, _line)
    M.set_events(T, M.events.PY_START)
def disarm():
    out = dict(H)
    H.clear()
    if M.get_tool(T) is not None:
        M.set_events(T, 0)
        M.free_tool_id(T)
    return [out["fired"], out["lines"]] if out else [False, []]
`;

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) { skip = "dist/pyodide is the stock core, not the restricted-mode fork"; return; }
    await startPackages(py);
    assert.strictEqual(String(await py.runPythonAsync(dialectSetup(FILES))), "");
    hook = py.globals.get("dict")();
    py.runPython(HOOK, { globals: hook });
    ns = py.globals.get("dict")();
    py.runPython(`import decimal\ndecimal.getcontext()`, { globals: ns });
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
}, { timeout: 240000 });

/** One cell, inside the dialect or (full) on the full path: refused, an error (the wrapper's, or one that left it), or its value. */
async function cell(code, full = false) {
    for (const k of ["_ml_not_in_dialect", "_err", "_json_result"]) ns.set(k, undefined);
    try {
        await py.runPythonAsync(wrapUserScript(code, "run", full ? null : { nodes: NODES }), { globals: ns });
    } catch (e) {
        return { error: String(e?.message ?? e), escaped: true };
    }
    const refused = ns.get("_ml_not_in_dialect");
    if (refused) return { refused: String(refused) };
    const err = ns.get("_err");
    if (err) return { error: String(err) };
    return { value: ns.get("_json_result") };
}
const arm = (fn, fire, line = 0, hit = 0) => hook.get("arm")(fn, fire, line, hit);
const disarm = () => { const r = hook.get("disarm")(); const out = r.toJs(); r.destroy(); return { fired: out[0], lines: [...out[1]] }; };

const KEYS = ["ADDED", "CHANGED", "DROPPED", "KEEP"];
const STOCK_TRAPS = ["DivisionByZero", "InvalidOperation", "Overflow"];
/** What every next cell must read: the state before the refused cell. */
const BASE = { cwd: "/home/pyodide", env: { ADDED: null, CHANGED: "orig", DROPPED: "d", KEEP: "k" }, pathSame: true, flags: [], traps: STOCK_TRAPS };
const SETUP = `import os, sys, decimal
os.makedirs("/home/pyodide", exist_ok=True)
os.chdir("/home/pyodide")
os.environ.pop("ADDED", None)
os.environ.update(CHANGED="orig", DROPPED="d", KEEP="k")
c = decimal.getcontext()
c.clear_flags()
for s in list(c.traps):
    c.traps[s] = s in (decimal.InvalidOperation, decimal.DivisionByZero, decimal.Overflow)
if "_t_base_path" not in globals():
    _t_base_path = list(sys.path)
sys.path[:] = _t_base_path
1`;
const READ_FULL = `import os, sys, decimal, json
c = decimal.getcontext()
json.dumps([os.getcwd(), {k: os.environ.get(k) for k in ${JSON.stringify(KEYS)}}, sys.path == _t_base_path, sorted(s.__name__ for s in c.flags if c.flags[s]), sorted(s.__name__ for s in c.traps if c.traps[s])])`;
const READ_INSIDE = `import os\n[os.getcwd(), ${KEYS.map((k) => `os.environ.get("${k}")`).join(", ")}]`;
/** The refused cell's writes: decimal arithmetic (the control), the cwd, one key added, one changed, one removed. */
const WRITES = `from decimal import Decimal
x = str(Decimal(1) / Decimal(3))
import os
os.chdir("/tmp")
os.environ.update(ADDED="a", CHANGED="new")
os.environ.pop("DROPPED")`;
/** The two refusals: a call the gate refuses at run time, and a binding that is not data. */
const PATHS = {
    refused: { src: `${WRITES}\nfilter(Decimal, [1])`, from: "except (_r.NotInDialect, SystemError)" },
    notData: { src: `${WRITES}\nf = len`, from: "_imp = _ml_imported(_src)" },
};

/** What the next full cell and the next inside cell read, the inside cell's view folded in as `inside`. */
async function readNext() {
    let full = JSON.parse((await cell(READ_FULL, true)).value);
    if (typeof full === "string") full = JSON.parse(full);
    const i = await cell(READ_INSIDE);
    let inside;
    try { inside = JSON.parse(i.value); } catch { inside = i; }
    return { cwd: full[0], env: full[1], pathSame: full[2], flags: full[3], traps: full[4], inside };
}
/** The next cells read BASE, the full cell and the inside cell alike. */
function assertBase(n, where) {
    assert.deepEqual({ cwd: n.cwd, env: n.env, pathSame: n.pathSame, flags: n.flags, traps: n.traps }, BASE, `${where}: the next full cell`);
    assert.deepEqual(n.inside, [BASE.cwd, ...KEYS.map((k) => BASE.env[k])], `${where}: the next inside cell`);
}

/** The lines `fn` runs when `src` is refused uncut, in order; for _ml_inside_run only those from the refusal to the _put_back() call. */
async function linesOf(kind, fn) {
    const { src, from } = PATHS[kind];
    const script = wrapUserScript(src, "run", { nodes: NODES }).split("\n");
    const at = (s, i0 = 0) => script.findIndex((l, i) => i >= i0 && l.includes(s)) + 1;
    const lo = at(from), hi = at("_put_back()", lo);
    assert.ok(lo > 0 && hi > lo, `${kind}: the branch is lines ${lo}..${hi}`);
    await cell(SETUP, true);
    arm(fn, "record");
    const r = await cell(src);
    const { lines } = disarm();
    assert.ok(r.refused, `${kind} is refused uncut: ${JSON.stringify(r)}`);
    const out = fn === "_ml_inside_run" ? lines.filter((l) => l >= lo && l <= hi) : lines;
    assert.ok(out.length > 2, `${kind} ${fn}: lines recorded`);
    return { lines: out, script };
}
/** Every (line, occurrence) of the lines run: a line run n times is n rows. */
function rowsOf(lines) {
    const count = new Map();
    for (const l of lines) count.set(l, (count.get(l) ?? 0) + 1);
    return [...count].flatMap(([line, of]) => Array.from({ length: of }, (_, hit) => ({ line, hit, of })));
}

// --- a refused cell, its put-back uncut: the next cells read what was there ---

for (const kind of Object.keys(PATHS)) {
    test(`a ${kind} inside cell's cwd and environment, put back uncut: the next full and inside cells read what was there`, { timeout: 120000 }, async (t) => {
        if (skip) return t.skip(skip);
        await cell(SETUP, true);
        assert.ok((await cell(PATHS[kind].src)).refused);
        assertBase(await readNext(), `${kind} uncut`);
    });
}

// --- a refused cell, its put-back cut at every line and occurrence: the next cells read what was there ---

for (const kind of Object.keys(PATHS)) {
    for (const fn of ["_ml_inside_run", "_put_back"]) {
        const where = fn === "_put_back" ? "inside _put_back" : "between the refusal and the _put_back() call";
        test(`a ${kind} inside cell, cut ${where} at every line and occurrence: the next full and inside cells read what was there`, { timeout: 900000 }, async (t) => {
            if (skip) return t.skip(skip);
            const { lines, script } = await linesOf(kind, fn);
            for (const row of rowsOf(lines)) {
                const name = `${kind} ${fn}:${row.line} #${row.hit + 1}/${row.of} ${script[row.line - 1].trim().slice(0, 60)}`;
                await t.test(name, async () => {
                    await cell(SETUP, true);
                    arm(fn, "raise", row.line, row.hit);
                    await cell(PATHS[kind].src);
                    const { fired } = disarm();
                    assert.ok(fired, `${name}: the cut fired`);
                    assertBase(await readNext(), name);
                });
            }
        });
    }
}

// --- the next cell's heal of a recorded put-back: cut at every line and occurrence, and garbage in the record ---

/** A refused cell whose put-back is cut at its chdir: the slot holds the record, the cwd and environment are the cell's. */
async function leaveRecord() {
    await cell(SETUP, true);
    const script = wrapUserScript(PATHS.refused.src, "run", { nodes: NODES }).split("\n");
    arm("_put_back", "raise", script.findIndex((l) => l.includes("_os.chdir(_cwd)")) + 1, 0);
    await cell(PATHS.refused.src);
    assert.ok(disarm().fired, "the put-back was cut");
}

test("the next cell's heal of a recorded put-back, cut at every line and occurrence: the cell after it reads what was there", { timeout: 900000 }, async (t) => {
    if (skip) return t.skip(skip);
    const script = wrapUserScript("1", "run", null).split("\n");
    await leaveRecord();
    arm("_ml_ctx_heal", "record");
    await cell("1", true);
    const { lines } = disarm();
    assert.ok(lines.length > 5, "the heal's lines recorded");
    await cell(SETUP, true);
    for (const row of rowsOf(lines)) {
        const name = `_ml_ctx_heal:${row.line} #${row.hit + 1}/${row.of} ${script[row.line - 1].trim().slice(0, 60)}`;
        await t.test(name, async () => {
            await leaveRecord();
            arm("_ml_ctx_heal", "raise", row.line, row.hit);
            const r = await cell("1", true);
            assert.ok(disarm().fired, `${name}: the cut fired`);
            assert.ok(r.error, `${name}: the cut is that cell's error: ${JSON.stringify(r)}`);
            assertBase(await readNext(), name);
        });
    }
});

test("ADVERSARIAL: a put-back record a full cell writes that is not exactly (str, {str: str}) is dropped unread, and breaks no later cell", { timeout: 300000 }, async (t) => {
    if (skip) return t.skip(skip);
    const GARBAGE = [
        `5`, `("/tmp",)`, `("/tmp", {"ADDED": "a"}, 1)`, `["/tmp", {"ADDED": "a"}]`, `("/tmp", {"ADDED": 1})`, `("/tmp", {1: "a"})`,
        `(b"/tmp", {"ADDED": "a"})`, `(S("/tmp"), {"ADDED": "a"})`, `("/tmp", D(ADDED="a"))`, `("/tmp", {S("ADDED"): "a"})`, `("/tmp", {"ADDED": S("a")})`,
        `T(("/tmp", {"ADDED": "a"}))`, `(B(), {})`,
    ];
    /** The right shape, but the put-back raises: dropped, with what it put back before the raise left in place. */
    const RAISES = [`("/tmp", {"ADDED": "a\\x00b"})`, `("/tmp\\x00x", {})`, `("/tmp", {"A=B": "a"})`, `("/tmp", {"": "a"})`];
    const DEFS = `class S(str):\n    __hash__ = str.__hash__\n    def __eq__(self, o): raise RuntimeError("eq")\nclass D(dict):\n    def items(self): raise RuntimeError("items")\nclass T(tuple):\n    def __len__(self): raise RuntimeError("len")\nclass B:\n    def __fspath__(self): raise RuntimeError("fspath")`;
    for (const g of [...GARBAGE, ...RAISES]) {
        await cell(SETUP, true);
        const w = await cell(`import sys\n${DEFS}\nsys.modules["_ml_ctx_slot"].put_back = ${g}\n1`, true);
        assert.ok("value" in w, `${g}: ${JSON.stringify(w)}`);
        // Read by the next full cell, whose heal is the first to meet the record (an inside cell records its own).
        assert.strictEqual(JSON.parse((await cell(`import sys\nstr(vars(sys.modules["_ml_ctx_slot"]).get("put_back"))`, true)).value), "None", `${g}: dropped by the next cell's heal`);
        const n = await readNext();
        if (GARBAGE.includes(g)) assertBase(n, g);
        else assert.ok(Array.isArray(n.inside) && typeof n.cwd === "string", `${g}: the next cells run: ${JSON.stringify(n)}`);
        // The slot works after it: a refused cell's put-back cut short is still finished.
        await leaveRecord();
        assertBase(await readNext(), `${g}, then a put-back cut short`);
    }
});

test("a put-back record naming a directory that is gone still puts back the environment, and leaves the cwd", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    await cell(SETUP, true);
    assert.ok("value" in (await cell(`import os, sys\nsys.modules["_ml_ctx_slot"].put_back = ("/nonexistent", dict(os.environ, ADDED="pb"))\n1`, true)));
    const n = await readNext();
    assert.deepEqual([n.cwd, n.env, n.inside], ["/home/pyodide", { ...BASE.env, ADDED: "pb" }, ["/home/pyodide", "pb", "orig", "d", "k"]]);
});

test("after a refused cell's put-back completes, a full cell's own cwd and environment change is kept by the cells after it", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const kind of Object.keys(PATHS)) {
        await cell(SETUP, true);
        assert.ok((await cell(PATHS[kind].src)).refused);
        await cell(`import os\nos.chdir("/")\nos.environ["KEEP"] = "full"\n1`, true);
        const n = await readNext();
        assert.deepEqual([n.cwd, n.env.KEEP, n.inside[0], n.inside[4]], ["/", "full", "/", "full"], kind);
    }
});

test("an inside cell cannot reach the put-back record", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const src of [`import sys\nsys.modules`, `import os\nos.sys.modules["_ml_ctx_slot"]`, `import _ml_ctx_slot\n_ml_ctx_slot.put_back`]) {
        await cell(SETUP, true);
        const r = await cell(src);
        assert.ok(r.refused || r.error, `${src}: ${JSON.stringify(r)}`);
    }
});

// --- what the put-back does not cover, by design ---

test("an inside cell that finishes keeps the cwd and environment it set: the next cells read them", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    await cell(SETUP, true);
    assert.strictEqual((await cell(`${WRITES}\n1`)).value, "1");
    const n = await readNext();
    assert.deepEqual([n.cwd, n.env, n.inside], ["/tmp", { ADDED: "a", CHANGED: "new", DROPPED: null, KEEP: "k" }, ["/tmp", "a", "new", null, "k"]]);
    assert.deepEqual([n.flags, n.traps], [[], STOCK_TRAPS], "the decimal context is put back all the same");
});

test("an inside cell that raises an ordinary error keeps the cwd and environment it set: the put-back is for a refusal only", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    await cell(SETUP, true);
    assert.match((await cell(`${WRITES}\n1 / 0`)).error ?? "", /ZeroDivisionError/);
    const n = await readNext();
    assert.deepEqual([n.cwd, n.env, n.inside], ["/tmp", { ADDED: "a", CHANGED: "new", DROPPED: null, KEEP: "k" }, ["/tmp", "a", "new", null, "k"]]);
    assert.deepEqual([n.flags, n.traps], [[], STOCK_TRAPS], "the decimal context is put back all the same");
});

test("an inside cell interrupted while it runs keeps the cwd and environment it set, and leaves no put-back record", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    await cell(SETUP, true);
    const r = await cell(`${WRITES}\nraise KeyboardInterrupt`);
    assert.match(r.error ?? "", /KeyboardInterrupt/, JSON.stringify(r));
    const n = await readNext();
    assert.deepEqual([n.cwd, n.env, n.inside], ["/tmp", { ADDED: "a", CHANGED: "new", DROPPED: null, KEEP: "k" }, ["/tmp", "a", "new", null, "k"]]);
    assert.strictEqual(JSON.parse((await cell(`import sys\nstr(vars(sys.modules["_ml_ctx_slot"]).get("put_back"))`, true)).value), "None");
});

test("an inside cell cannot write sys.path, so the put-back has no need to restore it", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const src of [`import sys\nsys.path.append("/x")`, `import sys\nsys.path[:] = ["/x"]`, `import os\nos.sys.path.append("/x")`, `import os\nos.path.sys.path.insert(0, "/x")`, `from sys import path\npath.append("/x")`]) {
        await cell(SETUP, true);
        const r = await cell(src);
        assert.ok(r.refused, `${src}: ${JSON.stringify(r)}`);
        assert.strictEqual((await readNext()).pathSame, true, `${src}: sys.path unchanged`);
    }
});
