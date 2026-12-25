// harness.mjs — what the two measuring scripts here (measure-thumbs.mjs, measure-reply-images.mjs) share: the file
// server, the CDP connection, a worker in the BUILT extension's offscreen document with the measured calls in it, the
// memory sampler and the generator of the large JPEGs. `offscreenWorker(ext, side)` takes the longest side to draw at.

import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchExtension } from "../../tests/e2e/harness.mjs";

export { launchExtension };
export const HERE = dirname(fileURLToPath(import.meta.url));
export const CACHE = join(HERE, "..", "..", "tests", "e2e", "artifacts", "thumb-corpus");
export const GEN = join(CACHE, "gen");
export const DATA = join(HERE, "data");
/** How often the renderer's resident memory is read while a decode runs. */
const SAMPLE_MS = 10;

// --- a file server the worker fetches the images from, and writes the generated ones to ---

/** Serve CACHE read-only on GET and accept PUT /gen/<name>.jpg; resolves to the base URL. */
export function serve() {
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
        res.setHeader("content-type", f.endsWith(".png") ? "image/png" : f.endsWith(".gif") ? "image/gif" : "image/jpeg");
        res.end(readFileSync(f));
    });
    return new Promise((r) => srv.listen(0, "127.0.0.1", () => r({ srv, base: `http://127.0.0.1:${srv.address().port}` })));
}

// --- CDP: the browser's own endpoint, the offscreen document, and the worker it starts ---

/** A flat CDP connection over the browser endpoint: send(method, params, sessionId) and wait for events. */
export async function cdp(endpoint) {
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
export async function evaluate(c, sessionId, expr) {
    const r = await c.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
}

/** The functions every measuring worker holds: the spec's pipeline, a bare decode, and the generator. */
const workerLib = (side) => `
globalThis.__thumb = async (url, w, h, keep) => {
    const t0 = performance.now();
    const blob = await (await fetch(url)).blob();
    const t1 = performance.now();
    const s = Math.min(1, ${side} / Math.max(w, h));
    const rw = Math.max(1, Math.round(w * s)), rh = Math.max(1, Math.round(h * s));
    const bm = await createImageBitmap(blob, { resizeWidth: rw, resizeHeight: rh, resizeQuality: "medium" });
    const t2 = performance.now();
    const c = new OffscreenCanvas(rw, rh);
    c.getContext("2d").drawImage(bm, 0, 0);
    bm.close();
    const t3 = performance.now();
    const bytes = {}, encodeMs = {};
    for (const q of [0.8, 0.6, 0.4]) {
        const e0 = performance.now();
        const b = await c.convertToBlob({ type: "image/webp", quality: q });
        encodeMs[q] = performance.now() - e0;
        bytes[q] = b.size;
        if (keep && q === 0.8) await fetch(keep, { method: "PUT", body: b });
    }
    return { fileBytes: blob.size, fetchMs: t1 - t0, decodeMs: t2 - t1, drawMs: t3 - t2, encodeMs, bytes, tw: rw, th: rh };
};
globalThis.__decode = async (url, w, h, resize) => {
    const blob = await (await fetch(url)).blob();
    await new Promise((r) => setTimeout(r, 300));   // the fetch's own allocation settles before the window opens
    const t0 = performance.now();
    const s = Math.min(1, ${side} / Math.max(w, h));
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
 * (image-worker.js, the document's own image worker script), with workerLib(side) evaluated in it.
 */
export async function offscreenWorker(ext, side) {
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
        await evaluate(c, worker, workerLib(side));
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
export async function withPeak(c, fn) {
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

// --- the large JPEGs ---

/** The large JPEGs' recipes: size, noise added to one corpus photograph, JPEG quality. */
export const BIG_JPEGS = [
    { name: "mp12", w: 4000, h: 3000, noise: 12, q: 0.9 },
    { name: "mp24", w: 6000, h: 4000, noise: 12, q: 0.9 },
    { name: "mp40", w: 7746, h: 5164, noise: 12, q: 0.9 },
    { name: "mp48", w: 8000, h: 6000, noise: 12, q: 0.9 },
    { name: "mp108", w: 12000, h: 9000, noise: 12, q: 0.9 },
    { name: "mib20", w: 6000, h: 4000, noise: 80, q: 0.98 },
];

/** Generate each of `list` into GEN unless it is there, from the photograph at `src`; sets each one's `bytes`. */
export async function generateJpegs(ow, base, src, list) {
    for (const b of list) {
        const f = join(GEN, `${b.name}.jpg`);
        if (!existsSync(f)) { await ow.fresh(); await ow.run(`__generate(${JSON.stringify(src)}, ${JSON.stringify(`${base}/gen/${b.name}.jpg`)}, ${b.w}, ${b.h}, ${b.noise}, ${b.q})`); }
        b.bytes = readFileSync(f).length;
        console.log(`generated ${b.name}: ${b.w}x${b.h}, ${(b.bytes / 2 ** 20).toFixed(1)} MiB`);
    }
    return list;
}
