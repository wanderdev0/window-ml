// python-ctx-slot.test.mjs — the decimal context a restricted cell changes never reaches the next cell, whatever interrupts the cell.
//
// An inside run leaves the thread's decimal context's flags and traps as they were before it. These rows interrupt the
// put-back at each of its lines and loop iterations (a sys.monitoring LINE callback raising KeyboardInterrupt, and once
// the interrupt buffer itself), and the next wrapper's heal the same way; after each, a full cell and an inside cell read
// the baseline. The private slot the put-back is recorded in is unreachable from inside, and garbage a full cell writes
// into it breaks no later cell. Self-SKIPS without the fork core in dist/pyodide, as python-dialect-vocab does.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserSetup, wrapUserScript } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.ts";
import { benchVarsScript } from "../src/python/bench-vars.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
const NODES = JSON.parse(FILES["whitelist.json"]).nodes;
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));

let py = null, ns = null, hook = null;
let skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";
const flag = new Int32Array(new SharedArrayBuffer(4));

// The test's own monitoring tool, in a dict of its own (never the cell's namespace). Armed per cell: at the first event of
// `fn`'s code it turns LINE events on for that code alone, so nothing the gate or the cell runs is traced. `smash` writes
// every flag and flips every trap at the first line run after the run_cell call (the put-back's first): what a write from C during the run could leave there
// (the cell itself sets only Inexact and Rounded), so that every iteration of both loops has something to put back.
// `fire` is "raise" (KeyboardInterrupt from the callback), "buffer" (the interrupt buffer written, as a Stop does) or
// "record" (the lines run, in order). `plant` puts a foreign object in the slot's place at `fn`'s first line.
const HOOK = /* python */ `
import sys, decimal
M = sys.monitoring
T = 5
H = {}
def _start(code, off):
    if H and code.co_name == H["fn"]:
        M.set_local_events(T, code, M.events.LINE)
        M.set_events(T, 0)
def _line(code, ln):
    h = H
    if not h or code.co_name != h["fn"]:
        return
    if h.get("plant") and not h.get("planted"):
        h["planted"] = True
        import types
        sys.modules["_ml_ctx_slot"] = types.SimpleNamespace(saved=None)
    if h.get("smash") and not h.get("smashed") and ln > h["smash"]:
        h["smashed"] = True
        c = decimal.getcontext()
        for s in list(c.flags):
            c.flags[s] = True
        for s in list(c.traps):
            c.traps[s] = not c.traps[s]
    if h["fire"] == "record":
        h["lines"].append(ln)
        return
    if ln == h["line"]:
        h["n"] += 1
        if h["n"] == h["hit"] + 1:
            h["fired"] = True
            M.set_local_events(T, code, 0)
            if h["fire"] == "raise":
                raise KeyboardInterrupt
            interrupt()
def arm(fn, fire, line=0, hit=0, smash=0, plant=False):
    H.clear()
    H.update(fn=fn, fire=fire, line=line, hit=hit, smash=smash, plant=plant, n=0, fired=False, lines=[])
    if M.get_tool(T) is None:
        M.use_tool_id(T, "ctx-slot test")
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
    py.setInterruptBuffer(flag);
    hook = py.globals.get("dict")();
    hook.set("interrupt", () => { Atomics.store(flag, 0, 2); });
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
    } finally { Atomics.store(flag, 0, 0); }
    const refused = ns.get("_ml_not_in_dialect");
    if (refused) return { refused: String(refused) };
    const err = ns.get("_err");
    if (err) return { error: String(err) };
    return { value: ns.get("_json_result") };
}
const arm = (fn, fire, opts = {}) => hook.get("arm")(fn, fire, opts.line ?? 0, opts.hit ?? 0, opts.smash ? runCallLine() : 0, !!opts.plant);
const disarm = () => { const r = hook.get("disarm")(); const out = r.toJs(); r.destroy(); return { fired: out[0], lines: [...out[1]] }; };

const STOCK_TRAPS = ["DivisionByZero", "InvalidOperation", "Overflow"];
const BASELINE = `import decimal\nc = decimal.getcontext()\nc.clear_flags()\nfor s in list(c.traps):\n    c.traps[s] = s in (decimal.InvalidOperation, decimal.DivisionByZero, decimal.Overflow)\n1`;
const READ = `import decimal\nc = decimal.getcontext()\n[sorted(k.__name__ for k, v in c.flags.items() if v), sorted(k.__name__ for k, v in c.traps.items() if v)]`;
const SLOT = `import sys\ns = sys.modules.get("_ml_ctx_slot")\n"no slot" if s is None else repr(vars(s).get("saved"))`;
const THIRD = "0.3333333333333333333333333333";

/** A full cell and an inside cell read the baseline: no flag set, the stock traps, an inside division that rounds and one that traps. */
async function assertBaseline(where) {
    assert.deepEqual(JSON.parse((await cell(READ, true)).value), [[], STOCK_TRAPS], `${where}: a full cell reads the context`);
    assert.strictEqual(JSON.parse((await cell(`from decimal import Decimal\nstr(Decimal(1) / Decimal(3))`)).value ?? "null"), THIRD, `${where}: an inside cell rounds without a trap`);
    assert.match((await cell(`from decimal import Decimal\nstr(Decimal(1) / Decimal(0))`)).error ?? "", /DivisionByZero/, `${where}: an inside cell's division by zero traps`);
    assert.deepEqual(JSON.parse((await cell(READ, true)).value), [[], STOCK_TRAPS], `${where}: and the context after them`);
    assert.strictEqual(JSON.parse((await cell(SLOT, true)).value), "None", `${where}: the slot is empty`);
}

/** The inside cell interrupted: Decimal arithmetic, then the put-back's events. */
const DIVIDE = `from decimal import Decimal\nstr(Decimal(1) / Decimal(3))`;

/** The lines `fn` runs (in order) when the cell does, recorded with the put-back's smash. */
async function linesOf(fn, before = null) {
    await cell(BASELINE, true);
    if (before) await before();
    arm(fn, "record", { smash: fn === "_ml_inside_run" });
    await cell(fn === "_ml_inside_run" ? DIVIDE : `1`, fn !== "_ml_inside_run");
    const { lines } = disarm();
    await cell(BASELINE, true);
    return lines;
}

/** The line of the inside run's run_cell call, in the script a cell runs. */
const runCallLine = () => wrapUserScript(DIVIDE, "run", { nodes: NODES }).split("\n").findIndex((l) => l.includes("_rs.run_cell(")) + 1;

/** The put-back's lines: those the inside run runs after its run_cell call and before its refusal handler. */
const putBackLines = (lines) => {
    const end = wrapUserScript(DIVIDE, "run", { nodes: NODES }).split("\n").findIndex((l) => l.includes("except (_r.NotInDialect")) + 1;
    return lines.filter((l) => l > runCallLine() && l < end);
};

/** The rows for one function's lines: each distinct line's first run, and a loop body's iterations 0, 1, mid and last. */
function rowsOf(lines) {
    const rows = [], count = new Map();
    for (const l of lines) count.set(l, (count.get(l) ?? 0) + 1);
    for (const [l, n] of count) {
        const hits = n > 2 ? [...new Set([0, 1, Math.floor(n / 2), n - 1])] : [0];
        for (const hit of hits) rows.push({ line: l, hit, of: n });
    }
    return rows;
}

/** Interrupt the put-back at one row, then the baseline is what the next cells read. */
async function interruptPutBack(row, fire = "raise") {
    await cell(BASELINE, true);
    arm("_ml_inside_run", fire, { line: row.line, hit: row.hit, smash: true });
    const r = await cell(DIVIDE);
    const { fired } = disarm();
    return { r, fired };
}

// --- an interrupt anywhere in the put-back: the next cell reads the baseline ---

test("the put-back, interrupted at each of its lines and at loop iterations 0, 1, mid and last: the next cells read the baseline", { timeout: 600000 }, async (t) => {
    if (skip) return t.skip(skip);
    const lines = putBackLines(await linesOf("_ml_inside_run"));
    assert.ok(lines.length >= 4, `the put-back's lines: ${JSON.stringify(lines)}`);
    for (const row of rowsOf(lines)) {
        await t.test(`line ${row.line}, hit ${row.hit} of ${row.of}`, async () => {
            const { r, fired } = await interruptPutBack(row);
            assert.ok(fired, `the raise fired (${JSON.stringify(r)})`);
            assert.match(r.error ?? "", /KeyboardInterrupt/, JSON.stringify(r));
            await assertBaseline(`line ${row.line} hit ${row.hit}`);
        });
    }
});

test("the next wrapper's heal, interrupted at each of its lines and loop iterations: the cell after reads the baseline", { timeout: 600000 }, async (t) => {
    if (skip) return t.skip(skip);
    // The put-back interrupted at its first loop's first iteration leaves everything to the heal.
    const putBack = putBackLines(await linesOf("_ml_inside_run"));
    const first = rowsOf(putBack).find((r) => r.of > 2);
    assert.ok(first, `a loop in the put-back: ${JSON.stringify(putBack)}`);
    const interrupted = async () => { const { fired } = await interruptPutBack({ ...first, hit: 0 }); assert.ok(fired); };
    const lines = await linesOf("_ml_ctx_heal", interrupted);
    assert.ok(lines.length >= 4, `the heal runs at the top of a full cell's wrapper: ${JSON.stringify(lines)}`);
    for (const full of [true, false]) {
        for (const row of rowsOf(lines)) {
            await t.test(`${full ? "full" : "inside"} cell, heal line ${row.line}, hit ${row.hit} of ${row.of}`, async () => {
                await cell(BASELINE, true);
                await interrupted();
                arm("_ml_ctx_heal", "raise", { line: row.line, hit: row.hit });
                const r = await cell(full ? `1` : DIVIDE, full);
                assert.ok(disarm().fired, `the raise fired in the heal (${JSON.stringify(r)})`);
                assert.match(r.error ?? "", /KeyboardInterrupt/, JSON.stringify(r));
                assert.ok(!r.escaped, `the interrupt is the cell's error, not one that left the wrapper: ${r.error}`);
                await assertBaseline(`heal line ${row.line} hit ${row.hit}`);
            });
        }
    }
});

test("the heal runs on the inside path too: a put-back interrupted, then an inside cell, reads the baseline", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const putBack = putBackLines(await linesOf("_ml_inside_run"));
    const first = rowsOf(putBack).find((r) => r.of > 2);
    await interruptPutBack({ ...first, hit: 0 });
    assert.strictEqual(JSON.parse((await cell(DIVIDE)).value ?? "null"), THIRD, "the inside cell after rounds without a trap");
    await assertBaseline("after the inside cell");
});

test("CONTROL: an inside cell's Decimal arithmetic, uninterrupted, leaves the baseline and an empty slot", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    await cell(BASELINE, true);
    assert.strictEqual(JSON.parse((await cell(DIVIDE)).value), THIRD);
    await assertBaseline("control");
});

test("a real Stop: the interrupt buffer written during the put-back, and the next cells read the baseline", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    // The buffer is taken at the interpreter's next check, so where the KeyboardInterrupt lands is the interpreter's. Three
    // writes are tried, at the put-back loops' iterations; the next cells read the baseline after each wherever it landed.
    // Measured on the fork core c582a1f3: a write lands either inside the put-back's loop or at the inside run's first
    // Python call after it, so which of the three cut the put-back varies by run; the monitoring rows above cut it at
    // every line deterministically. The diagnostic names where each landed.
    const lines = putBackLines(await linesOf("_ml_inside_run"));
    const rows = rowsOf(lines).filter((r) => r.of > 2).slice(0, 3);
    const landed = [];
    for (const row of rows) {
        const { r, fired } = await interruptPutBack(row, "buffer");
        assert.ok(fired, "the buffer was written");
        assert.match(r.error ?? "", /KeyboardInterrupt/, JSON.stringify(r));
        await assertBaseline(`buffer at line ${row.line} hit ${row.hit}`);
        landed.push([...(r.error ?? "").matchAll(/line (\d+), in _ml_inside_run/g)].map((m) => Number(m[1])).pop());
    }
    t.diagnostic(`the put-back's lines ${lines.join(",")}; the Stop landed at ${landed.join(",")}`);
});

// --- the slot: out of an inside cell's reach, and no garbage in it breaks a later cell ---

test("ADVERSARIAL: the slot is out of an inside cell's reach: every admitted module's routes to sys, importlib or builtins ask, as do import, __import__ and a frame walk", { timeout: 300000 }, async (t) => {
    if (skip) return t.skip(skip);
    // Every attribute path of depth one or two from each admitted module whose value is sys, sys.modules, importlib,
    // builtins, its dict, __import__ or the slot. A module with no such path has no route by attribute: the gate reads
    // only a name its manifest lists, and none of these is listed, so a deeper path passes one of these first.
    const routes = JSON.parse(py.runPython(`
import sys, types, importlib, builtins, json
_slot = sys.modules.get("_ml_ctx_slot")
_targets = {id(sys), id(sys.modules), id(importlib), id(builtins), id(vars(builtins)), id(builtins.__import__)} | ({id(_slot)} if _slot is not None else set())
_out = {}
for _m in sorted(sys.modules["_ml_libraries"].admitted):
    try:
        _mod = importlib.import_module(_m)
    except Exception:
        _out[_m] = None
        continue
    _paths = []
    for _a in dir(_mod):
        _v = getattr(_mod, _a, None)
        if id(_v) in _targets:
            _paths.append(_a)
        elif isinstance(_v, types.ModuleType):
            for _b in dir(_v):
                if id(getattr(_v, _b, None)) in _targets:
                    _paths.append(_a + "." + _b)
    _out[_m] = _paths
json.dumps(_out)`));
    const admitted = Object.keys(routes);
    assert.ok(admitted.length >= 10, `the admitted modules: ${admitted}`);
    const leaks = [];
    for (const [m, paths] of Object.entries(routes)) {
        for (const p of [...(paths ?? []), "sys", "sys.modules"]) {
            const code = `import ${m}\n${m}.${p}`;
            const r = await cell(code);
            if (!r.refused) leaks.push({ code, r });
        }
    }
    for (const code of [`import sys\nsys.modules`, `import _ml_ctx_slot\n_ml_ctx_slot.saved`, `__import__("_ml_ctx_slot")`, `import importlib\nimportlib.import_module("_ml_ctx_slot")`,
        `import builtins\nbuiltins.__import__`, `__builtins__`, `globals()`, `vars()`,
        `try:\n    1 / 0\nexcept Exception as e:\n    x = e.__traceback__`, `try:\n    1 / 0\nexcept Exception as e:\n    x = e.__traceback__.tb_frame.f_back.f_globals`,
        `g = (x for x in [1])\ng.gi_frame`, `def f():\n    pass\nf.__globals__`, `def f():\n    pass\nf.__code__`]) {
        const r = await cell(code);
        if (!r.refused) leaks.push({ code, r });
    }
    assert.deepEqual(leaks, []);
});

test("ADVERSARIAL: neither the scope listing nor bare dir() inside shows the slot", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    await interruptPutBack(rowsOf(putBackLines(await linesOf("_ml_inside_run"))).find((r) => r.of > 2));
    // The slot is filled now: the listing and dir() are read while it holds a put-back, then after the heal.
    for (const when of ["filled", "healed"]) {
        const g = py.globals.get("dict")();
        g.set("_ns", ns);
        const listed = String(py.runPython(benchVarsScript(true, []), { globals: g }));
        g.destroy();
        assert.ok(!/ctx_slot/.test(listed), `${when}: ${listed.slice(0, 400)}`);
        const names = await cell(`dir()`);
        assert.ok(!/ctx_slot/.test(String(names.value)), `${when}: ${JSON.stringify(names)}`);
    }
    await assertBaseline("after the listing");
});

test("ADVERSARIAL: garbage a full cell writes into the slot breaks no later cell, and the slot keeps working after it", { timeout: 300000 }, async (t) => {
    if (skip) return t.skip(skip);
    const GARBAGE = [
        `s.saved = 5`, `s.saved = ({}, {})`, `s.saved = ("x", "y", "z")`, `s.saved = [dict(c.flags), dict(c.traps)]`,
        `s.saved = ({k: 1 for k in c.flags}, dict(c.traps))`, `s.saved = ({"Inexact": True}, dict(c.traps))`,
        `s.saved = (dict(c.flags), {**dict(c.traps), "extra": True})`, `s.heal = 5`, `s.saved = (dict(c.flags), dict(c.traps), 1)`,
        `class K:\n    def __hash__(self): return hash(decimal.Clamped)\n    def __eq__(self, o): raise RuntimeError("eq")\ns.saved = ({**{k: False for k in list(c.flags) if k is not decimal.Clamped}, K(): True}, dict(c.traps))`,
        `class K:\n    def __hash__(self): return hash(decimal.Clamped)\n    def __eq__(self, o): return True\ns.saved = ({**{k: False for k in c.flags if k is not decimal.Clamped}, K(): False}, dict(c.traps))`,
        `s.saved = [{k: True for k in c.flags}, {k: True for k in c.traps}]`,
        `class B:\n    def __bool__(self): raise RuntimeError("bool")\ns.saved = ({k: B() for k in c.flags}, dict(c.traps))`,
        `sys.modules["_ml_ctx_slot"] = 5`, `del sys.modules["_ml_ctx_slot"]`, `sys.modules["_ml_ctx_slot"] = type("M", (), {"saved": 5})()`,
    ];
    const first = rowsOf(putBackLines(await linesOf("_ml_inside_run"))).find((r) => r.of > 2);
    for (const g of GARBAGE) {
        await cell(BASELINE, true);
        const w = await cell(`import sys, decimal\nc = decimal.getcontext()\ns = sys.modules["_ml_ctx_slot"]\n${g}\n1`, true);
        assert.ok("value" in w, `${g}: ${JSON.stringify(w)}`);
        await assertBaseline(g);
        // The slot works after it: an interrupted put-back is still healed.
        const { fired } = await interruptPutBack({ ...first, hit: 0 });
        assert.ok(fired, g);
        await assertBaseline(`${g}, then an interrupted put-back`);
    }
    // A record the heal refuses resets the context to stock: flags cleared AND traps stock, from a context that is neither.
    const DIRTY = `c.traps[decimal.Inexact] = True\nc.flags[decimal.Rounded] = True`;
    for (const g of [`s.saved = 5`, `s.saved = ({}, {})`, `s.saved = [dict(c.flags), dict(c.traps)]`]) {
        await cell(BASELINE, true);
        const w = await cell(`import sys, decimal\nc = decimal.getcontext()\ns = sys.modules["_ml_ctx_slot"]\n${DIRTY}\n${g}\n1`, true);
        assert.ok("value" in w, `${g} over a dirty context: ${JSON.stringify(w)}`);
        await assertBaseline(`${g} over a dirty context`);
    }
});

test("ADVERSARIAL: a non-module slot is never read, and the next cell puts an empty module slot in its place", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    await cell(BASELINE, true);
    const w = await cell(`import sys\nclass P:\n    n = 0\n    @property\n    def saved(self):\n        P.n += 1\n        return None\nsys.modules["_ml_ctx_slot"] = P()\n1`, true);
    assert.ok("value" in w, JSON.stringify(w));
    assert.deepEqual(JSON.parse((await cell(`import sys\ns = sys.modules["_ml_ctx_slot"]\n[P.n, type(s).__name__, repr(vars(s).get("saved"))]`, true)).value), [0, "module", "None"]);
    await assertBaseline("after a non-module slot");
});

test("ADVERSARIAL: nothing callable a full cell leaves on the slot is called", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    await cell(BASELINE, true);
    const w = await cell(`import sys\nHITS = []\ns = sys.modules["_ml_ctx_slot"]\nfor n in ("heal", "restore", "apply", "_ml_ctx_heal", "__call__"):\n    setattr(s, n, lambda *a, n=n: HITS.append(n))\ns.saved = lambda *a: HITS.append("saved")\n1`, true);
    assert.ok("value" in w, JSON.stringify(w));
    assert.deepEqual(JSON.parse((await cell(`HITS`, true)).value), []);
    await assertBaseline("after callables on the slot");
    assert.deepEqual(JSON.parse((await cell(`HITS`, true)).value), []);
});

test("ADVERSARIAL: a foreign object in the slot's place when an inside run starts: the run records in a slot of its own, and its put-back cut short is still finished", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const first = rowsOf(putBackLines(await linesOf("_ml_inside_run"))).find((r) => r.of > 2);
    // A context that is not the stock one, so a heal that fell back to stock would show.
    await cell(`${BASELINE}\nc.traps[decimal.Rounded] = True\n1`, true);
    arm("_ml_inside_run", "raise", { line: first.line, hit: 0, smash: true, plant: true });
    await cell(DIVIDE);
    assert.ok(disarm().fired);
    assert.deepEqual(JSON.parse((await cell(READ, true)).value), [[], [...STOCK_TRAPS, "Rounded"].sort()]);
    await cell(BASELINE, true);
    await assertBaseline("after a planted slot");
});

// --- a kernel with no dialect setup, and the setup's slot ---

test("a kernel the dialect was never set up in has no slot: a full cell's context reaches the next cell untouched; dialectSetup then makes an empty slot", { timeout: 240000 }, async (t) => {
    if (skip) return t.skip(skip);
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    const py2 = await loadPyodide({ indexURL: PYODIDE_DIR });
    await startPackages(py2);
    const ns2 = py2.globals.get("dict")();
    py2.runPython(`import decimal\ndecimal.getcontext()`, { globals: ns2 });
    await py2.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns2 });
    const full = async (code) => {
        ns2.set("_err", undefined); ns2.set("_json_result", undefined);
        await py2.runPythonAsync(wrapUserScript(code, "run", null), { globals: ns2 });
        assert.ok(!ns2.get("_err"), String(ns2.get("_err")));
        return JSON.parse(ns2.get("_json_result"));
    };
    await full(`import decimal\nc = decimal.getcontext()\nc.traps[decimal.Inexact] = True\nc.flags[decimal.Rounded] = True\n1`);
    assert.deepEqual(await full(READ), [["Rounded"], [...STOCK_TRAPS, "Inexact"].sort()]);
    assert.strictEqual(await full(SLOT), "no slot");
    assert.strictEqual(String(await py2.runPythonAsync(dialectSetup(FILES))), "");
    assert.strictEqual(py2.runPython(`import sys\ns = sys.modules.get("_ml_ctx_slot")\n"no slot" if s is None else repr(vars(s).get("saved"))`), "None");
});
