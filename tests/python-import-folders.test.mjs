// python-import-folders.test.mjs — where the Python worker's imports look (python-import-path.ts): the library folders for
// its start-up and for every inside cell, the working directory too for an outside one. Each boot is the real worker over
// a real `/files` mount in a child process (fixtures/import-folders-child.mjs), since a worker boots once a process.

import { test } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { PY_PACKAGE_LOADS } from "../src/python/python-env.ts";
import { ODD_PATH, importPath } from "../src/python/python-import-path.ts";
import { pythonOutsideWhy } from "../src/agent/python-dialect.ts";
import { DIALECT_MODULES } from "../src/python/dialect-data.ts";
import { NO_CDN_URL } from "./no-cdn-fetch.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const PYODIDE = path.join(ROOT, "dist", "pyodide");
const missing = (() => {
    try {
        const pk = JSON.parse(fs.readFileSync(path.join(PYODIDE, "pyodide-lock.json"), "utf8")).packages ?? {};
        return PY_PACKAGE_LOADS.filter((n) => {
            const p = pk[n] ?? pk[Object.keys(pk).find((k) => k.toLowerCase() === n.toLowerCase()) ?? ""];
            return !p?.file_name || !fs.existsSync(path.join(PYODIDE, p.file_name));
        });
    } catch { return ["dist/pyodide"]; }
})();
const T = { skip: missing.length ? `run \`npm run build\` with the Pyodide core and wheels in place (missing: ${missing.join(", ")})` : false, timeout: 180000 };

/** One worker's life: seed `/files`, run the steps, and answer what each said, every path opened and every file read. */
function boot(input) {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ["--import", "tsx", "--import", NO_CDN_URL, path.join(ROOT, "tests/fixtures/import-folders-child.mjs")], { cwd: ROOT });
        let out = "", err = "";
        child.stdout.on("data", (d) => { out += d; });
        child.stderr.on("data", (d) => { err += d; });
        child.on("error", reject);
        child.on("close", (code) => {
            try { resolve(JSON.parse(out.trim().split("\n").at(-1))); } catch { reject(new Error(`the child ended with ${code}: ${err.slice(-2000)}${out.slice(-500)}`)); }
        });
        child.stdin.end(JSON.stringify(input));
    });
}
const inside = (cell) => ({ cell, inside: true });
const json = (answer) => { assert.ok(answer.look, answer.error ?? "no answer"); return JSON.parse(answer.look); };

/** A module that says it ran: its name is added to `sys._ran`, which LOOK reads. */
const SAYS = "import sys\nsys._ran = getattr(sys, '_ran', []) + [__name__]\nVALUE = 7\n";
const MODULES = `import sys, json\njson.dumps({k: getattr(v, "__file__", None) for k, v in list(sys.modules.items())})`;
const LOOK = `import sys, json\njson.dumps({"ran": getattr(sys, "_ran", []), "path": [repr(p) for p in sys.path], "hooks": [len(sys.meta_path), len(sys.path_hooks)]})`;
const LIBRARY = ["/lib/python314.zip", "/lib/python3.14", "/shared/packages"];
const inLibrary = (p) => LIBRARY.some((l) => p === l || p.startsWith(l + "/"));
/** The opens that land under `/files`, a relative path resolved against the working directory it was opened in. */
const underFiles = (opens) => opens.map((o) => path.posix.resolve(o.cwd, o.path)).filter((p) => p === "/files" || p.startsWith("/files/"));

// --- the worker's start-up, and the first inside cell's setup ---

test("no module loaded before the first cell comes from outside the library folders", T, async () => {
    const plain = await boot({ steps: [inside("1 + 1"), { look: MODULES }] });
    assert.deepStrictEqual([plain.answers[0].ok, plain.answers[0].asked], [true, null], JSON.stringify(plain.answers[0]));
    const loaded = json(plain.answers[1]);
    assert.deepStrictEqual(Object.entries(loaded).filter(([, f]) => f && !inLibrary(f)), []);
    const tops = [...new Set(Object.keys(loaded).map((m) => m.split(".")[0]))].filter((n) => n !== "__main__");
    assert.ok(tops.includes("json"), "the list holds the standard library");
    assert.ok(tops.length > 100, `only ${tops.length} names to plant`);

    const seed = Object.fromEntries([...tops, "zz_own", "sitecustomize", "usercustomize"].map((n) => [`agent/${n}.py`, SAYS]));
    seed["agent/zz_own.pth"] = "import sys; sys._ran = ['a .pth file']\n";
    const planted = await boot({ seed, steps: [inside("1 + 1"), { look: LOOK }, { cell: "import zz_own\nprint(zz_own.VALUE)" }, { look: LOOK }] });
    assert.deepStrictEqual([planted.answers[0].ok, planted.answers[0].asked], [true, null], JSON.stringify(planted.answers[0]));
    assert.deepStrictEqual(json(planted.answers[1]).ran, []);
    // The control: a seeded module does say it ran, once an outside cell imports it.
    assert.equal(planted.answers[2].stdout, "7", JSON.stringify(planted.answers[2]));
    assert.ok(json(planted.answers[3]).ran.includes("zz_own"));
});

test("the start-up and the first inside cell's setup open nothing under /files, and the start-up's working directory is not there", T, async () => {
    const seed = { "agent/matplotlibrc": "backend: module://zz_own\n", "agent/zz_own.py": SAYS };
    const r = await boot({ seed, steps: [inside("1 + 1"), { cell: "open('zz_own.py').close()" }] });
    const of = (phase) => r.opens.filter((o) => o.phase === phase);
    assert.ok(of("boot").length > 1000, `only ${of("boot").length} opens recorded in the start-up`);
    assert.ok(of("0").length > 0, "the setup's opens are recorded");
    assert.deepStrictEqual(underFiles([...of("boot"), ...of("0")]), []);
    assert.deepStrictEqual([...new Set(of("boot").map((o) => o.cwd))], ["/home/pyodide"]);
    // The control: an open by a relative name is recorded as one under /files.
    assert.deepStrictEqual(underFiles(of("1")).includes("/files/agent/zz_own.py"), true);
});

test("the working directory is off the import path as soon as the path functions are built, and back only for an outside cell", T, async () => {
    const { loadPyodide } = await import(path.join(PYODIDE, "pyodide.mjs"));
    const py = await loadPyodide({ indexURL: PYODIDE + "/" });
    const where = () => JSON.parse(py.runPython("import sys, json\njson.dumps(sys.path)"));
    assert.equal(where()[0], "", "a new interpreter looks in the working directory first");
    const imports = importPath(py);
    const library = where();
    assert.ok(library.length >= 3 && !library.includes(""), JSON.stringify(library));
    assert.equal(imports.library(true), true);
    imports.working();
    imports.working();
    assert.deepStrictEqual(where(), ["", ...library]);
    assert.equal(imports.library(false), true);
    assert.deepStrictEqual(where(), library);
});

test("what the worker itself imports around an outside cell comes from the library folders", T, async () => {
    const plain = await boot({ steps: [{ cell: "x = 1\nx" }, { cell: "raise ValueError('no')" }, { look: MODULES }] });
    const tops = [...new Set(Object.keys(json(plain.answers[2])).map((m) => m.split(".")[0]))].filter((n) => n !== "__main__");
    assert.ok(tops.length > 100, `only ${tops.length} names to plant`);
    const seed = Object.fromEntries(tops.map((n) => [`agent/${n}.py`, SAYS]));
    const r = await boot({ seed, steps: [{ cell: "x = 1\nx" }, { cell: "raise ValueError('no')" }, { look: LOOK }] });
    assert.equal(r.answers[0].ok, true, JSON.stringify(r.answers[0]));
    assert.match(r.answers[1].error ?? "", /ValueError: no\s*$/);
    assert.deepStrictEqual(json(r.answers[2]).ran, []);
});

// --- what an inside cell can import, and from where ---

test("an inside cell that loads every module the dialect admits opens nothing under /files and runs nothing from there", T, async () => {
    const names = DIALECT_MODULES;
    assert.ok(names.length > 10, `only ${names.length} modules`);
    const seed = Object.fromEntries(names.map((n) => [`agent/${n.split(".")[0]}.py`, SAYS]));
    seed["agent/matplotlibrc"] = "backend: module://zz_own\n";
    const r = await boot({ seed, steps: [...names.map((n) => inside(`import os\nos.chdir("/files/agent")\nimport ${n}\n1`)), { look: LOOK }] });
    const ran = names.filter((_, i) => r.answers[i].ok);
    assert.ok(ran.length > 10, `only ${ran.length} of them ran inside: ${JSON.stringify(r.answers.slice(0, 3))}`);
    for (const [i, n] of names.entries()) assert.ok(r.answers[i].ok || r.answers[i].asked, `${n}: ${r.answers[i].error}`);
    assert.deepStrictEqual(json(r.answers.at(-1)).ran, []);
    assert.deepStrictEqual(r.opens.filter((o) => /\.(py|pyc|pth)$|matplotlibrc$/.test(o.path) && underFiles([o]).length), []);
});

const ROUTES = {
    "a module of the folder by name": "import zz_own",
    "after a change of directory": `import os\nos.chdir("/files/agent")\nimport zz_own`,
    "a package of the folder": "from zz_pkg import part",
    "a relative import": "from . import zz_own",
    "a relative import of a name": "from .zz_own import VALUE",
    "a relative import from a package the cell names": `__package__ = "zz_pkg"\nfrom . import part`,
    "a package path the cell sets": `__path__ = ["/files/agent"]\nfrom . import zz_own`,
    "a library package's path": `import json\njson.__path__.append("/files/agent")`,
    "sys.path changed in place": `import sys\nsys.path.insert(0, "/files/agent")\nimport zz_own`,
    "sys.path assigned": `import sys\nsys.path = ["/files/agent"]`,
    "the importer cache": "import sys\nsys.path_importer_cache.clear()",
    "the finders": "import sys\nsys.meta_path.append(1)",
    "the path hooks": "import sys\nsys.path_hooks.append(1)",
    "importlib.import_module": `import importlib\nimportlib.import_module("zz_own")`,
    "importlib's spec from a file": `import importlib.util\nimportlib.util.spec_from_file_location("zz_own", "/files/agent/zz_own.py")`,
    "runpy": `import runpy\nrunpy.run_path("/files/agent/zz_own.py")`,
    "__import__": `__import__("zz_own")`,
    "__import__ with a level": `__import__("zz_own", globals(), locals(), ["VALUE"], 1)`,
    "zipimport": `import zipimport\nzipimport.zipimporter("/files/agent/zz.zip").load_module("zz_own")`,
    "a site folder": `import site\nsite.addsitedir("/files/agent")`,
    "matplotlib, which reads a settings file by a relative name": "import matplotlib",
    "a write into the packages' folder": `from pathlib import Path\nPath("/shared/packages/zz_own.py").write_text("1")`,
    "a write into the standard library's folder": `from pathlib import Path\nPath("/lib/python3.14/zz_own.py").write_text("1")`,
    "a table written into the standard library's folder": `import pandas as pd\npd.DataFrame({"a": [1]}).to_csv("/lib/python3.14/zz_own.py")`,
};
test("no import route of an inside cell runs a file of the working directory, and none changes where an import looks", T, async () => {
    const seed = { "agent/zz_own.py": SAYS, "agent/zz_pkg/__init__.py": SAYS, "agent/zz_pkg/part.py": SAYS, "agent/zz_own.pth": "import sys; sys._ran = ['a .pth file']\n", "agent/matplotlibrc": "backend: module://zz_own\n" };
    const routes = Object.entries(ROUTES);
    const r = await boot({ seed, steps: [inside("1 + 1"), { look: LOOK }, ...routes.map(([, code]) => inside(code)), { look: LOOK }, inside("import json\nprint(json.dumps([1]))")] });
    for (const [i, [name]] of routes.entries()) {
        const a = r.answers[i + 2];
        assert.equal(a.ok, false, `${name}: ${JSON.stringify(a)}`);
        assert.match(`${a.asked ?? ""}${a.error ?? ""}`, /not in dialect/, name);
    }
    const was = json(r.answers[1]), is = json(r.answers[routes.length + 2]);
    assert.deepStrictEqual([is.ran, is.path, is.hooks], [[], was.path, was.hooks]);
    assert.notEqual(r.answers.at(-1).asked, ODD_PATH);
});

// --- an outside cell, and the inside cell after it ---

test("an outside cell imports from its folder after an inside one, and what it imports reaches no more than the cell does", T, async () => {
    const reach = "def reach():\n    try:\n        import js\n        return ['js', [n for n in ('fetch', 'eval', 'Function', 'XMLHttpRequest', 'WebSocket') if hasattr(js, n)]]\n    except BaseException as e:\n        return [type(e).__name__]\n";
    const r = await boot({ seed: { "agent/zz_reach.py": `${reach}SAW = reach()\n` }, steps: [
        inside("1 + 1"),
        { cell: `${reach}import zz_reach\nprint(zz_reach.SAW == reach(), zz_reach.SAW)` },
        { look: LOOK },
        inside("1 + 1"),
        { look: LOOK },
    ] });
    assert.equal(r.answers[1].stdout, "True ['ImportError']", JSON.stringify(r.answers[1]));
    assert.equal(json(r.answers[2]).path[0], "''");
    // The outside mark keeps an inside cell out of this worker altogether; here the worker is driven past it.
    assert.deepStrictEqual([r.answers[3].ok, r.answers[3].asked], [true, null]);
    assert.deepStrictEqual(json(r.answers[4]).path, json(r.answers[2]).path.slice(1));
});

test("a later outside cell imports from its folder again after an inside one", T, async () => {
    const r = await boot({ seed: { "agent/zz_own.py": SAYS }, steps: [{ cell: "1 + 1" }, inside("1 + 1"), { cell: "import zz_own\nprint(zz_own.VALUE)" }] });
    assert.deepStrictEqual([r.answers[1].asked, r.answers[2].stdout], [null, "7"], JSON.stringify(r.answers));
});

for (const [name, change] of Object.entries({
    "adds a folder to sys.path": `import sys\nsys.path.append("/files/agent")`,
    "puts another list in sys.path's place": "import sys\nsys.path = list(sys.path)",
    "takes a library folder off sys.path": "import sys\nsys.path.pop()",
    "puts another folder in a library folder's place": `import sys\nsys.path[1] = "/files/agent"`,
    "puts an object that counts as false in the first place": "import sys\nclass Empty:\n    def __bool__(self): return False\nsys.path[0] = Empty()",
    "puts a text that says it equals anything on sys.path": "import sys\nclass Same(str):\n    def __eq__(self, other): return True\n    def __ne__(self, other): return False\n    __hash__ = str.__hash__\nsys.path[1] = Same('/files/agent')",
})) {
    test(`after an outside cell ${name}, an inside cell asks`, T, async () => {
        const r = await boot({ steps: [inside("1 + 1"), { cell: change }, inside("1 + 1"), inside("1 + 1")] });
        assert.deepStrictEqual([r.answers[0].asked, r.answers[1].ok], [null, true], JSON.stringify(r.answers));
        assert.deepStrictEqual([r.answers[2].asked, r.answers[3].asked], [ODD_PATH, ODD_PATH]);
    });
}

test("the card and the model are told in the same words that an earlier cell changed where imports look", T, async () => {
    const r = await boot({ steps: [{ cell: `import sys\nsys.path.append("/files/agent")` }, inside("1 + 1")] });
    const why = pythonOutsideWhy(r.answers[1].asked ?? undefined);
    assert.equal(why.line, "Outside the read-only Python dialect: an earlier cell changed where imports are read from");
    assert.equal(why.detail, "This cell asked because it is outside the read-only Python dialect (an earlier cell changed where imports are read from). A cell inside it runs without asking.");
});

// --- the library still loads ---

test("every module of the library folders that can be loaded later loads with the library folders only", T, async () => {
    const late = `import sys, json, io, pkgutil, importlib, contextlib, warnings
warnings.simplefilter("ignore")
names = sorted(m.name for m in pkgutil.iter_modules(sys.path))
# These do something when imported: open a browser, print, or start a program.
skipped = {"antigravity", "this", "idlelib", "turtledemo", "__main__"}
bad = []
for name in names:
    if name in skipped: continue
    try:
        with contextlib.redirect_stdout(io.StringIO()): importlib.import_module(name)
    except BaseException as e: bad.append([name, type(e).__name__, str(e)[:200]])
json.dumps({"names": names, "bad": bad, "path": sys.path})`;
    const r = await boot({ steps: [inside("1 + 1"), { look: late }] });
    const { names, bad, path: where } = json(r.answers[1]);
    for (const n of ["scipy", "sympy", "matplotlib", "bs4", "jedi", "statistics"]) assert.ok(names.includes(n), `${n} is listed`);
    assert.ok(names.length > 150, `only ${names.length} modules`);
    assert.ok(!where.includes(""), "the library folders only");
    assert.deepStrictEqual(bad, []);
});
