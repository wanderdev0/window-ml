// snap-worker.ts — slice 0's stand-in for the python worker in Chrome: the product's own boot pieces in getPyodide's order, plus the snapshot driver.
//
// Bundled by chrome-harness.mjs into a SCRATCH copy of a built dist/ (never a clone's dist/), and spawned by snap-page.ts as a
// dedicated worker at the extension's origin, named "readonly" as the product spawns its readonly worker. One job per
// worker: a restore always lands in a worker that never saw the interpreter it restores.
//
// Where it differs from src/python/python-worker.ts `getPyodide`, every difference is a job field, off unless asked:
// - `seq`: one `loadPackage` call per package, dependencies first (slice 1's change), instead of one call for the set;
// - `seed`: `PYTHONHASHSEED` passed to `loadPyodide` (slice 1's change);
// - `early`: the internals (`_module`, `_api`, `FS`, `CompressionStream`, …) held in this closure BEFORE `lockdownReadonly`;
//   without it they are reached through `py` after the lockdown, which is the question the `reach` role answers.
// The import list below is python-worker.ts's, in its order, so the modules evaluate (and `ses` installs `lockdown`) as
// they do in the product. Nothing in src/ is changed or hooked.

import { PY_PACKAGE_LOADS, PY_LAZY_LOADS, PY_STARTUP_PREPARE, pyodideLoadOptions, pinEnvironment } from "../../../src/python/python-env";
import { DIALECT_FILES } from "../../../src/python/dialect-data";
import { LOADERS_INSTALL } from "../../../src/python/python-runtime";
import { dialectSetup, listingSteps } from "../../../src/python/python-dialect-run";
import { lockdownReadonly } from "../../../src/python/lockdown";
import { makeFilesMount, FILES_OPEN_WORDS } from "../../../src/python/files-mount";
import { restrictedCharge, chargeMemfsListings } from "../../../src/python/listing-charge";
import { makeRequester, type FilesShared } from "../../../src/python/files-wire";
import "../../../src/python/cell-gate";
import "../../../src/python/pkg-card";
import "../../../src/python/pkg-archive";
import { sharePackages } from "../../../src/python/shared-packages";
import { STAGES as STAGES_TYPED, BREAKS, ASYNC_SETUP, RESTRICTED_SETUP } from "../stages.mjs";

const STAGES = STAGES_TYPED as Record<string, any>;

const post = self.postMessage.bind(self);
/** ASYNC_SETUP's two pending tasks, one on a timer and one on a JS promise, built with no `Function` constructor. */
const ASYNC_SETUP_LOCKED = `
import asyncio, js
from pyodide.ffi import create_proxy
loop = asyncio.get_event_loop()
async def _sleeper():
    await asyncio.sleep(0.3)
    return "woke"
def _ex(res, rej):
    js.setTimeout(create_proxy(lambda: res(7)), 300)
async def _jsawait():
    return await js.Promise.new(create_proxy(_ex))
t_sleep = loop.create_task(_sleeper())
t_js = loop.create_task(_jsawait())
`;
/** A coroutine suspended on an await when the image is taken: a task on a Python future, and a bare coroutine driven by
 *  `send`, so the restore can try to resume each (`CORO_RESUME`). */
const CORO_SETUP = `
import asyncio
loop = asyncio.get_event_loop()
_cfut = loop.create_future()
async def _cwait():
    v = await _cfut
    return v * 2
_ctask = loop.create_task(_cwait())
class _Y:
    def __await__(self):
        v = yield "suspended"
        return v
async def _craw():
    v = await _Y()
    return v + 1
_coro = _craw()
_first = _coro.send(None)
`;
const CORO_RESUME = `
import asyncio, json
_o = {"taskDoneBefore": _ctask.done(), "first": _first}
try:
    _cfut.set_result(21)
    await asyncio.sleep(0.05)
    _o["taskDone"] = _ctask.done()
    _o["taskResult"] = _ctask.result() if _ctask.done() else None
except BaseException as _e:
    _o["task"] = type(_e).__name__ + ": " + str(_e)[:100]
try:
    _coro.send(41)
    _o["rawResume"] = "still suspended"
except StopIteration as _e:
    _o["rawResume"] = _e.value
except BaseException as _e:
    _o["rawResume"] = type(_e).__name__ + ": " + str(_e)[:100]
json.dumps(_o, sort_keys=True)
`;

/** One probe of the restriction state: a cell run by the fork's `restricted.run_cell` with the named limit, its value or
 *  its exception's type and text. */
const cellProbe = (code: string, kw = "") => `import restricted
_pns = {}
try:
    _pv = "ok: " + repr(restricted.run_cell(${JSON.stringify(code)}, _pns${kw ? ", " + kw : ""}))
except BaseException as _pe:
    _pv = type(_pe).__name__ + ": " + str(_pe)[:100]
_pv`;
/** The behaviours a restored kernel is compared on (item 2's restriction rows), in the order they run: cells under the
 *  dialect first, then plain top-level code, which shows whether a restriction in force at the take leaked past it. */
const RESTRICTION_PROBES: [string, string][] = [
    ["topPlain", "str(1 + 1)"],
    ["cellInside", cellProbe("y = sum([1, 2, 3]) * 2\ny")],
    ["cellRefusedOpen", cellProbe("open('/tmp/z', 'w')")],
    ["cellRefusedRemove", cellProbe("import os\nos.remove('/tmp/plain-path')")],
    ["plainPathSurvived", "str(__import__('os').path.exists('/tmp/plain-path'))"],
    ["cellListdir", cellProbe("import os\nsorted(os.listdir('/tmp/snapdir'))")],
    ["cellLiftedGlob", cellProbe("import glob\nsorted(glob.glob('/tmp/snapdir/*'))")],
    ["cellBudgetTrip", cellProbe("n = 0\nfor i in range(100000):\n    n += 1\nn", "budget=1000")],
    ["cellBudgetOk", cellProbe("n = 0\nfor i in range(100):\n    n += 1\nn", "budget=1000")],
    ["cellDepthTrip", cellProbe("def f(n):\n    return f(n - 1) if n else 0\nf(50)", "depth=10")],
    ["cellDepthOk", cellProbe("def f(n):\n    return f(n - 1) if n else 0\nf(5)", "depth=10")],
    ["cellMemoryTrip", cellProbe("x = [0] * 200000\nlen(x)", "memory=100000")],
    ["binding", "str(_rns.get('z'))"],
    ["topLoop", "_n = 0\nfor _i in range(200000):\n    _n += 1\nstr(_n)"],
    ["topDepth", "def _g(n):\n    return _g(n - 1) if n else 0\nstr(_g(100))"],
    ["topWrite", "open('/tmp/top-w', 'w').write('x')\nstr(open('/tmp/top-w').read())"],
    ["frames", "import sys\n_f = sys._getframe()\n_k = 0\nwhile _f:\n    _k += 1\n    _f = _f.f_back\nstr(_k)"],
];
/** The take cell's own limits: small, so a restriction that outlives the take shows in `topLoop` and `topDepth`. */
const TAKE_BUDGET = 20000, TAKE_DEPTH = 30;
const TAKE_CELLS: Record<string, string> = {
    inForce: "import os\nsorted(os.listdir('/tmp/snapdir'))",
    lifted: "import glob\nsorted(glob.glob('/tmp/snapdir/*'))",
};
const now = () => performance.now();
// Held before any lockdown, whatever the job: the harness's own reporting and the compressor. Whether the PRODUCT could
// still reach each of them after the strip is what `reach` reports, read from `self` at that point, never from these.
const Compress = (self as any).CompressionStream as typeof CompressionStream | undefined;
const Decompress = (self as any).DecompressionStream as typeof DecompressionStream | undefined;
const subtle = crypto.subtle;

let interruptFlag: Int32Array | null = null;
let filesShared: FilesShared | null = null;
let filesHome: string | undefined;

type Job = Record<string, any>;
const out: Record<string, any> = { ok: true, t: {} };

// A take from INSIDE a restricted cell: the fork's charge, which a directory listing calls while the cell runs, copies
// the whole heap once when armed. Harness-only: `restrictedCharge` is handed a module whose charge is this wrapper.
let takeArmed = false;
let takeCopy: Uint8Array | null = null;
function takeHookModule(M: any) {
    const real = M.__PyRestricted_Charge;
    if (typeof real !== "function") return M;
    const w = Object.create(M);
    w.__PyRestricted_Charge = function (ts: number, n: bigint) {
        if (takeArmed) {
            takeArmed = false;
            const t = now();
            takeCopy = M.HEAP8.slice();
            out.takeInHook = { steps: Number(n), copyMs: +(now() - t).toFixed(2), heap: takeCopy!.length };
        }
        return real.call(M, ts, n);
    };
    return w;
}

/** The files the restriction probes list and remove, written from JS so a restriction in force cannot refuse them. */
function probeFiles(FS: any) {
    try { FS.mkdirTree("/tmp/snapdir"); } catch { /* exists */ }
    for (const f of ["a.txt", "b.txt", "c.txt"]) FS.writeFile(`/tmp/snapdir/${f}`, f);
    FS.writeFile("/tmp/plain-path", "keep");
}

/** What the dialect setup changed in linear memory: bytes and 4 KiB pages differing from `pre`, split at the main module's
 *  heap base when the module exports it, the heap's growth, and the hiwire slots added. An upper bound on the restriction
 *  state's size: the setup also allocates the Python objects the tables refer to. */
function stateSize(py: any, pre: Uint8Array, hwPre: number) {
    const M = py._module, cur = new Uint8Array(M.HEAP8.buffer, 0, M.HEAP8.length);
    const hbRaw = M.___heap_base, heapBase = typeof hbRaw === "number" ? hbRaw : typeof hbRaw?.value === "number" ? hbRaw.value : null;
    const n = Math.min(pre.length, cur.length);
    let bytes = 0, below = 0; const pages = new Set<number>();
    for (let i = 0; i < n; i++) if (pre[i] !== cur[i]) { bytes++; pages.add(i >> 12); if (heapBase !== null && i < heapBase) below++; }
    const build = tryPy(py, "import _restricted, json\n_b = _restricted.build()\njson.dumps({k: (len(v) if hasattr(v, '__len__') else repr(v)[:40]) for k, v in _b.items()}, sort_keys=True)", "restricted-build");
    return { changedBytes: bytes, changedPages4k: pages.size, heapBase, changedBelowHeapBase: heapBase === null ? null : below, growth: cur.length - pre.length, hiwireAdded: hiwireKinds(M).length - hwPre, build };
}
const lap = (name: string, since: number) => { out.t[name] = +(now() - since).toFixed(2); };

/** Each group's packages with their dependencies, dependencies first, from the core's lock: the order a sequential load follows. */
function closure(py: any, names: string[]): string[] {
    const lock = py._api.lockfile.packages, seen = new Set<string>(), order: string[] = [];
    const visit = (n: string) => { const k = n.toLowerCase(); if (seen.has(k)) return; seen.add(k); for (const d of lock[k]?.depends ?? []) visit(d); order.push(k); };
    names.forEach(visit);
    return order;
}

/** Where the libraries landed: the table's length, each library's name, memory base and table base, and `__main__.__dict__`. */
function layout(M: any, py: any) {
    const libs = Object.entries(M.LDSO.loadedLibsByHandle).map(([h, d]: [string, any]) => ({ name: d.name, memoryBase: M.HEAPU32[(+h + 12) >> 2], tableBase: M.HEAPU32[(+h + 20) >> 2] }));
    return { table: M.wasmTable.length, heap: M.HEAP8.length, libs, mainDict: Number(py.runPython("import __main__; id(__main__.__dict__)")) };
}
function layoutDiff(a: any, b: any): string | null {
    if (a.table !== b.table) return `table length ${b.table} here, ${a.table} in the image`;
    if (a.libs.length !== b.libs.length) return `${b.libs.length} libraries here, ${a.libs.length} in the image`;
    for (let i = 0; i < a.libs.length; i++) {
        const [x, y] = [a.libs[i], b.libs[i]];
        const n = (s: string) => s.split("/").pop();
        if (x.name !== y.name) return `library ${i} is ${n(y.name)} here, ${n(x.name)} in the image`;
        if (x.memoryBase !== y.memoryBase) return `${n(x.name)} at ${y.memoryBase} here, ${x.memoryBase} in the image`;
        if (x.tableBase !== y.tableBase) return `${n(x.name)} table base ${y.tableBase} here, ${x.tableBase} in the image`;
    }
    if (a.mainDict !== b.mainDict) return `__main__.__dict__ at ${b.mainDict} here, ${a.mainDict} in the image`;
    return null;
}

/** The hiwire table as it stands: one short kind per live slot (the restore keeps a slot the boot made, see `repairHiwire`). */
function hiwireKinds(M: any): string[] {
    const kinds: string[] = [];
    for (let i = 0; ; i++) {
        let v: unknown;
        try { v = M.__hiwire_get(i); } catch { break; }
        kinds.push(v === null ? "null" : v === undefined ? "undefined" : typeof v === "function" ? `fn:${(v as any).name || "?"}` : typeof v === "object" ? `obj:${(v as any)?.constructor?.name ?? "?"}` : typeof v);
        if (i > 100000) break;
    }
    return kinds;
}

/** Function-table slots added after the loads, each named by the library export it holds (README §1). */
function tableAdditions(M: any, from: number) {
    const t = M.wasmTable, add: any[] = [];
    for (let i = from; i < t.length; i++) {
        const f = t.get(i);
        let found: any = null;
        if (f) for (const d of Object.values(M.LDSO.loadedLibsByName) as any[]) {
            for (const [sym, v] of Object.entries(d.exports || {})) if (v === f) { found = { lib: d.name, sym }; break; }
            if (found) break;
        }
        add.push(found ?? { unknown: f ? String(f.name) : null });
    }
    return add;
}

/** The hiwire record with Pyodide's own serializer: a path from the JS globals where one exists, else a dead marker. */
function hiwireState(M: any, API: any) {
    const slot6 = M.__hiwire_get(6), saved = { ...slot6 };
    for (const k of Object.keys(slot6)) delete slot6[k];
    const prim: Record<number, unknown> = {};
    for (let i = API.getExpectedKeys().length; ; i++) {
        let v: unknown; try { v = M.__hiwire_get(i); } catch { break; }
        if (v !== null && !["object", "function"].includes(typeof v)) { prim[i] = v; M.__hiwire_set(i, null); }
    }
    try {
        const s = API.serializeHiwireState((o: any) => ({ dead: Object.prototype.toString.call(o) + " " + (o?.constructor?.name ?? "") }));
        const base = API.getExpectedKeys().length;
        for (const [i, v] of Object.entries(prim)) s.hiwireKeys[+i - base] = { primitive: v === undefined ? { undefined: true } : { value: v } };
        return s;
    } finally { Object.assign(slot6, saved); for (const [i, v] of Object.entries(prim)) M.__hiwire_set(+i, v); }
}

/**
 * The hiwire record without Pyodide's serializer, which refuses once the lockdown has changed a fixed slot: each slot past
 * the fixed ones is "boot" (below `bootCount`: the restoring worker's own boot fills it), a primitive, a path of at most
 * two names from the JS globals, or dead. The interned strings are read as they stand.
 */
function hiwireRecordOwn(M: any, API: any, bootCount: number) {
    const exp = API.getExpectedKeys(), g = API.config.jsglobals, keys: any[] = [];
    const paths = new Map<unknown, string[]>();
    for (const a of Object.getOwnPropertyNames(g)) {
        let v: any; try { v = g[a]; } catch { continue; }
        if ((typeof v === "object" && v) || typeof v === "function") { if (!paths.has(v)) paths.set(v, [a]); for (const b of Object.getOwnPropertyNames(v)) { let w: any; try { w = v[b]; } catch { continue; } if (((typeof w === "object" && w) || typeof w === "function") && !paths.has(w)) paths.set(w, [a, b]); } }
    }
    for (let i = exp.length; ; i++) {
        let v: any; try { v = M.__hiwire_get(i); } catch { break; }
        if (i < bootCount) keys.push({ boot: true });
        else if (v === null || v === undefined || !["object", "function"].includes(typeof v)) keys.push(v === undefined ? { primitive: { undefined: true } } : v === null ? null : { primitive: { value: v } });
        else if (paths.has(v)) keys.push({ path: paths.get(v) });
        else keys.push({ serialized: { dead: Object.prototype.toString.call(v) + " " + (v?.constructor?.name ?? "") } });
    }
    const immortalKeys: unknown[] = [];
    for (let i = 7; ; i++) { let v; try { v = M.__hiwire_immortal_get(i); } catch { break; } immortalKeys.push(v); }
    // Which fixed slot differs from what the serializer expects, as the refusal names it.
    const fixed = exp.map((e: unknown, i: number) => { let v: unknown; try { v = M.__hiwire_get(i); } catch { v = "<none>"; } return v === e ? null : { i, expected: kindOf(e), now: kindOf(v) }; }).filter(Boolean);
    return { hiwireKeys: keys, immortalKeys, fixedDiffer: fixed, own: true };
}
const kindOf = (v: unknown) => v === null ? "null" : v === undefined ? "undefined" : typeof v === "function" ? `fn:${(v as any).name || "?"}` : typeof v === "object" ? `obj:${(v as any)?.constructor?.name ?? "?"}` : `${typeof v}:${String(v).slice(0, 20)}`;

/** A JS reference that no longer exists: every use throws, which Pyodide hands Python as JsException. */
function deadRef(what: string) {
    const fail = () => { throw new Error(`JS reference lost in a snapshot restore (${what})`); };
    return new Proxy(function dead() {}, { get: (_t, p) => (p === Symbol.toPrimitive || p === "then" || p === Symbol.toStringTag ? undefined : fail()), set: fail, has: fail, apply: fail, construct: fail, ownKeys: fail, deleteProperty: fail, defineProperty: fail });
}

function tryPy(py: any, code: string, label: string) {
    try { const v = py.runPython(code); return { ok: true, value: typeof v === "string" ? v : String(v) }; }
    catch (e: any) { const s = String(e?.message || e); return { ok: false, label, fatal: !!e?.pyodide_fatal_error || /fatal|already fatally failed/i.test(s), error: s.split("\n").filter(Boolean).slice(-3).join(" | ").slice(0, 600) }; }
}
async function tryPyAsync(py: any, code: string, label: string, ms = 4000) {
    let timer: any;
    try {
        const v = await Promise.race([py.runPythonAsync(code), new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error(`no answer in ${ms} ms`), { hang: true })), ms); })]);
        return { ok: true, value: typeof v === "string" ? v : String(v) };
    } catch (e: any) { const s = String(e?.message || e); return { ok: false, label, hang: !!e?.hang, fatal: !!e?.pyodide_fatal_error || /fatal|already fatally failed/i.test(s), error: s.split("\n").filter(Boolean).slice(-3).join(" | ").slice(0, 600) }; }
    finally { clearTimeout(timer); }
}
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Bytes through a CompressionStream or DecompressionStream, in chunks, so the whole input is never copied first. */
async function pump(stream: any, src: Uint8Array, chunk = 4 << 20): Promise<Uint8Array> {
    const w = stream.writable.getWriter();
    const write = (async () => { for (let p = 0; p < src.length; p += chunk) await w.write(src.subarray(p, Math.min(src.length, p + chunk))); await w.close(); })();
    const r = stream.readable.getReader(), parts: Uint8Array[] = [];
    let n = 0;
    for (;;) { const { done, value } = await r.read(); if (done) break; parts.push(value); n += value.length; }
    await write;
    const o = new Uint8Array(n); let at = 0;
    for (const p of parts) { o.set(p, at); at += p.length; }
    return o;
}

/** What the product worker could still reach AFTER `lockdownReadonly`, holding only `py` (as python-worker.ts holds `interpreter`). */
function reachAfterLockdown(py: any) {
    const has = (f: () => unknown) => { try { const v = f(); return v === undefined || v === null ? "absent" : typeof v; } catch (e: any) { return `throws: ${String(e?.message || e).slice(0, 80)}`; } };
    const M = () => py._module, A = () => py._api;
    return {
        "py._module": has(M), "py._api": has(A), "py.FS": has(() => py.FS),
        "_module.HEAP8": has(() => M().HEAP8), "_module.growMemory": has(() => M().growMemory), "_module.wasmTable": has(() => M().wasmTable),
        "_module.LDSO": has(() => M().LDSO), "_module.__hiwire_get": has(() => M().__hiwire_get), "_module.__hiwire_set": has(() => M().__hiwire_set),
        "_module.__hiwire_immortal_get": has(() => M().__hiwire_immortal_get), "_module.__hiwire_immortal_add": has(() => M().__hiwire_immortal_add),
        "_api.serializeHiwireState": has(() => A().serializeHiwireState), "_api.getExpectedKeys": has(() => A().getExpectedKeys),
        "_api.config.jsglobals": has(() => A().config.jsglobals), "_api.lockfile": has(() => A().lockfile),
        "FS.streams": has(() => py.FS.streams), "FS.createStream": has(() => py.FS.createStream), "FS.lookupPath": has(() => py.FS.lookupPath), "FS.ErrnoError": has(() => py.FS.ErrnoError),
        "globalThis.CompressionStream": has(() => (globalThis as any).CompressionStream), "globalThis.DecompressionStream": has(() => (globalThis as any).DecompressionStream),
        "globalThis.crypto.subtle": has(() => (globalThis as any).crypto?.subtle), "globalThis.Proxy": has(() => (globalThis as any).Proxy),
        "globalThis.postMessage": has(() => (globalThis as any).postMessage), "globalThis.ReadableStream": has(() => (globalThis as any).ReadableStream),
        "globalThis.performance": has(() => (globalThis as any).performance), "globalThis.self": has(() => (globalThis as any).self),
        "Object.isFrozen(py._module)": String(Object.isFrozen(py._module)), "Object.isFrozen(py._api)": String(Object.isFrozen(py._api)),
    };
}

/** getPyodide's boot, in its order, with the job's differences. Returns the interpreter and what the lockdown handed back. */
async function boot(job: Job) {
    const base = self.location.href;
    const tb = now();
    const { loadPyodide } = await import(new URL("pyodide/pyodide.mjs", base).href);
    const opts: any = { ...pyodideLoadOptions(new URL("pyodide/", base).href) };
    if (job.seed !== false && job.seed !== undefined) opts.env = { PYTHONHASHSEED: String(job.seed) };
    const py = await loadPyodide(opts);
    lap("boot", tb);
    pinEnvironment(py);
    if (py._api) py._api.on_fatal = (e: unknown) => { out.fatal ??= String((e as Error)?.message ?? e); };
    if (interruptFlag) py.setInterruptBuffer(interruptFlag);
    const charge = restrictedCharge(job.takeAt && job.takeAt !== "between" ? takeHookModule(py._module) : py._module);
    if (charge) chargeMemfsListings(py.FS, py.ERRNO_CODES, charge, listingSteps);
    let filesWords: ((on: boolean) => void) | null = null;
    if (filesShared && job.files) {
        const { call, data, Interrupted } = makeRequester(filesShared, post as never, interruptFlag);
        const mount = makeFilesMount({ FS: py.FS, ERRNO_CODES: py.ERRNO_CODES, call, data, Interrupted, home: filesHome, chargeListing: charge ? (n: number) => charge(listingSteps(n)) : undefined });
        mount.remount();
        py.runPython(FILES_OPEN_WORDS);
        const install = py.globals.get("_ml_files_install");
        const sw = install((p: string | null | undefined) => mount.refusal(p ?? null));
        install.destroy?.();
        py.globals.delete("_ml_files_install");
        filesWords = (on: boolean) => { try { sw(on); } catch { /* */ } };
        out.filesMounted = true;
    }
    const tl = now();
    // `product`: the start-up set first, as getPyodide always loads it, then the stage's own packages.
    const groups: string[][] = [...(job.product ? [PY_PACKAGE_LOADS] : []), ...(job.pkgs ?? STAGES[job.stage].pkgs)];
    // The readonly worker's lazy tooling loads at boot too (python-worker.ts); kept as the product has it when asked.
    const all = [...groups, ...(job.lazy ? [PY_LAZY_LOADS] : [])];
    out.loadOrder = [];
    const opt = { messageCallback: () => {}, errorCallback: (e: unknown) => { (out.loadErrors ??= []).push(String(e).slice(0, 300)); } };
    for (const g of all) {
        if (!g.length) continue;
        if (!job.seq) { await py.loadPackage(g, opt); out.loadOrder.push(g); continue; }
        for (const name of closure(py, g)) { if (out.loadOrder.includes(name)) continue; await py.loadPackage([name], opt); out.loadOrder.push(name); }
    }
    lap("load", tl);
    sharePackages(py, String(py.runPython("import site\nsite.getsitepackages()[0]")), true);
    if (PY_STARTUP_PREPARE && (job.product || STAGES[job.stage]?.prepare === PY_STARTUP_PREPARE)) py.runPython(PY_STARTUP_PREPARE);
    const early = job.early ? { M: py._module, API: py._api, FS: py.FS } : null;
    let held: any = null;
    if (job.lockdown) {
        const tk = now();
        held = await lockdownReadonly(py, self);
        lap("lockdown", tk);
        out.harnessPtr = (() => { try { return py._module.PyProxy_getPtr?.(held.harness) ?? py._api.PyProxy_getPtr?.(held.harness) ?? (held.harness as any)?.$$?.ptr ?? null; } catch { return null; } })();
    }
    out.bootHiwire = hiwireKinds((early?.M) ?? py._module);
    out.bootIds = tryPy(py, "import sys, __main__\nimport json as _j\n_j.dumps([id(sys.modules), id(__main__.__dict__), id(sys.meta_path)])", "ids").value;
    return { py, held, early, filesWords };
}

/** The stage's cells, as the Node driver ran them; a lockdown's bridge gate is lifted for them as the card's line lifts it. */
async function setup(job: Job, py: any, held: any) {
    const stage = STAGES[job.stage];
    const ts = now();
    held?.bridges?.(true);
    try {
        const s = tryPy(py, stage.setup, "setup");
        if (!s.ok) { out.ok = false; out.setupError = s; }
        if (job.files) {
            const f = tryPy(py, `ff = open("/files/attached/h1/data.csv"); ff.readline()\nfiles_first = ff.readline()\nfiles_first`, "files-open");
            out.filesSetup = f;
        }
        if (job.breaks) {
            const b = tryPy(py, BREAKS.setup, "breaks-setup");
            if (!b.ok) out.breaksSetupError = b;
            if (job.asyncPending) {
                // The stage's setup builds its JS promise with `js.Function.new`, which the lockdown refuses (ses tames the
                // Function constructor): recorded, then the same two pending tasks are built without it.
                const plain = await tryPyAsync(py, ASYNC_SETUP, "async-setup");
                out.asyncSetupPlain = plain;
                if (!plain.ok) await py.runPythonAsync(ASYNC_SETUP_LOCKED);
                await tick(30);
            }
        }
        if (job.restricted) {
            await py.runPythonAsync("import pandas as pd\nfrom PIL import Image\n" + LOADERS_INSTALL, { globals: py.globals.get("dict")() });
            const pre = job.restrictedState ? py._module.HEAP8.slice() as Uint8Array : null;
            const hwPre = pre ? hiwireKinds(py._module).length : 0;
            out.dialectReady = String(await py.runPythonAsync(dialectSetup(DIALECT_FILES)) ?? "");
            py.runPython(RESTRICTED_SETUP);
            if (pre) out.restrictedState = stateSize(py, pre, hwPre);
            if (job.takeAt && job.takeAt !== "between") {
                probeFiles(py.FS);
                takeArmed = true;
                out.takeCell = tryPy(py, `import restricted\n_tns = {}\nstr(restricted.run_cell(${JSON.stringify(TAKE_CELLS[job.takeAt])}, _tns, budget=${TAKE_BUDGET}, depth=${TAKE_DEPTH}))`, "take-cell");
                takeArmed = false;
                if (!takeCopy) { out.ok = false; out.takeMissed = "the charge never ran inside the take cell"; }
            }
        }
        if (job.coroSuspended) {
            out.coroSetup = await tryPyAsync(py, CORO_SETUP, "coro-setup");
            await tick(30);
        }
    } finally { held?.bridges?.(false); }
    lap("setup", ts);
}

async function checks(job: Job, py: any, held: any) {
    const stage = STAGES[job.stage];
    held?.bridges?.(true);
    try {
        const r: Record<string, any> = { stage: tryPy(py, stage.check, "check") };
        if (job.files) {
            r.filesDead = tryPy(py, "ff.readline()", "files-dead");
            r.filesFresh = tryPy(py, `open("/files/attached/h1/data.csv").read()[:40]`, "files-fresh");
            r.filesList = tryPy(py, `import os\nstr(sorted(os.listdir("/files")))`, "files-list");
        }
        if (job.breaks) {
            const want = (k: string) => !job.only || job.only === k;
            if (job.asyncPending && want("async")) r.async = await tryPyAsync(py, BREAKS.async, "async");
            for (const [k, code] of Object.entries(BREAKS.sync)) if (want(k)) r[k] = tryPy(py, code as string, k);
            if (want("newTask")) r.newTask = await tryPyAsync(py, BREAKS.newTask, "newTask");
        }
        if (job.restricted) r.restricted = tryPy(py, BREAKS.restricted, "restricted");
        if (job.restrictedProbe) {
            probeFiles(py.FS);
            r.probes = {};
            for (const [k, code] of RESTRICTION_PROBES) { const p = tryPy(py, code, k); r.probes[k] = p.ok ? p.value : `${p.fatal ? "FATAL " : ""}${p.error}`; }
        }
        if (job.coroSuspended) r.coro = await tryPyAsync(py, CORO_RESUME, "coro-resume");
        r.after = tryPy(py, "str(sum(range(10)))", "after");
        held?.bridges?.(false);
        // With the lift off, as a cell without the card's line runs: the bridge gate refuses `js` again.
        if (job.lockdown) r.lockdownHolds = tryPy(py, `try:\n    import js\n    js.Object\n    _r = "js reachable"\nexcept Exception as _e:\n    _r = type(_e).__name__\n_r`, "lockdown-holds");
        return r;
    } finally { held?.bridges?.(false); }
}

async function sha256(b: Uint8Array) { return [...new Uint8Array(await subtle.digest("SHA-256", b as BufferSource))].map((x) => x.toString(16).padStart(2, "0")).join(""); }

/** The secret scan's cost (spec Open point 8): `n` generated 24-character values searched for in the image, by a byte scan. */
function secretScan(img: Uint8Array, n: number) {
    const te = new TextEncoder(), vals: Uint8Array[] = [];
    for (let i = 0; i < n; i++) vals.push(te.encode(`gen-${i.toString(36).padStart(4, "0")}-${"q".repeat(15)}`));
    const t = now();
    // Index by the first two bytes so one pass over the image tests every value.
    const first = new Map<number, Uint8Array[]>();
    for (const v of vals) { const k = v[0] << 8 | v[1]; (first.get(k) ?? first.set(k, []).get(k)!).push(v); }
    let hits = 0;
    for (let i = 0; i + 1 < img.length; i++) {
        const c = first.get(img[i] << 8 | img[i + 1]);
        if (!c) continue;
        for (const v of c) { let j = 2; while (j < v.length && img[i + j] === v[j]) j++; if (j === v.length) hits++; }
    }
    return { values: n, ms: +(now() - t).toFixed(2), hits };
}

async function run(job: Job) {
    out.job = Object.fromEntries(Object.entries(job).filter(([k]) => k !== "image" && k !== "meta"));
    const t0 = now();
    const { py, held, early, filesWords } = await boot(job);
    const M = early?.M ?? py._module, API = early?.API ?? py._api, FS = early?.FS ?? py.FS;
    if (job.role === "reach") {
        out.reach = reachAfterLockdown(py);
    } else if (job.role === "layout") {
        out.layout = layout(M, py);
    } else if (job.role === "cold") {
        await setup(job, py, held);
        const tc = now(); out.checks = await checks(job, py, held); lap("check", tc);
    } else if (job.role === "make") {
        const before = layout(M, py);
        out.layout = before;
        out.bootHiwireCount = out.bootHiwire.length;
        await setup(job, py, held);
        out.tableAdded = tableAdditions(M, before.table);
        out.hiwire = (() => { try { return hiwireState(M, API); } catch (e: any) { return { error: String(e?.message || e) }; } })();
        if (out.hiwire.error) { out.hiwireSerializerError = out.hiwire.error; out.hiwire = hiwireRecordOwn(M, API, out.bootHiwireCount); }
        out.hiwireNow = hiwireKinds(M);
        out.streams = Object.keys(FS.streams).map(Number).filter((i) => FS.streams[i]);
        out.memBefore = M.HEAP8.length;
        // The take: a whole copy, then gzip of the copy (what the Node driver did); or, chunked, gzip straight from the
        // live heap with no copy (the interpreter is idle: no cell runs until this job ends).
        let gz: Uint8Array, raw: Uint8Array | null = null;
        post({ at: Date.now(), mark: "take-start" });
        if (job.chunked) {
            const tz = now(); gz = await pump(new Compress!("gzip"), new Uint8Array(M.HEAP8.buffer, 0, M.HEAP8.length)); lap("gzip", tz);
        } else {
            // A take made inside a restricted cell (`takeAt`) was copied there; the copy is the image.
            const tc = now(); raw = takeCopy ?? M.HEAP8.slice(); lap("copy", tc);
            const tz = now(); gz = await pump(new Compress!("gzip"), raw!); lap("gzip", tz);
        }
        post({ at: Date.now(), mark: "take-end" });
        out.size = { raw: raw?.length ?? M.HEAP8.length, gzip: gz.length };
        if (job.formats && raw) {
            // The other CompressionStream formats on the same bytes, both ways, and the zero-page share.
            out.formats = {};
            for (const f of ["gzip", "deflate", "deflate-raw"] as const) {
                const tz = now(); const z = await pump(new Compress!(f), raw); const cMs = now() - tz;
                const td = now(); const back = await pump(new Decompress!(f), z); const dMs = now() - td;
                out.formats[f] = { bytes: z.length, compressMs: +cMs.toFixed(2), decompressMs: +dMs.toFixed(2), roundTrip: back.length === raw.length };
            }
            const P = 65536; let zero = 0;
            for (let p = 0; p < raw.length; p += P) { const s = raw.subarray(p, Math.min(raw.length, p + P)); let nz = false; for (let i = 0; i < s.length; i += 8) if (s[i] | s[i + 1] | s[i + 2] | s[i + 3] | s[i + 4] | s[i + 5] | s[i + 6] | s[i + 7]) { nz = true; break; } if (!nz) zero++; }
            out.zeroPages = { zero, pages: Math.ceil(raw.length / P) };
        }
        if (job.scan && raw) out.scan = secretScan(raw, job.scan);
        if (job.hashImage && raw) { const th = now(); out.sha256 = await sha256(raw); lap("sha256", th); }
        out.checks = await checks(job, py, held);
        out.t.total = +(now() - t0).toFixed(2);
        return { image: gz };
    } else if (job.role === "restore") {
        const meta = job.meta;
        const here = layout(M, py);
        out.layout = here;
        out.layoutDiff = layoutDiff(meta.layout, here);
        out.bootHiwireSame = JSON.stringify(out.bootHiwire) === JSON.stringify(meta.bootHiwire);
        out.harnessPtrSame = meta.harnessPtr === undefined ? null : meta.harnessPtr === out.harnessPtr;
        out.bootIdsSame = meta.bootIds === out.bootIds;
        if (out.layoutDiff && job.guard !== false) { out.ok = false; out.refused = out.layoutDiff; return {}; }
        post({ at: Date.now(), mark: "restore-start" });
        const td = now(); const img = await pump(new Decompress!("gzip"), job.image); lap("decompress", td);
        const tr = now();
        if (meta.hiwire?.immortalKeys) {
            const have: unknown[] = []; for (let i = 7; ; i++) { let v; try { v = M.__hiwire_immortal_get(i); } catch { break; } have.push(v); }
            out.immortals = { image: meta.hiwire.immortalKeys.length, here: have.length };
            for (let i = have.length; i < meta.hiwire.immortalKeys.length; i++) M.__hiwire_immortal_add(meta.hiwire.immortalKeys[i]);
        }
        // The restoring worker's own boot-made JS references, kept by index when `keepBoot` (see the report): the slots the
        // boot filled (the files mount's refusal, the cell gate, the harness) hold THIS worker's functions, not dead markers.
        const ownBoot: unknown[] = [];
        for (let i = 0; i < meta.bootHiwireCount; i++) { try { ownBoot.push(M.__hiwire_get(i)); } catch { ownBoot.push(undefined); } }
        const slot6 = M.__hiwire_get(6);
        if (img.length > M.HEAP8.length) M.growMemory(img.length);
        M.HEAP8.set(img);
        if (img.length < M.HEAP8.length) out.tailLeft = M.HEAP8.length - img.length;
        const t = M.wasmTable, bad: any[] = [];
        meta.tableAdded.forEach((a: any, j: number) => {
            const i = meta.layout.table + j;
            if (i >= t.length) t.grow(i - t.length + 1);
            if (a.lib) t.set(i, M.LDSO.loadedLibsByName[a.lib].exports[a.sym]); else if (a.unknown !== null) bad.push(a);
        });
        out.tableRepaired = { slots: meta.tableAdded.length, unknown: bad.length };
        if (meta.hiwire?.hiwireKeys) {
            const exp = API.getExpectedKeys(), g = API.config.jsglobals;
            // The fixed slots: the serializer's expected values, unless the record is our own (the lockdown changed one of
            // them, and the restoring worker's own boot set it the same way).
            if (!meta.hiwire.own) exp.forEach((v: unknown, i: number) => M.__hiwire_set(i, i === 6 ? slot6 : v));
            let dead = 0, kept = 0;
            meta.hiwire.hiwireKeys.forEach((k: any, j: number) => {
                const i = exp.length + j;
                let v: unknown;
                if (job.keepBoot && i < meta.bootHiwireCount) { v = ownBoot[i]; kept++; }
                else if (!k) v = k;
                else if ("path" in k) v = k.path.reduce((o: any, p: string) => o?.[p], g) ?? null;
                else if ("API" in k) v = API;
                else if ("abortSignalAny" in k) v = API.abortSignalAny;
                else if ("primitive" in k) v = k.primitive.undefined ? undefined : k.primitive.value;
                else { v = deadRef(k.serialized?.dead ?? (k.boot ? "a reference the boot made" : "unknown")); dead++; }
                M.__hiwire_set(i, v);
            });
            out.hiwireRepaired = { slots: meta.hiwire.hiwireKeys.length, dead, kept };
        }
        const deadOps = { read: () => { throw new FS.ErrnoError(8); }, write: () => { throw new FS.ErrnoError(8); }, llseek: () => { throw new FS.ErrnoError(8); } };
        const node = FS.lookupPath("/dev/null").node, taken: number[] = [];
        for (const fd of meta.streams ?? []) if (!FS.streams[fd]) { FS.createStream({ node, path: "/dev/null", flags: 0, seekable: true, position: 0, stream_ops: deadOps, ungotten: [], error: false }, fd); taken.push(fd); }
        out.fdsTaken = taken;
        lap("overwrite", tr);
        post({ at: Date.now(), mark: "restore-end" });
        const tc = now(); out.checks = await checks(job, py, held); lap("check", tc);
        out.t.total = +(now() - t0).toFixed(2);
    }
    return {};
}

self.addEventListener("message", async (e: MessageEvent) => {
    const d = e.data as any;
    if (d?.interruptBuffer instanceof Int32Array) { interruptFlag = d.interruptBuffer; return; }
    if (d?.filesShared) { filesShared = d.filesShared; filesHome = d.filesHome; return; }
    if (!d?.job) return;
    let extra: { image?: Uint8Array } = {};
    try { extra = await run(d.job); }
    catch (err: any) { out.ok = false; out.error = String(err?.stack || err).slice(0, 2000); }
    (post as (m: unknown, t: Transferable[]) => void)({ done: true, out, image: extra.image }, extra.image ? [extra.image.buffer as ArrayBuffer] : []);
});
