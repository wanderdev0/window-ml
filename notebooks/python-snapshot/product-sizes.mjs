// product-sizes.mjs — python-snapshot: what saving and restoring a run's Python state costs by memory size, on the shipped path in Chromium.
//
// Run, once dist/ is built:
//   SNAP_SCRATCH=<scratch dir> node scripts/test-slot.mjs run --kind batch -- node --import tsx notebooks/python-snapshot/product-sizes.mjs [--reps N] [--sizes 0,512,1024] [--fills easy,hard]
//
// It copies dist/ into SNAP_SCRATCH/ext-sizes, raises the two limits and the take's deadline in that copy's offscreen.js
// alone, and loads it with the e2e harness's `launchExtension`. Every step is the message the service worker sends: a
// cell that fills memory (PY_RUN), the turn's end (PY_END_TURN), the next cell in another worker (PY_RUN). Results go
// to SNAP_SCRATCH/raw/product-sizes.json, which the notebook pins into data/.

import { execFileSync, execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { launchExtension } from "../../tests/e2e/harness.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRATCH = process.env.SNAP_SCRATCH;
if (!SCRATCH) { console.error("SNAP_SCRATCH is required (the session's scratch directory)"); process.exit(2); }
const EXT = path.join(SCRATCH, "ext-sizes"), RAW = path.join(SCRATCH, "raw");
const arg = (name, or) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? or : process.argv[i + 1]; };
const REPS = Number(arg("reps", "3")), SIZES = arg("sizes", "0,512,1024").split(",").map(Number), FILLS = arg("fills", "easy,hard").split(",");
const MIB = 2 ** 20;
/** What a worker holds before any cell, in MiB: the start-up set's memory (README.md, section 2). A fill adds the rest. */
const BOOT_MIB = 241;

fs.rmSync(EXT, { recursive: true, force: true });
fs.cpSync(path.join(ROOT, "dist"), EXT, { recursive: true, dereference: true });
fs.mkdirSync(RAW, { recursive: true });
{
    const file = path.join(EXT, "offscreen.js");
    let js = fs.readFileSync(file, "utf8");
    for (const [from, to] of [["SNAPSHOT_LIMITS = { bytes: 256 * 2 ** 20, heap: 2 ** 30 }", "SNAPSHOT_LIMITS = { bytes: 2 ** 31, heap: 2 ** 32 }"], ["SNAPSHOT_TAKE_MS = 6e4", "SNAPSHOT_TAKE_MS = 6e5"]]) {
        if (js.split(from).length !== 2) throw new Error(`dist/offscreen.js does not hold exactly one \`${from}\``);
        js = js.replace(from, to);
    }
    fs.writeFileSync(file, js);
}

const processes = () => execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 64 * MIB }).split("\n").map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean);
/** This browser's own process and its extension renderers, found by the scratch folder only it was started with. */
function pidsOf() {
    const all = processes(), main = all.find(([, , , cmd]) => cmd.includes(`--load-extension=${EXT}`) && !/--type=/.test(cmd));
    if (!main) throw new Error("the browser's process was not found");
    return { browser: [+main[1]], renderer: all.filter(([, , ppid, cmd]) => ppid === main[1] && /--type=renderer/.test(cmd) && /--extension-process/.test(cmd)).map(([, pid]) => +pid) };
}
/** Sample the memory of `pids` every 50 ms. @returns stop, which gives the first sample and the highest, in MiB, for each group */
function sampler(pids) {
    const seen = [];
    let live = true;
    const loop = () => execFile("ps", ["-o", "pid=,rss=", "-p", [...pids.browser, ...pids.renderer].join(",")], (err, out) => {
        if (!err) seen.push(Object.fromEntries(out.trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number))));
        if (live) setTimeout(loop, 50);
    });
    loop();
    const of = (group) => { const t = seen.map((s) => group.reduce((a, p) => a + (s[p] ?? 0), 0) / 1024); return { start: Math.round(t[0]), peak: Math.round(Math.max(...t)) }; };
    return () => { live = false; return { renderer: of(pids.renderer), browser: of(pids.browser), samples: seen.length }; };
}

const ext = await launchExtension({ dist: EXT });
const { sw } = ext;
const send = (msg) => sw.evaluate((m) => chrome.runtime.sendMessage(m), msg);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(f, ms, what) { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error(`timed out: ${what}`); await sleep(25); } }

await sw.evaluate(async () => {
    globalThis.snapNotes = [];
    chrome.runtime.onMessage.addListener((m) => { if (m?.type === "HOUSEKEEPING_REPORT" && /snapshot/.test(m.payload?.kind)) globalThis.snapNotes.push(m.payload); });
    if (!(await chrome.offscreen.hasDocument())) await chrome.offscreen.createDocument({ url: "offscreen.html", reasons: ["WORKERS"], justification: "measurement" });
});
/** The saved image of a run, as the file store lists it: its stored size. */
const stored = (run) => sw.evaluate((run) => new Promise((resolve) => {
    const open = indexedDB.open("ml-agent-files");
    open.onerror = () => resolve(null);
    open.onsuccess = () => {
        const db = open.result, done = (v) => { db.close(); resolve(v); };
        if (!db.objectStoreNames.contains("system")) return done(null);
        const all = db.transaction("system").objectStore("system").getAll();
        all.onsuccess = () => done(all.result.find((n) => n.session === run)?.size ?? null);
        all.onerror = () => done(null);
    };
}), run);
/** The size of the memory a run's image was made of, in MiB, from its record: the file's head is JSON (snapshot-file.ts). */
const heapOf = (run) => sw.evaluate(async (run) => {
    const db = await new Promise((resolve, reject) => { const o = indexedDB.open("ml-agent-files"); o.onsuccess = () => resolve(o.result); o.onerror = () => reject(o.error); });
    const all = (store) => new Promise((resolve) => { const q = db.transaction(store).objectStore(store).openCursor(), out = []; q.onsuccess = () => { const c = q.result; if (!c) return resolve(out); out.push([c.primaryKey, c.value]); c.continue(); }; });
    const key = (await all("system")).map(([, v]) => v).find((v) => v.session === run)?.blob;
    try {
        for (const store of db.objectStoreNames) for (const [k, v] of store === "system" ? [] : await all(store)) {
            if (JSON.stringify(k) !== JSON.stringify(key)) continue;
            const blob = v instanceof Blob ? v : Object.values(v).find((x) => x instanceof Blob);
            const n = blob && /"heap":(\d+)/.exec(await blob.slice(0, 2 ** 22).text());
            if (n) return Math.round(+n[1] / 2 ** 20);
        }
        return null;
    } finally { db.close(); }
}, run);
let clients = 0;
/** One cell of a run, as the service worker posts it; `on` is whether the run's state is saved. */
async function cell(run, code, on) {
    const t = Date.now();
    const r = await send({ type: "PY_RUN", code, hardened: true, principal: `run:${run}`, turnLive: true, noTimeout: true, wire: { client: `m${++clients}`, run }, state: { on, libraries: [] } });
    return { ms: Date.now() - t, r };
}
const held = async (run) => ((await send({ type: "PY_HELD_RUNS" }))?.runs ?? []).includes(run);
const endTurn = (run, on) => send({ type: "PY_END_TURN", run, ms: 100, state: { on } });

/** The renderer's memory now, in MiB. */
async function now() { const stop = sampler(pidsOf()); await sleep(200); return stop().renderer.peak; }

const FILL = {
    // Consecutive integers: gzip finds a pattern, as in most columns of real data.
    easy: (n) => `import numpy as np\nkeep = [np.arange(i, i + 2**20, dtype="int64") for i in range(${n})]\nsum(int(k[7]) for k in keep)`,
    // Random bytes: nothing to find.
    hard: (n) => `import numpy as np\n_g = np.random.default_rng(1)\nkeep = [_g.integers(0, 2**63, 2**20, dtype="int64") for i in range(${n})]\nsum(int(k[7]) for k in keep)`,
};
const READ = "sum(int(k[7]) for k in keep) if 'keep' in globals() else 'none'";
const text = (r) => JSON.stringify(r?.value ?? r?.result ?? r?.error ?? null);

const out = { item: "product-sizes", env: { chromium: ext.context.browser()?.version?.() ?? await sw.evaluate(() => navigator.userAgent), route: "shipped path, limits raised in a scratch copy" }, machine: { cpu: os.cpus()[0]?.model, cores: os.cpus().length, memGB: Math.round(os.totalmem() / 2 ** 30), platform: process.platform, arch: process.arch }, commit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim(), date: new Date().toISOString().slice(0, 10), chunkMiB: 8, runs: [] };
try {
    for (let rep = 0; rep < REPS; rep++) for (const mib of SIZES) for (const fill of mib ? FILLS : ["none"]) {
        const run = `size-${mib}-${fill}-${rep}`, row = { rep, targetMiB: mib || BOOT_MIB, fill, load1: +os.loadavg()[0].toFixed(1) };
        out.runs.push(row);
        try {
            const chunks = mib ? Math.max(1, Math.floor((mib - BOOT_MIB) / 8)) : 0;
            const made = await cell(run, chunks ? FILL[fill](chunks) : "keep = []\n0", true);
            if (made.r?.ok === false) throw new Error(`fill: ${made.r.error}`);
            Object.assign(row, { chunks, firstCellMs: made.ms });
            row.heapMiB = null;
            const pids = pidsOf();
            let stop = sampler(pids), t = Date.now();
            await endTurn(run, true);
            await until(async () => !(await held(run)), 600_000, "the save");
            row.takeMs = Date.now() - t - 100;   // the 100 ms the worker waits before it is shut
            row.stored = await until(() => stored(run), 60_000, `the image (${JSON.stringify(await sw.evaluate(() => globalThis.snapNotes))})`);
            row.saveMs = Date.now() - t - 100;
            row.takeMem = stop();
            row.heapMiB = await heapOf(run);
            await sleep(3000);   // the ended worker's memory goes back
            row.emptyMem = await now();   // no worker at all: what the two peaks are measured from
            stop = sampler(pidsOf()); t = Date.now();
            const back = await cell(run, READ, true);
            row.restoredCellMs = back.ms;
            row.restoreMem = stop();
            row.restored = /Python names restored/.test(back.r?.stdout ?? "");
            row.same = text(back.r) === text(made.r) || (!mib && row.restored);
            await sleep(500);
            row.heldMem = await now();
            await endTurn(run, false);   // not saved, so it is shut after its 100 ms
            await until(async () => !(await held(run)), 60_000, "the worker's end");
            await send({ type: "PY_DELETE_RUN", run, principal: `run:${run}` });
            // The control: the same cell in a fresh worker with nothing to give back.
            const fresh = await cell(`${run}-fresh`, READ, false);
            row.freshCellMs = fresh.ms;
            await endTurn(`${run}-fresh`, false);
            await until(async () => !(await held(`${run}-fresh`)), 60_000, "the control worker's end");
            await sleep(3000);
        } catch (e) { row.error = String(e?.message ?? e).slice(0, 400); }
        row.notes = await sw.evaluate(() => globalThis.snapNotes.splice(0));
        console.log(JSON.stringify(row));
        fs.writeFileSync(path.join(RAW, "product-sizes.json"), JSON.stringify(out, null, 1));
    }
} finally { await ext.close(); }
