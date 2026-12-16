// python-bench-values.test.mjs — the bench's variables tab shows each kept variable's VALUE the way a debugger's variables pane does
// (pydevd's SafeRepr, which Jupyter's debugger uses): builtin containers walked with per-level caps and a depth cap, a container
// over them shown as `<list, len() = N>` and never repr'd whole, strings cut to a length, anything else by its own __repr__ under
// a time bound. A person's own __repr__ IS called, once per drawn element; nothing changes the namespace.
//
// The real python-worker.ts under a fake `self` and the real Pyodide in Node (`dist/pyodide/`, self-SKIPS without it), as
// python-worker-bridges.test.mjs boots it. Its own file because `lockdown()` is once per realm. Where the value goes after
// the worker (the offscreen document keeps names and types only; the panel draws a text node) is
// tests/python-run-namespace.test.mjs and tests/bench-vars-reach.test.mjs.
import { test, before, after } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { armFileGuard } from "./helpers-fileguard.mjs";
import * as env from "../src/python/python-env.ts";

// Read through the namespace so a missing export fails ITS row (below), not the whole file's import.
const PY_VAR_REPR_MAX = env.PY_VAR_REPR_MAX ?? 80;
const PY_VAR_REPR_FAILED = env.PY_VAR_REPR_FAILED ?? "<unprintable>";

const disarmFileGuard = armFileGuard({ label: "python-bench-values" });

const DIST = path.resolve(import.meta.dirname, "../dist");
const hasPyodide = fs.existsSync(path.join(DIST, "pyodide", "pyodide.mjs"));
const skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

let shim = null;
const posted = [];
let handler = null;
let nextId = 1;

before(async () => {
    if (!hasPyodide) return;
    shim = fs.mkdtempSync(path.join(os.tmpdir(), "wml-values-"));
    fs.mkdirSync(path.join(shim, "pyodide"));
    fs.writeFileSync(path.join(shim, "pyodide", "pyodide.mjs"),
        `import { loadPyodide as real } from ${JSON.stringify(pathToFileURL(path.join(DIST, "pyodide", "pyodide.mjs")).href)};\n` +
        `export const loadPyodide = (o) => real({ ...o, indexURL: ${JSON.stringify(path.join(DIST, "pyodide") + "/")}, packageBaseUrl: ${JSON.stringify(path.join(DIST, "pyodide") + "/")} });\n`);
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

/** Post one cell the way the offscreen document does and wait for the worker's answer. `answer` plays the `ml` wire. */
async function cell(code, extra = {}, answer = null) {
    const id = nextId++;
    handler({ data: { id, code, image: null, hardened: true, tables: null, ...extra } });
    for (let i = 0; i < 6000; i++) {
        const call = posted.find((m) => m.id === id && m.mlCall && !m.answered);
        if (call && answer) { call.answered = true; handler({ data: { mlAnswer: { seq: call.mlCall.seq, answer: { seq: call.mlCall.seq, ...answer(call.mlCall) } } } }); }
        const done = posted.find((m) => m.id === id && !m.partial && !m.started && !m.booted && !m.mlCall);
        if (done) return done;
        await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("no answer for cell " + id);
}
/** The bench's own cell: kept namespace, no wire. */
const bench = (code) => cell(code, { persist: true });
const byName = (r) => Object.fromEntries((r.bench?.vars ?? []).map((v) => [v.name, v]));

// --- the value ---

test("a kept variable is listed with a bounded one-line repr beside its name and type", { skip, timeout: 180000 }, async () => {
    const r = await bench("n = 7\nxs = [1, 2, 3]\ns = 'a' * 5000\nd = {'k': [1, 2]}\ntext = 'line one\\nline two'\nbig_list = list(range(1000))");
    assert.equal(r.ok, true, JSON.stringify(r));
    const v = byName(r);
    assert.equal(v.n.repr, "7");
    assert.equal(v.n.type, "int");
    assert.equal(v.xs.repr, "[1, 2, 3]");
    assert.equal(v.d.repr, "{'k': [1, 2]}");
    assert.ok(v.s.repr.length <= PY_VAR_REPR_MAX && v.s.repr.endsWith("…"), `a 5000-char string is cut: ${v.s.repr}`);
    assert.ok(!/\n/.test(v.text.repr), "one line: " + JSON.stringify(v.text.repr));
    assert.equal(v.big_list.repr, "<list, len() = 1000>", "a container over the per-level cap is not repr'd");
});

test("the per-level caps and the depth cap follow pydevd's SafeRepr: 60 at the top, 20 inside, two levels", { skip, timeout: 180000 }, async () => {
    const r = await bench("at60 = list(range(60))\nat61 = list(range(61))\ninner20 = [list(range(20))]\ninner21 = [list(range(21))]\ntwo = [[1]]\nthree = [[[1]]]\nd60 = {i: 0 for i in range(60)}\nd61 = {i: 0 for i in range(61)}");
    const v = byName(r);
    assert.match(v.at60.repr, /^\[0, 1, 2, /, "60 is within the cap");
    assert.equal(v.at61.repr, "<list, len() = 61>");
    assert.match(v.inner20.repr, /^\[\[0, 1, /);
    assert.equal(v.inner21.repr, "<list, len() = 1>", "an inner list over 20 makes its holder long");
    assert.equal(v.two.repr, "[[1]]");
    assert.equal(v.three.repr, "<list, len() = 1>", "past two levels");
    assert.match(v.d60.repr, /^\{0: 0, /);
    assert.equal(v.d61.repr, "<dict, len() = 61>");
});

// --- the cap ---

test("the cap and the placeholder are named exports of python-env", () => {
    assert.equal(typeof env.PY_VAR_REPR_MAX, "number");
    assert.ok(Number.isInteger(env.PY_VAR_REPR_MAX) && env.PY_VAR_REPR_MAX > 8);
    assert.equal(typeof env.PY_VAR_REPR_FAILED, "string");
});

test("the length cap: exactly the cap is shown whole, one more is cut with the ellipsis", { skip, timeout: 180000 }, async () => {
    const make = (n) => `import types as _t\n_m = _t.ModuleType('shapes'); _g = _m.__dict__\nexec("class R:\\n    def __repr__(self): return 'x' * ${n}", _g)\nv${n} = _g['R']()\n`;
    const r = await bench(make(PY_VAR_REPR_MAX) + make(PY_VAR_REPR_MAX + 1));
    assert.equal(r.ok, true, JSON.stringify(r));
    const v = byName(r);
    assert.equal(v[`v${PY_VAR_REPR_MAX}`].repr, "x".repeat(PY_VAR_REPR_MAX), "at the cap: whole");
    const cut = v[`v${PY_VAR_REPR_MAX + 1}`].repr;
    assert.equal(cut, "x".repeat(PY_VAR_REPR_MAX - 1) + "…", "cap+1: cut with the ellipsis");
});

// --- a repr that raises or does not return ---

const LIBCLASS = (name, body) => `import types as _t\n_g = _t.ModuleType('libmod').__dict__\nexec(${JSON.stringify(`class ${name}:\n${body}`)}, _g)\n`;

test("a __repr__ that raises shows the type's name and the fixed placeholder", { skip, timeout: 180000 }, async () => {
    const r = await bench("n = 1\n" + LIBCLASS("Boom", "    def __repr__(self): raise ValueError('nope')\n") + "b = _g['Boom']()\nboxed = [_g['Boom'](), 5]");
    assert.equal(r.ok, true, JSON.stringify(r));
    const v = byName(r);
    assert.deepEqual({ type: v.b.type, repr: v.b.repr }, { type: "Boom", repr: PY_VAR_REPR_FAILED });
    assert.equal(v.boxed.repr, `[${PY_VAR_REPR_FAILED}, 5]`, "inside a list only that element is the placeholder");
    assert.equal(v.n.repr, "1", "the others are listed all the same");
});

test("a __repr__ that loops is stopped under the time bound and shows the placeholder", { skip, timeout: 180000 }, async () => {
    const t0 = Date.now();
    const r = await bench("n = 2\n" + LIBCLASS("Spin", "    def __repr__(self):\n        while True: pass\n") + "sp = _g['Spin']()");
    assert.equal(r.ok, true, JSON.stringify(r));
    const v = byName(r);
    assert.deepEqual({ type: v.sp.type, repr: v.sp.repr }, { type: "Spin", repr: PY_VAR_REPR_FAILED });
    assert.equal(v.n.repr, "2");
    assert.ok(Date.now() - t0 < 20000, "the loop ended, it was not waited out");
});

test("a __repr__ that catches the timeout exception in a loop is still ended", { skip, timeout: 180000 }, async () => {
    const t0 = Date.now();
    const r = await bench("after = 1\n" + LIBCLASS("Stubborn", "    def __repr__(self):\n        try:\n            while True: pass\n        except BaseException: pass\n        while True:\n            try:\n                while True: pass\n            except BaseException: pass\n") + "st = _g['Stubborn']()");
    assert.equal(r.ok, true, JSON.stringify(r));
    const v = byName(r);
    assert.deepEqual({ type: v.st.type, repr: v.st.repr }, { type: "Stubborn", repr: PY_VAR_REPR_FAILED });
    assert.equal(v.after.repr, "1");
    assert.ok(Date.now() - t0 < 20000, `ended in ${Date.now() - t0} ms`);
});

// --- the person's own classes: drawn by their __repr__, as Jupyter does, once per drawn element ---

test("a person's class is drawn by its own __repr__", { skip, timeout: 180000 }, async () => {
    const r = await bench("class Mine:\n    def __repr__(self): return 'Mine<7>'\nm = Mine()\nboxed = [Mine(), 3]");
    const v = byName(r);
    assert.equal(v.m.repr, "Mine<7>");
    assert.equal(v.boxed.repr, "[Mine<7>, 3]");
});

test("a person's __repr__ fires at most once per drawn element: a list over the cap fires none", { skip, timeout: 180000 }, async () => {
    const r = await bench("calls = []\nclass Mine:\n    def __repr__(self):\n        calls.append(1)\n        return 'MINE'\none = Mine()\nbig = [one] * 100\nbigger = [Mine() for _ in range(10**5)]");
    const v = byName(r);
    assert.equal(v.big.repr, "<list, len() = 100>");
    assert.equal(v.bigger.repr, "<list, len() = 100000>");
    // `one` itself is drawn once.
    assert.equal(v.one.repr, "MINE");
    assert.match((await bench("print(len(calls))")).stdout, /^1\s*$/m, "only `one` was drawn; the two long lists fired nothing");
});

test("a person's __repr__ in a list within the cap fires only for the elements drawn before the cut", { skip, timeout: 180000 }, async () => {
    const r = await bench("calls = []\nclass Mine:\n    def __repr__(self):\n        calls.append(1)\n        return 'MINE'\nxs = [Mine() for _ in range(50)]\ncalls.clear()");
    const v = byName(r);
    const drawn = (v.xs.repr.match(/MINE/g) ?? []).length;
    assert.ok(drawn >= 5 && drawn < 50, `positive control: some drawn, the rest cut: ${v.xs.repr}`);
    const fired = Number((await bench("print(len(calls))")).stdout.trim());
    assert.ok(fired >= drawn && fired <= drawn + 1, `fired ${fired} for ${drawn} drawn`);
});

test("a list that contains itself is drawn finite", { skip, timeout: 180000 }, async () => {
    const r = await bench("loop = [1]\nloop.append(loop)\nd = {}\nd['me'] = d");
    const v = byName(r);
    assert.equal(v.loop.repr, "<list, len() = 2>");
    assert.equal(v.d.repr, "<dict, len() = 1>");
});

test("a container of ten million items is drawn within the bound, with no whole-container repr", { skip, timeout: 180000 }, async () => {
    const r = await bench("calls = []\nclass Mine:\n    def __repr__(self):\n        calls.append(1)\n        return 'MINE'\nbig = [Mine()] * 10**7\nbigset = set(range(10**6))\nbigstr = 'é' * 10**8\nbigbytes = b'z' * 10**8");
    assert.equal(r.ok, true, JSON.stringify(r));
    const v = byName(r);
    assert.equal(v.big.repr, "<list, len() = 10000000>");
    assert.equal(v.bigset.repr, "<set, len() = 1000000>");
    for (const k of ["bigstr", "bigbytes"]) assert.ok(v[k].repr.length <= PY_VAR_REPR_MAX && v[k].repr.endsWith("…"), `${k}: ${v[k].repr}`);
    assert.match((await bench("print(len(calls))")).stdout, /^0\s*$/m);
});

test("numpy and pandas are drawn by their own summarising repr, within the cap", { skip, timeout: 180000 }, async () => {
    const r = await bench("import numpy as np, pandas as pd\ngrid = np.arange(24).reshape(4, 6)\nbig = np.zeros(10**7)\nframe = pd.DataFrame({'a': range(1000), 'b': range(1000)})");
    assert.equal(r.ok, true, JSON.stringify(r));
    const v = byName(r);
    assert.match(v.grid.repr, /^array\(\[\[ ?0, +1, /);
    assert.match(v.big.repr, /^array\(\[0\., +0\./);
    assert.ok(v.frame.repr.length <= PY_VAR_REPR_MAX && !v.frame.repr.includes(PY_VAR_REPR_FAILED), v.frame.repr);
});

// --- listing changes nothing ---

test("listing the values leaves the namespace and `_` as the cell left them", { skip, timeout: 180000 }, async () => {
    const first = await bench("_ = 'mine'\nk = [1, 2]\nprint(sorted(globals()), _)");
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(byName(first).k.repr, "[1, 2]", "positive control: the listing read k");
    const second = await bench("print(sorted(globals()), _)");
    assert.equal(second.stdout.trim(), first.stdout.trim(), "same names, same `_`, after the tab listed them");
});

// --- plain text ---

test("a repr carrying markup comes back as that text, unchanged", { skip, timeout: 180000 }, async () => {
    const r = await bench("markup = '<b>x</b>'\nimg = ['<img src=x onerror=alert(1)>']");
    const v = byName(r);
    assert.equal(v.markup.repr, "'<b>x</b>'");
    assert.equal(v.img.repr, "['<img src=x onerror=alert(1)>']");
});

// --- what an ml answer holds ---

test("a variable holding an ml answer shows the FAKE the worker was given, and a secret handle shows its name", { skip, timeout: 180000 }, async () => {
    const FAKE = "wml-fake-4f9c2a";
    const r = await cell("tok = await ml.read_token()\nh = await ml.secret()", { persist: true, wire: true },
        (call) => call.call === "secret" ? { value: { $secret: "DB_PASS" } } : { value: FAKE });
    assert.equal(r.ok, true, JSON.stringify(r));
    const v = byName(r);
    assert.equal(v.tok.repr, `'${FAKE}'`);
    assert.equal(v.h.repr, "<secret 'DB_PASS'>");
});

// --- not for an agent's run ---

test("a run's own cell (not the bench) reports names and types and no value", { skip, timeout: 180000 }, async () => {
    const r = await cell("secret_like = 'hunter2'", { wire: true, run: "values-run" });
    assert.equal(r.ok, true, JSON.stringify(r));
    const v = byName(r);
    assert.equal(v.secret_like?.type, "str", "positive control: listed");
    assert.ok(!("repr" in v.secret_like), JSON.stringify(v.secret_like));
});
