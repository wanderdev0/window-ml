// measure-thumbs.mjs — the thumbnail spec's three unchecked figures (docs/spec/FILE_THUMBNAILS.md), measured in the
// BUILT extension's real offscreen document: a dedicated worker it starts runs the spec's decode-and-encode step as
// written (createImageBitmap with resizeWidth/resizeHeight, an OffscreenCanvas, convertToBlob WebP at 0.8/0.6/0.4).
//
// Run with `node --import tsx notebooks/thumbs/measure-thumbs.mjs` after `node build.mjs`, `fetch-corpus.mjs` and
// `make-plots.py`, through test-slot (`--kind batch`). Writes, all committed:
// - data/sizes.jsonl: (a) one row per corpus image, the WebP bytes at each quality at 160 px and the times;
// - data/timing.jsonl: (b) decode and encode time for a 20 MiB JPEG and a 40 MP JPEG, cold and warm;
// - data/memory.jsonl: (c) the renderer's peak memory while createImageBitmap decodes a 12, 24, 48 and 108 MP JPEG,
//   with and without resizeWidth;
// - data/env.json: the browser's version and the machine.
// The large JPEGs are generated in the browser from one corpus photograph (upscaled, with noise added) and kept in
// the corpus cache, never committed. No product code is involved beyond the offscreen document and its worker script,
// which only host the measured calls.

import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { launchExtension } from "../../tests/e2e/harness.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CACHE = join(HERE, "..", "..", "tests", "e2e", "artifacts", "thumb-corpus");
const GEN = join(CACHE, "gen");
const DATA = join(HERE, "data");
/** The spec's bounds: the longest side of a thumbnail and the byte cap it is stepped down to. */
const THUMB_SIDE = 160, THUMB_MAX_BYTES = 48 * 1024;
/** Repeats for each timing and each memory condition. */
const REPS = Number(process.env.REPS || 5);
/** How often the renderer's resident memory is read while a decode runs. */
const SAMPLE_MS = 10;

// --- a file server the worker fetches the images from, and writes the generated ones to ---

/** Serve CACHE read-only on GET and accept PUT /gen/<name>.jpg; resolves to the base URL. */
function serve() {
    mkdirSync(GEN, { recursive: true });
    const srv = createServer((req, res) => {
        res.setHeader("access-control-allow-origin", "*");
        res.setHeader("access-control-allow-methods", "GET, PUT");
        if (req.method === "OPTIONS") return res.end();
        const name = decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/^\/+/, "");
        if (name.includes("..")) { res.statusCode = 400; return res.end(); }
        if (req.method === "PUT" && /^gen\/[\w.-]+\.jpg$/.test(name)) {
            const parts = [];
            req.on("data", (c) => parts.push(c));
            req.on("end", () => { writeFileSync(join(CACHE, name), Buffer.concat(parts)); res.end("ok"); });
            return;
        }
        const f = join(CACHE, name);
        if (!existsSync(f)) { res.statusCode = 404; return res.end(); }
        res.setHeader("content-type", f.endsWith(".png") ? "image/png" : "image/jpeg");
        res.end(readFileSync(f));
    });
    return new Promise((r) => srv.listen(0, "127.0.0.1", () => r({ srv, base: `http://127.0.0.1:${srv.address().port}` })));
}

// --- CDP: the browser's own endpoint, the offscreen document, and the worker it starts ---

/** A flat CDP connection over the browser endpoint: send(method, params, sessionId) and wait for events. */
async function cdp(endpoint) {
    const { webSocketDebuggerUrl } = await (await fetch(`${endpoint}/json/version`)).json();
    const ws = new WebSocket(webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    let id = 0;
    const pending = new Map(), listeners = new Set();
    ws.onmessage = (m) => {
        const msg = JSON.parse(m.data);
        if (msg.id && pending.has(msg.id)) {
            const { r, j } = pending.get(msg.id); pending.delete(msg.id);
            msg.error ? j(new Error(`${msg.error.message} ${msg.error.data ?? ""}`)) : r(msg.result);
        } else for (const l of listeners) l(msg);
    };
    const send = (method, params = {}, sessionId) => new Promise((r, j) => { const i = ++id; pending.set(i, { r, j }); ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) })); });
    const once = (pred, ms = 15000) => new Promise((r, j) => {
        const t = setTimeout(() => { listeners.delete(l); j(new Error("CDP event timed out")); }, ms);
        const l = (m) => { if (pred(m)) { clearTimeout(t); listeners.delete(l); r(m); } };
        listeners.add(l);
    });
    return { send, once, close: () => ws.close() };
}

/** Evaluate `expr` (an async expression) in a CDP session and return its value; throws the page's exception. */
async function evaluate(c, sessionId, expr) {
    const r = await c.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
}

/** The functions every measuring worker holds: the spec's pipeline, a bare decode, and the generator. */
const WORKER_LIB = `
globalThis.__thumb = async (url, w, h, keep) => {
    const t0 = performance.now();
    const blob = await (await fetch(url)).blob();
    const t1 = performance.now();
    const s = ${THUMB_SIDE} / Math.max(w, h);
    const rw = Math.max(1, Math.round(w * s)), rh = Math.max(1, Math.round(h * s));
    const bm = await createImageBitmap(blob, { resizeWidth: rw, resizeHeight: rh, resizeQuality: "medium" });
    const t2 = performance.now();
    const c = new OffscreenCanvas(rw, rh);
    c.getContext("2d").drawImage(bm, 0, 0);
    bm.close();
    const bytes = {}, encodeMs = {};
    for (const q of [0.8, 0.6, 0.4]) {
        const e0 = performance.now();
        const b = await c.convertToBlob({ type: "image/webp", quality: q });
        encodeMs[q] = performance.now() - e0;
        bytes[q] = b.size;
        if (keep && q === 0.8) await fetch(keep, { method: "PUT", body: b });
    }
    return { fileBytes: blob.size, fetchMs: t1 - t0, decodeMs: t2 - t1, encodeMs, bytes, tw: rw, th: rh };
};
globalThis.__decode = async (url, w, h, resize) => {
    const blob = await (await fetch(url)).blob();
    await new Promise((r) => setTimeout(r, 300));   // the fetch's own allocation settles before the window opens
    const t0 = performance.now();
    const s = ${THUMB_SIDE} / Math.max(w, h);
    const opts = resize ? { resizeWidth: Math.max(1, Math.round(w * s)), resizeHeight: Math.max(1, Math.round(h * s)), resizeQuality: "medium" } : {};
    const bm = await createImageBitmap(blob, opts);
    const ms = performance.now() - t0;
    const out = { ms, bw: bm.width, bh: bm.height, fileBytes: blob.size };
    bm.close();
    return out;
};
globalThis.__generate = async (src, put, w, h, noise, quality) => {
    const bm = await createImageBitmap(await (await fetch(src)).blob());
    const c = new OffscreenCanvas(w, h), g = c.getContext("2d");
    g.drawImage(bm, 0, 0, w, h);
    bm.close();
    if (noise > 0) {
        const band = 512;
        for (let y = 0; y < h; y += band) {
            const rows = Math.min(band, h - y), d = g.getImageData(0, y, w, rows), p = d.data;
            let seed = (y + 1) * 2654435761 >>> 0;
            for (let i = 0; i < p.length; i += 4) {
                seed = (seed * 1664525 + 1013904223) >>> 0;
                const n = ((seed >>> 24) - 128) * noise / 128;
                p[i] += n; p[i + 1] += n; p[i + 2] += n;
            }
            g.putImageData(d, 0, y);
        }
    }
    const b = await c.convertToBlob({ type: "image/jpeg", quality });
    await fetch(put, { method: "PUT", body: b });
    return b.size;
};
"ready"`;

/**
 * The extension, its offscreen document, and a fresh worker in it on each `fresh()`: the worker the spec names
 * (image-worker.js, the document's own image worker script), with WORKER_LIB evaluated in it.
 */
async function offscreenWorker(ext) {
    await ext.sw.evaluate(async () => {
        if (!(await chrome.offscreen.hasDocument())) await chrome.offscreen.createDocument({ url: "offscreen.html", reasons: ["WORKERS"], justification: "thumbnail measurement" });
    });
    const c = await cdp(ext.cdpEndpoint);
    const { targetInfos } = await c.send("Target.getTargets");
    const doc = targetInfos.find((t) => t.url.endsWith("/offscreen.html"));
    if (!doc) throw new Error(`no offscreen document among ${targetInfos.map((t) => `${t.type} ${t.url}`).join(", ")}`);
    const { sessionId: docSession } = await c.send("Target.attachToTarget", { targetId: doc.targetId, flatten: true });
    await c.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, docSession);
    let worker = null;
    const fresh = async () => {
        const attached = c.once((m) => m.method === "Target.attachedToTarget" && m.params.targetInfo.type === "worker" && m.sessionId === docSession);
        await evaluate(c, docSession, `(() => { globalThis.__w?.terminate(); globalThis.__w = new Worker(chrome.runtime.getURL("image-worker.js")); return true; })()`);
        worker = (await attached).params.sessionId;
        await evaluate(c, worker, WORKER_LIB);
        await new Promise((r) => setTimeout(r, 500));   // the new worker's start-up settles before anything is read
        return worker;
    };
    const run = (expr) => evaluate(c, worker, expr);
    const version = await c.send("Browser.getVersion");
    return { c, fresh, run, version };
}

// --- the renderer's memory, read from outside ---

/** Resident bytes of each process of the browser, by pid, from ps. */
function rssByPid(pids) {
    const out = execFileSync("ps", ["-o", "pid=,rss=", "-p", pids.join(",")], { encoding: "utf8" });
    const m = new Map();
    for (const line of out.trim().split("\n")) { const [pid, kb] = line.trim().split(/\s+/).map(Number); m.set(pid, kb * 1024); }
    return m;
}

/** The pids of every process of the browser, and each one's type (CDP SystemInfo). */
async function rendererPids(c) {
    const { processInfo } = await c.send("SystemInfo.getProcessInfo");
    return { all: processInfo.map((p) => p.id), types: new Map(processInfo.map((p) => [p.id, p.type])) };
}

/**
 * Run `fn` while sampling every browser process's resident memory; return `fn`'s value with the largest rise of any
 * one process above its level just before (the renderer the worker runs in), and the pid it was seen in.
 */
async function withPeak(c, fn) {
    const { all, types } = await rendererPids(c);
    const base = rssByPid(all);
    const peak = new Map(base);
    let on = true;
    const loop = (async () => {
        while (on) {
            try { for (const [pid, b] of rssByPid(all)) if (b > (peak.get(pid) ?? 0)) peak.set(pid, b); } catch { /* a process left */ }
            await new Promise((r) => setTimeout(r, SAMPLE_MS));
        }
    })();
    const value = await fn();
    await new Promise((r) => setTimeout(r, 100));
    on = false; await loop;
    let rise = 0, pid = null;
    for (const [p, b] of peak) { const d = b - (base.get(p) ?? b); if (d > rise) { rise = d; pid = p; } }
    return { value, riseBytes: rise, pid, process: types.get(pid) ?? null };
}

// --- the three measurements ---

const corpus = JSON.parse(readFileSync(join(HERE, "corpus.json"), "utf8"));
const plots = existsSync(join(CACHE, "plots")) ? readdirSync(join(CACHE, "plots")).filter((f) => f.endsWith(".png")).sort() : [];
/** Width and height of a PNG from its IHDR. */
const pngSize = (f) => { const b = readFileSync(f); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };

const { srv, base } = await serve();
const ext = await launchExtension({ sidePanel: true });
mkdirSync(DATA, { recursive: true });
mkdirSync(join(CACHE, "webp"), { recursive: true });
try {
    const ow = await offscreenWorker(ext);
    writeFileSync(join(DATA, "env.json"), JSON.stringify({ browser: ow.version.product, platform: `${os.platform()} ${os.arch()}`, cpu: os.cpus()[0]?.model, memoryGB: Math.round(os.totalmem() / 2 ** 30), date: new Date().toISOString().slice(0, 10), reps: REPS }, null, 1) + "\n");

    // (a) WebP bytes at 160 px, every corpus image, on one worker as a busy runtime would use it.
    await ow.fresh();
    const sizes = [];
    const items = [
        ...corpus.map((e) => ({ id: e.id, kind: e.kind, path: `${e.sha256}/img.jpg`, w: e.width, h: e.height })),
        ...plots.map((f) => { const [w, h] = pngSize(join(CACHE, "plots", f)); return { id: f.replace(/\.png$/, ""), kind: "plot", path: `plots/${f}`, w, h }; }),
    ];
    for (const it of items) {
        const r = await ow.run(`__thumb(${JSON.stringify(`${base}/${it.path}`)}, ${it.w}, ${it.h}, ${JSON.stringify(`${base}/gen/thumb-${it.id}.jpg`)})`);
        const chosen = [0.8, 0.6, 0.4].find((q) => r.bytes[q] <= THUMB_MAX_BYTES) ?? null;
        sizes.push({ id: it.id, kind: it.kind, width: it.w, height: it.h, ...r, chosen });
        console.log(`(a) ${it.id}: ${r.bytes[0.8]} B at 0.8, decode ${r.decodeMs.toFixed(0)} ms`);
    }
    writeFileSync(join(DATA, "sizes.jsonl"), sizes.map((r) => JSON.stringify(r)).join("\n") + "\n");

    // The large JPEGs, generated once from the first colour photograph. The 20 MiB one is noise-heavy at 24 MP.
    const src = `${base}/${corpus[0].sha256}/img.jpg`;
    const big = [
        { name: "mp12", w: 4000, h: 3000, noise: 12, q: 0.9 },
        { name: "mp24", w: 6000, h: 4000, noise: 12, q: 0.9 },
        { name: "mp40", w: 7746, h: 5164, noise: 12, q: 0.9 },
        { name: "mp48", w: 8000, h: 6000, noise: 12, q: 0.9 },
        { name: "mp108", w: 12000, h: 9000, noise: 12, q: 0.9 },
        { name: "mib20", w: 6000, h: 4000, noise: 80, q: 0.98 },
    ];
    for (const b of big) {
        const f = join(GEN, `${b.name}.jpg`);
        if (!existsSync(f)) { await ow.fresh(); await ow.run(`__generate(${JSON.stringify(src)}, ${JSON.stringify(`${base}/gen/${b.name}.jpg`)}, ${b.w}, ${b.h}, ${b.noise}, ${b.q})`); }
        b.bytes = readFileSync(f).length;
        console.log(`generated ${b.name}: ${b.w}x${b.h}, ${(b.bytes / 2 ** 20).toFixed(1)} MiB`);
    }
    const byName = Object.fromEntries(big.map((b) => [b.name, b]));

    // (b) the spec's whole step for the 20 MiB and the 40 MP file: the first on a fresh worker (cold), then warm.
    const timing = [];
    for (const name of ["mib20", "mp40"]) {
        const b = byName[name];
        for (let rep = 0; rep < REPS; rep++) {
            await ow.fresh();
            for (const phase of ["cold", "warm"]) {
                const r = await ow.run(`__thumb(${JSON.stringify(`${base}/gen/${name}.jpg`)}, ${b.w}, ${b.h}, null)`);
                timing.push({ file: name, width: b.w, height: b.h, fileBytes: b.bytes, rep, phase, fetchMs: r.fetchMs, decodeMs: r.decodeMs, encodeMs: r.encodeMs[0.8], bytes: r.bytes[0.8] });
            }
        }
        console.log(`(b) ${name}: done`);
    }
    writeFileSync(join(DATA, "timing.jsonl"), timing.map((r) => JSON.stringify(r)).join("\n") + "\n");

    // (c) peak memory of the decode alone, with and without resizeWidth, each on a fresh worker.
    const memory = [];
    for (const name of ["mp12", "mp24", "mp48", "mp108"]) {
        const b = byName[name];
        for (let rep = 0; rep < REPS; rep++) {
            for (const resize of [true, false]) {
                await ow.fresh();
                const { value, riseBytes, pid, process } = await withPeak(ow.c, () => ow.run(`__decode(${JSON.stringify(`${base}/gen/${name}.jpg`)}, ${b.w}, ${b.h}, ${resize})`));
                memory.push({ file: name, megapixels: (b.w * b.h) / 1e6, width: b.w, height: b.h, fileBytes: b.bytes, resize, rep, ms: value.ms, bitmap: `${value.bw}x${value.bh}`, riseBytes, rgbaBytes: b.w * b.h * 4, pid, process });
            }
        }
        console.log(`(c) ${name}: done`);
    }
    writeFileSync(join(DATA, "memory.jsonl"), memory.map((r) => JSON.stringify(r)).join("\n") + "\n");
    ow.c.close();
} finally {
    await ext.close();
    srv.close();
}
