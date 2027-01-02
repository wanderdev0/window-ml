// snapshot-worker.test.mjs — a run's real Python worker saved, and another worker become it (src/python/python-worker.ts, snapshot-worker.ts).

// Each worker is a process (tests/fixtures/snapshot-worker-driver.mjs). The rows skip themselves without `dist/pyodide`.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { wheel } from "./fixtures/wheel-zip.mjs";
import { unpackWheel } from "../src/python/pkg-archive.ts";
import { sameLoads } from "../src/python/snapshot-worker.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const skip = fs.existsSync(path.join(ROOT, "dist/pyodide/pyodide.mjs")) ? false : "no dist/pyodide";
const LIMITS = { bytes: 256 * 2 ** 20, heap: 2 ** 30 };
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");

let tmp, n = 0;
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wml-snaptest-")); });
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** One worker: post the steps in turn, and give the answers. */
function worker(steps) {
    const file = path.join(tmp, `steps-${++n}.json`);
    fs.writeFileSync(file, JSON.stringify(steps));
    return new Promise((resolve, reject) => {
        const p = spawn(process.execPath, ["--import", "tsx", path.join(ROOT, "tests/fixtures/snapshot-worker-driver.mjs"), file], { cwd: ROOT, timeout: 170_000 });
        let text = "", err = "";
        p.stdout.on("data", (d) => { text += d; });
        p.stderr.on("data", (d) => { err += d; });
        p.on("close", (code) => {
            const line = text.split("\n").find((l) => l.startsWith("SNAPSHOT-DRIVER "));
            if (line) resolve(JSON.parse(line.slice(16))); else reject(new Error(`no answers (exit ${code}): ${(err || text).slice(-1500)}`));
        });
    });
}
const cell = (code, extra = {}) => ({ code, ...extra });
const inside = (code, extra = {}) => cell(code, { inside: true, ...extra });
const save = (to, limits = LIMITS) => ({ takeImage: { run: "r", limits }, save: to });
const restore = (from, given = {}, change) => ({ restore: { run: "r", wheels: [], libraries: [], ...given }, load: from, change });
const value = (a) => { assert.equal(a.ok, true, JSON.stringify(a).slice(0, 400)); return a.value; };

const bytes = wheel([["tinypkg.py", "VALUE = 7\n"]], { dist: "tinypkg-1.0.dist-info" });
const tiny = { filename: "tinypkg-1.0-py3-none-any.whl", sha256: sha(bytes), bytes: Buffer.from(bytes).toString("base64") };
const source = "RATE = 3\n\ndef triple(x):\n    return x * RATE\n";
const lib = { name: "mylib", source, sha256: sha(source), names: ["triple", "RATE"] };

// --- a run goes on in another worker ---------------------------------------------------------------------------------

let img, saved;
const made = () => saved ??= (async () => {
    img = path.join(tmp, "run.img");
    return worker([
        inside("from mylib import triple\nx = [1, 2, 3]\ntriple(5)", { libraries: [lib] }),
        cell("import tinypkg, asyncio, numpy as np\narr = np.arange(10)\nclass P:\n    def go(self): return tinypkg.VALUE\np = P()\nx.append(4)\nawait asyncio.sleep(0)\np.go()", { wheels: [tiny] }),
        save(img),
        cell("x.append(5)\nx"),
    ]);
})();

test("the run's names, its wheel, its library and its gate come back, and the saved worker goes on", { skip, timeout: 400_000 }, async () => {
    const [a, b, s, more] = await made();
    assert.equal(value(a), 15);
    assert.equal(value(b), 7);
    assert.ok(s.saved?.bytes > 1e6, JSON.stringify(s).slice(0, 300));
    assert.deepEqual(s.saved.loads.map((l) => [l.kind, l.name]), [["library", "mylib"], ["wheel", tiny.filename]]);
    assert.deepEqual(value(more), [1, 2, 3, 4, 5]);

    const [r, names, lazy, gate, refused, again] = await worker([
        restore(img, { wheels: [tiny], libraries: [lib] }),
        cell("[x, p.go(), int(arr.sum())]"),
        cell("import importlib, tinypkg, asyncio\nawait asyncio.sleep(0.01)\nimportlib.reload(tinypkg).VALUE", { wheels: [tiny] }),
        inside("from mylib import triple\ntriple(x[3])", { libraries: [lib] }),
        inside("open('/tmp/a', 'w')", { libraries: [lib] }),
        save(path.join(tmp, "second.img")),
    ]);
    assert.deepEqual(r.restore, { restored: true });
    assert.deepEqual(value(names), [[1, 2, 3, 4], 7, 45]);
    assert.equal(names.bench.id, b.bench.id, "the same namespace, not a new one");
    assert.equal(value(lazy), 7, "the wheel's files are there too");
    assert.equal(value(gate), 12);
    assert.ok(refused.notInDialect, "the gate still refuses");
    assert.ok(again.saved?.bytes > 1e6, "a restored worker can be saved again");
});

test("a Stop sent as a cell is launched ends it in a restored worker as in any, a handler the run set before the save included", { skip, timeout: 400_000 }, async () => {
    const to = path.join(tmp, "stop.img"), set = path.join(tmp, "handler.img"), loop = "for _ in range(2_000_000): pass\n'ran on'";
    const last = (r) => String(r.error ?? "none").trim().split("\n").at(-1);
    const [, s, , s2] = await worker([cell("x = 1"), save(to), cell("import signal\nhits = []\ndef mine(*a): hits.append(1)\nold = signal.signal(2, mine)"), save(set)]);
    assert.ok(s.saved?.bytes && s2.saved?.bytes, JSON.stringify([s, s2]).slice(0, 300));
    const [[r, cut, next], [r2, on, hits]] = await Promise.all([
        worker([restore(to), cell(loop, { stop: true }), cell("x")]),
        worker([restore(set), cell(loop, { stop: true }), cell("len(hits)")]),
    ]);
    assert.deepEqual([r.restore, r2.restore], [{ restored: true }, { restored: true }]);
    assert.deepEqual([cut.ok, last(cut)], [false, "KeyboardInterrupt"]);
    assert.equal(value(next), 1, "the names stay");
    assert.equal(value(on), "ran on");
    assert.equal(value(hits), 1);
});

// --- refused, with a fresh worker left -------------------------------------------------------------------------------

for (const [what, given, why] of [
    ["the wheel is not given", { libraries: [lib] }, "loads"],
    ["the library is gone", { wheels: [tiny] }, "loads"],
    ["the library has fewer names", { wheels: [tiny], libraries: [{ ...lib, names: ["triple"] }] }, "loads"],
    ["the library's source is not its pin's", { wheels: [tiny], libraries: [{ ...lib, source: source + "#\n" }] }, "loads"],
    ["the library has more names", { wheels: [tiny], libraries: [{ ...lib, names: [...lib.names, "other"] }] }, "loads"],
]) test(`${what}: refused, and the worker runs a fresh run`, { skip, timeout: 400_000 }, async () => {
    await made();
    const [r, x] = await worker([restore(img, given), cell("try:\n    x\n    r = 'kept'\nexcept NameError: r = 'fresh'\nr")]);
    assert.equal(r.restore.refused, why, JSON.stringify(r));
    assert.equal(value(x), "fresh");
});

test("a worker that has started refuses a restore", { skip, timeout: 400_000 }, async () => {
    await made();
    const [, r] = await worker([cell("1"), restore(img, { wheels: [tiny], libraries: [lib] })]);
    assert.equal(r.restore.refused, "layout");
});

test("an image cut short ends the worker: no cell runs in half a memory", { skip, timeout: 400_000 }, async () => {
    await made();
    const cut = path.join(tmp, "cut.img"), b = fs.readFileSync(img);
    fs.writeFileSync(cut, b.subarray(0, b.length >> 1));
    fs.copyFileSync(img + ".json", cut + ".json");
    const [r, x] = await worker([restore(cut, { wheels: [tiny], libraries: [lib] }), cell("1")]);
    for (const a of [r, x]) { assert.equal(a.ok, false, JSON.stringify(a).slice(0, 400)); assert.equal(a.fatal, true); }
});

test("a handle on a library this worker did not load is refused with nothing written", { skip, timeout: 400_000 }, async () => {
    await made();
    const other = path.join(tmp, "handle.img"), image = JSON.parse(fs.readFileSync(img + ".json", "utf8"));
    assert.ok(image.state.handles.length, "control: the image has handles");
    image.state.handles.push([image.state.handles.at(-1)[0] + 16, "/shared/packages/gone.so"]);
    fs.copyFileSync(img, other);
    fs.writeFileSync(other + ".json", JSON.stringify(image));
    const [r, x] = await worker([restore(other, { wheels: [tiny], libraries: [lib] }), cell("try:\n    x\n    r = 'kept'\nexcept NameError: r = 'fresh'\nr")]);
    assert.equal(r.restore.refused, "layout", JSON.stringify(r).slice(0, 300));
    assert.equal(value(x), "fresh");
});

// --- values a restore must carry whole ---------------------------------------------------------------------------------

// Freeing a list nested about 4,000 deep ends the interpreter in Node, in a worker that never was restored as well, so the
// row frees the depths any worker can.
test("lists nested up to 100,000 deep come back whole, and a later cell frees and makes them as in any worker", { skip, timeout: 400_000 }, async () => {
    const to = path.join(tmp, "deep.img"), depths = [1000, 5000, 10000, 100000];
    const [a, s] = await worker([cell(`def nest(n):\n    v = []\n    for _ in range(n): v = [v]\n    return v\nkept = {n: nest(n) for n in ${JSON.stringify(depths)}}\nlen(kept)`), save(to)]);
    assert.equal(value(a), 4);
    assert.ok(s.saved?.bytes, JSON.stringify(s).slice(0, 300));
    const [r, depth, freed, after] = await worker([
        restore(to),
        cell("def depth(v):\n    n = 0\n    while v: v = v[0]; n += 1\n    return n\n[depth(v) for v in kept.values()]"),
        cell("import gc\ndel kept[1000]\nkept[2000] = nest(2000)\ndel kept[2000]\ngc.collect()\nlen(kept)"),
        cell("[depth(v) for v in kept.values()]"),
    ]);
    assert.deepEqual(r.restore, { restored: true });
    assert.deepEqual(value(depth), depths);
    assert.equal(value(freed), 3);
    assert.deepEqual(value(after), depths.slice(1), "the worker goes on");
});

const zoned = (z) => inside(`import pandas as pd\nstr(pd.DataFrame({"t": ["2027-01-02 12:00:00+00:00"]}).astype({"t": "datetime64[ns, ${z}]"}))`);

test("time zones after a restore: one looked up before, one never looked up, and a bad name still asks", { skip, timeout: 400_000 }, async () => {
    const to = path.join(tmp, "zone.img"), BAD = "../../tmp/zone";
    const [a, bad, asks, s] = await worker([zoned("Europe/Paris"), zoned(BAD), inside("import zoneinfo\nzoneinfo.reset_tzpath(to=['/tmp/zones'])"), save(to)]);
    assert.match(value(a), /2027-01-02 13:00:00\+01:00$/);
    assert.ok(bad.notInDialect);
    assert.ok(asks.notInDialect, "only a cell outside the dialect changes the path");
    assert.ok(s.saved?.bytes);
    const [r, again, held, other] = await worker([restore(to), zoned(BAD), zoned("Europe/Paris"), zoned("Asia/Tokyo")]);
    assert.deepEqual(r.restore, { restored: true });
    assert.equal(again.notInDialect, bad.notInDialect, "the first cell after the restore");
    assert.equal(value(held), value(a));
    assert.match(value(other), /2027-01-02 21:00:00\+09:00$/, "its file is the start's own, in place again");
});

test("a changed search path for zone files is still changed after a restore, and a cell inside the dialect still asks for it", { skip, timeout: 400_000 }, async () => {
    const to = path.join(tmp, "zone-path.img"), ASKS = "an earlier cell changed where zone files are read from";
    // The first inside cell loads the dialect, which records the path as it then is.
    const [, set, before, s] = await worker([inside("1"), cell("import zoneinfo\nzoneinfo.reset_tzpath(to=['/tmp/zones'])\nlist(zoneinfo.TZPATH)"), zoned("Asia/Tokyo"), save(to)]);
    assert.deepEqual(value(set), ["/tmp/zones"]);
    assert.equal(before.notInDialect, ASKS, "control: it asks before the image");
    assert.ok(s.saved?.bytes);
    const [r, zone, plain, kept] = await worker([restore(to), zoned("Asia/Tokyo"), inside("1"), cell("import zoneinfo\nlist(zoneinfo.TZPATH)")]);
    assert.deepEqual(r.restore, { restored: true });
    assert.deepEqual([zone, plain].map((x) => x.notInDialect), [ASKS, ASKS]);
    assert.deepEqual(value(kept), ["/tmp/zones"]);
});

// What keeps an inside cell off such a worker is its mark (python-snapshot-offscreen.test.mjs): a restore cleans nothing.
test("a library name an approved cell replaced is still replaced after a restore", { skip, timeout: 400_000 }, async () => {
    const to = path.join(tmp, "replaced.img");
    const [, s] = await worker([cell("import pandas as pd\npd.DataFrame = lambda *a: 'mine'\n1"), save(to)]);
    assert.ok(s.saved?.bytes, JSON.stringify(s).slice(0, 300));
    const [r, name] = await worker([restore(to), cell("import pandas as pd\npd.DataFrame()")]);
    assert.deepEqual(r.restore, { restored: true });
    assert.equal(value(name), "mine");
});

// --- no image --------------------------------------------------------------------------------------------------------

test("no image over a limit, nor when a cell is posted meanwhile, which then runs", { skip, timeout: 400_000 }, async () => {
    const to = path.join(tmp, "none.img");
    const [, size, memory, stopped, next] = await worker([
        cell("y = 1"), save(to, { ...LIMITS, bytes: 1e6 }), save(to, { ...LIMITS, heap: 1e6 }), { ...save(to), noWait: true }, cell("y + 1"),
    ]);
    assert.deepEqual([size, memory, stopped].map((a) => a.saved.notSaved), ["size", "memory", "stopped"]);
    assert.equal(value(next), 2);
});

test("a wheel's compiled part, imported after the start, leaves the worker unsaved; installed and not imported, it does not", { skip, timeout: 400_000 }, async () => {
    // The core's own kiwisolver binary under another package's name: a library the start did not load.
    const dir = path.join(ROOT, "dist/pyodide"), { files } = await unpackWheel(new Uint8Array(fs.readFileSync(path.join(dir, fs.readdirSync(dir).find((f) => f.startsWith("kiwisolver-"))))));
    const [name, so] = files.find(([f]) => f.endsWith(".so"));
    const b = wheel([["latepkg/__init__.py", ""], [`latepkg/${name.split("/").at(-1)}`, Buffer.from(so)]], { dist: "latepkg-1.0.dist-info" });
    const late = { filename: "latepkg-1.0-py3-none-any.whl", sha256: sha(b), bytes: Buffer.from(b).toString("base64") };
    const to = path.join(tmp, "late.img");
    const [, before, imported, after] = await worker([cell("import numpy, kiwisolver", { wheels: [late] }), save(to), cell("from latepkg import _cext\n_cext.__name__", { wheels: [late] }), save(to)]);
    assert.ok(before.saved?.bytes, JSON.stringify(before).slice(0, 300));
    assert.equal(imported.ok, true, JSON.stringify(imported).slice(0, 300));
    assert.equal(after.saved.notSaved, "loads-late", JSON.stringify(after).slice(0, 300));
});

test("no image with a task that would not be cancelled, or with one function in the table that no library exports", { skip, timeout: 400_000 }, async () => {
    const to = path.join(tmp, "refused.img");
    const stays = "import asyncio\nasync def f():\n    while True:\n        try: await asyncio.sleep(3600)\n        except asyncio.CancelledError: pass\nt = asyncio.ensure_future(f())\nawait asyncio.sleep(0)";
    const [[, task], [, table, next]] = await Promise.all([
        worker([cell(stays), save(to)]),
        worker([cell("import ctypes\nback = ctypes.CFUNCTYPE(ctypes.c_int)(lambda: 7)"), save(to), cell("back()")]),
    ]);
    assert.deepEqual([task, table].map((s) => s.saved?.notSaved), ["pending-task", "layout"], JSON.stringify([task, table]).slice(0, 600));
    assert.equal(value(next), 7, "the worker goes on");
    assert.equal(fs.existsSync(to), false);
});

test("a task a cell left running was cancelled at its end, so it stops no image", { skip, timeout: 400_000 }, async () => {
    const to = path.join(tmp, "left.img");
    const [, s] = await worker([cell("import asyncio\nt = asyncio.ensure_future(asyncio.sleep(3600))\n1"), save(to)]);
    assert.ok(s.saved?.bytes, JSON.stringify(s).slice(0, 300));
    const [, gone] = await worker([restore(to), cell("t.cancelled()")]);
    assert.equal(value(gone), true);
});

test("two lists are the same loads only in the same order, a library's names in any", () => {
    const a = { kind: "wheel", name: "a", sha256: "1" }, b = { kind: "library", name: "b", sha256: "2", names: ["x", "y"] };
    assert.equal(sameLoads([a, b], [a, { ...b, names: ["y", "x"] }]), true);
    for (const other of [[b, a], [a], [a, { ...b, names: ["x"] }], [a, { ...b, sha256: "3" }], [{ ...a, kind: "package" }, b]]) assert.equal(sameLoads([a, b], other), false);
});
