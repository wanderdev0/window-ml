// chrome-harness.mjs — python-snapshot slice 0: the direct route measured in Chromium, in a stand-in for the python worker.
//
// Run, once dist/ is built (`node scripts/test-slot.mjs run --kind batch -- node build.mjs`):
//   SNAP_SCRATCH=<scratch dir> node scripts/test-slot.mjs run --kind batch -- node --import tsx notebooks/python-snapshot/chrome-harness.mjs <item> [--reps N]
// where item is one of layout, seeds, feasibility, lockdown, reach, timing, compress, breaks, restricted, restart.
//
// It copies dist/ into SNAP_SCRATCH/ext (never touching dist/), bundles chrome/snap-worker.ts and chrome/snap-page.ts
// into that copy with a snap.html beside them, and loads the copy as an unpacked extension with the e2e harness's
// `launchExtension` (Playwright's Chromium, `channel: "chromium"`, headless=new). Every job is one fresh dedicated worker
// at the extension's origin (snap-page.ts); results go to SNAP_SCRATCH/raw/chrome-<item>.json, which the notebook pins
// into data/. While a job runs, the RSS of the extension's renderer process (`ps`, every 50 ms) is sampled.

import { execFileSync, execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { createHash } from "node:crypto";
import { build } from "esbuild";
import { launchExtension } from "../../tests/e2e/harness.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const SCRATCH = process.env.SNAP_SCRATCH;
if (!SCRATCH) { console.error("SNAP_SCRATCH is required (the session's scratch directory)"); process.exit(2); }
const EXT = path.join(SCRATCH, "ext"), RAW = path.join(SCRATCH, "raw");
const args = process.argv.slice(2);
const item = args[0];
const REPS = Number(args[args.indexOf("--reps") + 1]) || 5;

/** The scratch extension: dist/ copied, the harness bundled into it. */
async function prepareExt() {
    const dist = path.join(ROOT, "dist");
    if (!fs.existsSync(path.join(dist, "manifest.json"))) throw new Error("dist/ is not built");
    fs.rmSync(EXT, { recursive: true, force: true });
    fs.cpSync(dist, EXT, { recursive: true, dereference: true });
    await build({
        entryPoints: { "snap-worker": path.join(HERE, "chrome/snap-worker.ts"), "snap-page": path.join(HERE, "chrome/snap-page.ts") },
        outdir: EXT, bundle: true, format: "iife", target: ["chrome114"], logLevel: "warning",
        define: { "process.env.NODE_ENV": '"production"' },
    });
    fs.writeFileSync(path.join(EXT, "snap.html"), `<!doctype html><meta charset="utf-8"><title>snap</title><script src="snap-page.js"></script>\n`);
    fs.mkdirSync(RAW, { recursive: true });
}

/** The extension renderer processes of THIS browser (its user-data dir is a fresh temp one), summed RSS in KiB. */
function rendererPids(browserPid) {
    const ps = execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 64 << 20 });
    const rows = ps.split("\n").map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean);
    const kids = new Set([browserPid]); let grew = true;
    while (grew) { grew = false; for (const [, pid, ppid] of rows) if (kids.has(+ppid) && !kids.has(+pid)) { kids.add(+pid); grew = true; } }
    return rows.filter(([, pid, , cmd]) => kids.has(+pid) && /--type=renderer/.test(cmd) && /--extension-process/.test(cmd)).map(([, pid]) => +pid);
}
function rssSampler(pids) {
    const samples = [];
    let live = true;
    const loop = () => {
        if (!live) return;
        const at = Date.now();
        execFile("ps", ["-o", "rss=", "-p", pids.join(",")], (err, so) => {
            if (!err) samples.push({ at, kb: so.split("\n").map(Number).filter((x) => x > 0).reduce((a, b) => a + b, 0) });
            setTimeout(loop, 50);
        });
    };
    loop();
    return { stop: () => { live = false; return samples; } };
}

const machine = () => ({ cpu: os.cpus()[0]?.model, cores: os.cpus().length, memGB: Math.round(os.totalmem() / 2 ** 30), platform: process.platform, arch: process.arch, load1: +os.loadavg()[0].toFixed(2) });

/** What a restore needs from its maker's result. */
const metaOf = (m) => ({ layout: m.layout, tableAdded: m.tableAdded, hiwire: m.hiwire, streams: m.streams, bootHiwire: m.bootHiwire, bootHiwireCount: m.bootHiwireCount, harnessPtr: m.harnessPtr, bootIds: m.bootIds });
/** The maker's check values against a restore's: EQUAL, or the first differing key. */
function verdict(make, rest) {
    if (rest.refused) return `refused: ${rest.refused}`;
    if (!rest.checks) return `no checks: ${rest.error ?? rest.workerError ?? rest.fatal ?? "?"}`.slice(0, 300);
    const a = make.checks?.stage, b = rest.checks.stage;
    if (!b?.ok) return `${b?.fatal ? "crash (fatal)" : "error"}: ${b?.error}`;
    const v = a?.value === b.value ? "EQUAL" : `DIFFERENT: ${String(b.value).slice(0, 200)}`;
    const k = make.job?.only;
    // The restriction probes and the suspended coroutine: which rows differ from the maker's, by name.
    if (make.checks?.probes || make.checks?.coro) {
        const diff = Object.keys(make.checks.probes ?? {}).filter((p) => make.checks.probes[p] !== rest.checks.probes?.[p]);
        const coro = make.checks.coro ? (make.checks.coro.value === rest.checks.coro?.value ? "coro EQUAL" : `coro DIFFERENT: ${String(rest.checks.coro?.value ?? rest.checks.coro?.error).slice(0, 200)}`) : "";
        return [v, make.checks.probes ? (diff.length ? `probes differ: ${diff.join(", ")}` : "probes EQUAL") : "", coro].filter(Boolean).join(" | ").slice(0, 500);
    }
    if (!k) return v;
    const c = rest.checks[k];
    return `${v} | ${k}: ${!c ? "not run" : c.ok ? c.value : `${c.fatal ? "FATAL " : c.hang ? "HANG " : ""}${c.error}`}`.slice(0, 400);
}

/** A result as kept: the long lists a restore needed (the boot's JS references, the hiwire record) as a count and a hash. */
function slim(o) {
    if (!o || typeof o !== "object") return o;
    const h = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 16);
    const r = { ...o };
    for (const k of ["bootHiwire", "hiwireNow"]) if (Array.isArray(r[k])) r[k] = { n: r[k].length, hash: h(r[k]), kinds: Object.entries(r[k].reduce((m, x) => (m[x] = (m[x] ?? 0) + 1, m), {})).sort((a, b) => b[1] - a[1]).slice(0, 12) };
    if (r.hiwire && !r.hiwire.error) r.hiwire = { keys: r.hiwire.hiwireKeys?.length ?? null, immortals: r.hiwire.immortalKeys?.length ?? null, kinds: (r.hiwire.hiwireKeys ?? []).reduce((m, k) => { const t = !k ? "empty" : Object.keys(k)[0]; m[t] = (m[t] ?? 0) + 1; return m; }, {}), hash: h(r.hiwire) };
    if (Array.isArray(r.tableAdded)) r.tableAdded = { n: r.tableAdded.length, named: r.tableAdded.filter((a) => a.lib).length, unknown: r.tableAdded.filter((a) => !a.lib && a.unknown !== null).length };
    return r;
}

const STAGE_E = "e";
/** The product boot: lockdown, /files, the lazy tooling, as python-worker.ts boots a readonly run's worker. */
const PRODUCT = { lockdown: true, files: true, lazy: true, product: true };
/** The same boot with only the stage's own packages: the timing item's bare, numpy and pandas stages. */
const PRODUCT_STAGE = { lockdown: true, files: true, lazy: true };
/** Slice 1's order: one package per call, dependencies first, a pinned seed. */
const SEQ = { seq: true, seed: 0 };

/** A restore in ANOTHER browser launch: images made and stored in launch 1, restored in launch 2 on the same profile. */
async function restart() {
    const profile = path.join(SCRATCH, "restart-profile");
    fs.rmSync(profile, { recursive: true, force: true });
    const open = async () => {
        const ext = await launchExtension({ dist: EXT, userDataDir: profile });
        const page = await ext.context.newPage();
        await page.goto(`chrome-extension://${ext.extensionId}/snap.html`);
        await page.waitForFunction(() => document.title === "snap-ready");
        return { ext, page, snap: (j, k, i) => page.evaluate(([j, k, i]) => globalThis.snap(j, k, i), [j, k, i]) };
    };
    const result = { item, machine: machine(), runs: [] };
    const cases = [];
    const one = await open();
    result.env = await one.page.evaluate(() => globalThis.env());
    for (const stage of ["a", "c", "e", "r"]) for (let n = 0; n < REPS; n++) {
        const seed = 1 + Math.floor(Math.random() * 4294967294);
        const job = { ...PRODUCT, seq: true, seed, early: true, restricted: stage === "r" };
        const key = `${stage}-${n}`;
        const make = await one.snap({ ...job, role: "make", stage }, key);
        const bytes = make.ok ? await one.page.evaluate((k) => globalThis.saveImage(k), key) : null;
        await one.page.evaluate((k) => globalThis.dropImage(k), key);
        console.log(JSON.stringify({ made: key, ok: make.ok, bytes, err: make.error ?? make.setupError, t: make.t }));
        cases.push({ stage, key, job, make, bytes });
    }
    result.idFirst = one.ext.extensionId;
    await one.ext.close();
    const two = await open();
    result.idSecond = two.ext.extensionId;
    for (const c of cases) {
        if (!c.make.ok) { result.runs.push({ kind: "restart", stage: c.stage, verdict: "make failed", make: slim(c.make) }); continue; }
        const read = await two.page.evaluate((k) => globalThis.loadImage(k), c.key);
        const out = await two.snap({ ...c.job, keepBoot: true, role: "restore", stage: c.stage, meta: metaOf(c.make) }, undefined, c.key);
        await two.page.evaluate((k) => globalThis.dropImage(k), c.key);
        const row = { kind: "restart", stage: c.stage, seed: c.job.seed, bytes: c.bytes, read, verdict: verdict(c.make, out), make: slim(c.make), out: slim(out) };
        result.runs.push(row);
        console.log(JSON.stringify({ stage: c.stage, verdict: row.verdict, layoutDiff: out.layoutDiff, bootHiwireSame: out.bootHiwireSame, lockdownHolds: out.checks?.lockdownHolds?.value, restricted: [c.make.checks?.restricted, out.checks?.restricted], t: out.t, err: out.error }));
    }
    // The control: a restoring boot with another seed must be refused by the guard, not restored wrong.
    const c = cases.find((x) => x.stage === "e" && x.make.ok);
    if (c) {
        await two.page.evaluate((k) => globalThis.loadImage(k), c.key);
        const out = await two.snap({ ...c.job, seed: (c.job.seed % 4294967294) + 1, keepBoot: true, role: "restore", stage: c.stage, meta: metaOf(c.make) }, undefined, c.key);
        result.runs.push({ kind: "restart-other-seed", stage: "e", verdict: verdict(c.make, out), out: slim(out) });
        console.log("other seed:", verdict(c.make, out));
    }
    await two.ext.close();
    fs.writeFileSync(path.join(RAW, "chrome-restart.json"), JSON.stringify(result, null, 1));
    fs.rmSync(profile, { recursive: true, force: true });
}

async function main() {
    await prepareExt();
    if (item === "restart") return restart();
    const ext = await launchExtension({ dist: EXT });
    const browserPid = ext.context.browser()?.process?.()?.pid ?? null;
    const page = await ext.context.newPage();
    await page.goto(`chrome-extension://${ext.extensionId}/snap.html`);
    await page.waitForFunction(() => document.title === "snap-ready");
    const env = await page.evaluate(() => globalThis.env());
    let pids = [];
    try { pids = browserPid ? rendererPids(browserPid) : []; } catch { /* no ps: no memory figures */ }
    if (!pids.length) {
        // launchPersistentContext does not expose the browser's pid: find the Chromium whose command names our scratch extension.
        const ps = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8", maxBuffer: 64 << 20 });
        const main = ps.split("\n").map((l) => l.trim().match(/^(\d+)\s+(.*)$/)).find((m) => m && m[2].includes(`--load-extension=${EXT}`) && !/--type=/.test(m[2]));
        if (main) pids = rendererPids(+main[1]);
    }
    const result = { item, env, machine: machine(), pids: pids.length, runs: [] };
    const snap = async (job, keep, image, measure = false) => {
        const s = measure && pids.length ? rssSampler(pids) : null;
        const t = Date.now();
        const out = await page.evaluate(([j, k, i]) => globalThis.snap(j, k, i), [job, keep, image]);
        const marks = await page.evaluate(() => globalThis.takeMarks());
        if (s) {
            const samples = s.stop();
            const base = samples.find((x) => x.at >= t)?.kb ?? null;
            const peak = samples.reduce((m, x) => Math.max(m, x.kb), 0);
            const win = (a, b) => { const A = marks.find((m) => m.mark === a)?.at, B = marks.find((m) => m.mark === b)?.at; if (!A || !B) return null; const inside = samples.filter((x) => x.at >= A - 50 && x.at <= B + 50); return inside.length ? { before: samples.filter((x) => x.at < A).at(-1)?.kb ?? null, peak: Math.max(...inside.map((x) => x.kb)), n: inside.length } : null; };
            out.rss = { method: "ps rss of the extension renderer process(es), KiB, 50 ms samples", atStart: base, peak, take: win("take-start", "take-end"), restore: win("restore-start", "restore-end"), n: samples.length };
        }
        return out;
    };
    const log = (r) => { if (r.out) r.out = slim(r.out); result.runs.push(r); console.log(JSON.stringify({ kind: r.kind, stage: r.stage, verdict: r.verdict, t: r.out?.t ?? r.make?.t, err: r.out?.error ?? r.make?.error })?.slice(0, 400)); };
    const makeRestore = async (kind, stage, job, restores = 1, rjob = {}, measure = false) => {
        const key = `${kind}-${stage}-${result.runs.length}`;
        const make = await snap({ ...job, role: "make", stage }, key, undefined, measure);
        const rs = [];
        for (let i = 0; i < restores; i++) {
            const r = await snap({ ...job, ...rjob, role: "restore", stage, meta: metaOf(make) }, undefined, key, measure);
            rs.push({ out: r, verdict: verdict(make, r) });
        }
        await page.evaluate((k) => globalThis.dropImage(k), key);
        log({ kind, stage, job, make: slim(make), restores: rs.map((r) => ({ ...r, out: slim(r.out) })), verdict: rs.map((r) => r.verdict) });
    };

    if (item === "layout") {
        // Items 1 and 5: does one build give one layout across boots, and what the sequential load costs against today's one call.
        for (const [name, v] of [["seq-seed", SEQ], ["single-seed", { seq: false, seed: 0 }], ["seq-random", { seq: true, seed: false }], ["single-random", { seq: false, seed: false }]])
            for (let i = 0; i < REPS; i++) { const out = await snap({ ...PRODUCT, ...v, role: "layout", stage: STAGE_E }); log({ kind: "layout", variant: name, stage: STAGE_E, out }); }
    } else if (item === "seeds") {
        // Slice 1: one layout per seed for random non-zero seeds, and today's start against slice 1's, taken in turn: each
        // round has every seed once and today's start twice, and every second round runs in the opposite order.
        const seeds = Array.from({ length: 3 }, () => 1 + Math.floor(Math.random() * 4294967294));
        const round = [["today", { seq: false, seed: false }], ...seeds.map((seed) => [`seq-${seed}`, { seq: true, seed }]), ["today", { seq: false, seed: false }]];
        round.splice(2, 0, round.pop());
        for (let i = 0; i < REPS; i++) for (const [name, v] of i % 2 ? [...round].reverse() : round) {
            const out = await snap({ ...PRODUCT, ...v, role: "layout", stage: STAGE_E });
            log({ kind: "seeds", variant: name, round: i, stage: STAGE_E, out });
        }
    } else if (item === "feasibility") {
        // Item 1: make, then restore twice in fresh workers, per stage; no lockdown, no /files (the Node driver's conditions).
        for (const stage of ["a", "a2", "b", "c", "d", "e", "r"])
            await makeRestore("feasibility", stage, { ...SEQ, restricted: stage === "r" }, 2);
    } else if (item === "lockdown") {
        // Item 2: the product's boot in both workers (lockdown in getPyodide's order, /files mounted, lazy loads).
        // keepBoot: the restoring worker keeps the JS references its own boot made; without it every slot is rebound by
        // path or made dead, as the Node driver did.
        for (const stage of ["a", "c", "e"])
            for (const keepBoot of [true, false])
                await makeRestore(`lockdown-keepBoot-${keepBoot}`, stage, { ...PRODUCT, ...SEQ, early: true }, 2, { keepBoot });
        // The internals NOT held early: reached through `py` after the lockdown, in both workers.
        await makeRestore("lockdown-late", "e", { ...PRODUCT, ...SEQ, early: false }, 2, { keepBoot: true });
    } else if (item === "reach") {
        for (const v of [{ lockdown: true }, { lockdown: false }]) { const out = await snap({ ...PRODUCT, ...SEQ, ...v, role: "reach", stage: "a" }); log({ kind: "reach", lockdown: v.lockdown, out }); }
    } else if (item === "timing") {
        // Item 3: per stage, REPS make+restore pairs with RSS sampled, a chunked make (no whole copy), and a cold start.
        for (const stage of ["a", "c", "d", "e"]) {
            for (let i = 0; i < REPS; i++) {
                await makeRestore("timing", stage, { ...PRODUCT_STAGE, ...SEQ }, 1, { keepBoot: true }, true);
                const chunked = await snap({ ...PRODUCT_STAGE, ...SEQ, role: "make", stage, chunked: true }, undefined, undefined, true);
                log({ kind: "timing-chunked", stage, out: chunked });
                const cold = await snap({ ...PRODUCT_STAGE, seq: false, seed: false, role: "cold", stage }, undefined, undefined, true);
                log({ kind: "timing-cold", stage, out: cold });
            }
        }
    } else if (item === "compress") {
        // Item 4 and the secret scan: every CompressionStream format both ways on each stage's image.
        for (const stage of ["a", "c", "d", "e"])
            for (let i = 0; i < Math.min(REPS, 3); i++) {
                const out = await snap({ ...PRODUCT_STAGE, ...SEQ, role: "make", stage, formats: true, scan: 200, hashImage: true });
                log({ kind: "compress", stage, out });
            }
    } else if (item === "breaks") {
        // Item 6: README §5's rows under the product boot, one check per restoring worker.
        const keys = ["fileRead", "fileWrite", "fileSeekRead", "fdReuse", "jsObject", "jsGlobalPath", "jsMethod", "jsNew", "random", "newTask"];
        for (const only of keys)
            await makeRestore(`breaks-${only}`, "x", { ...PRODUCT, ...SEQ, early: true, breaks: true, only }, 1, { keepBoot: true });
        await makeRestore("breaks-async", "x", { ...PRODUCT, ...SEQ, early: true, breaks: true, asyncPending: true, only: "async", waitBeforeCheck: 0 }, 1, { keepBoot: true });
        // The boot's own JS references made dead instead of kept: what a restore that rebinds only by path would break.
        for (const only of ["jsNew", "newTask", "fileFresh"])
            await makeRestore(`breaks-${only}-noKeepBoot`, "x", { ...PRODUCT, ...SEQ, early: true, breaks: true, only }, 1, { keepBoot: false });
        await makeRestore("breaks-files", "x", { ...PRODUCT, ...SEQ, early: true }, 1, { keepBoot: true });
    } else if (item === "restricted") {
        // The restriction state across a take (the coordinator's 2026-12-18 additions): its size (between cells only),
        // then a take between cells, one while a restriction is in force (inside a restricted os.listdir) and one inside a
        // lifted call (glob.glob), each restored twice under the product lockdown and probed by behaviour.
        for (const takeAt of ["between", "inForce", "lifted"])
            await makeRestore(`restricted-${takeAt}`, "r", { ...PRODUCT, ...SEQ, early: true, restricted: true, restrictedProbe: true, restrictedState: takeAt === "between", takeAt }, 2, { keepBoot: true });
        // A coroutine suspended on an await at the take: a task on a Python future, a bare coroutine; resumed after the restore.
        await makeRestore("coro-suspended", "x", { ...PRODUCT, ...SEQ, early: true, coroSuspended: true }, 2, { keepBoot: true });
    } else throw new Error(`unknown item ${item}`);

    fs.writeFileSync(path.join(RAW, `chrome-${item}.json`), JSON.stringify(result, null, 1));
    console.log(`wrote ${path.join(RAW, `chrome-${item}.json`)}`);
    await ext.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
