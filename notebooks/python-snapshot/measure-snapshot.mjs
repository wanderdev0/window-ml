// measure-snapshot.mjs — can a Pyodide kernel's state be saved as an image between cells and restored in a fresh process?
//
// Run: `node scripts/test-slot.mjs run --kind batch -- node --import tsx notebooks/python-snapshot/measure-snapshot.mjs <item> [--reps N]`
// where item is one of feasibility, delta, timing, breaks, binding, determinism, fs-state, first-import. Each item spawns snap-child.mjs once per
// job (one Pyodide process at a time, so a restore never shares a process with the image's maker) and writes
// `raw/<item>.json` under the scratch directory (`SNAP_SCRATCH`, required: images are tens to hundreds of MB and are
// never committed). The notebook pins those files into data/ with wmlnb.extract.
//
// Cores: the restricted-mode fork build the sandbox runs (`pyodide-core/`, tools/pyodide-dist.json), stock Pyodide of the
// same version (`node_modules/pyodide`) and an older fork build when a sibling clone still has one (`SNAP_OLD_CORE`).
// Each is a scratch directory of symlinks: the core's files plus `pyodide-wheels/`, since loadPackage reads both from
// one indexURL.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const SCRATCH = process.env.SNAP_SCRATCH;
if (!SCRATCH) { console.error("SNAP_SCRATCH is required (the session's scratch directory)"); process.exit(2); }
const IMG = path.join(SCRATCH, "img"), RUNS = path.join(SCRATCH, "runs"), RAW = path.join(SCRATCH, "raw");
for (const d of [IMG, RUNS, RAW]) fs.mkdirSync(d, { recursive: true });
const args = process.argv.slice(2);
const item = args[0];
const REPS = Number(args[args.indexOf("--reps") + 1]) || 5;

/** A scratch directory holding a core's files and the wheels, by symlink. */
function coreDir(name, src) {
    const dir = path.join(SCRATCH, "cores", name);
    fs.mkdirSync(dir, { recursive: true });
    const wheels = fs.realpathSync(path.join(ROOT, "pyodide-wheels"));
    for (const f of ["pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"]) {
        const to = path.join(dir, f); if (!fs.existsSync(to)) fs.symlinkSync(fs.realpathSync(path.join(src, f)), to);
    }
    for (const f of fs.readdirSync(wheels)) { const to = path.join(dir, f); if (!fs.existsSync(to)) fs.symlinkSync(path.join(wheels, f), to); }
    return dir;
}
const buildId = (dir) => /BUILD_ID:"([0-9a-f]+)"/.exec(fs.readFileSync(path.join(dir, "pyodide.mjs"), "utf8"))?.[1];
const CORES = { fork: coreDir("fork", fs.realpathSync(path.join(ROOT, "pyodide-core"))) };
if (fs.existsSync(path.join(ROOT, "node_modules/pyodide/pyodide.asm.wasm"))) CORES.stock = coreDir("stock", fs.realpathSync(path.join(ROOT, "node_modules/pyodide")));
if (process.env.SNAP_OLD_CORE) CORES.oldFork = coreDir("old-fork", process.env.SNAP_OLD_CORE);
const coreInfo = Object.fromEntries(Object.entries(CORES).map(([k, d]) => [k, { buildId: buildId(d), wasmBytes: fs.statSync(path.join(d, "pyodide.asm.wasm")).size }]));

let seq = 0;
/** One child process; its JSON result, or what killed it. */
function run(job) {
    const out = path.join(RUNS, `${item}-${++seq}.json`);
    try { fs.unlinkSync(out); } catch { /* none yet */ }
    const full = { core: CORES.fork, ...job, out };
    const p = spawnSync(process.execPath, ["--import", "tsx", path.join(HERE, job.child ?? "snap-child.mjs"), JSON.stringify(full)], { cwd: HERE, encoding: "utf8", timeout: 180000, maxBuffer: 64 << 20 });
    let r;
    try { r = JSON.parse(fs.readFileSync(out, "utf8")); } catch { r = { ok: false, job: full, noResult: true }; }
    r.exit = { code: p.status, signal: p.signal, stderrTail: (p.stderr || "").split("\n").filter((l) => l && !/^\s+at /.test(l)).slice(-6).join(" | ").slice(0, 1200) };
    r.job.core = Object.keys(CORES).find((k) => CORES[k] === r.job.core) ?? r.job.core;
    for (const k of ["image", "meta", "out"]) if (r.job[k]) r.job[k] = path.basename(r.job[k]);
    process.stdout.write(`${item} #${seq} ${job.role} ${job.stage} ${job.label ?? ""}: ok=${r.ok} exit=${p.status ?? p.signal}\n`);
    return r;
}
const meta = (name) => path.join(RUNS, `${name}.meta.json`);
/** Make an image with the direct route and keep its result as the meta a restore reads. */
function makeDirect(stage, name, extra = {}) {
    const r = run({ role: "make-direct", stage, image: path.join(IMG, `${name}.zst`), ...extra });
    fs.writeFileSync(meta(name), JSON.stringify(r));
    return r;
}
const restoreDirect = (stage, name, extra = {}) => run({ role: "restore-direct", stage, image: path.join(IMG, `${name}.zst`), meta: meta(name), repairTable: true, repairHiwire: true, ...extra });
const write = (rows) => {
    rows = rows.map((r) => (r.hiwire ? { ...r, hiwire: { slots: r.hiwire.hiwireKeys?.length, immortals: r.hiwire.immortalKeys?.length, dead: r.hiwire.hiwireKeys?.filter((k) => k && "serialized" in k).length, primitive: r.hiwire.hiwireKeys?.filter((k) => k && "primitive" in k).length, error: r.hiwire.error } } : r));
    const body = { item, date: new Date().toISOString(), machine: { cpu: os.cpus()[0]?.model, cores: os.cpus().length, memGB: Math.round(os.totalmem() / 2 ** 30), node: process.version, platform: process.platform, arch: process.arch }, cores: coreInfo, rows };
    fs.writeFileSync(path.join(RAW, `${item}.json`), JSON.stringify(body, null, 1));
    console.log(`wrote raw/${item}.json (${rows.length} rows)`);
};

const ITEMS = {
    feasibility() {
        const rows = [];
        for (const stage of ["a", "a2", "b", "c", "d", "e", "r"]) {
            const restricted = stage === "r";
            // The built-in API, as shipped: makeMemorySnapshot after the stage's cells, _loadSnapshot in a fresh process.
            const bi = run({ role: "make-builtin", stage, image: path.join(IMG, `bi-${stage}.bin`), restricted, label: "builtin" });
            rows.push({ stage, route: "builtin", step: "make", ...bi });
            if (bi.ok) rows.push({ stage, route: "builtin", step: "restore", ...run({ role: "restore-builtin", stage, image: path.join(IMG, `bi-${stage}.bin`), restricted }) });
            // The built-in API with two driver repairs: hiwire slot 6 (the loaded-packages record) emptied for the make,
            // and the memory grown to the image's size before the restore. With and without replaying the loads after.
            const b6 = run({ role: "make-builtin", stage, image: path.join(IMG, `b6-${stage}.bin`), repairSlot6: true, restricted, label: "builtin+repairs" });
            rows.push({ stage, route: "builtin+repairs", step: "make", ...b6 });
            if (b6.ok) for (const replay of [false, true]) rows.push({ stage, route: "builtin+repairs", step: replay ? "restore+replay" : "restore", ...run({ role: "restore-builtin", stage, image: path.join(IMG, `b6-${stage}.bin`), replay, repairGrow: true, restricted }) });
            // The direct route: replay the same loads, one package at a time, in a fresh process (hash seed pinned),
            // overwrite the memory, put back the function-table slots and the JS references.
            const mk = makeDirect(stage, `d-${stage}`, { restricted });
            rows.push({ stage, route: "direct", step: "make", ...mk });
            rows.push({ stage, route: "direct", step: "restore", ...restoreDirect(stage, `d-${stage}`, { restricted }) });
            rows.push({ stage, route: "direct, memory only", step: "restore", ...restoreDirect(stage, `d-${stage}`, { restricted, repairTable: false, repairHiwire: false }) });
        }
        write(rows);
    },
    delta() {
        const rows = [];
        const steps = [
            { label: "small: assign a variable", code: "small_var = 12345" },
            { label: "medium: build a 10 MB array", code: "arr10 = np.ones(10 * 1024 * 1024 // 8)" },
            { label: "import a new package (pillow)", load: ["pillow"], code: "from PIL import Image\nim = Image.new('L', (10, 10))" },
            { label: "small again: assign a variable", code: "small_var2 = 'x'" },
            { label: "free the 10 MB array", code: "del arr10\nimport gc; gc.collect()" },
        ];
        for (let i = 0; i < 3; i++) rows.push(run({ role: "delta", stage: "c", steps, label: `rep ${i}` }));
        write(rows);
    },
    timing() {
        const rows = [];
        for (const stage of ["a", "c", "d", "e"]) {
            for (let i = 0; i < REPS; i++) rows.push({ stage, kind: "make", ...makeDirect(stage, `t-${stage}`) });
            for (let i = 0; i < REPS; i++) rows.push({ stage, kind: "restore-direct", ...restoreDirect(stage, `t-${stage}`) });
            for (let i = 0; i < REPS; i++) rows.push({ stage, kind: "cold", ...run({ role: "cold", stage }) });
        }
        // The built-in route where it works (no packages): boot from the image versus a cold boot.
        const bi = run({ role: "make-builtin", stage: "a", image: path.join(IMG, "t-bi-a.bin") });
        rows.push({ stage: "a", kind: "make-builtin", ...bi });
        for (let i = 0; i < REPS; i++) rows.push({ stage: "a", kind: "restore-builtin", ...run({ role: "restore-builtin", stage: "a", image: path.join(IMG, "t-bi-a.bin") }) });
        write(rows);
    },
    breaks() {
        const rows = [];
        const checks = ["async", "fileRead", "fileWrite", "fileFresh", "fileSeekRead", "fdReuse", "jsObject", "jsGlobalPath", "jsMethod", "jsNew", "random", "timeMoves", "newTask"];
        const variants = [
            { variant: "direct, JS refs repaired (dead markers)", extra: {} },
            { variant: "direct, JS refs NOT repaired", extra: { repairHiwire: false } },
            { variant: "direct, repaired, FS replayed first", extra: { fsReplay: true }, only: ["fileRead", "fileWrite", "fileFresh", "fileSeekRead", "fdReuse"] },
            { variant: "direct, repaired, FS replayed, dead fds reserved", extra: { fsReplay: true, repairFds: true }, only: ["fileRead", "fileWrite", "fileFresh", "fileSeekRead", "fdReuse"] },
        ];
        for (const c of [{ name: "pending", extra: { asyncPending: true } }, { name: "cancelled", extra: { asyncCancelled: true } }]) {
            const mk = makeDirect("x", `x-${c.name}`, { breaks: true, ...c.extra });
            rows.push({ case: c.name, variant: "make (expected values)", ...mk });
            for (const v of variants) for (const only of v.only ?? checks) {
                if (c.name === "cancelled" && !["async", "newTask"].includes(only)) continue;
                rows.push({ case: c.name, variant: v.variant, only, ...restoreDirect("x", `x-${c.name}`, { breaks: true, only, ...c.extra, ...v.extra }) });
            }
        }
        // The built-in API on the same state: does it take an image with live JS references at all?
        rows.push({ case: "builtin", variant: "make-builtin with live JS refs", ...run({ role: "make-builtin", stage: "x", image: path.join(IMG, "x-bi.bin"), breaks: true }) });
        write(rows);
    },
    binding() {
        const rows = [];
        // Built-in route: an image of stage a, booted by another build.
        run({ role: "make-builtin", stage: "a", image: path.join(IMG, "bind-bi-a.bin") });
        for (const core of Object.keys(CORES)) rows.push({ case: `builtin image into ${core}`, ...run({ role: "restore-builtin", stage: "a", image: path.join(IMG, "bind-bi-a.bin"), core: CORES[core] }) });
        // Direct route: a numpy image (fork, seed 0, numpy then pillow in two calls).
        makeDirect("c", "bind-c", { pkgs: [["numpy"], ["pillow"]] });
        const variants = [
            { case: "same core, same order (control)", extra: { pkgs: [["numpy"], ["pillow"]] } },
            ...Object.keys(CORES).filter((k) => k !== "fork").map((k) => ({ case: `direct image into ${k}`, extra: { pkgs: [["numpy"], ["pillow"]], core: CORES[k] } })),
            { case: "packages in another order", extra: { pkgs: [["pillow"], ["numpy"]] } },
            { case: "one package missing", extra: { pkgs: [["numpy"]] } },
            { case: "hash seed not pinned", extra: { pkgs: [["numpy"], ["pillow"]], seed: false } },
            { case: "another hash seed", extra: { pkgs: [["numpy"], ["pillow"]], seed: 1 } },
        ];
        for (const v of variants) for (const guard of [true, false]) rows.push({ case: v.case, guard, ...restoreDirect("c", "bind-c", { ...v.extra, guard }) });
        write(rows);
    },
    "fs-state"() {
        // Section 8: the filesystem state a whole-heap image does not carry, and a package loaded after boot. One process per
        // role, each measurement's restore in a fresh process that never saw its maker; the images are tens of MB (SNAP_SCRATCH).
        const rows = [];
        const child = (measure, role, name, extra = {}) => {
            const r = run({ child: "fs-state-child.mjs", measure, role, label: name, image: path.join(IMG, `fs-${name}.bin`), meta: meta(`fs-${name}`), ...extra });
            if (role === "make") fs.writeFileSync(meta(`fs-${name}`), JSON.stringify(r));
            const { files, ...kept } = r; // the file bytes stay in the meta a restore reads, not in the pinned rows
            rows.push({ measure, role, ...kept });
            return r;
        };
        child("fs", "make", "fs"); child("fs", "restore", "fs");
        child("mounts", "make", "mounts"); child("mounts", "restore", "mounts");
        child("lazy", "make", "lazy"); child("lazy", "norepl", "lazy"); child("lazy", "replay", "lazy");
        write(rows);
    },
    "first-import"() {
        // Section 9 (Open point 16): the libraries an installed wheel loads at its first import, and whether another
        // process can put them where they were. Each pair is a maker and a restoring boot under one hash seed.
        const rows = [], child = (role, seed, label, extra = {}) => run({ child: "first-import-child.mjs", role, seed, label, ...extra });
        const wheels = fs.readdirSync(CORES.fork).filter((f) => /^(contourpy|kiwisolver)-.*\.whl$/.test(f)).sort(), imports = ["kiwisolver", "contourpy"];
        const same = (a, b) => {
            const x = a.layout?.libs ?? [], y = b.layout?.libs ?? [], there = new Map(y.map((l) => [l.name, l])), file = (l) => l.name.split("/").pop();
            return {
                table: a.layout?.table === b.layout?.table, count: [x.length, y.length], order: JSON.stringify(x.map((l) => l.name)) === JSON.stringify(y.map((l) => l.name)),
                missing: x.filter((l) => !there.has(l.name)).map(file),
                moved: x.filter((l) => there.has(l.name) && there.get(l.name).memoryBase !== l.memoryBase).map(file),
                tableMoved: x.filter((l) => there.has(l.name) && there.get(l.name).tableBase !== l.tableBase).map(file),
            };
        };
        for (let i = 0; i < REPS; i++) {
            const seed = 1000 + i;
            rows.push({ case: "shipped", ...child("shipped", seed, "shipped") });
            // The maker as it is today: cells, the install, then the imports. Against a boot that replays the load list
            // only, and one that also loads the same files in the order the maker's cells did.
            const today = child("installed", seed, "maker, loaded at import", { wheels, imports, cellsBefore: true, load: "import" });
            const list = child("installed", seed, "replay the list", { wheels, load: "none" });
            const files = child("installed", seed, "replay the list and the files", { wheels, load: "replay", replay: today.libsNew ?? [] });
            // Loaded at the install instead: after cells, as an install mid-run is, and before any.
            const late = child("installed", seed, "maker, loaded at install after cells", { wheels, cellsBefore: true, load: "install" });
            const early = child("installed", seed, "maker, loaded at install before cells", { wheels, load: "install" });
            const again = child("installed", seed, "replay, loaded at install", { wheels, load: "install" });
            for (const [name, a, b] of [["loaded at import; the list replayed", today, list], ["loaded at import; the list and the files replayed", today, files], ["loaded at install after cells; replayed", late, again], ["loaded at install before cells; replayed", early, again]])
                rows.push({ case: name, seed, ok: a.ok && b.ok, soOnDisk: a.soOnDisk, libsNew: a.libsNew?.length, same: same(a, b) });
        }
        write(rows);
    },
    determinism() {
        const rows = [];
        for (const sequential of [false, true]) for (const seed of [0, false]) for (let i = 0; i < REPS; i++) rows.push({ seed, ...run({ role: "layout", stage: "e", seed, sequential }) });
        write(rows);
    },
};
if (!ITEMS[item]) { console.error(`item must be one of ${Object.keys(ITEMS).join(", ")}`); process.exit(2); }
ITEMS[item]();
