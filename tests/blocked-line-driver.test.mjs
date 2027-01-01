// blocked-line-driver.test.mjs — the driver every full Python cell is awaited through (ml-facade.ts, `drive`) changes
// nothing a cell or its reader sees: its value, its error's text, its cancel. Under real CPython through the real wrapper,
// each cell once with the driver and once without. Self-skips without dist/pyodide.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserSetup, wrapUserScript, injectInputs } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide"), DATA = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const skip = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs")) ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";
/** The runner's one line that awaits the cell, and the same line with the driver taken out. */
const DRIVEN = "await _ml_pts.drive(_ml_user_ret)", BARE = "await _ml_user_ret";

let py = null, wireMaker = null;
before(async () => {
    if (skip) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    await startPackages(py);
    wireMaker = py.runPython(`
import json as _j, asyncio as _a
def _w(rec):
    async def send(raw, buf=None):
        q = _j.loads(raw)
        refusal = rec(raw, None if buf is None else len(buf))
        # A call named 'slow' is still waiting when the calls after it are answered.
        await _a.sleep(.2 if 'slow' in raw else .005)
        if refusal: return _j.dumps({"seq": q["seq"], "error": {"code": "Refused", "message": refusal}})
        return _j.dumps({"seq": q["seq"], "value": {"code": 0}})
    return send
_w`, { globals: py.toPy({}) });
}, { timeout: 240000 });

/** The name of what the runner awaits the cell through in this namespace. */
const driverOf = (ns) => String(py.runPython("_ml_pts.drive.__name__", { globals: ns }));

/** One cell on the full path; `driven` false runs it with the driver taken out of the runner's line. */
async function run(code, driven = true, notes = [], during, onSend) {
    const ns = py.globals.get("dict")(), sent = [];
    injectInputs(ns, null, undefined);
    ns.set("_ml_send", wireMaker((raw, bytes) => { sent.push({ ...JSON.parse(raw), ...(bytes == null ? {} : { bytes }) }); return onSend?.(bytes); }));
    ns.set("_ml_stopped", (t) => { notes.push(JSON.parse(String(t))); });
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    assert.equal(driverOf(ns), "_Drive", "the driver itself is in place, not the plain await of a cell with no note channel");
    let script = wrapUserScript(code, "run", null);
    assert.equal(script.split(DRIVEN).length, 2, "the runner awaits the cell through the driver, at one place");
    if (!driven) script = script.replace(DRIVEN, BARE);
    during?.(ns);
    await py.runPythonAsync(script, { globals: ns });
    const text = (k) => { const v = ns.get(k); return v == null ? null : String(v); };
    const r = { value: text("_json_result"), out: text("_stdout"), err: text("_err") };
    ns.destroy();
    return { ...r, sent };
}

/** The cell with the driver and without it gives the same value, output and whole error text. */
async function same(code) {
    const a = await run(code), b = await run(code, false);
    assert.deepEqual([a.value, a.out, a.err], [b.value, b.out, b.err], code);
    return a;
}

// --- what a cell gives ---

test("the value and the output of a cell are the same with the driver, awaiting or not", { skip }, async () => {
    for (const code of [
        "1 + 1", "print('a')\nreturn {'k': [1, None]}", "result = 3", "",
        "import asyncio\nawait asyncio.sleep(0)\nprint('b')\nreturn 'x'",
        "import asyncio\nasync def f(n):\n    await asyncio.sleep(0.001 * n)\n    return n\nreturn await asyncio.gather(f(2), f(1))",
        "r = await ml.sh.run(['a'])\nreturn r['code']",
        "import asyncio\nasync def g():\n    for i in range(3):\n        await asyncio.sleep(0)\n        yield i\nreturn [x async for x in g()]",
    ]) assert.equal((await same(code)).err, null, code);
});

// --- what a failed cell's reader gets: the whole text ---

test("an uncaught error's whole text is the same with the driver: at the cell's own level, and inside its own functions", { skip }, async () => {
    for (const code of [
        "raise ValueError('top')", "import asyncio\nawait asyncio.sleep(0)\n1 / 0",
        "import asyncio\nasync def f():\n    await asyncio.sleep(0)\n    raise ValueError('in')\nawait f()",
        "def f():\n    raise KeyError('sync')\nf()",
        "async def f():\n    raise ValueError('a')\ntry:\n    await f()\nexcept ValueError as e:\n    raise RuntimeError('b') from e",
        "import asyncio\ntry:\n    await asyncio.sleep(0)\n    1 / 0\nexcept ZeroDivisionError:\n    raise RuntimeError('c')",
        "import sys\nsys.exit(3)", "raise StopIteration(4)", "raise KeyboardInterrupt()", "raise GeneratorExit()",
        "import asyncio\nraise asyncio.CancelledError('own')",
        "import asyncio\nasync def f(n):\n    await asyncio.sleep(0)\n    raise ValueError(n)\nasync with asyncio.TaskGroup() as g:\n    g.create_task(f(1))\n    g.create_task(f(2))",
        // Not shorter: a limit that is over before its timer is set ends in another error, in one run of the two.
        "import asyncio\nawait asyncio.wait_for(asyncio.sleep(1), .1)",
    ]) assert.ok((await same(code)).err, code);
});

test("no frame of ours is in the text beyond the runner's own line", { skip }, async () => {
    const { err } = await run("async def f():\n    raise ValueError('x')\nawait f()");
    assert.equal((err.match(/File "<exec>"/g) ?? []).length, 1, err);
    assert.doesNotMatch(err, /__await__|drive/);
});

// --- a cancel and an interrupt reach the cell ---

const CANCEL = (how) => `import asyncio
t = asyncio.current_task()
asyncio.get_running_loop().call_later(.002, ${how})
try:
    await asyncio.sleep(1)
    print('slept')
except BaseException as e:
    print(type(e).__name__, e)
finally:
    print('finally')
await asyncio.sleep(0)
return 'after'`;

test("a cancel of the cell's task is thrown in where the cell waits, once, and the cell goes on or ends as without the driver", { skip }, async () => {
    const r = await same(CANCEL("t.cancel, 'why'"));
    assert.equal(r.out, "CancelledError why\nfinally\n");
    assert.equal(r.value, '"after"');
    assert.match((await same("import asyncio\nasyncio.get_running_loop().call_later(.002, asyncio.current_task().cancel)\nawait asyncio.sleep(1)")).err, /CancelledError/);
});

/** One cell with a Stop written the way the offscreen document writes it, when the cell first calls `press()`. */
async function stoppedCell(code, driven) {
    const flag = new Int32Array(new SharedArrayBuffer(8));
    py.setInterruptBuffer(flag);
    let pressed = false;
    try { return await run(code, driven, [], (ns) => ns.set("press", () => { if (!pressed) Atomics.store(flag, 0, 2); pressed = true; })); }
    finally { Atomics.store(flag, 0, 0); py.setInterruptBuffer(undefined); }
}

test("a Stop is the same KeyboardInterrupt with the driver, its whole text included, and a cell that catches it goes on as before", { skip }, async () => {
    // The press and the spin are one line: the interpreter looks at the flag once in many turns, so only one line can be named.
    const spin = "    while True: press()";
    for (const [code, want] of [
        [`import asyncio\nasync def f():\n    await asyncio.sleep(0)\n${spin}\nawait f()`, /KeyboardInterrupt/],
        [`import asyncio\nawait asyncio.sleep(0)\ntry:\n${spin}\nexcept KeyboardInterrupt:\n    print('caught')\nfinally:\n    print('finally')\nawait asyncio.sleep(0)\nreturn 'after'`, null],
    ]) {
        const a = await stoppedCell(code, true), b = await stoppedCell(code, false);
        assert.deepEqual([a.value, a.out, a.err], [b.value, b.out, b.err], code);
        if (want) assert.match(a.err, want); else assert.deepEqual([a.value, a.out, a.err], ['"after"', "caught\nfinally\n", null]);
    }
});

/** The driver around a coroutine of the test's own, driven by hand. */
const byHand = async (body) => {
    const ns = py.globals.get("dict")(); injectInputs(ns, null, undefined);
    ns.set("_ml_send", wireMaker(() => {}));
    ns.set("_ml_stopped", () => {});
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    assert.equal(driverOf(ns), "_Drive");
    try { return JSON.parse(String(py.runPython(`import json as _tj, types as _tt
@_tt.coroutine
def _y(v): return (yield v)
_log = []
async def _c():
    try:
        while True: _log.append(["got", await _y(len(_log))])
    except BaseException as e:
        _log.append(type(e).__name__)
        if type(e) is ValueError: return "ended"
        raise
    finally: _log.append("finally")
_g = _ml_pts.drive(_c()).__await__()
${body}
_tj.dumps(_log)`, { globals: ns }))); } finally { ns.destroy(); }
};

test("send, throw and close go through to the cell's coroutine", { skip }, async () => {
    assert.deepEqual(await byHand(`_log.append(_g.send(None)); _log.append(_g.send("a"))
try: _g.throw(ValueError("x"))
except StopIteration as s: _log.append(s.value)`), [0, ["got", "a"], 2, "ValueError", "finally", "ended"]);
    assert.deepEqual(await byHand(`_g.send(None); _g.close()`), ["GeneratorExit", "finally"]);
    assert.deepEqual(await byHand(`_g.send(None)
try: _g.throw(KeyError("k"))
except KeyError as e: _log.append(str(e))`), ["KeyError", "finally", "'k'"]);
});

// --- what the driver never reads ---

test("the position is read off exact coroutines only: nothing of an awaitable the cell made is touched", { skip }, async () => {
    const notes = [];
    const r = await run(`import asyncio
touched = []
class W:
    def __await__(self): return asyncio.sleep(.02).__await__()
    def __getattribute__(self, n):
        touched.append(n)
        return object.__getattribute__(self, n)
t = asyncio.create_task(ml.sh.run(['a']))
await asyncio.sleep(0)
await W()
await t
return touched`, true, notes);
    assert.equal(r.err, null);
    assert.equal(r.value, "[]");
});

test("`cr_await` is read at one place in the wrapper, and that place holds the object to exactly a coroutine first", () => {
    const src = fs.readFileSync(path.resolve(import.meta.dirname, "../src/python/ml-facade.ts"), "utf8");
    const lines = src.split("\n").filter((l) => !/^\s*#/.test(l)), at = lines.flatMap((l, i) => (l.includes("cr_await") ? [i] : []));
    assert.equal(at.length, 1);
    assert.match(lines.slice(at[0] - 2, at[0]).join("\n"), /^\s*while type\(c\) is _CORO and /);
    assert.match(src, /_CORO = type\(_co\)/);
});

// --- what is told while a call waits ---

test("while a call waits, a cell that runs on says so, and its next stop is told", { skip }, async () => {
    const notes = [];
    const { sent, err } = await run("import asyncio\nt = asyncio.create_task(ml.sh.run(['a']))\nawait asyncio.sleep(0)\nawait t", true, notes);
    assert.equal(err, null);
    assert.equal(sent[0].site.at.line, 3);
    assert.deepEqual(notes.map((n) => n && n.line), [null, 4]);
});

/** A DataFrame is kept in place, on line 7, while an earlier call waits. */
const KEEPS = "import asyncio\nimport pandas as pd\ndf = pd.DataFrame({'n': [1, 2, 3]})\nt = asyncio.create_task(ml.sh.run(['slow']))\nawait asyncio.sleep(0)\nprint('now')\nml.vars.set('t', df)\nprint('kept')\nawait t";

test("a table kept in place sends its bytes and the place of its own call, and the earlier waiting call is told that place, then that the cell runs on", { skip, timeout: 60000 }, async () => {
    const notes = [], { sent, err, out } = await run(KEEPS, true, notes);
    assert.deepEqual([err, out], [null, "now\nkept\n"]);
    const [earlier, set] = sent;
    assert.deepEqual(sent.map((c) => c.call), ["sh.run", "vars.set"]);
    assert.ok(set.bytes > 0, "the table's bytes went beside the request");
    assert.equal("bytes" in earlier, false, "a call with no table sends none");
    const { line, col, endLine, endCol } = set.site;
    assert.deepEqual([line, col, endLine, endCol], [7, 0, 7, "ml.vars.set('t', df)".length]);
    assert.deepEqual(set.site.at, { line, col, endLine, endCol }, "stopped at the call itself");
    assert.deepEqual(notes.map((n) => n && n.line), [null, 7, null, 9]);
});

test("a table's call that is stopped while it waits ends the cell with the error at that call's line, as without the driver, and no place stays told", { skip, timeout: 60000 }, async () => {
    const notes = [], ended = [];
    for (const driven of [true, false]) {
        const r = await run(KEEPS, driven, driven ? notes : [], undefined, (bytes) => bytes == null ? undefined : "stopped");
        assert.ok(r.sent.at(-1).bytes > 0, "it is the table's call that was stopped");
        ended.push([r.value, r.out, r.err]);
    }
    assert.deepEqual(ended[0], ended[1]);
    assert.equal(ended[0][1], "now\n", "nothing after the call ran");
    assert.match(ended[0][2], /line 7[^]*stopped/);
    assert.deepEqual(notes.map((n) => n && n.line), [null, 7, null]);
});

// --- the restricted dialect has no await, so no driver is in its path ---

test("a cell inside the dialect has no coroutine to drive: await is refused, and the script never names the driver", { skip, timeout: 240000 }, async (t) => {
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) return t.skip("the stock core");
    const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"].map((f) => [f, fs.readFileSync(path.join(DATA, f), "utf8")]));
    const nodes = JSON.parse(FILES["whitelist.json"]).nodes;
    assert.equal(String(await py.runPythonAsync(dialectSetup(FILES))), "");
    const script = wrapUserScript("import asyncio\nawait asyncio.sleep(0)", "run", { nodes });
    assert.ok(!script.includes("_ml_pts.drive"));
    const ns = py.globals.get("dict")();
    injectInputs(ns, null, undefined);
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    await py.runPythonAsync(script, { globals: ns });
    assert.equal(String(ns.get("_ml_not_in_dialect")), "not in dialect: Await (line 2)");
    ns.destroy();
});
