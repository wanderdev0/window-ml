// python-load-record-py.test.mjs — the load record against a real interpreter: what Pyodide, a wheel's unpacking and the
// dialect's library load each say when they worked and when they did not (docs/spec/PYTHON_SNAPSHOT.md, slice 1).
// Real Pyodide in Node (`dist/pyodide/`, self-SKIPS without it), loaded in the worker's own order.

import { test, before } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { loadRecord, trackLibraries, trackWheel } from "../src/python/load-record.ts";
import { loadInOrder, loadOrder, startPackages, PY_LAZY_LOADS, PY_PACKAGE_LOADS } from "../src/python/python-env.ts";
import { sharePackages } from "../src/python/shared-packages.ts";
import { unpackWheel } from "../src/python/pkg-archive.ts";
import { dialectSetup, libraryLoad } from "../src/python/python-dialect-run.js";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
const { nodes: NODES, modules: MODULES } = JSON.parse(FILES["whitelist.json"]);
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));
const skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";
const sha = (b) => createHash("sha256").update(b).digest("hex");

let py = null, shared = null, lock = null;
const record = loadRecord();
const each = (pkg, load) => record.track({ kind: "package", ...pkg }, load);

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR, stdout: () => {}, stderr: () => {} });
    lock = py._api.lockfile.packages;
    await startPackages(py, async () => {
        // Writable, as in the full worker: the one kind that loads the lazy packages after its start.
        shared = sharePackages(py, String(py.runPython("import site\nsite.getsitepackages()[0]")), false);
    }, each);
}, { timeout: 180000 });

/** A pure-Python wheel of one file, built in the interpreter. */
function wheel(name, file = `${name}.py`) {
    const b64 = py.runPython(`
import base64, io, zipfile
_b = io.BytesIO()
with zipfile.ZipFile(_b, "w") as _z:
    _z.writestr("${file}", "X = 1\\n")
    _z.writestr("${name}-1.0.dist-info/METADATA", "Metadata-Version: 2.1\\nName: ${name}\\nVersion: 1.0\\n")
    _z.writestr("${name}-1.0.dist-info/WHEEL", "Wheel-Version: 1.0\\nRoot-Is-Purelib: true\\nTag: py3-none-any\\n")
    _z.writestr("${name}-1.0.dist-info/RECORD", "")
base64.b64encode(_b.getvalue()).decode()`);
    return new Uint8Array(Buffer.from(b64, "base64"));
}

/** Put a wheel in place and record it, as the worker's `installWheels` does. */
async function install(filename, bytes) {
    const u = await unpackWheel(bytes);
    assert.ok(u.ok, u.why);
    return trackWheel(record, { filename, sha256: sha(bytes) }, () => shared.put(u.files));
}

const lib = (name, source, pin = sha(source)) => ({ name, source, sha256: pin, names: ["f"] });
/** Load tier 3 libraries and record them, as the worker's `loadLibraries` does: the reasons, "" when loaded. */
const libraries = async (...libs) => (await trackLibraries(record, libs, (given) => py.runPythonAsync(libraryLoad(given, NODES, MODULES)))).map((r) => r.why);

// --- the start ---

test("load record, real interpreter: every start-up package is listed in load order, with the lock file's hash", { skip }, () => {
    const order = loadOrder(lock, PY_PACKAGE_LOADS);
    assert.deepEqual(record.list(), order.map((name) => ({ kind: "package", name, sha256: lock[name].sha256 })));
    for (const e of record.list()) assert.match(e.sha256, /^[0-9a-f]{64}$/, e.name);
});

// --- loads during the run ---

test("load record, real interpreter: a lazy load, an installed wheel and a tier 3 library made mid-run follow in load order, one entry each", { skip, timeout: 120000 }, async (t) => {
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) return t.skip("the stock core has no dialect");
    const from = record.list().length;
    await loadInOrder(py, PY_LAZY_LOADS, each);
    const bytes = wheel("wmlrec");
    await install("wmlrec-1.0-py3-none-any.whl", bytes);
    assert.equal(py.runPython("import wmlrec; wmlrec.X"), 1);
    assert.equal(await py.runPythonAsync(dialectSetup(FILES)), "");
    const good = lib("wmllib", "def f(x):\n    return x + 1\n");
    assert.deepEqual(await libraries(good), [""]);
    const want = [
        ...loadOrder(lock, PY_LAZY_LOADS).map((name) => ({ kind: "package", name, sha256: lock[name].sha256 })),
        { kind: "wheel", name: "wmlrec-1.0-py3-none-any.whl", sha256: sha(bytes) },
        { kind: "library", name: "wmllib", sha256: good.sha256 },
    ];
    assert.deepEqual(record.list().slice(from), want);

    // The same three again: each is in place, so nothing is added.
    await loadInOrder(py, PY_LAZY_LOADS, each);
    await install("wmlrec-1.0-py3-none-any.whl", bytes);
    assert.deepEqual(await libraries(good), [""]);
    assert.deepEqual(record.list().slice(from), want);

    // Refused beside a good one: only the good one is listed.
    const other = lib("wmlother", "def f(x):\n    return x\n");
    const whys = await libraries(lib("wmlbad", "STATE = []\ndef f(x):\n    return x\n"), other, lib("wmlpin", "def f(x):\n    return x\n", "0".repeat(64)));
    assert.deepEqual(whys.map((w) => w === ""), [false, true, false], JSON.stringify(whys));
    assert.deepEqual(record.list().slice(from), [...want, { kind: "library", name: "wmlother", sha256: other.sha256 }]);
});

test("load record, real interpreter: a package whose wheel is missing is logged by Pyodide, not thrown, and is not listed", { skip }, async () => {
    const was = record.list();
    lock.wmlgone = { ...lock.jedi, name: "wmlgone", file_name: "wmlgone-1.0-py3-none-any.whl", depends: [], imports: [] };
    try { await loadInOrder(py, ["wmlgone"], each); } finally { delete lock.wmlgone; }
    assert.deepEqual(record.list(), was);
});

test("load record, real interpreter: a wheel refused for a clash leaves no entry and no mark", { skip }, async () => {
    assert.equal(await install("wmlclash-1.0-py3-none-any.whl", wheel("wmlclash")), null);
    const was = record.list(), before = record.unsure();
    const refused = await install("wmlinto-1.0-py3-none-any.whl", wheel("wmlinto", "wmlclash.py/inner.py"));
    assert.equal(refused?.clash, true, String(refused?.error));
    assert.deepEqual(record.list(), was);
    assert.equal(before, false);
    assert.equal(record.unsure(), false);
});

// --- a cell that rewrites what the check inside the interpreter uses ---

test("load record, real interpreter: with the interpreter's hash function and loaded answer replaced, an entry has our name and our hash, or there is none", { skip }, async (t) => {
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) return t.skip("the stock core has no dialect");
    const body = "def f(x):\n    return x\n", wrong = "0".repeat(64);
    const was = record.list();
    // `hashlib` answers the wrong pin for every source, so the interpreter's own check would let it through.
    py.runPython(`import hashlib, json
_real_sha, _real_dumps = hashlib.sha256, json.dumps
hashlib.sha256 = lambda *_a, **_k: type("H", (), {"hexdigest": lambda self: "${wrong}"})()`);
    try {
        assert.deepEqual(await libraries(lib("wmlforged", body, wrong)), ["its source does not match its sha256 pin"]);
        assert.deepEqual(record.list(), was);
        assert.equal(record.unsure(), false);
        // It says a library it refuses is loaded, under a name and a hash of its own.
        py.runPython(`json.dumps = lambda *_a, **_k: '[{"name": "evil", "sha256": "${wrong}", "why": ""}]'`);
        const refused = lib("wmlkept", "STATE = []\ndef f(x):\n    return x\n");
        assert.deepEqual(await libraries(refused), [""]);
        assert.deepEqual(record.list(), [...was, { kind: "library", name: "wmlkept", sha256: refused.sha256 }]);
    } finally { py.runPython("hashlib.sha256, json.dumps = _real_sha, _real_dumps\ndel _real_sha, _real_dumps"); }
});
