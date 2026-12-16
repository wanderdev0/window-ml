// python-bench-values.test.mjs — the bench's variables tab shows each kept variable's VALUE: a bounded one-line repr computed in
// the sandbox, never a __repr__ of the person's own, never anything that changes the namespace.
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
    const r = await bench("n = 7\nxs = list(range(1000))\ns = 'a' * 5000\nd = {i: i for i in range(100)}\ntext = 'line one\\nline two'");
    assert.equal(r.ok, true, JSON.stringify(r));
    const v = byName(r);
    assert.equal(v.n.repr, "7");
    assert.equal(v.n.type, "int");
    assert.match(v.xs.repr, /^\[0, 1, 2, 3, 4, 5, \.\.\.\]$/, "a list is cut while it is built, to reprlib's few items");
    assert.ok(v.s.repr.length <= PY_VAR_REPR_MAX, `a 5000-char string is cut: ${v.s.repr.length}`);
    assert.ok(v.d.repr.length <= PY_VAR_REPR_MAX && v.d.repr.startsWith("{0: 0, 1: 1"), v.d.repr);
    assert.ok(!/\n/.test(v.text.repr), "one line: " + JSON.stringify(v.text.repr));
});

// --- the cap ---

test("the cap and the placeholder are named exports of python-env", () => {
    assert.equal(typeof env.PY_VAR_REPR_MAX, "number");
    assert.ok(Number.isInteger(env.PY_VAR_REPR_MAX) && env.PY_VAR_REPR_MAX > 8);
    assert.equal(typeof env.PY_VAR_REPR_FAILED, "string");
});

test("the length cap: exactly the cap is shown whole, one more is cut with the ellipsis", { skip, timeout: 180000 }, async () => {
    // A class outside __main__ whose repr is a string of the length asked, so reprlib's own limits do not decide the length.
    const make = (n) => `import types as _t\n_m = _t.ModuleType('shapes'); _g = _m.__dict__\nexec("class R:\\n    def __repr__(self): return 'x' * ${n}", _g)\nv${n} = _g['R']()\n`;
    const r = await bench(make(PY_VAR_REPR_MAX) + make(PY_VAR_REPR_MAX + 1));
    assert.equal(r.ok, true, JSON.stringify(r));
    const v = byName(r);
    assert.equal(v[`v${PY_VAR_REPR_MAX}`].repr, "x".repeat(PY_VAR_REPR_MAX), "at the cap: whole");
    const cut = v[`v${PY_VAR_REPR_MAX + 1}`].repr;
    assert.ok(cut.endsWith("…") && cut.length <= PY_VAR_REPR_MAX, `cap+1 is cut with the ellipsis: ${JSON.stringify(cut)}`);
    assert.equal(cut, "x".repeat(PY_VAR_REPR_MAX - 1) + "…");
});

// --- a repr that raises or does not return ---

test("a __repr__ that raises shows the type's name and the fixed placeholder", { skip, timeout: 180000 }, async () => {
    const r = await bench("n = 1\nimport types as _t\n_g = _t.ModuleType('boom').__dict__\nexec(\"class Boom:\\n    def __repr__(self): raise ValueError('nope')\", _g)\nb = _g['Boom']()");
    assert.equal(r.ok, true, JSON.stringify(r));
    const v = byName(r);
    assert.deepEqual({ type: v.b.type, repr: v.b.repr }, { type: "Boom", repr: PY_VAR_REPR_FAILED });
    assert.equal(v.n.repr, "1", "the others are listed all the same");
});

test("a __repr__ that loops is stopped under the time bound and shows the placeholder", { skip, timeout: 180000 }, async () => {
    const t0 = Date.now();
    const r = await bench("n = 2\nimport types as _t\n_g = _t.ModuleType('spin').__dict__\nexec(\"class Spin:\\n    def __repr__(self):\\n        while True: pass\", _g)\nsp = _g['Spin']()");
    assert.equal(r.ok, true, JSON.stringify(r));
    const v = byName(r);
    assert.deepEqual({ type: v.sp.type, repr: v.sp.repr }, { type: "Spin", repr: PY_VAR_REPR_FAILED });
    assert.equal(v.n.repr, "2");
    assert.ok(Date.now() - t0 < 20000, "the loop ended, it was not waited out");
});

// --- the person's own classes ---

test("a class defined in the cell is never asked for its __repr__: the type only, and nothing it does fires", { skip, timeout: 180000 }, async () => {
    const r = await bench("calls = []\nclass Mine:\n    def __repr__(self):\n        calls.append(1)\n        global fired\n        fired = True\n        return 'MINE'\nm = Mine()\nboxed = [Mine(), 3]");
    assert.equal(r.ok, true, JSON.stringify(r));
    const v = byName(r);
    assert.equal(v.m.type, "Mine");
    assert.equal(v.m.repr, undefined, "type only: no value field");
    assert.ok(!String(v.boxed.repr).includes("MINE"), `nor from inside a list: ${v.boxed.repr}`);
    assert.equal(v.calls.repr, "[]", "positive control: a plain list is shown");
    const after = await bench("print(calls, 'fired' in globals())");
    assert.match(after.stdout, /\[\] False/, "the side effect did not run when the tab listed the values");
    // Even one that claims another module: it is still the cell's own function.
    const claims = await bench("class Sly:\n    def __repr__(self):\n        calls.append(2)\n        return 'SLY'\nSly.__module__ = 'collections'\nsly = Sly()");
    assert.equal(byName(claims).sly.repr, undefined);
    assert.match((await bench("print(calls)")).stdout, /\[\]/);
});

// --- listing changes nothing ---

test("listing the values leaves the namespace and `_` as the cell left them", { skip, timeout: 180000 }, async () => {
    const first = await bench("_ = 'mine'\nk = [1, 2]\nprint(sorted(globals()), _)");
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(byName(first).k.repr, "[1, 2]", "positive control: the listing read k");
    const second = await bench("print(sorted(globals()), _)");
    assert.equal(second.stdout.trim(), first.stdout.trim(), "same names, same `_`, after the tab listed them");
    assert.equal(posted.filter((m) => m.id === first.id && m.partial).length >= 0, true);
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

// --- the person's class reached only through another object ---

// A library container's own __repr__ calls repr() on its elements directly, so reprlib's per-level guard never sees them. The
// listing must not fire a person's __repr__ whatever holds the instance, so one row per container, each defining a class
// whose __repr__ appends to a list, holding an instance in the container, and listing the variables.
const MINE = "class Mine:\n    def __repr__(self):\n        calls.append(1)\n        return 'MINE'\n    def __str__(self):\n        calls.append(2)\n        return 'MINE'\ncalls = []\nm = Mine()\n";
const HELD = {
    "collections.OrderedDict": "import collections\nheld = collections.OrderedDict(a=m)",
    "collections.deque": "import collections\nheld = collections.deque([m])",
    "collections.defaultdict": "import collections\nheld = collections.defaultdict(list)\nheld['k'].append(m)",
    "collections.Counter": "import collections\nheld = collections.Counter({m: 1})",
    "collections.ChainMap": "import collections\nheld = collections.ChainMap({'a': m})",
    "a dataclass from a library module": "import types as _t, dataclasses as _d\n_g = _t.ModuleType('libmod').__dict__\nexec('import dataclasses\\n@dataclasses.dataclass\\nclass LD:\\n    x: object', _g)\nheld = _g['LD'](m)",
    "a numpy object array": "import numpy as np\nheld = np.array([m], dtype=object)",
    "a pandas object column": "import pandas as pd\nheld = pd.DataFrame({'c': [m]})",
    "functools.partial": "import functools\nheld = functools.partial(print, m)",
    "a bound method of the object": "held = m.__repr__",
    "a class defined inside a function, held only in a list": "def mk():\n    class Hidden:\n        def __repr__(self):\n            calls.append(3)\n            return 'HIDDEN'\n    return Hidden()\nheld = [[mk()]]",
    "a class defined inside a function, held only by a library container": "import collections\ndef mk():\n    class Hidden:\n        def __repr__(self):\n            calls.append(3)\n            return 'HIDDEN'\n    return Hidden()\nheld = collections.OrderedDict(h=mk())",
};
for (const [name, held] of Object.entries(HELD)) {
    test(`a person's __repr__ held in ${name} does not fire when the tab lists the values`, { skip, timeout: 180000 }, async () => {
        const r = await bench(MINE + held);
        assert.equal(r.ok, true, JSON.stringify(r));
        const v = byName(r);
        assert.equal(typeof v.held.repr === "string" && v.held.repr.length > 0, true, `positive control: it is listed with a value: ${JSON.stringify(v.held)}`);
        assert.ok(!/MINE|HIDDEN/.test(v.held.repr), `the value came from the person's __repr__: ${v.held.repr}`);
        const after = await bench("print(calls)");
        assert.match(after.stdout, /\[\]/, `the listing fired the person's __repr__ or __str__: ${after.stdout}`);
    });
}

test("the person's classes are put back after a listing: their own __repr__ works for them again", { skip, timeout: 180000 }, async () => {
    await bench(MINE + "import collections\nheld = collections.deque([m])");
    const r = await bench("print(repr(m), str(m), type(m).__dict__['__repr__'].__name__, calls)");
    assert.match(r.stdout, /MINE MINE __repr__ \[1, 2\]/, r.stdout);
});

// --- a __repr__ that catches the timeout ---

test("a __repr__ that catches the timeout exception in a loop is still ended", { skip, timeout: 180000 }, async () => {
    const t0 = Date.now();
    const r = await bench("import types as _t\n_g = _t.ModuleType('stubborn').__dict__\nexec(\"class Stubborn:\\n    def __repr__(self):\\n        try:\\n            while True: pass\\n        except BaseException: pass\\n        while True:\\n            try:\\n                while True: pass\\n            except BaseException: pass\", _g)\nst = _g['Stubborn']()\nafter = 1");
    assert.equal(r.ok, true, JSON.stringify(r));
    const v = byName(r);
    assert.deepEqual({ type: v.st.type, repr: v.st.repr }, { type: "Stubborn", repr: PY_VAR_REPR_FAILED });
    assert.equal(v.after.repr, "1");
    assert.ok(Date.now() - t0 < 20000, `ended in ${Date.now() - t0} ms`);
});
