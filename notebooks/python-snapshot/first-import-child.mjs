// first-import-child.mjs — one Pyodide process of the `first-import` item: which compiled libraries load only when they
// are first imported, and whether a second process can put them at the same addresses. Run by measure-snapshot.mjs.
//
// The start is the product's own (`startPackages`, one package per call, the hash seed fixed per pair). An installed
// wheel is put in place as the product puts it (`unpackWheel`, then `sharePackages().put`): files only, nothing loaded.
// The two wheels are two the core ships, left out of the start-up set here so that they can play the installed ones.
// A library's memory comes from the heap (`getMemory` calls `_calloc`), so the question is what the heap held before it.

import fs from "node:fs";
import { PY_LAZY_LOADS, PY_PACKAGE_LOADS, loadInOrder, pinEnvironment, pyodideLoadOptions } from "../../src/python/python-env.ts";
import { unpackWheel } from "../../src/python/pkg-archive.ts";
import { sharePackages } from "../../src/python/shared-packages.ts";

const job = JSON.parse(process.argv[2]);
const out = { job: { ...job }, ok: true };
const save = () => fs.writeFileSync(job.out, JSON.stringify(out, null, 1));
process.on("uncaughtException", (e) => { out.ok = false; out.uncaught = String(e?.stack || e).slice(0, 2000); save(); process.exit(3); });

const { loadPyodide } = await import(job.core + "/pyodide.mjs");
const py = await loadPyodide(pyodideLoadOptions(job.core + "/", job.seed));
pinEnvironment(py);
const M = py._module;
const site = py.runPython("import sysconfig; sysconfig.get_path('purelib')");

/** Every library loaded so far, in order, with where its data and its table slots start. */
const libs = () => Object.entries(M.LDSO.loadedLibsByHandle).map(([h, d]) => ({ name: d.name, memoryBase: M.HEAPU32[(+h + 12) >> 2], tableBase: M.HEAPU32[(+h + 20) >> 2] }));
const layout = () => ({ table: M.wasmTable.length, libs: libs() });
/** Every compiled module on disk under a folder, as an import name. */
const onDisk = (dir) => JSON.parse(py.runPython(`import os as _o, json as _j
_r = []
for _d, _, _f in _o.walk(${JSON.stringify(dir)}):
    for _n in _f:
        if _n.endswith('.so'): _r.append(_o.path.relpath(_o.path.join(_d, _n), ${JSON.stringify(dir)}))
_j.dumps(sorted(_r))`));
const moduleOf = (p) => p.replace(/\.cpython-[^/]*\.so$|\.so$/, "").replaceAll("/", ".");
/** Import each name; what raised is counted, since a private module may refuse to be imported alone. */
const importAll = (names) => JSON.parse(py.runPython(`import importlib as _i, json as _j, warnings as _w
_w.simplefilter('ignore')
_bad = {}
for _n in _j.loads(${JSON.stringify(JSON.stringify(names))}):
    try: _i.import_module(_n)
    except BaseException as _e: _bad[_n] = type(_e).__name__ + ': ' + str(_e)[:120]
_j.dumps(_bad)`));

if (job.role === "shipped") {
    // Every compiled module of the start-up set (and the lazy one), imported: does any library load at the import?
    await loadInOrder(py, [...PY_PACKAGE_LOADS, ...PY_LAZY_LOADS]);
    const before = layout();
    const files = onDisk(site), failed = importAll(files.map(moduleOf));
    const after = layout();
    out.shipped = { soOnDisk: files.length, libsBefore: before.libs.length, libsAfter: after.libs.length, newLibs: after.libs.slice(before.libs.length).map((l) => l.name), tableBefore: before.table, tableAfter: after.table, importsFailed: failed };
} else {
    const shared = sharePackages(py, site, true);
    await loadInOrder(py, ["numpy"]);
    if (job.cellsBefore) py.runPython("keep = [bytearray(1000 + i) for i in range(5000)]\nbig = list(range(300_000))");
    for (const w of job.wheels) {
        const u = await unpackWheel(new Uint8Array(fs.readFileSync(job.core + "/" + w)));
        if (!u.ok) throw new Error(`${w}: ${u.why}`);
        shared.put(u.files);
    }
    const start = libs().length;
    const files = onDisk("/shared/packages");
    out.soOnDisk = files.length;
    if (job.load === "install") for (const f of files) await py._api.loadDynlib("/shared/packages/" + f);
    if (job.load === "install") out.libsAtInstall = libs().length - start;
    if (job.load === "import") {
        // The order the image's cells imported them in.
        if (job.cellsBefore) py.runPython("more = {str(i): i for i in range(50_000)}");
        for (const m of job.imports) py.runPython(`import ${m}`);
    }
    if (job.load === "replay") for (const name of job.replay) await py._api.loadDynlib(name);
    out.libsNew = libs().slice(start).map((l) => l.name);
    out.layout = layout();
}
save();
process.exit(0);
