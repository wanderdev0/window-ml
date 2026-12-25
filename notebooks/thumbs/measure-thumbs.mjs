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

import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import os from "node:os";
import { BIG_JPEGS, CACHE, DATA, HERE, generateJpegs, launchExtension, offscreenWorker, serve, withPeak } from "./harness.mjs";

/** The spec's bounds: the longest side of a thumbnail and the byte cap it is stepped down to. */
const THUMB_SIDE = 160, THUMB_MAX_BYTES = 48 * 1024;
/** Repeats for each timing and each memory condition. */
const REPS = Number(process.env.REPS || 5);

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
    const ow = await offscreenWorker(ext, THUMB_SIDE);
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
    const big = await generateJpegs(ow, base, `${base}/${corpus[0].sha256}/img.jpg`, BIG_JPEGS);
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
