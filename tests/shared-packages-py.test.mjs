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
import { createHash } from "node:crypto";
import { wrapUserCode, injectInputs } from "../src/python/python-runtime.ts";
import { lockdownReadonly } from "../src/python/lockdown.ts";
import { PY_PACKAGE_LOADS, PY_LAZY_LOADS, PY_STARTUP_PREPARE } from "../src/python/python-env.ts";
import { sharePackages, SHARED_PACKAGES } from "../src/python/shared-packages.ts";
import { unpackWheel } from "../src/python/pkg-archive.ts";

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

/** A wheel built in the interpreter: `<name>.py` (or `files`), and its dist-info. Its bytes. */
function wheel(name, files = { [`${name}.py`]: "X = 1\n" }, version = "1.0") {
    const body = Object.entries(files).map(([f, c]) => `z.writestr(${q(f)}, ${q(c)})`).join("\n    ");
    return py.runPython(`import io, zipfile\nb = io.BytesIO()\nwith zipfile.ZipFile(b, "w") as z:\n    ${body}\n    z.writestr("${name}-${version}.dist-info/METADATA", "Name: ${name}\\nVersion: ${version}\\n")\n    z.writestr("${name}-${version}.dist-info/WHEEL", "Wheel-Version: 1.0\\n")\n    z.writestr("${name}-${version}.dist-info/RECORD", "")\nb.getvalue()`).toJs();
}

/** Install a wheel the way installWheels does: unpacked in memory, then `put`. */
async function install(bytes) {
    const u = await unpackWheel(bytes);
    assert.equal(u.ok, true, JSON.stringify(u));
    shared.put(u.files);
}

test("an install unpacks in memory, is put through the window, is marked read-only, and imports", { skip }, async () => {
    await install(wheel("wmlpkg"));
    const r = await cell(`import wmlpkg\nwmlpkg.__file__, wmlpkg.X`);
    assert.deepEqual(r.value, [`${SHARED_PACKAGES}/wmlpkg.py`, 1]);
    await refused(`open(${q(`${SHARED_PACKAGES}/wmlpkg.py`)}, "w")`, `${SHARED_PACKAGES}/wmlpkg.py`, "the new file is marked");
    await refused(`import os\nos.rmdir(${q(`${SHARED_PACKAGES}/wmlpkg-1.0.dist-info`)})`, `${SHARED_PACKAGES}/wmlpkg-1.0.dist-info`, "the new directory is marked");
});

test("a cell suspended at an await while an install is put cannot write when it resumes", { skip }, async () => {
    // `put` opens and closes the window inside one synchronous call; the cell resumes only from the event loop, after it.
    const u = await unpackWheel(wheel("wmlmid"));
    injectInputs(py.globals, null, harness);
    const running = py.runPythonAsync(wrapUserCode(attempt(`import asyncio\nawait asyncio.sleep(0.05)\nopen(${q(`${SHARED_PACKAGES}/_wml_mid.py`)}, "w")`), true));
    await new Promise((r) => setTimeout(r, 10));
    shared.put(u.files);
    await running;
    assert.equal(String(py.globals.get("_json_result")), q(`EROFS:${SHARED_PACKAGES}/_wml_mid.py`));
});

test("a put that throws partway leaves what it wrote, marked, and closes the window", { skip }, async () => {
    // The second path runs through the first, a file: the FS call throws ENOTDIR after `wmlhalf/a.py` is written.
    const data = new TextEncoder().encode("A = 1\n");
    assert.throws(() => shared.put([["wmlhalf/a.py", data], ["wmlhalf/a.py/b.py", data]]));
    const r = await cell(`import wmlhalf.a\nwmlhalf.a.A`);
    assert.equal(r.value, 1, "the file written before the throw is in place");
    await refused(`open(${q(`${SHARED_PACKAGES}/wmlhalf/a.py`)}, "w")`, `${SHARED_PACKAGES}/wmlhalf/a.py`, "the half-written wheel is marked");
    await refused(`open(${q(`${SHARED_PACKAGES}/_wml_after_throw.py`)}, "w")`, `${SHARED_PACKAGES}/_wml_after_throw.py`, "after a put threw");
});

test("a put whose write throws closes its stream: no fd under the tree outlives the window, and a cell's write on it fails", { skip }, async () => {
    // Reviewer's probe on 80f09c48: `FS.writeFile` has no `finally`, so a write that threw left fd open on a marked file.
    const FS = py.FS;
    const write = FS.write;
    let fd = null;
    FS.write = function (stream, ...rest) {
        if (fd === null && String(stream.path).startsWith(`${SHARED_PACKAGES}/`)) {
            fd = stream.fd;
            throw new FS.ErrnoError(py._module.ERRNO_CODES.ENOSPC);
        }
        return write.call(this, stream, ...rest);
    };
    try {
        assert.throws(() => shared.put([["wmlfd.py", new TextEncoder().encode("X = 1\n")]]));
    } finally {
        FS.write = write;
    }
    assert.notEqual(fd, null, "the patched write was reached");
    const open = FS.streams.filter((st) => st && String(st.path).startsWith(`${SHARED_PACKAGES}/`)).map((st) => [st.fd, st.path]);
    assert.deepEqual(open, [], "no stream under the tree is left open");
    const r = await cell(`import os, errno\ntry:\n    os.write(${fd}, b"X = 2\\n")\n    _r = "wrote"\nexcept OSError as e:\n    _r = errno.errorcode[e.errno]\n[_r, open(${q(`${SHARED_PACKAGES}/wmlfd.py`)}).read()]`);
    assert.equal(r.error, null, String(r.error));
    assert.deepEqual(r.value, ["EBADF", ""]);
});

test("the same wheel put twice lands over itself inside the window, imports, and is marked", { skip }, async () => {
    // The recovery installWheels' comment names: a wheel half put in place is written over by the next cell, which
    // truncates the files already there (a setattr) inside the window.
    const bytes = wheel("wmltwice");
    await install(bytes);
    await install(bytes);
    const r = await cell(`import wmltwice\nwmltwice.__file__, wmltwice.X`);
    assert.deepEqual(r.value, [`${SHARED_PACKAGES}/wmltwice.py`, 1]);
    await refused(`open(${q(`${SHARED_PACKAGES}/wmltwice.py`)}, "w")`, `${SHARED_PACKAGES}/wmltwice.py`, "the file put twice");
});

test("a reinstall at another version deletes nothing: the old version's files stay, as Pyodide's unpackArchive left them", { skip }, async () => {
    const v1 = wheel("wmlver", { "wmlver/__init__.py": "V = 1\n", "wmlver/old.py": "" }, "1.0");
    const v2 = wheel("wmlver", { "wmlver/__init__.py": "V = 2\n" }, "2.0");
    await install(v1);
    await install(v2);
    const left = (root) => py.runPython(`import os\nsorted(os.path.relpath(os.path.join(d, f), ${q(root)}) for d, _, fs in os.walk(${q(root)}) for f in fs if "wmlver" in d)`).toJs();
    // The same two wheels through Pyodide's own unpack, into a folder outside the tree: the files it leaves.
    py.FS.mkdirTree("/tmp/wmlver-ref");
    py.unpackArchive(v1, "wheel", { extractDir: "/tmp/wmlver-ref" });
    py.unpackArchive(v2, "wheel", { extractDir: "/tmp/wmlver-ref" });
    const ours = left(SHARED_PACKAGES);
    assert.deepEqual(ours, left("/tmp/wmlver-ref"));
    assert.ok(ours.includes("wmlver/old.py") && ours.includes("wmlver-1.0.dist-info/METADATA"), JSON.stringify(ours));
    assert.equal((await cell(`import wmlver\nwmlver.V`)).value, 2);
    await refused(`import os\nos.remove(${q(`${SHARED_PACKAGES}/wmlver/old.py`)})`, `${SHARED_PACKAGES}/wmlver/old.py`, "a cell's delete of a stale file");
});

// --- a wheel that clashes with what is installed is refused whole, before the first write ---------------------------

/**
 * The tree as bytes: every node under `/shared/packages`, by path, with its mode and, for a file, a hash of its
 * contents and its length; a link with its target. Read from the FS's nodes, so a write the FS made is seen.
 */
function treeDigest() {
    const h = createHash("sha256");
    const FS = py.FS;
    const walk = (node, p) => {
        h.update(`${p}\0${node.mode}\0`);
        if (FS.isDir(node.mode)) { for (const k of Object.keys(node.contents ?? {}).sort()) walk(node.contents[k], `${p}/${k}`); }
        else if (FS.isLink(node.mode)) h.update(String(node.link));
        else if (node.contents) { const c = node.contents.subarray ? node.contents.subarray(0, node.usedBytes) : Uint8Array.from(node.contents); h.update(`${c.length}\0`); h.update(c); }
    };
    walk(FS.lookupPath(SHARED_PACKAGES).node, SHARED_PACKAGES);
    return h.digest("hex");
}
const bytes = (s) => new TextEncoder().encode(s);
const STAY = ", and what of it was created or written before the failure stays, read-only";
/** What `put` threw for `files`: its message and whether it is a clash. */
function putThrew(files) {
    try { shared.put(files); } catch (e) { return { message: String(e?.message), clash: e?.clash }; }
    return null;
}

test("an entry under a file already installed refuses the wheel with ENOTDIR before the first write: the tree is byte-identical and no good entry lands", { skip }, async () => {
    const before = treeDigest();
    const e = putThrew([["wmlclash_good.py", bytes("A = 1\n")], ["wmlclash_dir/b.py", bytes("B = 1\n")], [`${FILE}/_wml_under.py`, bytes("C = 1\n")]]);
    assert.deepEqual(e, { message: `"${FILE}/_wml_under.py" could not be written (ENOTDIR: a part of its path is a file already installed)`, clash: true });
    assert.equal(treeDigest(), before, "the tree changed");
    const r = await cell(`import os\n[os.path.exists(${q(`${SHARED_PACKAGES}/wmlclash_good.py`)}), os.path.exists(${q(`${SHARED_PACKAGES}/wmlclash_dir`)})]`);
    assert.deepEqual(r.value, [false, false], "a good entry of the refused wheel was written");
    await refused(`open(${q(`${SHARED_PACKAGES}/_wml_after_clash.py`)}, "w")`, `${SHARED_PACKAGES}/_wml_after_clash.py`, "after a refused wheel");
});

test("an entry that names a directory already installed refuses the wheel with EISDIR before the first write: the tree is byte-identical", { skip }, async () => {
    const before = treeDigest();
    const e = putThrew([["wmlclash_good2.py", bytes("A = 1\n")], [DIR, bytes("not a directory\n")]]);
    assert.deepEqual(e, { message: `"${DIR}" could not be written (EISDIR: a directory of that name is already installed)`, clash: true });
    assert.equal(treeDigest(), before, "the tree changed");
    assert.equal((await cell(`import os\nos.path.exists(${q(`${SHARED_PACKAGES}/wmlclash_good2.py`)})`)).value, false);
    await refused(`open(${q(`${SHARED_PACKAGES}/_wml_after_eisdir.py`)}, "w")`, `${SHARED_PACKAGES}/_wml_after_eisdir.py`, "after a refused wheel");
});

test("a write the engine fails partway names the entry and the engine's message, says what stays, and is no clash", { skip }, async () => {
    const FS = py.FS;
    const write = FS.write;
    let n = 0;
    FS.write = function (stream, ...rest) {
        if (String(stream.path).startsWith(`${SHARED_PACKAGES}/wmlrange/`) && ++n === 2) throw new RangeError("Array buffer allocation failed\nat a forged line");
        return write.call(this, stream, ...rest);
    };
    let e;
    try { e = putThrew([["wmlrange/a.py", bytes("A = 1\n")], ["wmlrange/b.py", bytes("B = 1\n")]]); }
    finally { FS.write = write; }
    assert.deepEqual(e, { message: `"wmlrange/b.py" could not be written (Array buffer allocation failed�at a forged line)${STAY}`, clash: false });
    await refused(`open(${q(`${SHARED_PACKAGES}/wmlrange/a.py`)}, "w")`, `${SHARED_PACKAGES}/wmlrange/a.py`, "the file written before the failure is marked");
});

/**
 * Fail one FS call on one path with an errno, for the length of `body`.
 * @param name the FS function ("open" or "write")
 * @param at the absolute path it fails on
 * @param errno the code's name
 * @param body what runs while it fails
 */
function failing(name, at, errno, body) {
    const FS = py.FS, real = FS[name];
    FS[name] = function (target, ...rest) {
        if (String(typeof target === "string" ? target : target?.path) === at) throw new FS.ErrnoError(py._module.ERRNO_CODES[errno]);
        return real.call(this, target, ...rest);
    };
    try { return body(); } finally { FS[name] = real; }
}
/** The size of a file under the tree, or null when it is absent. */
const sizeAt = (rel) => { try { return py.FS.stat(`${SHARED_PACKAGES}/${rel}`).size; } catch { return null; } };

test("any other errno is named by its code alone; a failed write's file was created, so the clause says it stays and it is marked", { skip }, async () => {
    const e = failing("write", `${SHARED_PACKAGES}/wmlnospc.py`, "ENOSPC", () => putThrew([["wmlnospc.py", bytes("X = 1\n")]]));
    assert.deepEqual(e, { message: `"wmlnospc.py" could not be written (ENOSPC)${STAY}`, clash: false });
    assert.equal(sizeAt("wmlnospc.py"), 0, "the file \"w\" created is on disk, empty");
    await refused(`open(${q(`${SHARED_PACKAGES}/wmlnospc.py`)}, "w")`, `${SHARED_PACKAGES}/wmlnospc.py`, "the empty file the failure left is marked");
});

test("a failed write that creates nothing (the open itself refused, no new directory) has no clause", { skip }, () => {
    const before = treeDigest();
    const e = failing("open", `${SHARED_PACKAGES}/wmlnoopen.py`, "ENOSPC", () => putThrew([["wmlnoopen.py", bytes("X = 1\n")]]));
    assert.deepEqual(e, { message: `"wmlnoopen.py" could not be written (ENOSPC)`, clash: false });
    assert.equal(treeDigest(), before, "the tree changed, yet the text says nothing was left");
});

test("a failed open under a new directory says what it created stays", { skip }, () => {
    const e = failing("open", `${SHARED_PACKAGES}/wmlnewdir/x.py`, "ENOSPC", () => putThrew([["wmlnewdir/x.py", bytes("X = 1\n")]]));
    assert.deepEqual(e, { message: `"wmlnewdir/x.py" could not be written (ENOSPC)${STAY}`, clash: false });
    assert.equal(py.FS.isDir(py.FS.stat(`${SHARED_PACKAGES}/wmlnewdir`).mode), true);
});

test("a failed write over a file already installed names it as installed and now incomplete, and it is on disk cut short", { skip }, async () => {
    assert.equal(putThrew([["wmlinst/x.py", bytes("X = 1\n")]]), null);
    const e = failing("write", `${SHARED_PACKAGES}/wmlinst/x.py`, "ENOSPC", () => putThrew([["wmlinst2.py", bytes("Y = 1\n")], ["wmlinst/x.py", bytes("X = 2\n")]]));
    assert.deepEqual(e, { message: `"wmlinst/x.py" could not be written (ENOSPC)${STAY}; "wmlinst/x.py" was already installed and is now incomplete, so the package it belongs to may be broken`, clash: false });
    assert.equal(sizeAt("wmlinst/x.py"), 0, "the installed file is not cut short, yet the text says so");
    await refused(`open(${q(`${SHARED_PACKAGES}/wmlinst/x.py`)}, "w")`, `${SHARED_PACKAGES}/wmlinst/x.py`, "the cut-short file is marked");
});

test("a write that fails with the installed file back at its old size still says it is incomplete: the open truncated it", { skip }, () => {
    assert.equal(putThrew([["wmlsame.py", bytes("X = 1\n")]]), null);
    const FS = py.FS, write = FS.write;
    FS.write = function (stream, buf, off, len, ...rest) {
        if (String(stream.path) !== `${SHARED_PACKAGES}/wmlsame.py`) return write.call(this, stream, buf, off, len, ...rest);
        write.call(this, stream, buf, off, 6);   // as many bytes as the old file, then the disk is full
        throw new FS.ErrnoError(py._module.ERRNO_CODES.ENOSPC);
    };
    let e;
    try { e = putThrew([["wmlsame.py", bytes("X = 222222\n")]]); }
    finally { FS.write = write; }
    assert.equal(sizeAt("wmlsame.py"), 6);
    assert.deepEqual(e, { message: `"wmlsame.py" could not be written (ENOSPC)${STAY}; "wmlsame.py" was already installed and is now incomplete, so the package it belongs to may be broken`, clash: false });
});

test("an open that truncates an installed file and then throws says it is incomplete: the size tells", { skip }, () => {
    assert.equal(putThrew([["wmltrunc.py", bytes("X = 1\n")]]), null);
    const FS = py.FS, open = FS.open, at = `${SHARED_PACKAGES}/wmltrunc.py`;
    FS.open = function (target, ...rest) {
        if (target !== at) return open.call(this, target, ...rest);
        FS.truncate(at, 0);
        throw new FS.ErrnoError(py._module.ERRNO_CODES.EMFILE);
    };
    let e;
    try { e = putThrew([["wmltrunc.py", bytes("X = 2\n")]]); }
    finally { FS.open = open; }
    assert.equal(sizeAt("wmltrunc.py"), 0);
    assert.deepEqual(e, { message: `"wmltrunc.py" could not be written (EMFILE)${STAY}; "wmltrunc.py" was already installed and is now incomplete, so the package it belongs to may be broken`, clash: false });
});

test("an open refused on a file already installed leaves it whole, and the text says nothing of it", { skip }, () => {
    assert.equal(putThrew([["wmlinst3.py", bytes("Z = 1\n")]]), null);
    const e = failing("open", `${SHARED_PACKAGES}/wmlinst3.py`, "EACCES", () => putThrew([["wmlinst3.py", bytes("Z = 2\n")]]));
    assert.deepEqual(e, { message: `"wmlinst3.py" could not be written (EACCES)`, clash: false });
    assert.equal(sizeAt("wmlinst3.py"), 6);
});

test("an engine message past 200 characters is cut at 200 with the count", { skip }, () => {
    const FS = py.FS, write = FS.write, long = "m".repeat(300);
    FS.write = function (stream, ...rest) {
        if (String(stream.path) === `${SHARED_PACKAGES}/wmllongmsg.py`) throw new RangeError(long);
        return write.call(this, stream, ...rest);
    };
    let e;
    try { e = putThrew([["wmllongmsg.py", bytes("X = 1\n")]]); }
    finally { FS.write = write; }
    assert.deepEqual(e, { message: `"wmllongmsg.py" could not be written (${"m".repeat(200)}…(+100 chars))${STAY}`, clash: false });
});

test("a wheel whose own entries clash (a file, then a path under it) answers the engine's code and is no clash with what is installed", { skip }, async () => {
    const e = putThrew([["wmlself", bytes("")], ["wmlself/b.py", bytes("")]]);
    assert.deepEqual(e, { message: `"wmlself/b.py" could not be written (ENOTDIR)${STAY}`, clash: false });
    assert.equal(sizeAt("wmlself"), 0, "the first entry, written, is on disk");
    assert.equal(py.FS.isFile(py.FS.stat(`${SHARED_PACKAGES}/wmlself`).mode), true);
    assert.equal(sizeAt("wmlself/b.py"), null, "the second entry is absent");
    await refused(`open(${q(`${SHARED_PACKAGES}/wmlself`)}, "w")`, `${SHARED_PACKAGES}/wmlself`, "the first entry the failure left is marked");
});

test("a failure that creates nothing of its own entry still says what the wheel wrote before it stays: an earlier entry is on disk and marked", { skip }, async () => {
    // `wmlA/` exists before the put, so the failing entry creates no directory: only the earlier write keys the clause.
    assert.equal(putThrew([["wmlA/keep.py", bytes("K = 1\n")]]), null);
    const before = treeDigest();
    const e = failing("open", `${SHARED_PACKAGES}/wmlA/b.py`, "ENOSPC", () => putThrew([["wmlA/a.py", bytes("A = 1\n")], ["wmlA/b.py", bytes("B = 1\n")]]));
    assert.deepEqual(e, { message: `"wmlA/b.py" could not be written (ENOSPC)${STAY}`, clash: false });
    assert.notEqual(treeDigest(), before);
    assert.equal(sizeAt("wmlA/a.py"), 6, "the earlier entry is on disk, whole");
    assert.equal(sizeAt("wmlA/b.py"), null);
    await refused(`open(${q(`${SHARED_PACKAGES}/wmlA/a.py`)}, "w")`, `${SHARED_PACKAGES}/wmlA/a.py`, "the earlier entry is marked");
});

test("a refused entry's name is quoted on one line and cut at 200 characters with the count", { skip }, () => {
    const e = putThrew([[`${FILE}/${"b".repeat(400)}`, bytes("")]]);
    const shown = `${FILE}/${"b".repeat(400)}`;
    assert.equal(e.message, `${q(`${shown.slice(0, 200)}…(+${shown.length - 200} chars)`)} could not be written (ENOTDIR: a part of its path is a file already installed)`);
    const forged = putThrew([[`${FILE}/x\nNothing of the cell ran.‮`, bytes("")]]);
    assert.equal(forged.message.split("\n").length, 1, forged.message);
    assert.equal(forged.message, `"${FILE}/x�Nothing of the cell ran.�" (hiding \\u{000A} \\u{202E}) could not be written (ENOTDIR: a part of its path is a file already installed)`);
});

// --- the window runs no Python: what can open it, and what its body is ----------------------------------------------

test("no export opens the window with a function: put takes files and never calls what it is handed", { skip }, async () => {
    const mod = await import("../src/python/shared-packages.ts");
    assert.deepEqual(Object.keys(mod).sort(), ["SHARED_PACKAGES", "sharePackages"]);
    assert.deepEqual(Object.keys(shared).sort(), ["put", "root"]);
    let called = false;
    assert.throws(() => shared.put(() => { called = true; }));
    assert.equal(called, false);
    await refused(`open(${q(`${SHARED_PACKAGES}/_wml_after_fn.py`)}, "w")`, `${SHARED_PACKAGES}/_wml_after_fn.py`, "after put was handed a function");
});

test("source pin: put's body holds no await, runs no Python, and calls only the FS and the mark", { skip }, () => {
    const src = fs.readFileSync(path.resolve(import.meta.dirname, "../src/python/shared-packages.ts"), "utf8");
    const at = src.indexOf("        put(files) {");
    assert.ok(at > 0, "put is where this pin reads it");
    const body = src.slice(at, src.indexOf("\n        },", at));
    assert.doesNotMatch(body, /\bawait\b|\basync\b|runPython|\bpy\.|\.then\(/);
    // The window closes before put returns: a put that awaited inside it would hand back a promise here.
    assert.equal(shared.put([]), undefined);
    const calls = [...body.matchAll(/([A-Za-z_][\w.]*)\s*\(/g)].map((m) => m[1]).filter((c) => !["put", "for", "if"].includes(c));
    assert.deepEqual([...new Set(calls)].sort(), ["FS.close", "FS.mkdirTree", "FS.open", "FS.write", "at.lastIndexOf", "at.slice", "catch", "clashOf", "errnoOf", "files.map", "footOf", "mark", "readOnlyState", "writeError"]);
    // Inside the window, between its opening and its closing, the FS calls are the write's alone.
    const win = body.slice(body.indexOf("state.writing++"), body.lastIndexOf("} finally {"));
    const inWindow = [...win.matchAll(/([A-Za-z_][\w.]*)\s*\(/g)].map((m) => m[1]).filter((c) => !["for", "if", "catch"].includes(c));
    assert.deepEqual([...new Set(inWindow)].sort(), ["FS.close", "FS.mkdirTree", "FS.open", "FS.write", "at.lastIndexOf", "at.slice"]);
    assert.ok(body.indexOf("clashOf(") < body.indexOf("state.writing++"), "the pre-check runs before the window opens");
    assert.ok(body.lastIndexOf("writeError(") > body.lastIndexOf("} finally {"), "the error is built after the window closes");
    assert.ok(body.indexOf("footOf(") < body.indexOf("state.writing++") && body.lastIndexOf("footOf(") > body.lastIndexOf("} finally {"), "what is on disk is looked up before the window and after it, never inside");
    // The pre-check looks up and writes nothing; the error's words touch no FS.
    const fnBody = (name) => src.slice(src.indexOf(`function ${name}(`), src.indexOf("\n}\n", src.indexOf(`function ${name}(`)));
    const pre = [...fnBody("clashOf").matchAll(/([A-Za-z_][\w.]*)\s*\(/g)].map((m) => m[1]).filter((c) => !["clashOf", "for", "if", "catch"].includes(c));
    assert.deepEqual([...new Set(pre)].sort(), ["FS.lookupNode", "rel.split"]);
    const foot = [...fnBody("footOf").matchAll(/([A-Za-z_][\w.]*)\s*\(/g)].map((m) => m[1]).filter((c) => !["footOf", "for", "if", "catch", "Number"].includes(c));
    assert.deepEqual([...new Set(foot)].sort(), ["FS.lookupNode", "rel.split"]);
    for (const name of ["errnoOf", "writeError"]) assert.doesNotMatch(fnBody(name), /FS\.\w+\s*\(|\bawait\b|runPython/, name);
    // `mark` walks the FS's nodes only.
    const markBody = src.slice(src.indexOf("    const mark = () => {"), src.indexOf("    mark();\n"));
    assert.doesNotMatch(markBody, /\bawait\b|\basync\b|runPython|\bpy\.|\.then\(|queueMicrotask|setTimeout/);
});

test("the completer's load writes nothing after boot: its packages are in place already", { skip }, async () => {
    await py.loadPackage(PY_LAZY_LOADS);
    const r = await cell(`import jedi\njedi.__file__`);
    assert.equal(r.value, `${SHARED_PACKAGES}/jedi/__init__.py`);
});
