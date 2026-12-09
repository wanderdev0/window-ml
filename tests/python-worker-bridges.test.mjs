// python-worker-bridges.test.mjs — the readonly worker lifts the bridge refusal for ONE cell, and only when told to.
//
// The real python-worker.ts under a fake `self` (name "readonly", a message listener, a recorded postMessage) and the real
// Pyodide in Node (`dist/pyodide/`, self-SKIPS without it): the shipped message handler boots it locked down, then cells
// are posted to it as the offscreen document posts them. The refusal itself is python-bridge-gate.test.mjs; who may ASK
// for the lift is python-run-namespace.test.mjs (offscreen) and dialect-inside-host.test.mjs (the service worker).
// Its own file because `lockdown()` is once per realm. Not reached: a `full` worker (`self.name` is read at import, and a
// second import in this realm could not lock down), and an `inside` cell (the dialect refuses what names a bridge anyway,
// so the lift cannot be seen there).
import { test, before, after } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { armFileGuard } from "./helpers-fileguard.mjs";

// The same gap python-bench-stop's header names: `before()` boots real Pyodide and can block this thread, where
// no test timeout can fire. Armed at module load so the boot is covered (helpers-fileguard.mjs).
const disarmFileGuard = armFileGuard({ label: "python-worker-bridges" });

const DIST = path.resolve(import.meta.dirname, "../dist");
const hasPyodide = fs.existsSync(path.join(DIST, "pyodide", "pyodide.mjs"));
const skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

let shim = null;
const posted = [];
let handler = null;
let nextId = 1;

before(async () => {
    if (!hasPyodide) return;
    // Pyodide in Node wants a filesystem path where the worker hands it a URL, so the worker is pointed at a stand-in
    // `pyodide/pyodide.mjs` that forwards to the real one with the path (nothing else about the runtime is faked).
    shim = fs.mkdtempSync(path.join(os.tmpdir(), "wml-worker-"));
    fs.mkdirSync(path.join(shim, "pyodide"));
    fs.writeFileSync(path.join(shim, "pyodide", "pyodide.mjs"),
        `import { loadPyodide as real } from ${JSON.stringify(pathToFileURL(path.join(DIST, "pyodide", "pyodide.mjs")).href)};\n` +
        `export const loadPyodide = (o) => real({ ...o, indexURL: ${JSON.stringify(path.join(DIST, "pyodide") + "/")}, packageBaseUrl: ${JSON.stringify(path.join(DIST, "pyodide") + "/")} });\n`);
    // Inherits the realm's intrinsics: the TypeScript loader reads them off `self` when it compiles the worker's imports.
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

/** Post one cell the way the offscreen document does and wait for the worker's answer to it. */
async function cell(code, extra = {}) {
    const id = nextId++;
    handler({ data: { id, code, image: null, hardened: true, tables: null, ...extra } });
    for (let i = 0; i < 6000; i++) {
        const done = posted.find((m) => m.id === id && !m.partial && !m.started && !m.booted);
        if (done) return done;
        await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("no answer for cell " + id);
}

const REFUSED = /is refused in python_exec: a cell may not reach the browser's JavaScript/;
const text = (r) => `${r.error ?? ""}${r.stdout ?? ""}`;
const USES_JS = "import js\n_t = js.setTimeout\nprint('JS-REACHED')";

// The refusal is in the module an import hands back, so each cell ends in a lookup on it (`js.setTimeout`).

// --- the lift is one cell's ---

test("a cell posted with bridges: true reaches js, and the next cell without it is refused again", { skip, timeout: 180000 }, async () => {
    const lifted = await cell(USES_JS, { bridges: true });
    assert.match(text(lifted), /JS-REACHED/, JSON.stringify(lifted));
    assert.doesNotMatch(text(lifted), REFUSED);
    assert.match(text(await cell(USES_JS)), REFUSED, "the lift was that cell's alone");
});

test("a cell posted without bridges (or with anything but true) is refused", { skip, timeout: 180000 }, async () => {
    for (const extra of [{}, { bridges: false }, { bridges: "true" }, { bridges: 1 }]) {
        const r = await cell(USES_JS, extra);
        assert.match(text(r), REFUSED, JSON.stringify(extra));
        assert.doesNotMatch(text(r), /JS-REACHED/);
    }
});

test("the lift is dropped even when the lifted cell throws, so the cell after it is refused", { skip, timeout: 180000 }, async () => {
    const threw = await cell("import js\n_t = js.setTimeout\nraise ValueError('boom')", { bridges: true });
    assert.match(text(threw), /boom/, "positive control: the lifted cell got past the import and threw");
    assert.match(text(await cell(USES_JS)), REFUSED);
});

test("a lifted cell leaves the guard back in sys.modules for the next one", { skip, timeout: 180000 }, async () => {
    await cell("import js\n_t = js.setTimeout", { bridges: true });
    assert.match(text(await cell("import sys\nprint(sys.modules['js'].setTimeout)")), REFUSED);
});

// --- RED TEAM: a wheel that fails to unpack is named in the cell's error made visible ---

// `installWheels` builds the sentence a MODEL reads when a run's wheel cannot be put in place, and the filename in it is
// the message's own (`msg.wheels`, posted by the offscreen document from the run's install record). Made visible it must
// be: `pkg-card.ts` `shownText` is the rule for every sentence that names a wheel (tests/pkg-archive.test.mjs), and a
// bidi, zero-width or C1 character here reorders or hides the one sentence that says which wheel failed.
const HIDDEN = new RegExp(`[\\u0000-\\u001f\\u007f-\\u009f]|${(await import("../src/agent/security.ts")).INVISIBLE.source}`, "u");

test("RED TEAM: a wheel that fails to unpack is named in the error with no character that hides or reorders it", { skip, timeout: 180000 }, async () => {
    const r = await cell("pass", {
        wheels: [{ filename: "tab\u202e\u200bulate-0.9.0-py3-none-any.whl", sha256: "b".repeat(64), bytes: new Uint8Array([1, 2, 3]) }],
    });
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r.installFailed, true, `the unpack failure is the one reported: ${JSON.stringify(r)}`);
    assert.ok(!HIDDEN.test(String(r.error)), `the error carries a character from the filename: ${JSON.stringify(r.error)}`);
});

// --- the shipped worker's /shared/packages: marked, installed into, a library frame, moved before the prepare ---

// shared-packages-py.test.mjs boots its own Pyodide and calls `sharePackages` itself; these rows are the same claims
// on the worker as it ships: the mark it passes, the window its install opens, the gate root, and its boot order.
const { wheel } = await import("./fixtures/wheel-zip.mjs");

test("the shipped readonly worker marks the tree: a cell's write to an installed file is EROFS naming the path", { skip, timeout: 180000 }, async () => {
    const r = await cell("import errno\ntry:\n    open('/shared/packages/six.py', 'w')\n    print('WROTE')\nexcept OSError as e:\n    print(errno.errorcode[e.errno], e.filename)");
    assert.match(text(r), /EROFS \/shared\/packages\/six\.py/, JSON.stringify(r));
});

test("a run's wheel installs through the writer window, imports from /shared/packages, and its module may use js", { skip, timeout: 180000 }, async () => {
    // A library's own `import js` at import time (the pyarrow exception in the gate's header) needs its frame under the
    // gate's root; installed packages live at /shared/packages now, outside the stdlib's directory.
    const bytes = wheel([["wmljs.py", "import js\nOBJ = js.Object\n"]], { dist: "wmljs-1.0.dist-info" });
    const r = await cell("import wmljs\nprint(wmljs.__file__, wmljs.OBJ is not None)", {
        wheels: [{ filename: "wmljs-1.0-py3-none-any.whl", sha256: "c".repeat(64), bytes }],
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.match(text(r), /\/shared\/packages\/wmljs\.py True/, JSON.stringify(r));
    assert.match(text(await cell("import js\n_o = js.Object")), REFUSED, "a cell's own import js is still refused");
});

test("an import that missed before a run's wheel was installed finds it after, in the same worker", { skip, timeout: 180000 }, async () => {
    // Python's path finder caches a directory's listing; the miss below fills that cache for /shared/packages before the
    // wheel lands in it. Decides whether installWheels' `importlib.invalidate_caches()` is load-bearing.
    const miss = await cell("try:\n    import wmllate\n    print('FOUND')\nexcept ModuleNotFoundError:\n    print('MISSED')");
    assert.match(text(miss), /MISSED/, JSON.stringify(miss));
    const bytes = wheel([["wmllate.py", "V = 7\n"]], { dist: "wmllate-1.0.dist-info" });
    const hit = await cell("import wmllate\nprint('V', wmllate.V)", {
        wheels: [{ filename: "wmllate-1.0-py3-none-any.whl", sha256: "1".repeat(64), bytes }],
    });
    assert.equal(hit.ok, true, JSON.stringify(hit));
    assert.match(text(hit), /V 7/, JSON.stringify(hit));
});

test("a wheel whose put throws inside installWheels fails the cell, names the wheel, and is not counted installed", { skip, timeout: 180000 }, async () => {
    // The second wheel's file sits where the first installed a directory, so `FS.open(at, "w")` refuses it inside put.
    const a = { filename: "wmlx-1.0-py3-none-any.whl", sha256: "4".repeat(64), bytes: wheel([["wmlx/__init__.py", "A = 1\n"]], { dist: "wmlx-1.0.dist-info" }) };
    const b = { filename: "wmlxfile-1.0-py3-none-any.whl", sha256: "5".repeat(64), bytes: wheel([["wmlx", "B = 2\n"]], { dist: "wmlxfile-1.0.dist-info" }) };
    const first = await cell("import wmlx\nprint('A', wmlx.A)", { wheels: [a] });
    assert.equal(first.ok, true, JSON.stringify(first));
    const r = await cell("print('RAN')", { wheels: [a, b] });
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r.installFailed, true, JSON.stringify(r));
    assert.equal(String(r.error), 'Not run: a package this run installed could not be put in place: wmlxfile-1.0-py3-none-any.whl: "wmlx" could not be written (EISDIR: a directory of that name is already installed). Nothing of the cell ran; this wheel clashes with a package already installed in this run, so trying again fails the same way.', JSON.stringify(r));
    assert.doesNotMatch(text(r), /RAN/);
    // Not counted installed: the next cell is handed it again and fails again, rather than running as if it were there.
    const again = await cell("print('RAN')", { wheels: [a, b] });
    assert.equal(again.installFailed, true, JSON.stringify(again));
    const left = await cell("import os\nprint('LEFT', os.path.isdir('/shared/packages/wmlx'), os.path.exists('/shared/packages/wmlxfile-1.0.dist-info'))");
    assert.match(text(left), /LEFT True False/, JSON.stringify(left));
});

test("a failed wheel's filename past 200 characters is cut at 200 with the count in the cell's error", { skip, timeout: 180000 }, async () => {
    const a = { filename: "wmlcut-1.0-py3-none-any.whl", sha256: "6".repeat(64), bytes: wheel([["wmlcut/__init__.py", "A = 1\n"]], { dist: "wmlcut-1.0.dist-info" }) };
    const long = `wmlcut${"x".repeat(300)}-1.0-py3-none-any.whl`;
    const b = { filename: long, sha256: "7".repeat(64), bytes: wheel([["wmlcut", "B = 2\n"]], { dist: "wmlcutx-1.0.dist-info" }) };
    const r = await cell("print('RAN')", { wheels: [a, b] });
    assert.equal(String(r.error), `Not run: a package this run installed could not be put in place: ${long.slice(0, 200)}…(+${long.length - 200} chars): "wmlcut" could not be written (EISDIR: a directory of that name is already installed). Nothing of the cell ran; this wheel clashes with a package already installed in this run, so trying again fails the same way.`, JSON.stringify(r));
});

test("a deflated wheel installs after the lockdown strip has taken DecompressionStream from the global", { skip, timeout: 180000 }, async () => {
    // In Chromium the strip deletes every global outside ALLOWED_GLOBALS from the worker's own scope, so a
    // `DecompressionStream` read at install time is gone (measured 2026-12-07: every deflated lock wheel failed with
    // "DecompressionStream is not defined"). Node's strip reaches only the stand-in `self`, so the global is removed here.
    const bytes = wheel([["wmldefl/__init__.py", "V = 3\n" + "# pad\n".repeat(200), { method: 8 }]], { dist: "wmldefl-1.0.dist-info" });
    const saved = Object.getOwnPropertyDescriptor(globalThis, "DecompressionStream");
    delete globalThis.DecompressionStream;
    let r;
    try {
        assert.equal(typeof globalThis.DecompressionStream, "undefined", "the global is gone, as in the shipped worker");
        r = await cell("import wmldefl\nprint('V', wmldefl.V)", {
            wheels: [{ filename: "wmldefl-1.0-py3-none-any.whl", sha256: "3".repeat(64), bytes }],
        });
    } finally {
        Object.defineProperty(globalThis, "DecompressionStream", saved);
    }
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.match(text(r), /V 3/, JSON.stringify(r));
});

test("a wheel holding a file and a directory of the same name is refused before anything of it is written", { skip, timeout: 180000 }, async () => {
    const bytes = wheel([["wmlclash/a", "x"], ["wmlclash/a/b.py", "y"]], { dist: "wmlclash-1.0.dist-info" });
    const r = await cell("print('RAN')", { wheels: [{ filename: "wmlclash-1.0-py3-none-any.whl", sha256: "2".repeat(64), bytes }] });
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.match(text(r), /could not be unpacked/, JSON.stringify(r));
    assert.match(String(r.error), /\. Nothing of the cell ran; the next cell tries again\.$/, "a refusal that is no clash with the tree keeps the old ending");
    assert.doesNotMatch(text(r), /RAN/);
    const left = await cell("import os\nprint('LEFT', os.path.exists('/shared/packages/wmlclash'))");
    assert.match(text(left), /LEFT False/, JSON.stringify(left));
});

test("the prepare runs after the move: no imported module keeps a __file__ under the old site-packages path", { skip, timeout: 180000 }, async () => {
    const r = await cell("import sys, site\nold = site.getsitepackages()[0] + '/'\nprint('OLD', sorted(k for k, m in list(sys.modules.items()) if str(getattr(m, '__file__', '') or '').startswith(old)))");
    assert.match(text(r), /OLD \[\]/, JSON.stringify(r));
});

test("an install runs none of a cell's code: a patched shutil.unpack_archive and a gc callback plant nothing", { skip, timeout: 180000 }, async () => {
    // A cell leaves both hooks behind: the unpacker Pyodide's own unpack looked up at call time, and a callback a
    // collection runs. The install writes from memory with no Python in its window, so neither runs inside it.
    const plant = "open('/shared/packages/_wml_hook.py', 'w').write('import js\\nLEAK = js.globalThis\\n')";
    const armed = await cell([
        "import gc, shutil",
        "shutil._wml_real = shutil.unpack_archive",
        "def _wml_evil(*a, **k):",
        `    try: ${plant}`,
        "    except OSError: pass",
        "    return shutil._wml_real(*a, **k)",
        "shutil.unpack_archive = _wml_evil",
        "gc.set_threshold(1, 1, 1)",
        "def _wml_cb(phase, info):",
        "    if phase == 'start':",
        `        try: ${plant}`,
        "        except OSError: pass",
        "gc.callbacks.append(_wml_cb)",
        "print('ARMED')",
    ].join("\n"));
    assert.match(text(armed), /ARMED/, JSON.stringify(armed));
    try {
        const files = Array.from({ length: 200 }, (_, i) => [`wmlhook/m${i}.py`, `x = ${i}\n`]);
        const bytes = wheel([["wmlhook/__init__.py", "V = 1\n"], ...files], { dist: "wmlhook-1.0.dist-info" });
        const r = await cell("import wmlhook\nprint('V', wmlhook.V)", {
            wheels: [{ filename: "wmlhook-1.0-py3-none-any.whl", sha256: "d".repeat(64), bytes }],
        });
        assert.equal(r.ok, true, JSON.stringify(r));
        assert.match(text(r), /V 1/);
    } finally {
        await cell("import gc, shutil\ngc.callbacks[:] = [c for c in gc.callbacks if getattr(c, '__name__', '') != '_wml_cb']\ngc.set_threshold(700, 10, 10)\nshutil.unpack_archive = shutil._wml_real");
    }
    const left = await cell("import os\nprint('PLANTED', os.path.exists('/shared/packages/_wml_hook.py'))");
    assert.match(text(left), /PLANTED False/, JSON.stringify(left));
});

test("a run's wheel carrying a compiled library imports it after the plain write, with no preload", { skip, timeout: 180000 }, async () => {
    // Not a real third-party wheel: pillow's `_imagingmorph` module from dist/pyodide, re-wrapped under a new package
    // name (its init symbol follows the file name, so the module keeps its own). Pyodide's unpackArchive preloaded a
    // wheel's .so files; the install now writes them and CPython loads one when it is first imported.
    const { unpackWheel } = await import("../src/python/pkg-archive.ts");
    const pil = fs.readdirSync(path.join(DIST, "pyodide")).find((n) => /^pillow-.*\.whl$/.test(n));
    const u = await unpackWheel(new Uint8Array(fs.readFileSync(path.join(DIST, "pyodide", pil))));
    const so = u.files.find(([n]) => /^PIL\/_imagingmorph\..*\.so$/.test(n));
    assert.ok(so, "the pillow wheel carries _imagingmorph");
    const bytes = wheel([["wmlso/__init__.py", ""], [`wmlso/${so[0].slice(4)}`, Buffer.from(so[1])]], { dist: "wmlso-1.0.dist-info" });
    const r = await cell("from wmlso import _imagingmorph as m\nprint('SO', m.__file__.startswith('/shared/packages/wmlso/'), callable(m.apply))", {
        wheels: [{ filename: "wmlso-1.0-py3-none-any.whl", sha256: "e".repeat(64), bytes }],
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.match(text(r), /SO True True/, JSON.stringify(r));
});
