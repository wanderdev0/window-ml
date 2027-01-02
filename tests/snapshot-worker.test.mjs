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

// --- no image --------------------------------------------------------------------------------------------------------

test("no image over a limit, nor when a cell is posted meanwhile, which then runs", { skip, timeout: 400_000 }, async () => {
    const to = path.join(tmp, "none.img");
    const [, size, memory, stopped, next] = await worker([
        cell("y = 1"), save(to, { ...LIMITS, bytes: 1e6 }), save(to, { ...LIMITS, heap: 1e6 }), { ...save(to), noWait: true }, cell("y + 1"),
    ]);
    assert.deepEqual([size, memory, stopped].map((a) => a.saved.notSaved), ["size", "memory", "stopped"]);
    assert.equal(value(next), 2);
});

test("two lists are the same loads only in the same order, a library's names in any", () => {
    const a = { kind: "wheel", name: "a", sha256: "1" }, b = { kind: "library", name: "b", sha256: "2", names: ["x", "y"] };
    assert.equal(sameLoads([a, b], [a, { ...b, names: ["y", "x"] }]), true);
    for (const other of [[b, a], [a], [a, { ...b, names: ["x"] }], [a, { ...b, sha256: "3" }], [{ ...a, kind: "package" }, b]]) assert.equal(sameLoads([a, b], other), false);
});
