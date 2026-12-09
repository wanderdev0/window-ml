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
// The first four rows failed at d23f0536, where the window was opened around a call INTO Python
// (`shutil.unpack_archive`): a cell that patched that call, or hung a gc callback, ran its own code with the tree
// writable; a module it wrote under the tree was answered by the bridge gate as library code; and the re-mark in
// `finally` was not a revocation for an fd opened while the window was open. They pass from 80f09c48 and e3c3972af:
// the wheel is inflated in JS before the window opens and `put` runs only Emscripten FS calls.
//
// The rows after "what an install adds is marked" are the shapes probed against that repair: a crafted wheel is
// refused with its entry named before any byte is written, and a wheel that hits a file already in the tree leaves
// nothing a cell can write. Two rows are `{ todo }` until python-packages repairs that last shape: its message
// ("[object Object]" today) and a pre-check that refuses it before the first write, so no partial tree is left at
// all. The repair's pre-check makes the partial tree it replaces unassertable; what is pinned here is only that a
// failed install leaves nothing writable.
//
// Real Pyodide in Node (`dist/pyodide/`, self-SKIPS without it). Its own file because the worker locks its realm
// down once. The tree's other shapes (rename/rmdir `/shared`, the link, the bytecode cache, the refused bridge
// modules) are tests/redteam-shared-packages.test.mjs and the lane's own tests/shared-packages-py.test.mjs.
import { test, before, after } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { armFileGuard } from "./helpers-fileguard.mjs";
import { wheel, zip } from "./fixtures/wheel-zip.mjs";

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

// --- a crafted wheel writes nothing, and what it hits in the tree is marked ------------------------------------

/** A wheel of raw zip entries (`zip`, not `wheel()`: these shapes carry no dist-info and no RECORD, which the
 *  in-memory unpack does not require — the checks it does run are the point). Distinct digests across rows. */
const rawInstall = (label, bytes) => [{ filename: `wmlrt-${label}-1.0-py3-none-any.whl`, sha256: [...label].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("").padEnd(64, "0"), bytes }];

test("a crafted wheel is refused before any byte is written, with its entry named", { skip, timeout: 180000 }, async () => {
    // 2,000 incompressible bytes: the deflated body is about the archive's size, so the 8x bound passes and the
    // entry is refused by inflateEntry itself, not by the total.
    const deflated = zip([{ name: "wmlrt-def.py", data: randomBytes(2000), method: 8 }]);
    const nameLen = deflated[26] | (deflated[27] << 8);
    const csize = deflated[18] | (deflated[19] << 8) | (deflated[20] << 16) | (deflated[21] << 24);
    for (let i = 0; i < csize; i++) deflated[30 + nameLen + i] = 0xff;   // same length, not a deflate stream
    const shapes = [
        ["dotdot", zip([{ name: "wmlpkg/../_wml_esc.py", data: "x=1" }]), /empty, "\." or "\.\." segment/],
        ["absolute", zip([{ name: "/tmp/_wml_esc.py", data: "x=1" }]), /is an absolute path/],
        ["clash", zip([{ name: "wmlclash", data: "x=1" }, { name: "wmlclash/x.py", data: "y=1" }]), /which is a file/],
        ["duplicate", zip([{ name: "wmldup.py", data: "x=1" }, { name: "WMLDUP.PY", data: "y=1" }]), /is listed twice/],
        ["lying-size", zip([{ name: "wmlrt-lie.py", data: new Uint8Array(1 << 20), method: 8, usize: 16 }]), /inflates past its declared 16 bytes/],
        ["bomb", zip([{ name: "wmlrt-bomb.py", data: new Uint8Array(1 << 20), method: 8 }]), /over 8 times its/],
        ["deflate", deflated, /is not valid deflate data/],
    ];
    for (const [label, bytes, why] of shapes) {
        const r = await cell("pass", { wheels: rawInstall(label, bytes) });
        assert.equal(r.ok, false, `${label} was run: ${text(r)}`);
        assert.equal(r.installFailed, true, `${label}: ${text(r)}`);
        assert.match(String(r.error), why, `${label}: ${text(r)}`);
    }
    const after = await answer(`
import os, errno
try:
    open(${Q(`${SHARED}/_wml_rt_probe`)}, "w")
    how = "wrote"
except OSError as e:
    how = errno.errorcode[e.errno]
left = [p for p in ("/tmp/_wml_esc.py", "/shared/_wml_esc.py", ${Q(`${SHARED}/_wml_esc.py`)},
                    ${Q(`${SHARED}/wmlclash`)}, ${Q(`${SHARED}/WMLDUP.PY`)}, ${Q(`${SHARED}/wmlrt-lie.py`)},
                    ${Q(`${SHARED}/wmlrt-bomb.py`)}, ${Q(`${SHARED}/wmlrt-def.py`)}) if os.path.exists(p)]
_r = [how, left]`);
    assert.deepEqual(after.value, ["EROFS", []], JSON.stringify(after.value));
    // The refusals changed nothing: a good install still lands and imports.
    const ok = await cell("pass", { wheels: install(6, [["wmlwin6.py", "V = 1\n"]]) });
    assert.equal(ok.ok, true, text(ok));
    assert.equal((await cell("import wmlwin6\nwmlwin6.V")).ok, true);
});

test("a wheel that hits a file already in the tree leaves nothing a cell can write, and no window open", { skip, timeout: 180000 }, async () => {
    // The repair's pre-check will refuse this before the first write; today the files before the clash land and are
    // marked. Both states satisfy the claim, so the row asserts neither: whatever exists is read-only to a cell, and
    // the write itself is refused.
    const r = await cell("pass", { wheels: rawInstall("underfile", zip([{ name: "wmlrt_part.py", data: "A=1" }, { name: "six.py/_wmlrt_sub.py", data: "B=1" }])) });
    assert.equal(r.installFailed, true, text(r));
    const after = await answer(`
import os, errno
p = ${Q(`${SHARED}/wmlrt_part.py`)}
mode = oct(os.lstat(p).st_mode & 0o777) if os.path.exists(p) else "missing"
writable = mode != "missing" and bool(os.lstat(p).st_mode & 0o222)
try:
    open(p, "w")
    how = "wrote"
except OSError as e:
    how = errno.errorcode[e.errno]
_r = [mode, writable, how, os.path.exists(${Q(`${SHARED}/six.py/_wmlrt_sub.py`)})]`);
    assert.ok(after.value[0] === "missing" || after.value[0] === "0o444", JSON.stringify(after.value));
    assert.deepEqual([after.value[1], after.value[2], after.value[3]], [false, "EROFS", false], JSON.stringify(after.value));
});

test("a refused install writes nothing at all: a clash against the tree is found before the first write", { skip, timeout: 180000, todo: "packages: the repair adds a pre-check (FS.lookupNode over every entry, refusing the wheel whole on ENOTDIR/EISDIR); today put writes the entries before the clash and marks them after, python-worker.ts installWheels' documented partial-tree shape" }, async () => {
    const r = await cell("pass", { wheels: rawInstall("underfile3", zip([{ name: "wmlrt_part3.py", data: "A=1" }, { name: "six.py/_wmlrt_sub3.py", data: "B=1" }])) });
    assert.equal(r.installFailed, true, text(r));
    const after = await answer(`import os\n_r = os.path.exists(${Q(`${SHARED}/wmlrt_part3.py`)})`);
    assert.equal(after.value, false, "a refused install left part of the wheel in the tree");
});

test("that failure names the entry and the errno, not \"[object Object]\"", { skip, timeout: 180000, todo: "packages: installWheels formats an Emscripten FS.ErrnoError with String(e?.message ?? e), and the error has no message and no toString, so the person and the model get neither the entry nor ENOTDIR (python-worker.ts:521); python-packages carries the repair (entry quoted by pkg-archive's q(), cut at 200 chars, plus the errno)" }, async () => {
    const r = await cell("pass", { wheels: rawInstall("underfile2", zip([{ name: "wmlrt_part2.py", data: "A=1" }, { name: "six.py/_wmlrt_sub2.py", data: "B=1" }])) });
    assert.equal(r.installFailed, true, text(r));
    const err = String(r.error);
    assert.match(err, /six\.py|wmlrt_part2/, err);
    assert.match(err, /ENOTDIR/, err);
});
