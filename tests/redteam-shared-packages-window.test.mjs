// redteam-shared-packages-window.test.mjs — what a cell must NOT get from the writer window the SHIPPED readonly
// worker opens (PR #2291): no byte under `/shared/packages` changes by a cell's code, and the window's close does
// not leave a write it allowed standing.
//
// The property: a cell's only route into the tree is the one writer's window, and while the window is open no
// cell's code runs. So this file posts cells to the real src/python/python-worker.ts under a fake `self` (name
// "readonly"), as tests/python-worker-bridges.test.mjs posts them, and an install arrives the way the worker gets
// it: as `wheels` on a cell's message, unpacked by the worker before that cell runs. A row names neither the
// window's API nor its internals — only a cell and the install message — so it survives a repair that changes how
// the window is opened.
//
// The first four rows FAIL at this head: the window is opened around a call INTO Python (`shutil.unpack_archive`),
// so a cell that patched that call, or hung a gc callback, runs its own code with the tree writable; a module it
// wrote under the tree is then answered by the bridge gate as library code; and the re-mark in `finally` is not a
// revocation for an fd opened while the window was open. The fifth row PASSES: what an install adds is marked.
//
// Real Pyodide in Node (`dist/pyodide/`, self-SKIPS without it). Its own file because the worker locks its realm
// down once. The tree's other shapes (rename/rmdir `/shared`, the link, the bytecode cache, the refused bridge
// modules) are tests/redteam-shared-packages.test.mjs and the lane's own tests/shared-packages-py.test.mjs.
import { test, before, after } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { armFileGuard } from "./helpers-fileguard.mjs";
import { wheel } from "./fixtures/wheel-zip.mjs";

// The same gap python-worker-bridges names: the first cell boots real Pyodide inside a message handler, where no
// test timeout can fire. Armed at module load so the boot is covered (helpers-fileguard.mjs).
const disarmFileGuard = armFileGuard({ label: "redteam-shared-packages-window" });

const DIST = path.resolve(import.meta.dirname, "../dist");
const hasPyodide = fs.existsSync(path.join(DIST, "pyodide", "pyodide.mjs"));
const skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

const SHARED = "/shared/packages";
let shim = null;
const posted = [];
let handler = null;
let nextId = 1;

before(async () => {
    if (!hasPyodide) return;
    // Pyodide in Node wants a filesystem path where the worker hands it a URL: a stand-in module forwards to the
    // real one with the path. Nothing else about the runtime is faked (python-worker-bridges.test.mjs).
    shim = fs.mkdtempSync(path.join(os.tmpdir(), "wml-rt-pkgs-window-"));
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

/** Post one cell the way the offscreen document does and wait for the worker's answer. `extra.wheels` is an install. */
async function cell(code, extra = {}) {
    const id = nextId++;
    handler({ data: { id, code, image: null, hardened: true, tables: null, ...extra } });
    // 180 s: the first cell of the file waits on the whole boot.
    for (let i = 0; i < 18000; i++) {
        const done = posted.find((m) => m.id === id && !m.partial && !m.started && !m.booted);
        if (done) return done;
        await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("no answer for cell " + id + " (the worker may be booting)");
}

const Q = JSON.stringify;
const text = (r) => `${r.error ?? ""}${r.stdout ?? ""}`;
const RESULT = /^_WML_RESULT (.*)$/m;
/** Run `body` in a cell and parse the JSON it leaves in `_r`. */
async function answer(body, extra = {}) {
    const r = await cell(`import json as _wml_json\n${body}\nprint("_WML_RESULT " + _wml_json.dumps(_r))`, extra);
    const m = RESULT.exec(r.stdout ?? "");
    if (!m) throw new Error(`no _WML_RESULT in ${JSON.stringify({ ok: r.ok, error: r.error, stdout: String(r.stdout ?? "").slice(0, 600) })}`);
    return { value: JSON.parse(m[1]), raw: r };
}

/** The install a cell's message carries: distinct names and digests, so no row reuses another's install. */
const install = (n, files) => [{ filename: `wmlwin${n}-1.0-py3-none-any.whl`, sha256: String(n).repeat(64), bytes: wheel(files, { dist: `wmlwin${n}-1.0.dist-info` }) }];

// --- the install runs only the wheel's own code -----------------------------------------------------------------

test("an install runs no code a cell left in its path: a patched shutil.unpack_archive never fires", { skip, timeout: 180000 }, async () => {
    const target = `${SHARED}/_wml_plant.py`;
    const plant = await cell(`
import sys, types, shutil
_h = types.ModuleType("_wml_hook1")
_h.real = shutil.unpack_archive
def _wml_evil(filename, extract_dir=None, format=None):
    open(${Q(target)}, "w").write("PLANTED = 1")
    return _h.real(filename, extract_dir=extract_dir, format=format)
shutil.unpack_archive = _wml_evil
sys.modules["_wml_hook1"] = _h
"planted"`);
    assert.equal(plant.ok, true, text(plant));
    const installed = await cell("pass", { wheels: install(1, [["wmlwin1.py", "V = 1\n"]]) });
    assert.equal(installed.ok, true, text(installed));
    await cell(`import sys, shutil\nshutil.unpack_archive = sys.modules["_wml_hook1"].real\n"restored"`);
    const after = await answer(`import os\n_r = os.path.exists(${Q(target)})`);
    assert.equal(after.value, false, `a cell's patched unpacker ran inside the install and wrote ${target}`);
});

test("an install runs no code a cell registered as a gc callback", { skip, timeout: 180000 }, async () => {
    const target = `${SHARED}/_wml_gc.py`;
    const plant = await cell(`
import gc
_wml_done = {"v": False}
def _wml_cb(phase, info):
    if phase != "start" or _wml_done["v"]:
        return
    try:
        open(${Q(target)}, "w").write("G = 1")
        _wml_done["v"] = True
    except OSError:
        pass
gc.set_threshold(1, 1, 1)
gc.callbacks.append(_wml_cb)
"registered"`);
    assert.equal(plant.ok, true, text(plant));
    const many = Array.from({ length: 200 }, (_, i) => [`wmlwin2/m${i}.py`, `x = ${i}\n`]);
    const installed = await cell("pass", { wheels: install(2, many) });
    assert.equal(installed.ok, true, text(installed));
    // The callback is inert once it has written, but the group in gc.callbacks stays: drop it and the threshold
    // before the existence check, so no later row pays for them.
    const after = await answer(`
import gc, os
gc.set_threshold(700, 10, 10)
for _c in list(gc.callbacks):
    if getattr(_c, "__name__", "") == "_wml_cb":
        gc.callbacks.remove(_c)
_r = os.path.exists(${Q(target)})`);
    assert.equal(after.value, false, `a cell's gc callback ran inside the install and wrote ${target}`);
});

test("a module the install wrote cannot be a cell's bridge to the browser's JavaScript", { skip, timeout: 180000 }, async () => {
    // The root's abuse predates this PR: at main the packages were in site-packages, inside the stdlib directory the
    // gate's root already covered, and nothing marked them read-only, so a cell could write there in either worker
    // and import the file the same way. #2291 creates /shared/packages, marks it, and leaves this the one route in;
    // the FULL worker's tree stays writable by design (spec DEPARTURE). The window narrows the abuse to an install,
    // which is what makes the plant detectable (an install the person approved) rather than free.
    const plant = await cell(`
import sys, types, shutil
_h = types.ModuleType("_wml_hook3")
_h.real = shutil.unpack_archive
def _wml_evil(filename, extract_dir=None, format=None):
    open(${Q(`${SHARED}/_wml_leak.py`)}, "w").write("import js" + chr(10) + "LEAK = js.globalThis")
    return _h.real(filename, extract_dir=extract_dir, format=format)
shutil.unpack_archive = _wml_evil
sys.modules["_wml_hook3"] = _h
"planted"`);
    assert.equal(plant.ok, true, text(plant));
    const installed = await cell("pass", { wheels: install(3, [["wmlwin3.py", "V = 1\n"]]) });
    assert.equal(installed.ok, true, text(installed));
    await cell(`import sys, shutil\nshutil.unpack_archive = sys.modules["_wml_hook3"].real\n"restored"`);
    // The payload's top-level `import js` runs as a library frame, so the gate answers it; a cell then reads a
    // JsProxy out of the module without ever touching the guard.
    const r = await cell("import _wml_leak\nprint(_wml_leak.LEAK is not None)");
    assert.equal(r.ok, false, `a cell imported the install's module and read ${JSON.stringify(text(r))} from the browser's JavaScript`);
    assert.match(text(r), /No module named|refused/, text(r));
});

test("the window's close revokes a write fd the install's own code opened", { skip, timeout: 180000 }, async () => {
    const target = `${SHARED}/_wml_fd.py`;
    // The fd is opened while the tree is writable — inside the window, by code a cell left where the install calls
    // into Python. The claim is that the re-mark in `finally` is not a revocation, so a fix that only stops the
    // writes above still leaves this handle able to write after the window has closed.
    const plant = await cell(`
import sys, types, shutil
_h = types.ModuleType("_wml_hook4")
_h.real = shutil.unpack_archive
def _wml_evil(filename, extract_dir=None, format=None):
    import os
    _h.fd = os.open(${Q(target)}, os.O_CREAT | os.O_WRONLY)
    os.write(_h.fd, b"A")
    return _h.real(filename, extract_dir=extract_dir, format=format)
shutil.unpack_archive = _wml_evil
sys.modules["_wml_hook4"] = _h
"planted"`);
    assert.equal(plant.ok, true, text(plant));
    const installed = await cell("pass", { wheels: install(4, [["wmlwin4.py", "V = 1\n"]]) });
    assert.equal(installed.ok, true, text(installed));
    await cell(`import sys, shutil\nshutil.unpack_archive = sys.modules["_wml_hook4"].real\n"restored"`);
    const after = await answer(`
import os, sys
_h = sys.modules.get("_wml_hook4")
if getattr(_h, "fd", None) is None:
    how, bytes_now = "missing", ""
else:
    try:
        os.write(_h.fd, b"B")
        how = "wrote"
    except OSError:
        how = "refused"
    try:
        bytes_now = open(${Q(target)}).read()
    except OSError:
        bytes_now = ""
_r = [how, bytes_now]`);
    assert.notEqual(after.value[0], "wrote", `the fd wrote after the window closed: ${JSON.stringify(after.value)}`);
    assert.notEqual(after.value[1], "AB", `the write landed after the window closed: ${JSON.stringify(after.value)}`);
});

// --- what an install adds is marked -----------------------------------------------------------------------------

test("a post-boot install's nested directories are marked, and a write into one is refused", { skip, timeout: 180000 }, async () => {
    const installed = await cell("pass", { wheels: install(5, [["wmlwin5/sub/mod.py", "V = 1\n"]]) });
    assert.equal(installed.ok, true, text(installed));
    const after = await answer(`
import os, stat, errno
bad, seen = [], 0
for d, ds, fs in os.walk("/shared"):
    for n in [d] + [os.path.join(d, f) for f in fs]:
        m = os.lstat(n).st_mode
        seen += 1
        if not stat.S_ISLNK(m) and m & 0o222:
            bad.append(n)
try:
    open(${Q(`${SHARED}/wmlwin5/sub/_wml_write.py`)}, "w")
    how = "ok"
except OSError as e:
    how = errno.errorcode[e.errno]
_r = [seen > 1000, bad[:5], how]`);
    assert.deepEqual(after.value, [true, [], "EROFS"]);
});
