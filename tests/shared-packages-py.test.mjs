// shared-packages-py.test.mjs — the installed packages are read-only to a cell and show at `/shared/packages/`
// (FILE_ATTACHMENTS.md, "`/shared/packages/`"): a cell's write, create, rename, delete or mode change under the tree
// fails with EROFS and the path. What the bridge gate claims is not this file's: the import routes only
// (PYODIDE_LOCKDOWN.md, step 2).
//
// Real Pyodide in Node (`dist/pyodide/`, self-SKIPS without it), booted in the readonly worker's order: packages,
// `sharePackages`, their `prepare`, `lockdownReadonly`, then cells through `wrapUserCode`. Its own file because
// `lockdown()` is once per realm.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { wrapUserCode, injectInputs } from "../src/python/python-runtime.ts";
import { lockdownReadonly } from "../src/python/lockdown.ts";
import { PY_PACKAGE_LOADS, PY_LAZY_LOADS, PY_STARTUP_PREPARE } from "../src/python/python-env.ts";
import { sharePackages, SHARED_PACKAGES } from "../src/python/shared-packages.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));
const skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

let py = null;
/** The harness module `lockdownReadonly` captured at boot; re-bound into every cell by `injectInputs`. */
let harness = null;
/** `site.getsitepackages()[0]` as the worker reads it at boot: after `sharePackages`, a link to `/shared/packages`. */
let sitePackages = "";
/** What `sharePackages` returned: the root and the one writer's window. */
let shared = null;

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    py.setStdout({ batched: () => {} });
    py.setStderr({ batched: () => {} });
    await py.loadPackage(PY_PACKAGE_LOADS);
    if (PY_LAZY_LOADS.length) await py.loadPackage(PY_LAZY_LOADS);
    sitePackages = String(py.runPython("import site\nsite.getsitepackages()[0]"));
    shared = sharePackages(py, sitePackages, true);
    if (PY_STARTUP_PREPARE) py.runPython(PY_STARTUP_PREPARE);
    ({ harness = null } = await lockdownReadonly(py, {}));
}, { timeout: 180000 });

/** Run one approved cell the way the readonly worker does. `{ error, value }`. */
async function cell(code) {
    injectInputs(py.globals, null, harness);
    await py.runPythonAsync(wrapUserCode(code, true));
    const err = py.globals.get("_err");
    const jr = py.globals.get("_json_result");
    let value;
    try { value = JSON.parse(jr); } catch { value = jr === undefined ? null : String(jr); }
    return { error: err ? String(err) : null, value };
}

/** A cell's attempt as Python: the errno's name it raised and the path it names, or "ok". */
const attempt = (body) => `import errno as _e\ntry:\n${body.split("\n").map((l) => "    " + l).join("\n")}\n    _r = "ok"\nexcept OSError as _x:\n    _r = _e.errorcode.get(_x.errno, str(_x.errno)) + ":" + str(_x.filename)\n_r`;

/** Assert a cell's attempt fails with EROFS naming `p`. */
async function refused(body, p, what) {
    const r = await cell(attempt(body));
    assert.equal(r.error, null, `setup: the cell ran, got ${r.error}`);
    assert.equal(r.value, `EROFS:${p}`, `${what}: got ${r.value}`);
}

const q = JSON.stringify;
/** A file and a directory of an installed package, and the two roots the tree is reached by. */
const FILE = "six.py";
const DIR = "pandas/io";
const roots = () => [SHARED_PACKAGES, sitePackages];

// --- the premise: a cell cannot write into site-packages ---------------------------------------------------------

test("a cell cannot create a file in site-packages: EROFS naming the path", { skip }, async () => {
    const target = `${sitePackages}/_wml_probe_write.py`;
    await refused(`open(${q(target)}, "w").write("X = 1\\n")`, target, "a cell's write under site-packages");
});

// --- each writer, on both paths: EROFS and the path ---------------------------------------------------------------

test("open for write, append and truncate-on-open of an installed file: EROFS, by either path", { skip }, async () => {
    for (const r of roots()) for (const mode of ["w", "a", "r+"]) {
        const p = `${r}/${FILE}`;
        await refused(`open(${q(p)}, ${q(mode)})`, p, `open(..., ${mode})`);
    }
});

test("create: a new file, a directory and a symlink in the tree: EROFS, by either path", { skip }, async () => {
    for (const r of roots()) {
        await refused(`open(${q(`${r}/_wml_new.py`)}, "x")`, `${r}/_wml_new.py`, "create a file");
        await refused(`import os\nos.mkdir(${q(`${r}/_wml_dir`)})`, `${r}/_wml_dir`, "mkdir");
        await refused(`import os\nos.symlink("/tmp", ${q(`${r}/_wml_link`)})`, "/tmp", "symlink");
    }
});

test("rename onto the tree, out of it and within it: EROFS, by either path", { skip }, async () => {
    await cell(`open("/tmp/_wml_src.py", "w").write("import js\\n")`);
    for (const r of roots()) {
        await refused(`import os\nos.rename("/tmp/_wml_src.py", ${q(`${r}/_wml_new.py`)})`, "/tmp/_wml_src.py", "rename onto");
        await refused(`import os\nos.rename("/tmp/_wml_src.py", ${q(`${r}/${FILE}`)})`, "/tmp/_wml_src.py", "rename over an installed file");
        await refused(`import os\nos.rename(${q(`${r}/${FILE}`)}, "/tmp/_wml_out.py")`, `${r}/${FILE}`, "rename out of");
        await refused(`import os\nos.rename(${q(`${r}/${FILE}`)}, ${q(`${r}/_wml_new.py`)})`, `${r}/${FILE}`, "rename within");
    }
});

test("delete: a file, a directory and a tree: EROFS, by either path", { skip }, async () => {
    for (const r of roots()) {
        await refused(`import os\nos.remove(${q(`${r}/${FILE}`)})`, `${r}/${FILE}`, "remove");
        await refused(`import os\nos.rmdir(${q(`${r}/${DIR}`)})`, `${r}/${DIR}`, "rmdir");
        const t = await cell(`import shutil\ntry:\n    shutil.rmtree(${q(`${r}/${DIR}`)})\n    _r = "ok"\nexcept OSError as e:\n    _r = e.errno\n_r`);
        assert.equal(t.value, py.runPython("import errno; errno.EROFS"), `rmtree: got ${t.value}`);
    }
    assert.ok(py.runPython(`import os; os.path.isfile(${q(`${SHARED_PACKAGES}/${FILE}`)}) and os.path.isdir(${q(`${SHARED_PACKAGES}/${DIR}`)})`), "the tree is whole");
});

test("chmod, utime and truncate: EROFS, by either path", { skip }, async () => {
    for (const r of roots()) {
        const p = `${r}/${FILE}`;
        await refused(`import os\nos.chmod(${q(p)}, 0o777)`, p, "chmod");
        await refused(`import os\nos.chmod(${q(`${r}/${DIR}`)}, 0o777)`, `${r}/${DIR}`, "chmod a directory");
        await refused(`import os\nos.utime(${q(p)}, (0, 0))`, p, "utime");
        await refused(`import os\nos.truncate(${q(p)}, 0)`, p, "truncate");
    }
});

test("an fd opened for reading cannot change the file: fchmod is EROFS, ftruncate EINVAL (Emscripten's answer) and write EBADF", { skip }, async () => {
    const p = `${SHARED_PACKAGES}/${FILE}`;
    const r = await cell(`import os, errno\nfd = os.open(${q(p)}, os.O_RDONLY)\nout = []\nfor f in (lambda: os.fchmod(fd, 0o777), lambda: os.ftruncate(fd, 0), lambda: os.write(fd, b"x")):\n    try:\n        f()\n        out.append("ok")\n    except OSError as e:\n        out.append(errno.errorcode[e.errno])\nos.close(fd)\nout`);
    assert.deepEqual(r.value, ["EROFS", "EINVAL", "EBADF"]);
});

// --- `/shared` and the old path's link are pinned --------------------------------------------------------------

test("/shared and the old path's link cannot be renamed, removed or replaced: EROFS", { skip }, async () => {
    await cell(`import os\nos.makedirs("/tmp/_wml_d", exist_ok=True)`);
    await refused(`import os\nos.rename("/shared", "/tmp/_wml_shared")`, "/shared", "rename /shared");
    await refused(`import os\nos.rmdir("/shared")`, "/shared", "rmdir /shared");
    await refused(`import os\nos.rename("/tmp/_wml_d", "/shared")`, "/tmp/_wml_d", "rename a directory onto /shared");
    await refused(`import os\nos.rename(${q(SHARED_PACKAGES)}, "/tmp/_wml_pk")`, SHARED_PACKAGES, "rename /shared/packages");
    await refused(`import os\nos.mkdir("/shared/notes")`, "/shared/notes", "a new entry in /shared");
    await refused(`import os\nos.remove(${q(sitePackages)})`, sitePackages, "remove the link");
    await refused(`import os\nos.rename(${q(sitePackages)}, "/tmp/_wml_sp")`, sitePackages, "rename the link");
    await refused(`import os\nos.rename("/tmp/_wml_d", ${q(sitePackages)})`, "/tmp/_wml_d", "rename a directory onto the link");
    const r = await cell(`import os\n[os.path.realpath(${q(sitePackages)}), sorted(os.listdir("/shared"))]`);
    assert.deepEqual(r.value, [SHARED_PACKAGES, ["packages"]]);
});

// --- what a listing shows agrees with the refusal ------------------------------------------------------------------

test("stat shows 0444 files in 0555 directories, and os.access says not writable", { skip }, async () => {
    const r = await cell(`import os, stat\n[oct(stat.S_IMODE(os.stat(p).st_mode)) for p in (${q(`${SHARED_PACKAGES}/${FILE}`)}, ${q(`${sitePackages}/${DIR}`)}, ${q(SHARED_PACKAGES)}, "/shared")] + [os.access(${q(`${SHARED_PACKAGES}/${FILE}`)}, os.W_OK), os.access(${q(SHARED_PACKAGES)}, os.W_OK), os.access(${q(`${SHARED_PACKAGES}/${FILE}`)}, os.R_OK)]`);
    assert.deepEqual(r.value, ["0o444", "0o555", "0o555", "0o555", false, false, true]);
});

test("every node under /shared is marked: no file has a write bit, no directory either", { skip }, async () => {
    const r = await cell(`import os, stat\nbad, seen = [], []\nfor d, ds, fs in os.walk("/shared"):\n    for n in [d] + [os.path.join(d, f) for f in fs]:\n        m = os.lstat(n).st_mode\n        seen.append(n)\n        if not stat.S_ISLNK(m) and m & 0o222:\n            bad.append(n)\n[len(seen) > 1000, bad[:5]]`);
    assert.deepEqual(r.value, [true, []], "the walk saw the tree, and no node in it has a write bit");
});

// --- the path: what imports and tracebacks name --------------------------------------------------------------------

test("the installed packages import from /shared/packages, and nothing imported keeps the old path", { skip }, async () => {
    const r = await cell(`import sys, numpy, pandas\n[numpy.__file__, pandas.__file__, ${q(SHARED_PACKAGES)} in sys.path, ${q(sitePackages)} in sys.path, sorted(k for k, m in list(sys.modules.items()) if str(getattr(m, "__file__", "") or "").startswith(${q(sitePackages + "/")}))]`);
    assert.deepEqual(r.value, [`${SHARED_PACKAGES}/numpy/__init__.py`, `${SHARED_PACKAGES}/pandas/__init__.py`, true, false, []]);
});

test("a compiled library loaded at boot is not compiled again when imported from /shared/packages", { skip }, async () => {
    // Emscripten finds a loaded library by the path string it was loaded under; importing by the new path would
    // otherwise compile it again (pandas' import took twice as long, measured 2026-12-05).
    const libs = py._module.LDSO.loadedLibsByName;
    const distinct = () => new Set(Object.values(libs)).size;
    const n = distinct();
    const r = await cell(`import scipy.linalg, scipy.sparse\nscipy.linalg.__file__`);
    assert.match(String(r.value), new RegExp(`^${SHARED_PACKAGES}/scipy/`), JSON.stringify(r));
    assert.equal(distinct(), n, "no library was loaded a second time");
});

test("a traceback from an installed package names /shared/packages, a file the cell can open", { skip }, async () => {
    const r = await cell(`import traceback, pandas\ntry:\n    pandas.DataFrame({"a": [1]})["zz"]\nexcept KeyError:\n    fs = [f.filename for f in traceback.extract_tb(__import__("sys").exc_info()[2])]\n[f for f in fs if "pandas" in f][-1:] + [open([f for f in fs if "pandas" in f][-1]).read(0)]`);
    assert.match(r.value?.[0] ?? "", new RegExp(`^${SHARED_PACKAGES}/pandas/`), JSON.stringify(r));
    assert.equal(r.value[1], "");
});

test("upgrade: the old path still reads the same file, so a stored cell that reads by it works", { skip }, async () => {
    const r = await cell(`a = open(${q(`${sitePackages}/${FILE}`)}).read()\nb = open(${q(`${SHARED_PACKAGES}/${FILE}`)}).read()\n[len(a) > 0, a == b]`);
    assert.deepEqual(r.value, [true, true]);
});

// --- the one writer: an install lands, is marked and imports ---------------------------------------------------------

/** A one-module wheel, built in the interpreter: its bytes. */
function wheel(name) {
    return py.runPython(`import io, zipfile\nb = io.BytesIO()\nwith zipfile.ZipFile(b, "w") as z:\n    z.writestr("${name}.py", "X = 1\\n")\n    z.writestr("${name}-1.0.dist-info/METADATA", "Name: ${name}\\nVersion: 1.0\\n")\n    z.writestr("${name}-1.0.dist-info/WHEEL", "Wheel-Version: 1.0\\n")\n    z.writestr("${name}-1.0.dist-info/RECORD", "")\nb.getvalue()`).toJs();
}

test("an install unpacks through the writer window, is marked read-only, and imports", { skip }, async () => {
    const bytes = wheel("wmlpkg");
    shared.writing(() => py.unpackArchive(bytes, "wheel", { extractDir: shared.root }));
    const r = await cell(`import wmlpkg\nwmlpkg.__file__, wmlpkg.X`);
    assert.deepEqual(r.value, [`${SHARED_PACKAGES}/wmlpkg.py`, 1]);
    await refused(`open(${q(`${SHARED_PACKAGES}/wmlpkg.py`)}, "w")`, `${SHARED_PACKAGES}/wmlpkg.py`, "the new file is marked");
    await refused(`import os\nos.rmdir(${q(`${SHARED_PACKAGES}/wmlpkg-1.0.dist-info`)})`, `${SHARED_PACKAGES}/wmlpkg-1.0.dist-info`, "the new directory is marked");
});

test("a cell suspended at an await while an install runs cannot write when it resumes", { skip }, async () => {
    // The window opens and closes inside one synchronous call; the cell resumes only from the event loop, after it.
    injectInputs(py.globals, null, harness);
    const running = py.runPythonAsync(wrapUserCode(attempt(`import asyncio\nawait asyncio.sleep(0.05)\nopen(${q(`${SHARED_PACKAGES}/_wml_mid.py`)}, "w")`), true));
    await new Promise((r) => setTimeout(r, 10));
    shared.writing(() => py.unpackArchive(wheel("wmlmid"), "wheel", { extractDir: shared.root }));
    await running;
    assert.equal(String(py.globals.get("_json_result")), q(`EROFS:${SHARED_PACKAGES}/_wml_mid.py`));
});

test("a writer that throws closes the window: the next cell still cannot write", { skip }, async () => {
    assert.throws(() => shared.writing(() => { throw new Error("x"); }), /x/);
    await refused(`open(${q(`${SHARED_PACKAGES}/_wml_after_throw.py`)}, "w")`, `${SHARED_PACKAGES}/_wml_after_throw.py`, "after a writer threw");
});

test("the same wheel unpacked twice lands over itself inside the window, imports, and is marked", { skip }, async () => {
    // The recovery installWheels' comment names: a wheel half put in place is unpacked over that part by the next cell,
    // which truncates the files already there (a setattr) inside the window.
    const bytes = wheel("wmltwice");
    shared.writing(() => py.unpackArchive(bytes, "wheel", { extractDir: shared.root }));
    shared.writing(() => py.unpackArchive(bytes, "wheel", { extractDir: shared.root }));
    const r = await cell(`import wmltwice\nwmltwice.__file__, wmltwice.X`);
    assert.deepEqual(r.value, [`${SHARED_PACKAGES}/wmltwice.py`, 1]);
    await refused(`open(${q(`${SHARED_PACKAGES}/wmltwice.py`)}, "w")`, `${SHARED_PACKAGES}/wmltwice.py`, "the file unpacked twice");
});

test("the window covers a delete: a writer removes an installed file, a cell cannot", { skip }, async () => {
    shared.writing(() => py.unpackArchive(wheel("wmldel"), "wheel", { extractDir: shared.root }));
    await refused(`import os\nos.remove(${q(`${SHARED_PACKAGES}/wmldel.py`)})`, `${SHARED_PACKAGES}/wmldel.py`, "a cell's delete");
    shared.writing(() => py.runPython(`import os\nos.remove(${q(`${SHARED_PACKAGES}/wmldel.py`)})`));
    const r = await cell(`import os\nos.path.exists(${q(`${SHARED_PACKAGES}/wmldel.py`)})`);
    assert.equal(r.value, false, JSON.stringify(r));
});

test("the completer's load writes nothing after boot: its packages are in place already", { skip }, async () => {
    await py.loadPackage(PY_LAZY_LOADS);
    const r = await cell(`import jedi\njedi.__file__`);
    assert.equal(r.value, `${SHARED_PACKAGES}/jedi/__init__.py`);
});
