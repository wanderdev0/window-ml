// snap-child.mjs — one Pyodide process of the python-snapshot measurement: make an image, restore one, or start cold.
// Run by measure-snapshot.mjs, never by hand: `node --import tsx snap-child.mjs '<job json>'`. One job per process, so a
// restore always lands in a FRESH process that never saw the interpreter it restores. The job says the role, the core,
// the stage (the packages and the cells), where the image goes and which driver-side repairs are on; the result is one
// JSON object written to `job.out`. Nothing here changes the core: the repairs wrap Pyodide's JS side at runtime.

import fs from "node:fs";
import zlib from "node:zlib";
import crypto from "node:crypto";
import os from "node:os";
import { performance } from "node:perf_hooks";
import { STAGES, BREAKS, ASYNC_SETUP, ASYNC_CANCEL, RESTRICTED_SETUP } from "./stages.mjs";

const job = JSON.parse(process.argv[2]);
const out = { job: { ...job }, ok: true, t: {} };
const now = () => performance.now();
const t0 = now();
const lap = (name, since) => { out.t[name] = +(now() - since).toFixed(2); };
const save = () => fs.writeFileSync(job.out, JSON.stringify(out, null, 1));
process.on("uncaughtException", (e) => { out.ok = false; out.uncaught = String(e?.stack || e).slice(0, 2000); save(); process.exit(3); });

const stage = STAGES[job.stage];
const pkgs = job.pkgs ?? stage.pkgs;
const { loadPyodide } = await import(job.core + "/pyodide.mjs");
const env = job.seed === false ? {} : { PYTHONHASHSEED: String(job.seed ?? 0) };

/** Boot the interpreter: from an image with the built-in API (`_loadSnapshot`), or fresh. */
async function boot() {
    const opts = { indexURL: job.core + "/", packageBaseUrl: job.core + "/", env };
    if (job.role === "restore-builtin") opts._loadSnapshot = readImage();
    else if (job.role !== "cold") opts._makeSnapshot = true;
    if (job.repairGrow) {
        // Driver repair: `prepareSnapshot` sets INITIAL_MEMORY to the image's size, but this build's memory is declared
        // inside the wasm module, so the setting is ignored and an image larger than the initial 30 MiB does not fit
        // (RangeError in `restoreSnapshot`). Grow the memory to the image's size first.
        const { default: create } = await import(job.core + "/pyodide.asm.mjs");
        opts.createPyodideModule = async (settings) => {
            const mod = await create(settings);
            const orig = mod.API.restoreSnapshot;
            mod.API.restoreSnapshot = (img) => { if (img.length > mod.HEAP8.length) mod.growMemory(img.length); return orig(img); };
            return mod;
        };
    }
    const tb = now();
    const py = await loadPyodide(opts);
    lap("boot", tb);
    return py;
}

/** The image from disk, decompressed (zstd) when it was stored compressed. */
function readImage() {
    const tr = now();
    let buf = fs.readFileSync(job.image);
    lap("read", tr);
    if (job.image.endsWith(".zst")) { const td = now(); buf = zlib.zstdDecompressSync(buf); lap("decompress", td); }
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

/** Each group's packages with their dependencies, dependencies first, from the core's lock file: the one order a
 *  sequential load follows. */
function closure(py, names) {
    const lock = py._api.lockfile.packages, seen = new Set(), order = [];
    const visit = (n) => { const k = n.toLowerCase(); if (seen.has(k)) return; seen.add(k); for (const d of lock[k]?.depends ?? []) visit(d); order.push(k); };
    names.forEach(visit);
    return order;
}

/** The packages, as the job orders them. Parallel (Pyodide's default, one loadPackage call per group) installs the
 *  packages of a call concurrently, so the order their libraries load in, and with it every library's address, can
 *  change from run to run. Sequential (the direct route's default) loads one package per call, dependencies first. */
async function loadPackages(py) {
    const tl = now();
    const sequential = job.sequential ?? job.role !== "cold";
    const opt = { messageCallback: () => {}, errorCallback: (e) => { (out.loadErrors ??= []).push(String(e).slice(0, 300)); } };
    out.loadOrder = [];
    for (const group of pkgs) {
        if (!group.length) continue;
        if (!sequential) { await py.loadPackage(group, opt); out.loadOrder.push(group); continue; }
        for (const name of closure(py, group)) { await py.loadPackage([name], opt); out.loadOrder.push(name); }
    }
    lap("load", tl);
}

/** What a restore must find identical in the fresh process before it may overwrite memory: the table's length, which
 *  libraries are loaded in which order, and where each library's data sits (its memory base). */
function layout(py) {
    const M = py._module;
    const libs = Object.entries(M.LDSO.loadedLibsByHandle).map(([h, d]) => ({ name: d.name, memoryBase: M.HEAPU32[(+h + 12) >> 2], tableBase: M.HEAPU32[(+h + 20) >> 2] }));
    return { table: M.wasmTable.length, heap: M.HEAP8.length, libs, mainDict: Number(py.runPython("import __main__; id(__main__.__dict__)")) };
}

/** The first difference between two layouts, or null. */
function layoutDiff(a, b) {
    if (a.table !== b.table) return `table length ${b.table} here, ${a.table} in the image`;
    if (a.libs.length !== b.libs.length) return `${b.libs.length} libraries here, ${a.libs.length} in the image`;
    for (let i = 0; i < a.libs.length; i++) {
        const [x, y] = [a.libs[i], b.libs[i]];
        if (x.name !== y.name) return `library ${i} is ${y.name.split("/").pop()} here, ${x.name.split("/").pop()} in the image`;
        if (x.memoryBase !== y.memoryBase) return `${x.name.split("/").pop()} at ${y.memoryBase} here, ${x.memoryBase} in the image`;
        if (x.tableBase !== y.tableBase) return `${x.name.split("/").pop()} table base ${y.tableBase} here, ${x.tableBase} in the image`;
    }
    if (a.mainDict !== b.mainDict) return `__main__.__dict__ at ${b.mainDict} here, ${a.mainDict} in the image`;
    return null;
}

/** Function-table slots added after the packages loaded (dlsym of a module's PyInit, ctypes, …), each named by the
 *  library export it holds, so a restore can put the same function in the same slot. Unknown: a JS function
 *  wrapped by addFunction, which no library exports. */
function tableAdditions(py, from) {
    const M = py._module, t = M.wasmTable, add = [];
    for (let i = from; i < t.length; i++) {
        const f = t.get(i);
        let found = null;
        if (f) for (const d of Object.values(M.LDSO.loadedLibsByName)) {
            for (const [sym, v] of Object.entries(d.exports || {})) if (v === f) { found = { lib: d.name, sym }; break; }
            if (found) break;
        }
        add.push(found ?? { unknown: f ? String(f.name) : null });
    }
    return add;
}

/** The hiwire (JS reference) table, serialized with Pyodide's own `serializeHiwireState`: a reference reachable by a path
 *  from the JS globals is kept as the path, any other as a DEAD marker. Slot 6 (the loaded-packages record, which a
 *  loadPackage fills and the built-in check expects empty) is emptied for the call and put back. */
function hiwireState(py) {
    const M = py._module, API = py._api;
    const slot6 = M.__hiwire_get(6), saved = { ...slot6 };
    for (const k of Object.keys(slot6)) delete slot6[k];
    // serializeHiwireState accepts objects and null only; a slot holding a primitive (undefined, a number, a string) is
    // set to null for the call, recorded beside, and put back.
    const prim = {};
    for (let i = API.getExpectedKeys().length; ; i++) {
        let v; try { v = M.__hiwire_get(i); } catch { break; }
        if (v !== null && !["object", "function"].includes(typeof v)) { prim[i] = v; M.__hiwire_set(i, null); }
    }
    try {
        const s = API.serializeHiwireState((o) => ({ dead: Object.prototype.toString.call(o) + " " + (o?.constructor?.name ?? "") }));
        const base = API.getExpectedKeys().length;
        for (const [i, v] of Object.entries(prim)) s.hiwireKeys[i - base] = { primitive: v === undefined ? { undefined: true } : { value: v } };
        return s;
    } finally { Object.assign(slot6, saved); for (const [i, v] of Object.entries(prim)) M.__hiwire_set(+i, v); }
}

/** A JS reference that no longer exists: every use throws an ordinary JS Error, which Pyodide hands Python as JsException. */
function deadRef(what) {
    const fail = () => { throw new Error(`JS reference lost in a snapshot restore (${what})`); };
    return new Proxy(function dead() {}, { get: (_t, p) => (p === Symbol.toPrimitive || p === "then" || p === Symbol.toStringTag ? undefined : fail()), set: fail, has: fail, apply: fail, construct: fail, ownKeys: fail, deleteProperty: fail, defineProperty: fail });
}

/** The page-level figures of an image: size, zero pages, compressed sizes and times. */
function sizeOf(img) {
    const P = 65536; let zero = 0;
    const z = Buffer.alloc(P);
    for (let p = 0; p < img.length; p += P) if (!Buffer.compare(Buffer.from(img.buffer, img.byteOffset + p, Math.min(P, img.length - p)), z.subarray(0, Math.min(P, img.length - p)))) zero++;
    const tg = now(); const gz = zlib.gzipSync(img); const gzipMs = now() - tg;
    const tz = now(); const zs = zlib.zstdCompressSync(img); const zstdMs = now() - tz;
    const tzd = now(); zlib.zstdDecompressSync(zs); const zstdDecMs = now() - tzd;
    return { raw: img.length, pages: Math.ceil(img.length / P), zeroPages: zero, gzip: gz.length, zstd: zs.length, gzipMs: +gzipMs.toFixed(2), zstdMs: +zstdMs.toFixed(2), zstdDecompressMs: +zstdDecMs.toFixed(2), zst: zs };
}

/** Run Python; a failure is recorded with whether the interpreter died with it (Pyodide's fatal error). */
function tryPy(py, code, label) {
    try { const v = py.runPython(code); return { ok: true, value: typeof v === "string" ? v : String(v) }; }
    catch (e) { const s = String(e?.message || e); return { ok: false, label, fatal: !!e?.pyodide_fatal_error || /fatal|already fatally failed/i.test(s), error: s.split("\n").filter(Boolean).slice(-3).join(" | ").slice(0, 600) }; }
}
async function tryPyAsync(py, code, label, ms = 4000) {
    let timer;
    try {
        const v = await Promise.race([py.runPythonAsync(code), new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error(`no answer in ${ms} ms`), { hang: true })), ms); })]);
        return { ok: true, value: typeof v === "string" ? v : String(v) };
    } catch (e) { const s = String(e?.message || e); return { ok: false, label, hang: !!e?.hang, fatal: !!e?.pyodide_fatal_error || /fatal|already fatally failed/i.test(s), error: s.split("\n").filter(Boolean).slice(-3).join(" | ").slice(0, 600) }; }
    finally { clearTimeout(timer); }
}
const tick = (ms) => new Promise((r) => setTimeout(r, ms));

/** The checks after a make (expected values) or a restore (actual values): the stage's check, plus BREAKS when asked. */
async function checks(py) {
    const r = { stage: tryPy(py, stage.check, "check") };
    if (job.breaks) {
        // One check per process when `only` is set: a check that kills the interpreter must not hide the others.
        const want = (k) => !job.only || job.only === k;
        if ((job.asyncPending || job.asyncCancelled) && want("async")) r.async = await tryPyAsync(py, BREAKS.async, "async");
        for (const [k, code] of Object.entries(BREAKS.sync)) if (want(k)) r[k] = tryPy(py, code, k);
        if (want("newTask")) r.newTask = await tryPyAsync(py, BREAKS.newTask, "newTask");
    }
    if (job.restricted) r.restricted = tryPy(py, BREAKS.restricted, "restricted");
    r.after = tryPy(py, "str(sum(range(10)))", "after");
    return r;
}

async function setup(py) {
    const ts = now();
    if (stage.prepare) py.runPython(stage.prepare);
    const s = tryPy(py, stage.setup, "setup");
    if (!s.ok) { out.ok = false; out.setupError = s; }
    if (job.breaks) {
        py.runPython(BREAKS.setup);
        if (job.asyncPending || job.asyncCancelled) { await py.runPythonAsync(ASYNC_SETUP); await tick(30); }
        if (job.asyncCancelled) { await py.runPythonAsync(ASYNC_CANCEL); await tick(30); out.idle = py.runPython("import asyncio; str(len([t for t in asyncio.all_tasks(asyncio.get_event_loop()) if not t.done()]))"); }
    }
    if (job.restricted) {
        const { dialectSetup } = await import("../../src/python/python-dialect-run.ts");
        const { DIALECT_FILES } = await import("../../src/python/dialect-data.ts");
        const { LOADERS_INSTALL } = await import("../../src/python/python-runtime.ts");
        await py.runPythonAsync("import pandas as pd\nfrom PIL import Image\n" + LOADERS_INSTALL, { globals: py.globals.get("dict")() });
        out.dialectReady = String(await py.runPythonAsync(dialectSetup(DIALECT_FILES)) ?? "");
        py.runPython(RESTRICTED_SETUP);
    }
    lap("setup", ts);
}

const M = (py) => py._module;

if (job.role === "cold") {
    const py = await boot();
    await loadPackages(py);
    await setup(py);
    const tc = now(); out.checks = await checks(py); lap("check", tc);
    out.t.total = +(now() - t0).toFixed(2);
} else if (job.role === "make-direct" || job.role === "make-builtin") {
    const py = await boot();
    await loadPackages(py);
    const before = layout(py);
    await setup(py);
    out.layout = before;
    out.tableAdded = tableAdditions(py, before.table);
    if (job.role === "make-builtin") {
        if (job.repairSlot6) { const s6 = M(py).__hiwire_get(6); out.slot6 = { ...s6 }; for (const k of Object.keys(s6)) delete s6[k]; }
        try {
            const tm = now(); const snap = py.makeMemorySnapshot(); lap("makeSnapshot", tm);
            fs.writeFileSync(job.image, snap); out.bytes = snap.length;
        } catch (e) { out.ok = false; out.snapshotError = String(e?.message || e).split("\n")[0]; }
    } else {
        out.hiwire = (() => { try { return hiwireState(py); } catch (e) { return { error: String(e?.message || e) }; } })();
        out.streams = Object.keys(M(py).FS.streams).map(Number).filter((i) => M(py).FS.streams[i]);
        const tc = now(); const img = M(py).HEAP8.slice(); lap("copy", tc);
        const sz = sizeOf(img);
        fs.writeFileSync(job.image, sz.zst); delete sz.zst;
        out.size = sz;
        out.sha256 = crypto.createHash("sha256").update(img).digest("hex");
    }
    if (job.waitBeforeCheck) await tick(job.waitBeforeCheck);
    out.checks = await checks(py);
} else if (job.role === "restore-builtin") {
    let py;
    try { py = await boot(); } catch (e) { out.ok = false; out.bootError = String(e?.message || e).split("\n").slice(0, 3).join(" | "); save(); process.exit(0); }
    if (job.replay) await loadPackages(py);
    out.checks = await checks(py);
} else if (job.role === "restore-direct") {
    const py = await boot();
    await loadPackages(py);
    const meta = JSON.parse(fs.readFileSync(job.meta, "utf8"));
    if (!meta.layout) { out.ok = false; out.refused = "the image's maker did not finish"; save(); process.exit(0); }
    const here = layout(py);
    out.layout = here;
    out.layoutDiff = layoutDiff(meta.layout, here);
    out.streamsBefore = Object.keys(M(py).FS.streams).map(Number).filter((i) => M(py).FS.streams[i]);
    if (out.layoutDiff && job.guard !== false) { out.ok = false; out.refused = out.layoutDiff; save(); process.exit(0); }
    if (job.fsReplay) py.runPython(BREAKS.fsReplay);
    const img = readImage();
    const tr = now();
    const Mod = M(py);
    // Immortal strings are appended in B's own memory state, BEFORE the overwrite, so the JS-side table and the count in
    // the image agree afterwards.
    if (job.repairHiwire && meta.hiwire?.immortalKeys) {
        const have = []; for (let i = 7; ; i++) { let v; try { v = Mod.__hiwire_immortal_get(i); } catch { break; } have.push(v); }
        out.immortals = { image: meta.hiwire.immortalKeys.length, here: have.length };
        for (let i = have.length; i < meta.hiwire.immortalKeys.length; i++) Mod.__hiwire_immortal_add(meta.hiwire.immortalKeys[i]);
    }
    const slot6 = Mod.__hiwire_get(6);
    if (img.length > Mod.HEAP8.length) Mod.growMemory(img.length);
    Mod.HEAP8.set(img);
    if (img.length < Mod.HEAP8.length) out.tailLeft = Mod.HEAP8.length - img.length;
    if (job.repairTable) {
        const t = Mod.wasmTable, bad = [];
        meta.tableAdded.forEach((a, j) => {
            const i = meta.layout.table + j;
            if (i >= t.length) t.grow(i - t.length + 1);
            if (a.lib) t.set(i, Mod.LDSO.loadedLibsByName[a.lib].exports[a.sym]); else if (a.unknown !== null) bad.push(a);
        });
        out.tableRepaired = { slots: meta.tableAdded.length, named: meta.tableAdded.filter((a) => a.lib).length, unknown: bad.length };
    }
    if (job.repairHiwire && meta.hiwire?.hiwireKeys) {
        const API = py._api, exp = API.getExpectedKeys(), g = API.config.jsglobals;
        exp.forEach((v, i) => Mod.__hiwire_set(i, i === 6 ? slot6 : v));
        let dead = 0;
        meta.hiwire.hiwireKeys.forEach((k, j) => {
            let v;
            if (!k) v = k;
            else if ("path" in k) v = k.path.reduce((o, p) => o?.[p], g) ?? null;
            else if ("API" in k) v = API;
            else if ("abortSignalAny" in k) v = API.abortSignalAny;
            else if ("primitive" in k) v = k.primitive.undefined ? undefined : k.primitive.value;
            else { v = deadRef(k.serialized?.dead ?? "unknown"); dead++; }
            Mod.__hiwire_set(exp.length + j, v);
        });
        out.hiwireRepaired = { slots: meta.hiwire.hiwireKeys.length, dead };
    }
    if (job.repairFds) {
        // Driver repair: every descriptor the image's processes had open and this one has not is taken by a DEAD stream,
        // so a file object from before the restore fails with EBADF instead of reaching a file opened since.
        const FS = Mod.FS, dead = { read: () => { throw new FS.ErrnoError(8); }, write: () => { throw new FS.ErrnoError(8); }, llseek: () => { throw new FS.ErrnoError(8); } };
        const node = FS.lookupPath("/dev/null").node;
        const taken = [];
        for (const fd of meta.streams ?? []) if (!FS.streams[fd]) { FS.createStream({ node, path: "/dev/null", flags: 0, seekable: true, position: 0, stream_ops: dead, ungotten: [], error: false }, fd); taken.push(fd); }
        out.fdsTaken = taken;
    }
    lap("overwrite", tr);
    const tc = now(); out.checks = await checks(py); lap("check", tc);
    out.t.total = +(now() - t0).toFixed(2);
} else if (job.role === "layout") {
    const py = await boot();
    await loadPackages(py);
    out.layout = layout(py);
} else if (job.role === "delta") {
    const py = await boot();
    await loadPackages(py);
    py.runPython(stage.setup);
    const P = 65536, B = 4096, snaps = [];
    const take = (label) => { const tc = now(); const img = new Uint8Array(M(py).HEAP8.slice().buffer); snaps.push({ label, img, copyMs: now() - tc }); };
    take("base");
    for (const step of job.steps) {
        if (step.load) await py.loadPackage(step.load, { messageCallback: () => {} });
        py.runPython(step.code);
        take(step.label);
    }
    out.deltas = [];
    for (let s = 1; s < snaps.length; s++) {
        const [a, b] = [snaps[s - 1].img, snaps[s].img];
        let pages = 0, blocks = 0; const changed = [];
        for (let p = 0; p < b.length; p += P) {
            const pb = b.subarray(p, p + P), pa = p < a.length ? a.subarray(p, p + P) : null;
            if (!pa || Buffer.compare(pa, pb)) {
                pages++; changed.push(pb);
                for (let q = 0; q < pb.length; q += B) if (!pa || Buffer.compare(pa.subarray(q, q + B), pb.subarray(q, q + B))) blocks++;
            }
        }
        const cat = Buffer.concat(changed);
        const tz = now(); const zs = zlib.zstdCompressSync(cat); const zMs = now() - tz;
        out.deltas.push({ step: snaps[s].label, heapBefore: a.length, heapAfter: b.length, pages, pagesTotal: Math.ceil(b.length / P), blocks, blocksTotal: Math.ceil(b.length / B), changedBytes: cat.length, changedZstd: zs.length, zstdMs: +zMs.toFixed(2), fullZstd: zlib.zstdCompressSync(b).length, copyMs: +snaps[s].copyMs.toFixed(2) });
    }
}
out.machine = { cpu: os.cpus()[0]?.model, cores: os.cpus().length, memGB: Math.round(os.totalmem() / 2 ** 30), node: process.version, platform: process.platform, arch: process.arch, load1: +os.loadavg()[0].toFixed(2) };
out.rssMB = Math.round(process.memoryUsage().rss / 2 ** 20);
save();
process.exit(0);
