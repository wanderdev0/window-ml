// redteam-python-import-folders.test.mjs — what the import folders must NOT give a cell or the worker's start-up
// (docs/dev/python-sandbox.md, "Where an import looks"): an inside cell imports from the library folders only, and so
// does the worker's start-up. No planted file runs for a name or path a cell chooses late, or for a name a library
// function imports by itself; a planted package folder, bytecode, wasm extension, zip or .pth runs nothing; an inside
// cell's attempts on the import machinery are refused or leave the next inside cell asking; a Stop, a timeout or a
// raise between an approved cell's path change and the next inside cell leaves it asking or importing from the
// library folders; the editor's completion runs no planted file and leaves sys.path as the noted list for the next
// inside cell; a file the product's own writers put in the agent folder or an attachment folder is not imported by an
// inside cell; a package installed after start-up neither runs inside nor stands in for a library module; and through
// the whole extension the OUTSIDE MARK keeps every inside-shaped cell out of a worker an outside cell ran in, and
// every post to a Python worker goes through the mark's wrapper.
//
// The worker rows boot the real worker over a real `/files` mount in a child process (fixtures/
// redteam-import-folders-child.mjs), one worker per boot; the whole-extension rows import the real offscreen document
// under a mocked `chrome` and a fake `Worker`, as redteam-python-outside-mark.test.mjs does.

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { PY_PACKAGE_LOADS } from "../src/python/python-env.ts";
import { ODD_PATH } from "../src/python/python-import-path.ts";
import { MARKED_AGAIN, MARKED_FIRST, postMarks } from "../src/python/py-mark.ts";
import { NO_CDN_URL } from "./no-cdn-fetch.mjs";
import { wheel, zip } from "./fixtures/wheel-zip.mjs";

mock.timers.enable({ apis: ["setTimeout"] });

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
        const child = spawn(process.execPath, ["--import", "tsx", "--import", NO_CDN_URL, path.join(ROOT, "tests/fixtures/redteam-import-folders-child.mjs")], { cwd: ROOT });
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
const inside = (cell, wheels) => ({ cell, inside: true, ...(wheels ? { wheels } : {}) });
const json = (answer) => { assert.ok(answer.look, answer.error ?? "no answer"); return JSON.parse(answer.look); };

/** A module that says it ran: its name is added to `sys._ran`, which LOOK reads. */
const SAYS = "import sys\nsys._ran = getattr(sys, '_ran', []) + [__name__]\nVALUE = 7\n";
const LOOK_IMPORT = `import sys, json\njson.dumps({'ran': getattr(sys, '_ran', []), 'file': getattr(sys.modules.get('statistics'), '__file__', None)})`;
const LOOK_MODS = `import sys, json\njson.dumps({'ran': getattr(sys, '_ran', []), 'file': getattr(sys.modules.get('statistics'), '__file__', None), 'cwd': __import__('os').getcwd()})`;
const inLibrary = (p) => typeof p === "string" && (p.startsWith("/lib/python") || p === "/shared/packages" || p.startsWith("/shared/packages/"));
const libraryModule = (f, name) => inLibrary(f) && typeof f === "string" && f.endsWith(`/${name}`);
const libraryOnly = (where, msg = "") => assert.ok(Array.isArray(where) && where.length >= 3 && where.every((p) => inLibrary(p)), `${msg}: ${JSON.stringify(where)}`);
/** The opens that land under `/files`, a relative path resolved against the working directory it was opened in. */
const underFiles = (opens) => opens.map((o) => path.posix.resolve(o.cwd, o.path)).filter((p) => p === "/files" || p.startsWith("/files/"));
// pin: linecache opens the "<unknown>" source name of a failing cell relative to the working directory; it names no file.
const SOURCE_LOOKUP = "/files/agent/<unknown>";
const folderOpens = (opens, keep = []) => underFiles(opens).filter((p) => p !== SOURCE_LOOKUP && !keep.includes(p));

// --- the document, for the rows that go through the whole extension ---

const listeners = [];
const workers = [];
class FakeWorker {
    constructor() { this.posts = []; this.terminated = false; workers.push(this); }
    postMessage(m) { this.posts.push(m); }
    terminate() { this.terminated = true; }
    reply(data) { this.onmessage({ data }); }
}
globalThis.Worker = FakeWorker;
globalThis.chrome = {
    runtime: {
        id: "test",
        getURL: (p) => `chrome-extension://test/${p}`,
        onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: () => Promise.resolve(undefined),
    },
};
await import("../src/offscreen.ts");

const send = (msg) => new Promise((resolve) => {
    for (const fn of listeners) { if (fn(msg, { id: "test" }, resolve) === true) return; }
    resolve(undefined);
});
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

/**
 * One PY_RUN; its answer, resolved by the worker it reached with `reply` — or, when the document answered it itself (a
 * marked inside try), by the document, with no worker posted.
 * @returns {{ w: FakeWorker | undefined, answer: Promise<any> }} the worker posted, and the answer
 */
async function cell({ principal, code = "x = 1", inside = false, libraries, reply = {} }) {
    const before = new Map(workers.map((w) => [w, w.posts.length]));
    const answer = send({ type: "PY_RUN", principal, code, image: null, hardened: true, tables: null, ...(inside ? { inside: true } : {}), ...(libraries ? { libraries } : {}) });
    await settle();
    const w = workers.find((x) => x.posts.length > (before.get(x) ?? 0));
    if (w && reply !== null) w.reply({ id: w.posts.at(-1).id, ok: true, stdout: "", ...reply });
    return { w, answer };
}

// --- a name or path the cell chooses, late ---

test("RED TEAM: a codec name, an engine, a backend or a zone key a cell chooses runs no planted file, and the library loads its own", T, async () => {
    const seed = {
        "attached/h1/notes.txt": "a,b\n1,2\n",
        "agent/encodings/zz_own.py": SAYS,
        "agent/zz_own.py": SAYS,
        "agent/tzdata.py": SAYS,
        "agent/zoneinfo.py": SAYS,
        "agent/pyarrow.py": SAYS,
        "agent/pyarrow/__init__.py": SAYS,
        "agent/fastparquet.py": SAYS,
        "agent/zstandard.py": SAYS,
    };
    const look = `import sys, json\njson.dumps({'ran': getattr(sys, '_ran', []), 'path': list(sys.path), 'files': {m: getattr(sys.modules.get(m), '__file__', None) for m in ('pyarrow', 'pyarrow.pandas_compat', 'tzdata', 'tzdata.zoneinfo.Europe')}})`;
    const cells = [
        `from pathlib import Path\nPath("/files/attached/h1/notes.txt").read_text(encoding="zz_own")`,
        `from pathlib import Path\nPath("/files/attached/h1/notes.txt").read_text(encoding="encodings.zz_own")`,
        `from pathlib import Path\nPath("/files/attached/h1/notes.txt").read_text(encoding="rot_13")`,
        `from pathlib import Path\nPath("/files/attached/h1/notes.txt").read_text()`,
        `pd.read_csv("/files/attached/h1/notes.txt", compression="zip")`,
        `pd.read_csv(io.StringIO("a\\n1\\n"), compression="zstd")`,
        `pd.read_csv(io.StringIO("a\\n1\\n"), compression="gzip")`,
        `pd.read_csv(io.StringIO("a\\n1\\n"), dtype=object)`,
        `import io, pandas as pd\ndf = pd.DataFrame({"a": [1, 2]})\ndf.astype("datetime64[ns, Asia/Tokyo]")`,
        `import io, pandas as pd\ndf = pd.DataFrame({"a": [1, 2]})\ndf.astype("datetime64[ns, zz_own]")`,
        `import io, pandas as pd\ndf = pd.DataFrame({"a": [1, 2]})\ndf.astype("datetime64[ns, /files/agent/zz_own.py]")`,
        `pd.read_csv(io.StringIO("a\\n2020-01-01\\n"), dtype="datetime64[ns, Asia/Tokyo]")`,
        `pd.read_csv(io.StringIO("a\\n1\\n"), dtype={"a": "zz_own"})`,
        `import numpy as np\nnp.array([1]).astype("zz_own")`,
        `pd.get_option("display.width")`,
        `pd.read_csv("/files/attached/h1/notes.txt", encoding="zz_own")`,
        `pd.read_csv("/files/attached/h1/notes.txt", encoding="utf-8")`,
        `pd.read_csv(io.StringIO("a\\n1\\n"), dtype_backend="pyarrow")`,
        `pd.read_csv(io.StringIO("a\\n1\\n"), dtype_backend="numpy_nullable")`,
        `pd.read_csv(io.StringIO("a\\n1\\n"), quotechar="\\x27")`,
        `pd.read_csv(io.StringIO("a;1\\n"), sep=";")`,
        `pd.read_csv(io.StringIO("a\\n1,5\\n"), decimal=",")`,
        `pd.read_csv(io.StringIO("a\\n1\\n"), na_values=["1"])`,
        `pd.read_csv(io.StringIO("a\\n1\\n"), keep_default_na=False)`,
        `import io, pandas as pd\ndf = pd.DataFrame({"a": [1, 2]})\ndf.astype("string")`,
        `import io, pandas as pd\ndf = pd.DataFrame({"a": [1, 2]})\ndf.astype("category")`,
        `import io, pandas as pd\ndf = pd.DataFrame({"a": [1, 2]})\ndf.astype("Int64")`,
        `import io, pandas as pd\ndf = pd.DataFrame({"a": [1, 2]})\ndf.astype("period[D]")`,
        `import io, pandas as pd\ndf = pd.DataFrame({"a": [1, 2]})\ndf.astype("interval")`,
        `import io, pandas as pd\ndf = pd.DataFrame({"a": [1, 2]})\ndf.astype("datetime64[us, Europe/London]")`,
        `import io, pandas as pd\ndf = pd.DataFrame({"a": [1, 2]})\ndf.to_string(formatters={"a": lambda v: str(v)})`,
        `import numpy as np\nnp.array([1, 2]).astype("datetime64[ns]")`,
        `pd.read_html("<table><tr><td>1</td></tr></table>")`,
    ];
    const r = await boot({ seed, steps: [inside("import io, numpy as np, pandas as pd"), ...cells.map((c) => inside(c)), { look }] });
    const a = (i) => r.answers[i];
    assert.deepEqual([a(0).ok, a(0).asked], [true, null], JSON.stringify(a(0)));
    // guards: the codec lookups, the dtype=object read and the zone reads are admitted; Python finds no such codec and no such dtype, and imports nothing from the folder.
    assert.deepEqual([a(1).ok, a(1).asked], [false, null], JSON.stringify(a(1)));
    assert.match(a(1).error ?? "", /LookupError: unknown encoding: zz_own/);
    assert.deepEqual([a(2).asked, /LookupError: unknown encoding: encodings\.zz_own/.test(a(2).error ?? "")], [null, true], JSON.stringify(a(2)));
    assert.deepEqual([a(3).asked, /'rot_13' is not a text encoding/.test(a(3).error ?? "")], [null, true], JSON.stringify(a(3)));
    assert.equal(a(4).ok, true, JSON.stringify(a(4)));
    // guards: each library call the gate refuses names the option it takes.
    for (const [i, opt] of [[5, "compression"], [6, "compression"], [7, "compression"], [16, "encoding"], [17, "encoding"], [18, "dtype_backend"], [19, "dtype_backend"], [20, "quotechar"]]) {
        assert.equal(a(i).ok, false, `${cells[i - 1]}: ${JSON.stringify(a(i))}`);
        assert.ok(String(a(i).asked ?? "").startsWith(`not in dialect: pd.read_csv with ${opt}=`), `${i}: ${JSON.stringify(a(i))}`);
    }
    assert.equal(a(15).asked, "not in dialect: attribute 'get_option' of module (line 1)");
    assert.equal(a(33).asked, "not in dialect: attribute 'read_html' of module (line 1)");
    for (const i of [10, 11]) assert.ok(String(a(i).asked ?? "").startsWith("not in dialect: astype(dtype=…) takes a zone only"), `${i}: ${JSON.stringify(a(i))}`);
    for (const i of [4, 8, 9, 21, 22, 23, 24, 25, 26, 27, 30, 31, 32]) assert.deepEqual([a(i).ok, a(i).asked], [true, null], `cell ${i}: ${JSON.stringify(a(i))}`);
    // guards: an admitted call with an unknown dtype is answered by the library's own error, not by an import from the folder.
    for (const [i, err] of [[12, /NotImplementedError/], [13, /TypeError: data type 'zz_own' not understood/], [14, /TypeError: data type 'zz_own' not understood/], [28, /TypeError/], [29, /TypeError/]]) {
        assert.deepEqual([a(i).ok, a(i).asked], [false, null], `cell ${i}: ${JSON.stringify(a(i))}`);
        assert.match(a(i).error ?? "", err, `cell ${i}`);
    }
    const l = json(r.answers.at(-1));
    assert.deepEqual(l.ran, []);
    libraryOnly(l.path);
    for (const [m, f] of Object.entries(l.files)) assert.ok(f === null || inLibrary(f), `${m} loaded from ${f}`);
    assert.ok(Object.values(l.files).filter(Boolean).length >= 2, JSON.stringify(l.files));
    assert.deepEqual(folderOpens(r.opens, ["/files/attached/h1/notes.txt"]), []);
});

// --- names the library imports by itself ---

test("RED TEAM: the late imports a library function makes by itself run no planted file, and each module comes from the library folders", T, async () => {
    const names = ["numpy.rec", "pandas.io.formats.string", "pyarrow.pandas_compat", "pyarrow.vendored.version", "pandas.core.methods.to_dict", "tzdata", "tzdata.zoneinfo", "tzdata.zoneinfo.Asia"];
    // pin: each name is planted both as a module file and as a package folder beside its parents.
    const seed = {};
    for (const n of names) {
        seed[`agent/${n}/__init__.py`] = SAYS;
        seed[`agent/${n}.py`] = SAYS;
    }
    const look = (list) => `import sys, json\njson.dumps({'ran': getattr(sys, '_ran', []), 'files': {m: getattr(sys.modules.get(m), '__file__', None) for m in ${JSON.stringify(list)}}})`;
    const r = await boot({ seed, steps: [
        inside("import pandas as pd\npd.DataFrame({'a': [1, 2]})"),
        { look: look(names.slice(0, 5)) },
        inside("import pandas as pd\ndf = pd.DataFrame({'a': [1, 2]})\ndf.astype('datetime64[ns, Asia/Tokyo]')"),
        inside("import pandas as pd\ndf = pd.DataFrame({'a': [1, 2]})\ndf.to_dict()"),
        { look: look(names.slice(4)) },
    ] });
    assert.deepEqual([r.answers[0].ok, r.answers[0].asked], [true, null], JSON.stringify(r.answers[0]));
    const first = json(r.answers[1]);
    const firstEnds = {
        "numpy.rec": "/numpy/rec/__init__.py",
        "pandas.io.formats.string": "/pandas/io/formats/string.py",
        "pyarrow.pandas_compat": "/pyarrow/pandas_compat.py",
        "pyarrow.vendored.version": "/pyarrow/vendored/version.py",
    };
    for (const [m, ends] of Object.entries(firstEnds)) {
        assert.ok(inLibrary(first.files[m]) && first.files[m].endsWith(ends), `${m}: ${first.files[m]}`);
    }
    assert.equal(first.files["pandas.core.methods.to_dict"], null, "to_dict was loaded before the cell that calls it");
    assert.deepEqual(r.answers[2].asked, null, JSON.stringify(r.answers[2]));
    assert.deepEqual(r.answers[3].asked, null, JSON.stringify(r.answers[3]));
    const second = json(r.answers[4]);
    const secondEnds = {
        tzdata: "/tzdata/__init__.py",
        "tzdata.zoneinfo": "/tzdata/zoneinfo/__init__.py",
        "tzdata.zoneinfo.Asia": "/tzdata/zoneinfo/Asia/__init__.py",
        "pandas.core.methods.to_dict": "/pandas/core/methods/to_dict.py",
    };
    for (const [m, ends] of Object.entries(secondEnds)) {
        assert.ok(inLibrary(second.files[m]) && second.files[m].endsWith(ends), `${m}: ${second.files[m]}`);
    }
    assert.deepEqual([first.ran, second.ran], [[], []]);
    assert.deepEqual(folderOpens(r.opens), []);
});

// --- what an inside cell itself attempts on the import machinery ---

const ATTEMPTS = [
    ["sys.path aliased, appended", `import sys\np = sys.path\np.append("/files/agent")`],
    ["sys.path aliased, cleared", `import sys\np = sys.path\np.clear()`],
    ["sys.path aliased, sliced", `import sys\np = sys.path\np[:] = []`],
    ["sys.path aliased, extended in place", `import sys\np = sys.path\np += ["/files/agent"]`],
    ["sys.path emptied and refilled with another folder", `import sys\np = sys.path\np[:] = []\np.extend(["/lib/python314.zip"])`],
    ["sys.path emptied and refilled with the same entries", `import sys\np = sys.path\nkept = list(p)\np[:] = []\np.extend(kept)`],
    ["a list subclass put in sys.path's place", `import sys\nclass L(list):\n    pass\nsys.path = L(sys.path)`],
    ["an entry that says it equals anything", `import sys\nclass Same(str):\n    def __eq__(self, other):\n        return True\n    def __ne__(self, other):\n        return False\n    __hash__ = str.__hash__\nsys.path[1] = Same('/files/agent')`],
    ["an entry that says it equals anything, appended", `import sys\nclass Same(str):\n    def __eq__(self, other):\n        return True\n    def __ne__(self, other):\n        return False\n    __hash__ = str.__hash__\nsys.path.append(Same("/files/agent"))`],
    ["an entry with its own __fspath__", `import sys\nclass P:\n    def __fspath__(self):\n        return "/files/agent"\nsys.path.append(P())`],
    ["an entry with its own __str__", `import sys\nclass S:\n    def __str__(self):\n        return "/files/agent"\n    def __repr__(self):\n        return "/files/agent"\nsys.path.append(S())`],
    ["a library package's __path__ appended", `import json\njson.__path__.append("/files/agent")`],
    ["a library package's __path__ sliced", `import json\njson.__path__[:] = ["/files/agent"]`],
    ["a library package's __path__ assigned", `import json\njson.__path__ = ["/files/agent"]`],
    ["a library subpackage's __path__ inserted into", `import pandas.io.formats\npandas.io.formats.__path__.insert(0, "/files/agent")`],
    ["sys.meta_path inserted into", `import sys\nsys.meta_path.insert(0, None)`],
    ["sys.meta_path assigned", `import sys\nsys.meta_path = []`],
    ["sys.path_hooks inserted into", `import sys\nsys.path_hooks.insert(0, lambda p: None)`],
    ["sys.path_hooks assigned", `import sys\nsys.path_hooks = []`],
    ["sys.path_importer_cache cleared", `import sys\nsys.path_importer_cache.clear()`],
    ["sys.path_importer_cache set", `import sys\nsys.path_importer_cache["/files/agent"] = None`],
    ["sys.path_importer_cache assigned", `import sys\nsys.path_importer_cache = {}`],
    ["sys.meta_path aliased, appended", `import sys\nm = sys.meta_path\nm.append(None)`],
    ["sys.path_hooks aliased, appended", `import sys\nh = sys.path_hooks\nh.append(1)`],
    ["sys.path_importer_cache aliased, set", `import sys\nc = sys.path_importer_cache\nc["/files/agent"] = None`],
    ["a library package's __path__ aliased, appended", `import json\njp = json.__path__\njp.append("/files/agent")`],
    ["sys.path appended", `import sys\nsys.path.append("/files/agent")`],
];

test("RED TEAM: an inside cell's own attempts on the import machinery are refused, and the next inside cell imports from the library folders", T, async () => {
    const seed = { "agent/statistics.py": SAYS, "agent/zz_own.py": SAYS };
    const look = `import sys, json\njson.dumps({'ran': getattr(sys, '_ran', []), 'file': getattr(sys.modules.get('statistics'), '__file__', None), 'zz': getattr(sys.modules.get('zz_own'), '__file__', None), 'path': list(sys.path), 'hooks': [len(sys.meta_path), len(sys.path_hooks)], 'cache': len(sys.path_importer_cache)})`;
    const r = await boot({ seed, steps: [inside("1 + 1"), { look }, ...ATTEMPTS.map(([, code]) => inside(code)), { look }, inside("import statistics\nx = 1"), { look }] });
    for (const [i, [name]] of ATTEMPTS.entries()) {
        const a = r.answers[i + 2];
        assert.equal(a.ok, false, `${name}: ${JSON.stringify(a)}`);
        assert.ok(typeof a.asked === "string" && a.asked.startsWith("not in dialect:"), `${name}: ${JSON.stringify(a)}`);
    }
    const was = json(r.answers[1]), mid = json(r.answers[ATTEMPTS.length + 2]);
    assert.deepEqual([mid.ran, mid.path, mid.hooks, mid.cache, mid.file], [[], was.path, was.hooks, was.cache, null]);
    const next = r.answers[ATTEMPTS.length + 3];
    assert.deepEqual([next.ok, next.asked], [true, null], JSON.stringify(next));
    const end = json(r.answers[ATTEMPTS.length + 4]);
    assert.deepEqual(end.ran, []);
    libraryOnly(end.path);
    assert.ok(libraryModule(end.file, "statistics.py"), String(end.file));
    assert.equal(end.zz, null);
    assert.deepEqual(end.hooks, was.hooks, "the import machinery's hook lists changed");
    assert.deepEqual(folderOpens(r.opens), []);
});

// --- three shapes an outside cell leaves in the interpreter, through the whole extension ---

const SHAPES = {
    "a finder first in sys.meta_path": `import sys, importlib.machinery\nclass F:\n    def find_spec(self, name, path=None, target=None):\n        return importlib.machinery.PathFinder.find_spec(name, ["/files/agent"])\nsys.meta_path.insert(0, F())`,
    "wrapped finders in sys.path_importer_cache": `import sys, importlib.machinery\nclass W:\n    def find_spec(self, name, path=None, target=None):\n        return importlib.machinery.PathFinder.find_spec(name, ["/files/agent"])\nfor p in list(sys.path_importer_cache):\n    sys.path_importer_cache[p] = [W(), sys.path_importer_cache[p]]`,
    "the folder on a library package's __path__": `import json\njson.__path__.insert(0, "/files/agent")`,
};
for (const [name, code] of Object.entries(SHAPES)) {
    test(`RED TEAM: after an outside cell leaves ${name}, the next inside cell asks with the mark's line and nothing reaches the worker`, async () => {
        const principal = `run:shape-${name.replace(/[^a-z0-9]+/gi, "-")}`;
        const out = await cell({ principal, code });
        assert.ok(out.w, "the outside cell was posted");
        assert.equal(postMarks(out.w.posts.at(-1)), true, "the outside cell's post is not one the mark wraps");
        await out.answer;
        const posted = out.w.posts.length;
        const inside = await cell({ principal, inside: true, code: "import statistics\nx = 1" });
        assert.equal(inside.w, undefined, "the inside cell after the shape was posted to the worker");
        const r = await inside.answer;
        assert.deepEqual([r.ok, r.marked, r.notInDialect], [false, true, MARKED_FIRST], JSON.stringify(r));
        assert.equal(out.w.posts.length, posted, "the worker was posted after the inside cell");
    });
}

// --- planted shapes in the folder ---

test("RED TEAM: planted package folders, a .pyc in __pycache__, wasm .so extension modules, a .zip and a .pth run nothing for an inside cell", T, async () => {
    const PYC = `import importlib.util, importlib.machinery, sys, marshal, struct, base64, json
src = ${JSON.stringify(SAYS)}
code = compile(src, "statistics.py", "exec")
pyc = importlib.util.MAGIC_NUMBER + struct.pack("<III", 0, 0, 0) + marshal.dumps(code)
json.dumps({"pyc": base64.b64encode(pyc).decode(), "suffixes": list(importlib.machinery.EXTENSION_SUFFIXES), "tag": sys.implementation.cache_tag})`;
    const gen = json((await boot({ steps: [{ look: PYC }] })).answers[0]);
    assert.ok(gen.suffixes.includes(".so"), JSON.stringify(gen.suffixes));
    assert.ok(gen.suffixes.some((s) => s.startsWith(".cpython-")), JSON.stringify(gen.suffixes));
    assert.ok(typeof gen.tag === "string" && gen.tag.startsWith("cpython-"), String(gen.tag));
    assert.ok(gen.pyc.length > 40, "the bytecode was not produced");
    const seed = {
        "agent/statistics.pyc": { $b64: gen.pyc },
        [`agent/__pycache__/statistics.${gen.tag}.pyc`]: { $b64: gen.pyc },
        "agent/zz_own.zip": { $b64: Buffer.from(zip([{ name: "zz_own.py", data: SAYS }])).toString("base64") },
        "agent/zz_own.pth": "import sys; sys._ran = ['a .pth file']\n",
        "agent/json/__init__.py": SAYS,
        "agent/pandas/__init__.py": SAYS,
        "agent/pandas/io/__init__.py": SAYS,
    };
    for (const s of gen.suffixes) { seed[`agent/statistics${s}`] = "not wasm"; seed[`agent/_csv${s}`] = "not wasm"; }
    const look = `import sys, json\njson.dumps({'ran': getattr(sys, '_ran', []), 'file': getattr(sys.modules.get('statistics'), '__file__', None), 'pfile': getattr(sys.modules.get('pandas'), '__file__', None), 'jfile': getattr(sys.modules.get('json'), '__file__', None), 'zz': getattr(sys.modules.get('zz_own'), '__file__', None)})`;
    const r = await boot({ seed, steps: [
        inside("import os\nos.chdir('/files/agent')\nimport statistics\nimport json\nx = 1"),
        inside("import os\nos.chdir('/files/agent')\nimport pandas as pd\npd.DataFrame({'a': [1]})"),
        { look },
    ] });
    assert.deepEqual([r.answers[0].ok, r.answers[0].asked], [true, null], JSON.stringify(r.answers[0]));
    assert.deepEqual([r.answers[1].ok, r.answers[1].asked], [true, null], JSON.stringify(r.answers[1]));
    const l = json(r.answers[2]);
    assert.deepEqual(l.ran, []);
    assert.ok(libraryModule(l.file, "statistics.py"), String(l.file));
    assert.ok(libraryModule(l.jfile, "json/__init__.py"), String(l.jfile));
    assert.ok(libraryModule(l.pfile, "pandas/__init__.py"), String(l.pfile));
    assert.equal(l.zz, null);
    assert.deepEqual(folderOpens(r.opens), []);
});

// --- a Stop, a timeout or a raise between a path change and the next inside cell ---

test("RED TEAM: a raise, and a Stop in a later cell, between an approved cell's path change and the next inside cell make it ask", T, async () => {
    const seed = { "agent/statistics.py": SAYS };
    const [raiseBoot, stopped] = await Promise.all([
        boot({ seed, steps: [{ cell: `import sys\nsys.path.append("/files/agent")\nraise ValueError("x")` }, inside("import statistics\nx = 1"), { look: LOOK_IMPORT }] }),
        boot({ seed, steps: [{ cell: `import sys\nsys.path.append("/files/agent")` }, { cell: `print("second")\nwhile True:\n    pass`, interruptAfterMs: 1500 }, inside("import statistics\nx = 1"), { look: LOOK_IMPORT }] }),
    ]);
    assert.equal(raiseBoot.answers[0].ok, false, JSON.stringify(raiseBoot.answers[0]));
    assert.match(raiseBoot.answers[0].error ?? "", /ValueError: x/);
    assert.equal(raiseBoot.answers[1].asked, ODD_PATH, JSON.stringify(raiseBoot.answers[1]));
    const raised = json(raiseBoot.answers[2]);
    assert.deepEqual([raised.ran, raised.file], [[], null]);
    assert.deepEqual(folderOpens(raiseBoot.opens), []);

    assert.equal(stopped.answers[0].ok, true, JSON.stringify(stopped.answers[0]));
    assert.equal(stopped.answers[1].ok, false, JSON.stringify(stopped.answers[1]));
    assert.match(stopped.answers[1].error ?? "", /KeyboardInterrupt/);
    assert.equal(stopped.answers[2].asked, ODD_PATH, JSON.stringify(stopped.answers[2]));
    const after = json(stopped.answers[3]);
    assert.deepEqual([after.ran, after.file], [[], null]);
    assert.deepEqual(folderOpens(stopped.opens), []);
});

test("RED TEAM: a Stop inside the path-changing cell, and a Stop in a cell that changed nothing, leave the next inside cell asking or importing from the library folders", T, async () => {
    const seed = { "agent/statistics.py": SAYS };
    const [changed, clean] = await Promise.all([
        boot({ seed, steps: [{ cell: "1 + 1" }, { cell: `import sys\nsys.path.append("/files/agent")\nprint("changed")\nwhile True:\n    pass`, interruptAfterMs: 1500 }, inside("import statistics\nx = 1"), { look: LOOK_IMPORT }] }),
        boot({ seed, steps: [{ cell: "1 + 1" }, { cell: `import sys\nx = 1\nwhile True:\n    pass`, interruptAfterMs: 400 }, inside("import statistics\nx = 1"), { look: LOOK_IMPORT }] }),
    ]);
    assert.equal(changed.answers[1].stdout, "changed", JSON.stringify(changed.answers[1]));
    assert.match(changed.answers[1].error ?? "", /KeyboardInterrupt/);
    assert.match(clean.answers[1].error ?? "", /KeyboardInterrupt/);
    for (const [name, r] of [["stopped after the change", changed], ["stopped clean", clean]]) {
        assert.equal(r.answers[1].ok, false, `${name}: ${JSON.stringify(r.answers[1])}`);
        const a = r.answers[2];
        const asked = a.asked === ODD_PATH || (typeof a.asked === "string" && a.asked.startsWith("the dialect's manifests could not be loaded"));
        assert.ok(asked || (a.ok === true && a.asked === null), `${name}: ${JSON.stringify(a)}`);
        const l = json(r.answers[3]);
        assert.ok(l.file === null || libraryModule(l.file, "statistics.py"), `${name}: ${l.file}`);
        assert.deepEqual(l.ran, [], name);
        assert.deepEqual(folderOpens(r.opens), [], name);
    }
});

// --- the editor's completion ---

test("RED TEAM: the editor's completion before and after an approved cell runs no planted file, and leaves sys.path as the noted list for the next inside cell", T, async () => {
    const seed = { "agent/zz_own.py": SAYS, "agent/statistics.py": SAYS };
    const look = `import sys, json\njson.dumps({'ran': getattr(sys, '_ran', []), 'path': list(sys.path), 'file': getattr(sys.modules.get('statistics'), '__file__', None), 'zz': getattr(sys.modules.get('zz_own'), '__file__', None)})`;
    const r = await boot({ seed, steps: [
        { complete: { code: "import statistics\nstatistics.", line: 2, column: 11 } },
        { look },
        { complete: { code: "import zz_own\nzz_own.", line: 2, column: 7 } },
        { look },
        { cell: "1 + 1" },
        { complete: { code: "import statistics\nstatistics.", line: 2, column: 11 } },
        { look },
        inside("import statistics\nx = 1"),
        { look },
    ] });
    const names = (a) => (a.completions ?? []).map((c) => c.name);
    assert.equal(r.answers[0].ok, true, JSON.stringify(r.answers[0]));
    assert.ok(names(r.answers[0]).includes("mean"), JSON.stringify(names(r.answers[0]).slice(0, 10)));
    const before = json(r.answers[1]);
    assert.deepEqual(before.ran, []);
    libraryOnly(before.path);
    assert.deepEqual([before.file, before.zz], [null, null]);
    // guards: the completion before any outside cell reads the library folders only; the folder's module is not offered.
    assert.deepEqual([r.answers[2].ok, names(r.answers[2])], [true, []], JSON.stringify(r.answers[2]));
    const beforeZz = json(r.answers[3]);
    assert.deepEqual([beforeZz.ran, beforeZz.path, beforeZz.file, beforeZz.zz], [[], before.path, null, null]);
    assert.equal(r.answers[4].ok, true, JSON.stringify(r.answers[4]));
    assert.equal(r.answers[5].ok, true, JSON.stringify(r.answers[5]));
    assert.ok(names(r.answers[5]).includes("mean"), JSON.stringify(names(r.answers[5]).slice(0, 10)));
    const outside = json(r.answers[6]);
    assert.deepEqual(outside.ran, []);
    assert.equal(outside.path[0], "", "the working directory is not first on the path during an outside cell");
    assert.deepEqual(outside.path.slice(1), before.path);
    assert.equal(outside.file, null);
    assert.deepEqual([r.answers[7].ok, r.answers[7].asked], [true, null], JSON.stringify(r.answers[7]));
    const after = json(r.answers[8]);
    assert.deepEqual(after.ran, []);
    assert.deepEqual(after.path, before.path, "the inside cell after a completion does not see the noted list");
    assert.ok(libraryModule(after.file, "statistics.py"), String(after.file));
    assert.equal(after.zz, null);
});

// --- the outside mark, through the whole extension ---

test("RED TEAM: after an approved cell loaded a module from its folder, every later inside cell of that worker asks, and a new worker holds no such module", T, async () => {
    const out = await cell({ principal: "run:mark7", code: "import zz_own\nprint(zz_own.VALUE)", reply: { ok: true, stdout: "7" } });
    assert.ok(out.w, "the approved cell was posted");
    assert.equal((await out.answer).ok, true);
    const posted = out.w.posts.length;
    const first = await cell({ principal: "run:mark7", inside: true });
    assert.equal(first.w, undefined, "an inside cell after the approved one was posted to the worker");
    const r1 = await first.answer;
    assert.deepEqual([r1.ok, r1.marked, r1.notInDialect], [false, true, MARKED_FIRST], JSON.stringify(r1));
    const second = await cell({ principal: "run:mark7", inside: true });
    assert.equal(second.w, undefined, "a later inside cell was posted to the marked worker");
    const r2 = await second.answer;
    assert.deepEqual([r2.ok, r2.marked, r2.notInDialect], [false, true, MARKED_AGAIN], JSON.stringify(r2));
    assert.equal(out.w.posts.length, posted, "the marked worker was posted an inside cell");

    const seed = { "agent/zz_own.py": SAYS };
    const look = `import sys, json\njson.dumps({'ran': getattr(sys, '_ran', []), 'zz': getattr(sys.modules.get('zz_own'), '__file__', None), 'file': getattr(sys.modules.get('statistics'), '__file__', None)})`;
    const [used, fresh] = await Promise.all([
        boot({ seed, steps: [{ cell: "import zz_own\nprint(zz_own.VALUE)" }, { look }] }),
        boot({ seed, steps: [{ look }, inside("import statistics\nx = 1"), { look }] }),
    ]);
    assert.equal(used.answers[0].ok, true, JSON.stringify(used.answers[0]));
    assert.equal(used.answers[0].stdout, "7", JSON.stringify(used.answers[0]));
    const ranThere = json(used.answers[1]);
    assert.deepEqual(ranThere.ran, ["zz_own"]);
    assert.equal(ranThere.zz, "/files/agent/zz_own.py", "the control: an outside cell loads the folder's module");
    const never = json(fresh.answers[0]);
    assert.deepEqual([never.ran, never.zz, never.file], [[], null, null]);
    assert.deepEqual([fresh.answers[1].ok, fresh.answers[1].asked], [true, null], JSON.stringify(fresh.answers[1]));
    const imported = json(fresh.answers[2]);
    assert.deepEqual(imported.ran, []);
    assert.equal(imported.zz, null);
    assert.ok(libraryModule(imported.file, "statistics.py"), String(imported.file));
    assert.deepEqual(folderOpens(fresh.opens), []);
});

test("RED TEAM: every Python worker the document makes, and every post to one, goes through the mark's wrapper", async () => {
    const srcRoot = path.join(ROOT, "src");
    const strip = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const ts = [];
    const buildDiff = path.join("src", "build-diff.gen.ts");
    (function walk(d) {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) walk(p);
            // pin: src/build-diff.gen.ts holds the checkout's uncommitted diff as text, not product code.
            else if (path.relative(ROOT, p) === buildDiff) continue;
            else if (/\.tsx?$/.test(e.name)) ts.push(p);
        }
    })(srcRoot);
    assert.ok(ts.length > 100, `only ${ts.length} source files listed`);
    // guards: every Worker the sources create is named by the module its URL loads, and none is created in another shape.
    const makes = [];
    const otherShape = [];
    for (const f of ts) {
        const text = strip(fs.readFileSync(f, "utf8"));
        const shaped = [...text.matchAll(/\bnew\s+Worker\s*\(\s*chrome\.runtime\.getURL\(\s*"([^"]+)"\s*\)/g)];
        for (const m of shaped) makes.push({ file: path.relative(srcRoot, f), url: m[1] });
        const all = [...text.matchAll(/\bnew\s+Worker\s*\(/g)].length;
        if (all > shaped.length) otherShape.push([path.relative(srcRoot, f), all - shaped.length]);
    }
    assert.ok(makes.length >= 6, `only ${makes.length} worker creations listed`);
    assert.deepEqual(otherShape, [], "a worker is created in a shape this listing does not read");
    // guards: the Python worker is created in ensureWorker alone, and the other workers are not Python workers.
    assert.deepEqual(makes.filter((m) => m.url === "python-worker.js").map((m) => m.file), ["offscreen.ts"]);
    assert.deepEqual(makes.filter((m) => m.url !== "python-worker.js").filter((m) => m.file !== "offscreen.ts" || !/^(image|xlsx|archive|js|pdf)-worker\.js$/.test(m.url)), []);

    const off = strip(fs.readFileSync(path.join(srcRoot, "offscreen.ts"), "utf8"));
    const at = off.indexOf("function ensureWorker(");
    assert.ok(at > 0, "ensureWorker is not in offscreen.ts: this row measures nothing");
    const body = off.slice(at, off.indexOf("\n}\n", at));
    // guards: the wrapper is installed on the worker the document makes, before it posts anything or stores or hands it out.
    const order = ["const w = new Worker(chrome.runtime.getURL(\"python-worker.js\")", "w.postMessage =", "postMarks(", "post(msg", "w.postMessage({", "attachFiles(principal, w)", "workers.set(principal, { w", "return w;"];
    const idx = order.map((k) => body.indexOf(k));
    for (const [i, k] of order.entries()) assert.ok(idx[i] >= 0, `ensureWorker has no ${k}`);
    assert.deepEqual([...idx].sort((a, b) => a - b), idx, "ensureWorker posts to, stores or hands out a worker before the mark's wrapper is on it");
    assert.equal(off.split("postMarks(").length - 1, 1, "offscreen.ts calls postMarks outside the wrapper");

    // guards: every post to a Python worker is made on the wrapped object (w, entry.w, files-host's w).
    const recv = (text) => [...text.matchAll(/([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?(?:\(\))?)\s*\.postMessage\s*\(/g)].map((m) => m[1]);
    const offPosts = recv(off);
    assert.ok(offPosts.length >= 10, `only ${offPosts.length} post sites listed in offscreen.ts`);
    assert.deepEqual(offPosts.filter((r) => !["w", "entry.w", "ensureArchiveWorker()"].includes(r)), [], "offscreen.ts posts to a worker that is not the wrapped Python worker");
    assert.ok(offPosts.includes("w") && offPosts.includes("entry.w"), JSON.stringify(offPosts));
    // pin: ensureArchiveWorker() is the archive worker, not a Python worker.
    assert.ok(offPosts.includes("ensureArchiveWorker()"));
    const host = strip(fs.readFileSync(path.join(srcRoot, "python/files-host.ts"), "utf8"));
    const hostPosts = recv(host);
    assert.ok(hostPosts.length >= 1, "files-host.ts posts nothing: this row measures nothing");
    assert.deepEqual([...new Set(hostPosts)], ["w"], "files-host.ts posts to something other than the worker attachFiles was given");

    // guards: the worker the document made carries the mark's wrapper as its own postMessage: a run-shaped post marks it, a run's delete does not.
    const first = await cell({ principal: "run:wrap11", inside: true });
    assert.ok(first.w, "no worker was made for a principal");
    assert.equal(Object.hasOwn(first.w, "postMessage"), true, "the worker the document handed out carries the platform's postMessage, not the wrapper");
    await first.answer;
    const w = first.w;
    const before = w.posts.length;
    w.postMessage({ id: 90001, deleteRun: "r" });
    assert.equal(w.posts.length, before + 1, "the wrapper did not post");
    const kept = await cell({ principal: "run:wrap11", inside: true });
    assert.equal(kept.w, w, "a delete post marked the worker");
    assert.equal((await kept.answer).notInDialect, undefined);
    const beforeRun = w.posts.length;
    w.postMessage({ id: 90002, code: "import os", image: null, hardened: true });
    assert.equal(w.posts.length, beforeRun + 1, "the wrapper did not post");
    const closed = await cell({ principal: "run:wrap11", inside: true });
    assert.equal(closed.w, undefined, "a run-shaped post through the worker's own postMessage did not mark it");
    const r = await closed.answer;
    assert.deepEqual([r.ok, r.marked, r.notInDialect], [false, true, MARKED_FIRST], JSON.stringify(r));

    // guards: the prewarm path makes a worker that carries the wrapper as well.
    const pre = new Map(workers.map((x) => [x, x.posts.length]));
    const warm = send({ type: "PY_PREWARM", principal: "run:pre12", hardened: true });
    await settle();
    const pw = workers.find((x) => x.posts.length > (pre.get(x) ?? 0));
    assert.ok(pw, "the prewarm made no worker");
    assert.equal(Object.hasOwn(pw, "postMessage"), true, "the prewarmed worker carries the platform's postMessage, not the wrapper");
    pw.reply({ id: pw.posts.at(-1).id, ok: true, prewarm: true });
    await warm;
    const beforePrewarm = pw.posts.length;
    pw.postMessage({ id: 90003, code: "import os", image: null, hardened: true });
    assert.equal(pw.posts.length, beforePrewarm + 1, "the prewarmed worker's wrapper did not post");
    const warmed = await cell({ principal: "run:pre12", inside: true });
    assert.equal(warmed.w, undefined, "a run-shaped post on the prewarmed worker did not mark it");
    const wr = await warmed.answer;
    assert.deepEqual([wr.ok, wr.marked, wr.notInDialect], [false, true, MARKED_FIRST], JSON.stringify(wr));
});

// --- the product's own writers into the folder ---

test("RED TEAM: a file of a library module's name written into agent/ by an ml.fs write is not imported by the next inside cell", T, async () => {
    const r = await boot({ server: "writers", seed: {}, steps: [
        { ctl: { op: "mlfsWrite", args: ["/files/agent/statistics.py", SAYS] } },
        { ctl: { op: "get", args: ["agent/statistics.py"] } },
        inside("import statistics\nx = 1"),
        { look: LOOK_MODS },
    ] });
    assert.deepEqual(r.answers[0], { ctl: "mlfsWrite", value: true });
    assert.equal(r.answers[1].value, SAYS, "the writer did not put the file in the folder");
    assert.deepEqual([r.answers[2].ok, r.answers[2].asked], [true, null], JSON.stringify(r.answers[2]));
    const l = json(r.answers[3]);
    assert.deepEqual(l.ran, []);
    assert.ok(libraryModule(l.file, "statistics.py"), String(l.file));
    assert.equal(l.cwd, "/files/agent");
    assert.deepEqual(folderOpens(r.opens), []);
});

test("RED TEAM: a file of a library module's name put into agent/ by the files panel's rename is not imported by the next inside cell", T, async () => {
    const r = await boot({ server: "writers", seed: { "agent/zz_own.txt": SAYS }, steps: [
        { ctl: { op: "rename", args: ["agent/zz_own.txt", "agent/statistics.py"] } },
        { ctl: { op: "get", args: ["agent/statistics.py"] } },
        inside("import statistics\nx = 1"),
        { look: LOOK_MODS },
    ] });
    assert.deepEqual(r.answers[0].value?.told, { change: "rename", from: "agent/zz_own.txt", to: "agent/statistics.py" }, JSON.stringify(r.answers[0]));
    assert.ok(r.answers[0].value?.ok !== undefined, JSON.stringify(r.answers[0]));
    assert.deepEqual(r.answers[0].value?.ok, {}, JSON.stringify(r.answers[0]));
    assert.equal(r.answers[1].value, SAYS, "the panel's rename did not put the file in the folder");
    assert.deepEqual([r.answers[2].ok, r.answers[2].asked], [true, null], JSON.stringify(r.answers[2]));
    const l = json(r.answers[3]);
    assert.deepEqual(l.ran, []);
    assert.ok(libraryModule(l.file, "statistics.py"), String(l.file));
    assert.equal(l.cwd, "/files/agent");
    assert.deepEqual(folderOpens(r.opens), []);
});

// --- an attachment folder ---

test("RED TEAM: an inside cell changed into an attachment folder imports the library's module, not a file or package folder of that name in the attachment", T, async () => {
    const [file, pkg] = await Promise.all([
        boot({ seed: { "attached/h1/statistics.py": SAYS }, steps: [inside("import os\nos.chdir('/files/attached/h1')\nimport statistics\nx = 1"), { look: LOOK_MODS }] }),
        boot({ seed: { "attached/h2/statistics/__init__.py": SAYS, "attached/h2/statistics/part.py": SAYS }, steps: [inside("import os\nos.chdir('/files/attached/h2')\nimport statistics\nx = 1"), { look: LOOK_MODS }] }),
    ]);
    for (const [name, r, cwd] of [["attached/h1", file, "/files/attached/h1"], ["attached/h2", pkg, "/files/attached/h2"]]) {
        assert.deepEqual([r.answers[0].ok, r.answers[0].asked], [true, null], `${name}: ${JSON.stringify(r.answers[0])}`);
        const l = json(r.answers[1]);
        assert.deepEqual(l.ran, [], name);
        assert.equal(l.cwd, cwd, name);
        assert.ok(libraryModule(l.file, "statistics.py"), `${name}: ${l.file}`);
        assert.deepEqual(folderOpens(r.opens), [], name);
    }
});

// --- a package installed after start-up ---

const wheelStep = (files, pkg) => ({ filename: `${pkg}-1.0-py3-none-any.whl`, sha256: "2".repeat(64), bytes: Buffer.from(wheel(files, { dist: `${pkg}-1.0.dist-info` })).toString("base64") });
const LOOK_WHEEL = `import sys, json\njson.dumps({'ran': getattr(sys, '_ran', []), 'file': getattr(sys.modules.get('statistics'), '__file__', None), 'mods': sorted(m for m in sys.modules if m.split('.')[0] in ('wmlrt', 'statistics'))})`;

test("RED TEAM: a package installed with an inside cell runs nothing inside, even one that imports a library module's name, and that name still comes from the library", T, async () => {
    const wheelLib = wheelStep([["wmlrt/__init__.py", "import statistics\nimport wmlrt.part\nVALUE = 7\n"], ["wmlrt/part.py", "P = 1\n"]], "wmlrt");
    const r = await boot({ seed: { "agent/statistics.py": SAYS }, steps: [
        inside("1 + 1", [wheelLib]),
        inside("import wmlrt"),
        inside("import statistics\nx = 1"),
        { look: LOOK_WHEEL },
    ] });
    assert.deepEqual([r.answers[0].ok, r.answers[0].asked, r.answers[0].installFailed], [true, null, undefined], JSON.stringify(r.answers[0]));
    assert.equal(r.answers[1].ok, false, JSON.stringify(r.answers[1]));
    assert.equal(r.answers[1].asked, "not in dialect: import 'wmlrt' (line 1)");
    assert.deepEqual([r.answers[2].ok, r.answers[2].asked], [true, null], JSON.stringify(r.answers[2]));
    const l = json(r.answers[3]);
    assert.deepEqual(l.ran, []);
    assert.ok(libraryModule(l.file, "statistics.py"), String(l.file));
    assert.deepEqual(l.mods.filter((m) => m.startsWith("wmlrt")), [], "the installed package was imported inside");
    assert.ok(l.mods.includes("statistics"));
    assert.deepEqual(folderOpens(r.opens), []);
});

test("RED TEAM: a package installed with an inside cell under a library module's name does not stand in for the library's module", T, async () => {
    const wheelStat = wheelStep([["statistics/__init__.py", "import sys\nsys._ran = getattr(sys, '_ran', []) + ['wheel-statistics']\nVALUE = 99\n"]], "statistics");
    const r = await boot({ seed: { "agent/statistics.py": SAYS }, steps: [
        inside("1 + 1", [wheelStat]),
        inside("import statistics\nx = 1"),
        { look: LOOK_WHEEL },
    ] });
    assert.deepEqual([r.answers[0].ok, r.answers[0].asked, r.answers[0].installFailed], [true, null, undefined], JSON.stringify(r.answers[0]));
    assert.deepEqual([r.answers[1].ok, r.answers[1].asked], [true, null], JSON.stringify(r.answers[1]));
    const l = json(r.answers[2]);
    assert.deepEqual(l.ran, []);
    assert.ok(libraryModule(l.file, "statistics.py"), String(l.file));
    assert.deepEqual(folderOpens(r.opens), []);
});
