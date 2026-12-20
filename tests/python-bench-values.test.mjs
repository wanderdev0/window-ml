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
import { benchVarsScript } from "../src/python/bench-vars.ts";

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
/** Forget every kept variable, so a row that counts a __repr__'s calls is not fed by an earlier row's objects. */
const reset = () => cell("", { benchReset: true });
const byName = (r) => Object.fromEntries((r.bench?.vars ?? []).map((v) => [v.name, v]));

/**
 * Run one listing of what the namespace holds NOW under `tracemalloc` and return its answer and its peak in bytes. The cell that
 * starts the trace is itself listed straight after it, and that listing is what is measured; a second cell reads the peak and stops
 * the trace. Allocation does not depend on how loaded the machine is, as a timing does: a listing that repr's a 10^8-character
 * str whole allocates ~100 MB, one that slices it first about 1 MB (the trace's own bookkeeping and the cell's tail included).
 */
async function listingPeak() {
    const listed = await bench("import tracemalloc\ntracemalloc.start()\ntracemalloc.reset_peak()");
    const read = await bench("print('PEAK', tracemalloc.get_traced_memory()[1])\ntracemalloc.stop()");
    const peak = Number(/PEAK (\d+)/.exec(read.stdout)?.[1]);
    assert.ok(Number.isFinite(peak), "positive control: tracemalloc ran in the sandbox: " + JSON.stringify(read));
    return { listed, peak };
}
const PEAK_BOUND = 10 * 1024 * 1024;

// --- the value ---

test("a kept variable is listed with a bounded one-line repr beside its name and type", { skip, timeout: 180000 }, async () => {
    const r = await bench("n = 7\nxs = [1, 2, 3]\ns = 'a' * 5000\nd = {'k': [1, 2]}\ntext = 'line one\\nline two'\nbig_list = list(range(1000))\nt1 = (1,)\ndq = __import__('collections').deque([1, 2])\nod = __import__('collections').OrderedDict(a=1)");
    assert.equal(r.ok, true, JSON.stringify(r));
    const v = byName(r);
    assert.equal(v.n.repr, "7");
    assert.equal(v.n.type, "int");
    assert.equal(v.xs.repr, "[1, 2, 3]");
    assert.equal(v.d.repr, "{'k': [1, 2]}");
    assert.equal(v.t1.repr, "(1,)");
    assert.equal(v.dq.repr, "deque([1, 2])");
    assert.equal(v.od.repr, "OrderedDict([('a', 1)])");
    assert.ok(v.s.repr.length <= PY_VAR_REPR_MAX && v.s.repr.endsWith("…"), `a 5000-char string is cut: ${v.s.repr}`);
    assert.ok(!/\n/.test(v.text.repr), "one line: " + JSON.stringify(v.text.repr));
    assert.equal(v.big_list.repr.length, PY_VAR_REPR_MAX, "a long list is drawn element by element until the cap");
    assert.ok(v.big_list.repr.startsWith("[0, 1, 2, 3, 4, ") && v.big_list.repr.endsWith("…"), v.big_list.repr);
});

test("a container of another type over the per-level cap is shown as its type and length, never repr'd", { skip, timeout: 180000 }, async () => {
    // pydevd's SafeRepr walks list/tuple/set/frozenset/deque/dict/OrderedDict itself; any other container (a Counter, a
    // defaultdict, a list subclass with its own repr) is repr'd whole only when it is small, else `<Type, len() = N>`.
    const r = await bench("import collections as c\nclass Sub(list):\n    def __repr__(self): return 'SUB'\nsmall = c.Counter('ab')\nc60 = c.Counter(range(60))\nc61 = c.Counter(range(61))\nbigc = c.Counter(range(10**6))\ndd = c.defaultdict(int, {i: 1 for i in range(100)})\nsub = Sub(range(61))\nnested = [c.Counter(range(21))]");
    assert.equal(r.ok, true, JSON.stringify(r));
    const v = byName(r);
    assert.match(v.small.repr, /^Counter\(\{'a': 1, 'b': 1\}\)$/);
    assert.match(v.c60.repr, /^Counter\(/);
    assert.equal(v.c61.repr, "<Counter, len() = 61>");
    assert.equal(v.bigc.repr, "<Counter, len() = 1000000>");
    assert.equal(v.dd.repr, "<defaultdict, len() = 100>");
    assert.equal(v.sub.repr, "<Sub, len() = 61>");
    assert.equal(v.nested.repr, "[<Counter, len() = 21>]", "inside a list the cap is 20");
});

test("a dict-like whose VALUE is a long container is shown as its type and length, not repr'd whole", { skip, timeout: 180000 }, async () => {
    await reset();
    try {
        const r = await bench("import collections as c\ndd = c.defaultdict(list, {'k': list(range(61))})\nhuge = c.defaultdict(list, {'k': list(range(3 * 10**7))})\nsmall = c.defaultdict(list, {'k': [1]})");
        assert.equal(r.ok, true, JSON.stringify(r));
        // Allocation first: the listing alone, under tracemalloc. The whole repr of the 3*10^7-item list is hundreds of MB.
        const { listed, peak } = await listingPeak();
        assert.ok(peak < PEAK_BOUND, `listing a defaultdict holding a 3*10^7-item list allocated a peak of ${peak} bytes`);
        const v = byName(listed);
        assert.equal(v.dd.repr, "<defaultdict, len() = 1>");
        assert.equal(v.huge.repr, "<defaultdict, len() = 1>", "one 3*10^7-item list inside is never repr'd");
        assert.match(v.small.repr, /^defaultdict\(<class 'list'>, \{'k': \[1\]\}\)$/);
    } finally {
        await reset(); // a 3*10^7 list left in the namespace would spend later rows' listing budget
    }
});

test("a dict-like whose KEY is a long container is shown as its type and length, not repr'd whole", { skip, timeout: 180000 }, async () => {
    await reset();
    try {
        const r = await bench("import collections as c\nkk = c.defaultdict(int, {tuple(range(61)): 1})\nfk = c.defaultdict(int, {frozenset(range(61)): 1})\nsmall = c.defaultdict(int, {(1, 2): 1})");
        assert.equal(r.ok, true, JSON.stringify(r));
        const v = byName(r);
        assert.equal(v.kk.repr, "<defaultdict, len() = 1>", "a 61-item tuple key is over the cap");
        assert.equal(v.fk.repr, "<defaultdict, len() = 1>", "a 61-item frozenset key is over the cap");
        assert.match(v.small.repr, /^defaultdict\(<class 'int'>, \{\(1, 2\): 1\}\)$/, "positive control: a small key is repr'd");
    } finally {
        await reset();
    }
});

test("a walked container's inner cap is 20: 21 small elements are cut at twenty", { skip, timeout: 180000 }, async () => {
    const r = await bench("cut = [[0] * 21]");
    assert.equal(byName(r).cut.repr, "[[" + Array(20).fill("0").join(", ") + ", ...]]");
});

test("the listing's total time is bounded: values past PY_VAR_REPR_TOTAL_MS are the placeholder", { skip, timeout: 180000 }, async () => {
    await reset();
    const n = Math.ceil(env.PY_VAR_REPR_TOTAL_MS / env.PY_VAR_REPR_MS) + 5;
    const t0 = Date.now();
    let r;
    try {
        r = await bench("import types as _t\n_g = _t.ModuleType('libmod').__dict__\nexec(\"class Spin:\\n    def __repr__(self):\\n        while True: pass\", _g)\n" + Array.from({ length: n }, (_, i) => `a${String(i).padStart(2, "0")} = _g['Spin']()`).join("\n") + "\nzz = 1");
    } finally { await reset(); } // the spinners would spend the next rows' budget
    assert.equal(r.ok, true, JSON.stringify(r));
    const v = byName(r);
    assert.equal(v.zz.repr, PY_VAR_REPR_FAILED, "sorts last, after the budget was spent");
    assert.ok(Date.now() - t0 < env.PY_VAR_REPR_TOTAL_MS + 3000, `ended at the total bound: ${Date.now() - t0} ms`);
});

test("the depth cap: two levels are drawn and a third is cut, as pydevd's SafeRepr does", { skip, timeout: 180000 }, async () => {
    const r = await bench("two = [[1]]\nthree = [[[1]]]\ndeep = {'a': {'b': {'c': 1}}}");
    const v = byName(r);
    assert.equal(v.two.repr, "[[1]]");
    assert.equal(v.three.repr, "[[[...]]]");
    assert.equal(v.deep.repr, "{'a': {'b': {...}}}");
});

// --- the cap ---

test("the cap and the placeholder are named exports of python-env", () => {
    assert.equal(typeof env.PY_VAR_REPR_MAX, "number");
    assert.ok(Number.isInteger(env.PY_VAR_REPR_MAX) && env.PY_VAR_REPR_MAX > 8);
    assert.equal(typeof env.PY_VAR_REPR_FAILED, "string");
    // The grace is time a hostile repr runs unchecked after its deadline: kept short, and raising it is a decision made here.
    assert.ok(env.PY_VAR_REPR_GRACE_MS > 0 && env.PY_VAR_REPR_GRACE_MS <= 10, `PY_VAR_REPR_GRACE_MS: ${env.PY_VAR_REPR_GRACE_MS}`);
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
    // PY_VAR_REPR_MS is 100: a deadline of seconds (a mutant at 10 s) must fail this, a slow machine must not.
    assert.ok(Date.now() - t0 < 5000, `the loop ended at its deadline, not waited out: ${Date.now() - t0} ms`);
});

test("a __repr__ that catches the timeout exception in a loop is still ended, and its except did catch it", { skip, timeout: 180000 }, async () => {
    // The loop is in a method the __repr__ calls, so the except is in the CALLER's frame, which the core's stop reaches as
    // CPython means it to; the same except in the loop's own frame is the row below.
    const t0 = Date.now();
    const r = await bench("after = 1\n" + LIBCLASS("Stubborn", "    caught = 0\n    @staticmethod\n    def spin():\n        while True: pass\n    def __repr__(self):\n        while True:\n            try:\n                self.spin()\n            except BaseException:\n                type(self).caught += 1\n") + "st = _g['Stubborn']()");
    assert.equal(r.ok, true, JSON.stringify(r));
    const v = byName(r);
    assert.deepEqual({ type: v.st.type, repr: v.st.repr }, { type: "Stubborn", repr: PY_VAR_REPR_FAILED });
    assert.equal(v.after.repr, "1");
    assert.ok(Date.now() - t0 < 5000, `ended near its deadline: ${Date.now() - t0} ms`);
    const n = await bench("print('CAUGHT', type(st).caught)");
    assert.match(n.stdout, /CAUGHT [1-9]/, "it ended though its except caught the stop: " + JSON.stringify(n));
    await reset();
});

// CPython gh-152375 (fixed upstream in 3.14.7, carried by the restricted fork since c582a1f3): a sys.monitoring JUMP
// callback's raise skipped every handler in the frame where the loop jumped (except, a with's exit, finally), so the
// stop reached only the caller. Each row below was red on a core without the fix.

test("a __repr__'s own except, in the frame whose loop the stop cut, runs", { skip, timeout: 180000 }, async () => {
    const r = await bench(LIBCLASS("Own", "    caught = 0\n    def __repr__(self):\n        try:\n            while True: pass\n        except BaseException:\n            type(self).caught += 1\n            raise\n") + "own = _g['Own']()");
    assert.equal(byName(r).own.repr, PY_VAR_REPR_FAILED, "positive control: it was cut");
    const n = await bench("del own\nprint('CAUGHT', _g['Own'].caught)");
    try { assert.match(n.stdout, /CAUGHT [1-9]/, JSON.stringify(n)); } finally { await reset(); }
});

// --- a repr cut at its deadline: the person's cleanup still runs ---
// Past the deadline the bound raises once and then holds off for PY_VAR_REPR_GRACE_MS, so a `finally` or a context manager's exit
// inside the person's __repr__ puts back what it changed before the next cell reads it. The class is the person's: LIBCLASS
// defines it in a module dict so the dialect sees an ordinary instance.

/**
 * Keep one object whose __repr__ runs `body` (indented 8) and loops inside it, with `res` (a name the setup bound) as its `self.res`;
 * return the next cell's answer, after the listing that cut it.
 */
async function cutInside(setup, body, next, res = "None") {
    await reset();
    try {
        const listed = await bench(setup + "\n" + LIBCLASS("Cut", "    def __repr__(self):\n" + body + "\n") + `cut = _g['Cut']()\ncut.res = ${res}`);
        assert.equal(listed.ok, true, JSON.stringify(listed));
        assert.equal(byName(listed).cut.repr, PY_VAR_REPR_FAILED, "positive control: the repr was cut at its deadline");
        return await bench("del cut\n" + next); // its listing would draw `cut` again, and block on a lock left held
    } finally { await reset(); } // the object would be cut again in every later listing
}

test("a pandas option_context inside a cut repr is restored: display.max_colwidth reads 10 after the listing", { skip, timeout: 180000 }, async () => {
    // The context manager is kept alive: an abandoned @contextmanager generator's finally runs when GC closes it, which would
    // restore the option without the `with`'s exit ever running.
    const r = await cutInside("import pandas as pd\npd.set_option('display.max_colwidth', 10)",
        "        import pandas as pd\n        cm = pd.option_context('display.max_colwidth', 7)\n        type(self).keep = cm\n        with cm:\n            while True: pass",
        "print('WIDTH', pd.get_option('display.max_colwidth'))");
    assert.match(r.stdout, /WIDTH 10\b/, JSON.stringify(r));
});

test("a DataFrame whose own repr is cut at its deadline leaves pandas' display options as they were", { skip, timeout: 180000 }, async () => {
    await reset();
    try {
        const listed = await bench("import pandas as pd\npd.set_option('display.max_rows', 50000)\npd.set_option('display.max_colwidth', 10)\nframe = pd.DataFrame({'a': range(50000)})");
        assert.equal(listed.ok, true, JSON.stringify(listed));
        assert.equal(byName(listed).frame.repr, PY_VAR_REPR_FAILED, "positive control: its repr was cut");
        const r = await bench("print('OPTS', pd.get_option('display.max_colwidth'), pd.get_option('display.max_rows'))");
        assert.match(r.stdout, /OPTS 10 50000\b/, JSON.stringify(r));
    } finally {
        // pandas' options outlive a reset: left at 50000 rows, a later row's 1000-row frame is drawn whole, not summarised.
        await bench("import pandas as pd\npd.reset_option('display.max_rows')\npd.reset_option('display.max_colwidth')");
        await reset();
    }
});

test("a threading.Lock held by `with` inside a cut repr is released: the next cell acquires it", { skip, timeout: 180000 }, async () => {
    const r = await cutInside("import threading\nL = threading.Lock()",
        "        with self.res:\n            while True: pass",
        "print('GOT', L.acquire(blocking=False))", "L");
    assert.match(r.stdout, /GOT True/, JSON.stringify(r));
});

test("a threading.Semaphore held by `with` inside a cut repr is released (its exit is Python, not C): the next cell acquires it", { skip, timeout: 180000 }, async () => {
    const r = await cutInside("import threading\nS = threading.Semaphore(1)",
        "        with self.res:\n            while True: pass",
        // Its acquire takes the Condition's lock first, which a skipped exit can leave held: ask without blocking, or a cell waits forever.
        "print('GOT', not S._cond._lock.locked() and S.acquire(blocking=False))", "S");
    assert.match(r.stdout, /GOT True/, JSON.stringify(r));
});

test("a redirect_stdout inside a cut repr is undone: a value listed after it is drawn under the stdout one listed before it was", { skip, timeout: 180000 }, async () => {
    // Each cell installs its own stdout, so a redirect left set reaches only the rest of the same listing: `a_before`
    // sorts before `cut` and `later` after it, and each records the stdout it was drawn under.
    await reset();
    try {
        const classes = "class Cut:\n    def __repr__(self):\n        import contextlib, io\n        with contextlib.redirect_stdout(io.StringIO()):\n            while True: pass\n" +
            "class Seen:\n    seen = []\n    def __repr__(self):\n        import sys\n        type(self).seen.append(type(sys.stdout).__name__)\n        return 'seen'\n";
        const listed = await bench(`import types as _t\n_g = _t.ModuleType('libmod').__dict__\nexec(${JSON.stringify(classes)}, _g)\na_before = _g['Seen']()\ncut = _g['Cut']()\nlater = _g['Seen']()`);
        assert.equal(listed.ok, true, JSON.stringify(listed));
        const v = byName(listed);
        assert.deepEqual([v.a_before.repr, v.cut.repr, v.later.repr], ["seen", PY_VAR_REPR_FAILED, "seen"], "positive control: cut at its deadline, and both others drawn");
        const r = await bench("del a_before, cut, later\nprint('SEEN', *_g['Seen'].seen)");
        const m = /SEEN (\S+) (\S+)/.exec(r.stdout);
        assert.ok(m, JSON.stringify(r));
        assert.equal(m[2], m[1], "the value after the cut one was drawn under the listing's stdout, not the cut repr's StringIO");
    } finally { await reset(); }
});

// --- the person's own classes: drawn by their __repr__, as Jupyter does, once per drawn element ---

test("a person's class is drawn by its own __repr__", { skip, timeout: 180000 }, async () => {
    const r = await bench("class Mine:\n    def __repr__(self): return 'Mine<7>'\nm = Mine()\nboxed = [Mine(), 3]");
    const v = byName(r);
    assert.equal(v.m.repr, "Mine<7>");
    assert.equal(v.boxed.repr, "[Mine<7>, 3]");
});

const COUNTED = "calls = []\nclass Mine:\n    def __repr__(self):\n        calls.append(1)\n        return 'MINE'\n";

test("a person's __repr__ fires at most once per drawn element: a list of 100 fires only for those that fit the cap", { skip, timeout: 180000 }, async () => {
    await reset();
    const r = await bench(COUNTED + "xs = [Mine() for _ in range(100)]\ncalls.clear()");
    const v = byName(r);
    const drawn = (v.xs.repr.match(/MINE/g) ?? []).length;
    assert.ok(drawn >= 5 && drawn < 30, `positive control: some drawn, the rest cut: ${v.xs.repr}`);
    const fired = Number((await bench("print(len(calls))")).stdout.trim());
    assert.ok(fired >= drawn && fired <= drawn + 1, `fired ${fired} for ${drawn} drawn`);
});

test("a top-level object's __repr__ fires once per listing", { skip, timeout: 180000 }, async () => {
    await reset();
    await bench(COUNTED + "one = Mine()\ncalls.clear()");
    const fired = Number((await bench("print(len(calls))")).stdout.trim());
    assert.equal(fired, 1, "the first cell's listing drew `one` once (this cell's own listing comes after its print)");
});

test("a list that contains itself is drawn finite", { skip, timeout: 180000 }, async () => {
    const r = await bench("loop = [1]\nloop.append(loop)\nd = {}\nd['me'] = d");
    const v = byName(r);
    assert.equal(v.loop.repr, "[1, [...]]");
    assert.equal(v.d.repr, "{'me': {...}}");
});

test("a container of ten million items is drawn within the bound, element by element and never whole", { skip, timeout: 180000 }, async () => {
    await reset();
    const r = await bench(COUNTED + "big = [Mine()] * 10**7\nbigset = set(range(10**6))\nbigstr = 'é' * 10**8\nbigbytes = b'z' * 10**8\ncalls.clear()");
    assert.equal(r.ok, true, JSON.stringify(r));
    const v = byName(r);
    assert.ok(v.big.repr.startsWith("[MINE, MINE, ") && v.big.repr.length <= PY_VAR_REPR_MAX, v.big.repr);
    assert.ok(v.bigset.repr.startsWith("{0, 1, 2"), v.bigset.repr);
    for (const k of ["bigstr", "bigbytes"]) assert.ok(v[k].repr.length <= PY_VAR_REPR_MAX && v[k].repr.endsWith("…"), `${k}: ${v[k].repr}`);
    const fired = Number((await bench("print(len(calls))")).stdout.trim());
    assert.ok(fired > 0 && fired < 40, `a visit counter: ${fired} calls for ten million items`);
    // Allocation, not time: the listing alone peaks near 1 MB drawn right; a 10^8-character str or bytes repr'd whole is ~100 MB each.
    const { peak } = await listingPeak();
    assert.ok(peak < PEAK_BOUND, `listing these allocated a peak of ${peak} bytes`);
});

test("numpy and pandas are drawn by their own summarising repr, within the cap", { skip, timeout: 180000 }, async () => {
    // The first pandas DataFrame repr in a Python process imports its formatter modules (cold median 13.7 ms against
    // 2.1 ms warm); under CI load that passes PY_VAR_REPR_MS. Pay it in a plain cell, outside the listing's deadline.
    const w = await cell("import pandas as pd\nrepr(pd.DataFrame({'x': [1]}))");
    assert.equal(w.ok, true, JSON.stringify(w));
    const tStart = Date.now();
    const tBench = Date.now();
    const r = await bench("import numpy as np, pandas as pd\ngrid = np.arange(24).reshape(4, 6)\nbig = np.zeros(10**7)\nframe = pd.DataFrame({'a': range(1000), 'b': range(1000)})\nprint('ROWS', pd.get_option('display.max_rows'))");
    const benchMs = Date.now() - tBench;
    assert.equal(r.ok, true, JSON.stringify(r));
    // An earlier row that raised max_rows and left it would have this frame drawn whole, past its deadline on a slow machine.
    assert.match(r.stdout, /ROWS 60\b/, "pandas' display.max_rows is its default here");
    const v = byName(r);
    assert.match(v.grid.repr, /^array\(\[\[ ?0, +1, /);
    assert.match(v.big.repr, /^array\(\[0\., +0\./);
    if (v.frame.repr.length > PY_VAR_REPR_MAX || v.frame.repr.includes(PY_VAR_REPR_FAILED)) console.error(`python-bench-values frame failure: bench_ms=${benchMs} total_ms=${Date.now() - tStart} loadavg=${JSON.stringify(os.loadavg())} availableParallelism=${os.availableParallelism()}`);
    assert.ok(v.frame.repr.length <= PY_VAR_REPR_MAX && !v.frame.repr.includes(PY_VAR_REPR_FAILED), v.frame.repr);
});

// --- listing changes nothing ---

test("listing the values leaves the namespace and `_` as the cell left them", { skip, timeout: 180000 }, async () => {
    await reset();
    const first = await bench("_ = 'mine'\nout = 'mine'\nk = [1, 2]\nprint(sorted(globals()), _)");
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(byName(first).k.repr, "[1, 2]", "positive control: the listing read k");
    const second = await bench("print(_, 'k' in globals())");
    assert.equal(second.stdout.trim(), "mine True", "`_` and the names are as the cell left them, after the tab listed them");
    // The helpers must not have been bound into the namespace itself (a listing run with `globals: ns` would leave these).
    // Every name the listing script binds at its top level, read from the script itself, so a helper added later is covered too.
    const bound = new Set();
    for (const line of benchVarsScript(true, []).split("\n")) {
        let m;
        if ((m = /^(?:async )?def (\w+)/.exec(line)) || (m = /^class (\w+)/.exec(line)) || (m = /^for (\w+)/.exec(line))) bound.add(m[1]);
        else if ((m = /^import (.+)$/.exec(line))) for (const part of m[1].split(",")) bound.add(part.trim().split(/\s+as\s+/).pop());
        else if ((m = /^([A-Za-z_][\w, ]*?)\s*=(?!=)/.exec(line))) for (const n of m[1].split(",")) bound.add(n.trim());
    }
    assert.ok(bound.has("_jv") && bound.has("_one") && bound.has("out"), "positive control: the derived list holds the import alias, a def and `out`: " + [...bound]);
    const mine = new Set(["_", "k", "out"]);
    const helpers = [...bound].filter((n) => !mine.has(n));
    const peek = await bench(`print([n for n in ${JSON.stringify(helpers)} if n in globals()], out)`);
    assert.equal(peek.stdout.trim(), "[] mine", "no helper of the listing is a name in the person's namespace, and the person's `out` is theirs: " + peek.stdout);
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

test("a run's cell that RAISES reports names and types and no value either", { skip, timeout: 180000 }, async () => {
    const r = await cell("secret_like = 'hunter2'\nraise ValueError('boom')", { wire: true, run: "values-run-raise" });
    assert.equal(r.ok, false, JSON.stringify(r));
    const v = byName(r);
    assert.equal(v.secret_like?.type, "str", "positive control: listed on the error path");
    assert.ok(!("repr" in v.secret_like), JSON.stringify(v.secret_like));
});

test("a run's cell whose wrapper itself fails (the worker's catch path) reports no value either", { skip, timeout: 180000 }, async () => {
    // The first cell empties `__builtins__`: the NEXT cell's setup throws before the cell runs, and the worker answers from its
    // catch, with the scope manifest of what the run kept. That manifest is names and types.
    await cell("secret_like = 'hunter2'\nglobals()['__builtins__'] = {}", { wire: true, run: "values-run-catch" });
    const r = await cell("pass", { wire: true, run: "values-run-catch" });
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.match(r.error, /NameError/, "positive control: this is the catch path");
    const v = byName(r);
    assert.equal(v.secret_like?.type, "str", "positive control: the manifest rode the failure");
    assert.ok(!("repr" in v.secret_like), JSON.stringify(v.secret_like));
});

test("a run's namespace never has a __repr__ called for the listing", { skip, timeout: 180000 }, async () => {
    const r = await cell("calls = []\nclass Mine:\n    def __repr__(self):\n        calls.append(1)\n        return 'M'\nm = Mine()\nprint('before', len(calls))", { wire: true, run: "values-run-norepr" });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(!("repr" in byName(r).m), JSON.stringify(byName(r).m));
    const n = await cell("print('calls', len(calls))", { wire: true, run: "values-run-norepr" });
    assert.match(n.stdout, /calls 0/, n.stdout);
});

// --- the time bound's sys.monitoring tool ---

// The listing takes a free sys.monitoring tool id for its own run (3, else 4; 4 is also the cancel's spend, lockdown.ts), switches
// its events off and frees it on every path, and only while the bench's listing itself runs. What a listing does when the ids
// are taken or a person's tool holds one is tests/python-bench-vars-monitoring.test.mjs (the readonly worker clears a cell's tools).
const PEEK = "import sys\nprint('TOOLS', sys.monitoring.get_tool(3), sys.monitoring.get_tool(4))";

test("no sys.monitoring tool is registered inside a cell, before or after a listing", { skip, timeout: 180000 }, async () => {
    const first = await bench("x = [1]\n" + PEEK);
    assert.match(first.stdout, /TOOLS None None/, first.stdout);
    assert.equal(byName(first).x.repr, "[1]", "positive control: the listing ran after that cell");
    assert.match((await bench(PEEK)).stdout, /TOOLS None None/, "the listing freed its id");
    const run = await cell("y = [2]\n" + PEEK, { wire: true, run: "mon-run" });
    assert.match(run.stdout, /TOOLS None None/, "a run's cell: none live either");
    assert.ok(!("repr" in byName(run).y), "and a run's listing draws nothing, so takes no tool");
});

test("two listings in a row both get a tool id: the first one's is free again", { skip, timeout: 180000 }, async () => {
    const a = await bench("p = [1]");
    const b = await bench("q = [2]");
    assert.equal(byName(a).p.repr, "[1]");
    assert.equal(byName(b).q.repr, "[2]");
    assert.equal(byName(b).p.repr, "[1]");
});

test("a listing cut short by an interrupt leaves no tool registered", { skip, timeout: 180000 }, async () => {
    // A KeyboardInterrupt raised inside a value's __repr__: what the bench's Stop delivers mid-listing.
    const r = await bench("import types as _t\n_g = _t.ModuleType('libmod').__dict__\nexec(\"class Stop:\\n    def __repr__(self): raise KeyboardInterrupt\", _g)\nstop = _g['Stop']()");
    assert.equal(r.ok, false, "the interrupt ended the run's answer");
    assert.match((await bench("del stop\n" + PEEK)).stdout, /TOOLS None None/);
});

// --- a huge str ---

test("a 10^8-character str is drawn within the per-variable bound: sliced before repr, not the placeholder", { skip, timeout: 180000 }, async () => {
    await reset();
    await bench("huge = 'é' * 10**8\ntiny = 1");
    // The listing of the cell above, alone, under tracemalloc: ~1 MB when the str is sliced before repr, ~100 MB when it is repr'd whole.
    const { listed: r, peak } = await listingPeak();
    assert.ok(peak < PEAK_BOUND, `listing a 10^8-character str allocated a peak of ${peak} bytes`);
    const v = byName(r);
    assert.notEqual(v.huge.repr, PY_VAR_REPR_FAILED, "it did not run out its time");
    assert.ok(v.huge.repr.length <= PY_VAR_REPR_MAX && v.huge.repr.endsWith("…"), v.huge.repr);
    assert.equal(v.tiny.repr, "1");
});
