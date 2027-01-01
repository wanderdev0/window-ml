// tests/python-left-cells.test.mjs — the Tasks an approved Python cell leaves run on after its return, as that cell's (cell-left.ts,
// lockdown.ts `_ml_make_left`), in the real Python worker under real CPython with a fake `self`. Self-skips unless
// dist/pyodide and the boot's wheels are there.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { Worker } from "node:worker_threads";
import { pathToFileURL } from "node:url";
import { PY_PACKAGE_LOADS } from "../src/python/python-env.ts";
import { INT_SLOTS, claimStart, dropUnstarted } from "../src/python/cell-left.ts";
import { CELL_DROPPED } from "../src/python/py-lease.ts";

const PYODIDE = path.resolve(import.meta.dirname, "../dist/pyodide");
const skip = (() => {
    try {
        const pk = JSON.parse(fs.readFileSync(path.join(PYODIDE, "pyodide-lock.json"), "utf8")).packages ?? {};
        const file = (n) => (pk[n] ?? pk[Object.keys(pk).find((k) => k.toLowerCase() === n.toLowerCase()) ?? ""])?.file_name;
        const missing = PY_PACKAGE_LOADS.filter((n) => !file(n) || !fs.existsSync(path.join(PYODIDE, file(n))));
        return missing.length ? `the boot's wheels are missing: ${missing.join(", ")}` : false;
    } catch { return "no dist/pyodide — run `npm run fetch-pyodide` to enable"; }
})();

const flag = new Int32Array(new SharedArrayBuffer(4 * INT_SLOTS));
let shim = null, handler = null;
const posted = [];
before(async () => {
    if (skip) return;
    shim = fs.mkdtempSync(path.join(os.tmpdir(), "wml-left-"));
    fs.mkdirSync(path.join(shim, "pyodide"));
    fs.writeFileSync(path.join(shim, "pyodide", "pyodide.mjs"),
        `import { loadPyodide as real } from ${JSON.stringify(pathToFileURL(path.join(PYODIDE, "pyodide.mjs")).href)};\n` +
        `export const loadPyodide = (o) => real({ ...o, indexURL: ${JSON.stringify(PYODIDE + "/")}, packageBaseUrl: ${JSON.stringify(PYODIDE + "/")} });\n`);
    globalThis.self = Object.assign(Object.create(globalThis), {
        name: "readonly",
        location: { href: pathToFileURL(shim + "/").href },
        postMessage: (m) => { posted.push(m); },
        addEventListener: (type, fn) => { if (type === "message") handler = fn; },
    });
    await import("../src/python/python-worker.ts");
    handler({ data: { interruptBuffer: flag } });
}, { timeout: 180000 });
after(() => { if (shim) fs.rmSync(shim, { recursive: true, force: true }); });

const until = async (what, ms = 60000) => {
    for (const end = Date.now() + ms; Date.now() < end;) { const v = what(); if (v) return v; await new Promise((r) => setTimeout(r, 5)); }
    throw new Error(`nothing within ${ms} ms; posted: ${JSON.stringify(posted).slice(-600)}`);
};

let next = 0;
/** Start a cell and answer its calls as they go out; `left` lets it leave work running. */
function start(code, { left = true, answer = true } = {}) {
    const id = ++next, from = posted.length, answered = new Set();
    handler({ data: { id, code, image: null, hardened: true, wire: true, run: "r1", ...(left ? { left: true } : {}) } });
    const mine = () => posted.slice(from);
    const pump = () => {
        for (const m of mine()) if (m.mlCall && m.id === id && !answered.has(m)) {
            answered.add(m);
            const seq = m.mlCall.seq;
            if (answer) setTimeout(() => handler({ data: { id, mlAnswer: { seq, answer: { seq, value: { code: 0, stdout: m.mlCall.args[0][0] } } } } }), 2);
        }
    };
    return {
        id,
        calls: () => mine().filter((m) => m.mlCall && m.id === id).map((m) => m.mlCall.args[0][0]),
        said: () => mine().filter((m) => m.leftSaid === id).map((m) => m.chunk).join(""),
        done: until(() => { pump(); return mine().find((m) => m.id === id && "ok" in m); }),
        over: () => until(() => { pump(); return mine().find((m) => m.leftOver === id)?.end; }, 15000),
        isOver: () => mine().some((m) => m.leftOver === id),
        sees: (f) => until(() => { pump(); return f(); }, 15000),
    };
}
const cancel = (c) => handler({ data: { cancelLeft: c.id } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T = { skip, timeout: 180000 };

// --- a Task outlives its cell ---

test("a Task runs on: its prints, its later call and its end are the cell's", T, async () => {
    const c = start(`import asyncio
async def go():
    await asyncio.sleep(0.05); print("later")
    r = await ml.sh.run(["after"]); print(r["stdout"]); globals()["got"] = r["stdout"]
t = asyncio.create_task(go())
print("now")
7`);
    const done = await c.done;
    assert.deepEqual([done.ok, done.left, done.stdout, done.value], [true, true, "now\n", 7], done.error);
    assert.deepEqual(await c.over(), { waiting: 0, error: "" });
    assert.deepEqual([c.calls(), c.said()], [["after"], "later\nafter\n"]);
    const next = start("got");
    assert.equal((await next.done).value, "after");
});

test("a cell that may leave nothing has its Tasks cancelled, as does one that leaves none", T, async () => {
    const a = start(`import asyncio\nasync def go():\n    await asyncio.sleep(0.05); print("no")\nt = asyncio.create_task(go()); 1`, { left: false });
    const d = await a.done;
    assert.deepEqual([d.ok, d.left], [true, undefined], d.error);
    const b = start(`import asyncio\nawait asyncio.sleep(0.01)\n2`);
    assert.equal((await b.done).left, undefined);
    await sleep(150);
    assert.deepEqual([a.said(), a.isOver(), b.isOver()], ["", false, false]);
});

test("a script that throws leaves its Tasks running too", T, async () => {
    const c = start(`import asyncio\nasync def go():\n    await asyncio.sleep(0.05); print("on")\nt = asyncio.create_task(go())\nraise ValueError("x")`);
    const d = await c.done;
    assert.equal(d.ok, false); assert.match(d.error, /ValueError: x/); assert.equal(d.left, true);
    await c.over();
    assert.equal(c.said(), "on\n");
});

test("the next cell runs beside it, each with its own output and calls", T, async () => {
    const a = start(`import asyncio
async def tick():
    for i in range(6): await asyncio.sleep(0.02); print("a", i); await ml.sh.run([f"a{i}"])
t = asyncio.create_task(tick()); 0`);
    await a.done;
    const b = start(`import asyncio
for i in range(4): await asyncio.sleep(0.03); print("b", i); await ml.sh.run([f"b{i}"])
9`);
    const d = await b.done;
    assert.deepEqual([d.value, d.stdout], [9, "b 0\nb 1\nb 2\nb 3\n"], d.error);
    await a.over();
    assert.equal(a.said(), "a 0\na 1\na 2\na 3\na 4\na 5\n");
    assert.deepEqual([a.calls(), b.calls()], [["a0", "a1", "a2", "a3", "a4", "a5"], ["b0", "b1", "b2", "b3"]]);
});

test("a Task started in an empty context is the cell's too: its prints, its calls and its cancel", T, async () => {
    const c = start(`import asyncio, contextvars
async def go():
    for i in range(400): await asyncio.sleep(0.02); print("p", i); await ml.sh.run([f"c{i}"])
t = asyncio.create_task(go(), context=contextvars.Context()); 0`);
    assert.equal((await c.done).left, true);
    await c.sees(() => c.calls().length >= 2);
    const b = start(`import asyncio\nawait asyncio.sleep(0.1)\nprint("b"); 1`, { left: false });
    assert.equal((await b.done).stdout, "b\n");
    assert.match(c.said(), /^p 0\np 1\n/);
    cancel(c);
    assert.equal((await c.over()).cancelled, true);
    const n = c.calls().length;
    await sleep(200);
    assert.equal(c.calls().length, n);
});

test("an answer that comes after its cell ended, with nothing left running, puts nothing in the run's names", T, async () => {
    const a = start(`import asyncio\nt = asyncio.ensure_future(ml.sh.run(["open"])); await asyncio.sleep(0.05); 1`, { left: false, answer: false });
    await a.done;
    const seq = posted.find((m) => m.mlCall && m.id === a.id).mlCall.seq;
    handler({ data: { id: a.id, mlAnswer: { seq, answer: { seq, value: { code: 0, stdout: "" }, table: {} }, buffer: new ArrayBuffer(8) } } });
    await sleep(20);
    const b = start(`[k for k in globals() if k.startswith("_ml_wbuf")]`);
    assert.deepEqual((await b.done).value, []);
});

// --- how it ends ---

test("an error nobody awaited is its end's error; one that was awaited is not", T, async () => {
    const a = start(`import asyncio\nasync def go():\n    await asyncio.sleep(0.02); raise KeyError("k")\nt = asyncio.create_task(go()); 0`);
    await a.done;
    assert.deepEqual(await a.over(), { waiting: 0, error: "KeyError: 'k'" });
    const b = start(`import asyncio
async def bad(): await asyncio.sleep(0.02); raise KeyError("k")
async def go():
    try: await asyncio.create_task(bad())
    except KeyError: print("seen")
t = asyncio.create_task(go()); 0`);
    await b.done;
    assert.deepEqual([await b.over(), b.said()], [{ waiting: 0, error: "" }, "seen\n"]);
});

test("a Task that waits for what only another cell can give does not keep it open, and that cell's wake makes it that cell's", T, async () => {
    const a = start(`import asyncio
q = asyncio.Queue()
async def go(): await asyncio.sleep(0.02); v = await q.get(); await ml.sh.run([v]); print("got", v)
t = asyncio.create_task(go()); 0`);
    await a.done;
    assert.deepEqual(await a.over(), { waiting: 1, error: "" });
    const b = start(`q.put_nowait("item"); 1`);
    const d = await b.done;
    assert.deepEqual([d.ok, d.left], [true, true], d.error);
    await b.over();
    assert.deepEqual([a.calls(), b.calls(), b.said()], [[], ["item"], "got item\n"]);
});

test("past the bound a cell keeps nothing and says so", T, async () => {
    const held = [];
    for (let i = 0; i < 4; i++) { const c = start(`import asyncio\nt${i} = asyncio.create_task(asyncio.sleep(8)); 0`); assert.equal((await c.done).left, true); held.push(c); }
    const c = start(`import asyncio\nt9 = asyncio.create_task(asyncio.sleep(8)); 0`);
    const d = await c.done;
    assert.deepEqual([d.ok, d.left, d.leftMany], [true, undefined, true], d.error);
    for (const h of held) { cancel(h); assert.equal((await h.over()).cancelled, true); }
});

// --- a cancel ---

test("a cancel runs the Task's finally, serves it no call, and spares another cell's Task", T, async () => {
    const other = start(`import asyncio\nasync def go():\n    await asyncio.sleep(0.4); print("spared")\ntt = asyncio.create_task(go()); 0`);
    await other.done;
    const c = start(`import asyncio
async def go():
    try: await asyncio.sleep(8)
    finally:
        print("bye")
        try: await ml.sh.run(["late"])
        except BaseException as e: print(type(e).__name__)
t = asyncio.create_task(go()); 0`);
    await c.done;
    cancel(c);
    const end = await c.over();
    assert.deepEqual([end.cancelled, end.waiting], [true, 0]);
    assert.match(c.said(), /^bye\n/);
    assert.deepEqual(c.calls(), []);
    await other.over();
    assert.equal(other.said(), "spared\n");
});

test("code that swallows every cancel is cut, and nothing of it runs after the end", T, async () => {
    const c = start(`import asyncio
async def go():
    while True:
        try: await asyncio.sleep(0.005); print(".", end="")
        except asyncio.CancelledError: pass
t = asyncio.create_task(go()); 0`);
    await c.done;
    cancel(c);
    const end = await c.over();
    assert.equal(end.cancelled, true);
    const then = c.said();
    await sleep(100);
    assert.equal(c.said(), then);
    assert.equal((await start("5").done).value, 5);
});

// --- an interrupt meant for one cell ---

/** Interrupt cell `id` after `ms` from another thread, as the offscreen document does: a loop that never awaits holds this one. */
const interrupt = (id, ms) => new Promise((done) => {
    const w = new Worker(`const { workerData: d } = require("node:worker_threads"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, d.ms); Atomics.store(d.flag, 1, 0); Atomics.store(d.flag, 2, d.id); Atomics.store(d.flag, 0, 2);`, { eval: true, workerData: { flag, id, ms } });
    w.on("exit", done);
});

test("an interrupt aimed at a left Task's loop ends that loop, and the channel is free again", T, async () => {
    const c = start(`import asyncio
async def go():
    await asyncio.sleep(0.05); print("in")
    while True: pass
t = asyncio.create_task(go()); 0`);
    await c.done;
    await interrupt(c.id, 400);
    // The document asked for it, so it says the row was cancelled; the worker says what it saw.
    assert.deepEqual(await c.over(), { waiting: 0, error: "" });
    assert.deepEqual([c.said(), [...flag].slice(0, 3)], ["in\n", [0, 0, 0]]);
    assert.equal((await start("6").done).value, 6);
});

test("an interrupt aimed at the running cell passes over another cell's Task that meets it first", T, async () => {
    const a = start(`import asyncio
async def tick():
    for i in range(40):
        await asyncio.sleep(0.005)
        sum(range(20000))
    print("whole")
t = asyncio.create_task(tick()); 0`);
    assert.equal((await a.done).left, true);
    const b = start(`import asyncio
while True: await asyncio.sleep(0.03); sum(range(1000))`);
    await sleep(60);
    await interrupt(b.id, 0);
    const d = await b.done;
    assert.equal(d.ok, false);
    assert.match(d.error, /KeyboardInterrupt/);
    assert.doesNotMatch(d.error, /in interrupt/);
    await a.over();
    assert.equal(a.said(), "whole\n");
});

test("an interrupt the loop's own code meets is put off until the cell's code runs, so a cell that mostly waits always ends", T, async () => {
    for (let i = 0; i < 12; i++) {
        const c = start(`import asyncio\nwhile True: await asyncio.sleep(0.002)`);
        await sleep(20);
        await interrupt(c.id, 0);
        assert.match((await Promise.race([c.done, sleep(3000).then(() => ({ error: "still running" }))])).error, /KeyboardInterrupt/, `round ${i}`);
    }
});

// --- a cell dropped before its start ---

test("a cell is either started or dropped, whichever came first, and a dropped one stays dropped under a later one's drop", () => {
    const slots = new Int32Array(new SharedArrayBuffer(4 * INT_SLOTS));
    assert.deepEqual([claimStart(slots, 3), dropUnstarted(slots, 3)], [true, false], "started first");
    assert.deepEqual([dropUnstarted(slots, 5), claimStart(slots, 5)], [true, false], "dropped first");
    assert.deepEqual([dropUnstarted(slots, 6), claimStart(slots, 5), claimStart(slots, 6), claimStart(slots, 7)], [true, false, false, true]);
});

test("a dropped cell runs nothing, and the next one runs on the same names", T, async () => {
    const id = next + 1, c = start("dropped_ran = 1");
    assert.equal(dropUnstarted(flag, id), true);
    const d = await c.done;
    assert.deepEqual([d.ok, d.error, posted.some((m) => m.id === id && m.started)], [false, CELL_DROPPED, false]);
    assert.equal((await start("'dropped_ran' in globals()").done).value, false);
});

// --- the run's end ---

test("dropping the run's names ends what still runs first", T, async () => {
    const c = start(`import asyncio\nkept = 1\nasync def go():\n    while True: await asyncio.sleep(0.01); print(kept, end="")\nt = asyncio.create_task(go()); 0`);
    await c.done;
    const id = ++next;
    handler({ data: { id, deleteRun: "r1" } });
    await until(() => posted.find((m) => m.id === id && "ok" in m));
    assert.equal(c.isOver(), true);
    assert.doesNotMatch(c.said(), /Error/);
});
