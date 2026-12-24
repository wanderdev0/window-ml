// measure-reply-images.mjs — the figures for `files.image` (a picture inside a reply): longest side 1024 px, at most
// 512 KiB of WebP, never enlarged, decoded and encoded as the thumbnail step is (src/session/thumb-draw.ts), measured
// in the BUILT extension's offscreen document through harness.mjs, the harness measure-thumbs.mjs uses.
//
// Run with `node --import tsx notebooks/thumbs/measure-reply-images.mjs <part>` after `node build.mjs`,
// `fetch-corpus.mjs`, `make-plots.py` and `make-reply-inputs.py`, through test-slot (`--kind batch`), one job a part:
// - gen: the 20 MiB and 40 MP JPEGs, unless the cache already has them;
// - sizes: data/reply-sizes.jsonl, the WebP bytes at each quality for every photograph, plot, text and noise image;
// - timing: data/reply-timing.jsonl, decode, draw and encode time for the large files, cold and warm;
// - memory: data/reply-memory.jsonl, the renderer's peak memory rise during the decode.
// Each part also writes data/reply-env.json. Each row carries the machine's one-minute load average.

import { mkdirSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import os from "node:os";
import { BIG_JPEGS, CACHE, DATA, HERE, generateJpegs, launchExtension, offscreenWorker, serve, withPeak } from "./harness.mjs";

/** The spec draft's bounds for a picture in a reply. */
const SIDE = 1024, MAX_BYTES = 512 * 1024;
const QUALITIES = [0.8, 0.6, 0.4];
const REPS = Number(process.env.REPS || 5);
const PART = process.argv[2];
if (!["gen", "sizes", "timing", "memory"].includes(PART)) throw new Error("part: gen | sizes | timing | memory");

const corpus = JSON.parse(readFileSync(join(HERE, "corpus.json"), "utf8"));
/** Width and height of a PNG from its IHDR. */
const pngSize = (f) => { const b = readFileSync(f); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
/** The one-minute load average, rounded. */
const load = () => Math.round(os.loadavg()[0] * 100) / 100;
const writeRows = (name, rows) => writeFileSync(join(DATA, name), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");

const { srv, base } = await serve();
const ext = await launchExtension({ sidePanel: true });
mkdirSync(DATA, { recursive: true });
try {
    const ow = await offscreenWorker(ext, SIDE);
    writeFileSync(join(DATA, "reply-env.json"), JSON.stringify({ browser: ow.version.product, platform: `${os.platform()} ${os.arch()}`, cpu: os.cpus()[0]?.model, memoryGB: Math.round(os.totalmem() / 2 ** 30), date: new Date().toISOString().slice(0, 10), reps: REPS }, null, 2) + "\n");

    const jpegs = await generateJpegs(ow, base, `${base}/${corpus[0].sha256}/img.jpg`, BIG_JPEGS.filter((b) => b.name === "mib20" || b.name === "mp40"));
    if (PART !== "gen") {
        const inputs = JSON.parse(readFileSync(join(DATA, "reply-inputs.json"), "utf8"));
        const made = inputs.map((r) => ({ id: r.name.replace(/\.\w+$/, ""), kind: r.kind, path: `reply/${r.name}`, w: r.width, h: r.height, frames: r.frames }));
        const large = [
            ...jpegs.map((b) => ({ id: `jpeg-${b.name}`, kind: "jpeg", path: `gen/${b.name}.jpg`, w: b.w, h: b.h, frames: 1 })),
            ...made.filter((m) => m.kind !== "noise" && !m.id.startsWith("text-1024")),
            ...made.filter((m) => m.kind === "noise"),
        ];
        const call = (fn, it, last) => `${fn}(${JSON.stringify(`${base}/${it.path}`)}, ${it.w}, ${it.h}, ${last})`;
        /** A `__thumb` result with the quality the step would send and the time the step would have taken. */
        const step = (r) => {
            const chosen = QUALITIES.find((q) => r.bytes[q] <= MAX_BYTES) ?? null;
            const tried = chosen === null ? QUALITIES : QUALITIES.slice(0, QUALITIES.indexOf(chosen) + 1);
            const encodeStepMs = tried.reduce((a, q) => a + r.encodeMs[q], 0);
            return { ...r, chosen, encodeStepMs, totalMs: r.decodeMs + r.drawMs + encodeStepMs };
        };

        if (PART === "sizes") {
            const plots = readdirSync(join(CACHE, "plots")).filter((f) => f.endsWith(".png")).sort();
            const items = [
                ...corpus.map((e) => ({ id: e.id, kind: e.kind, path: `${e.sha256}/img.jpg`, w: e.width, h: e.height, frames: 1 })),
                ...plots.map((f) => { const [w, h] = pngSize(join(CACHE, "plots", f)); return { id: f.replace(/\.png$/, ""), kind: "plot", path: `plots/${f}`, w, h, frames: 1 }; }),
                ...large,
                ...made.filter((m) => m.id.startsWith("text-1024")),
            ];
            await ow.fresh();
            const rows = [];
            for (const it of items) {
                const r = step(await ow.run(call("__thumb", it, "null")));
                rows.push({ id: it.id, kind: it.kind, width: it.w, height: it.h, frames: it.frames, load: load(), ...r });
                console.log(`${it.id}: ${QUALITIES.map((q) => r.bytes[q]).join("/")} B, ${r.totalMs.toFixed(0)} ms`);
            }
            writeRows("reply-sizes.jsonl", rows);
        }
        if (PART === "timing") {
            const rows = [];
            for (const it of large) {
                for (let rep = 0; rep < REPS; rep++) {
                    await ow.fresh();
                    for (const phase of ["cold", "warm"]) {
                        const r = step(await ow.run(call("__thumb", it, "null")));
                        rows.push({ id: it.id, kind: it.kind, width: it.w, height: it.h, frames: it.frames, rep, phase, load: load(), ...r });
                    }
                }
                console.log(`${it.id}: done`);
                writeRows("reply-timing.jsonl", rows);
            }
        }
        if (PART === "memory") {
            const rows = [];
            for (const it of large.filter((i) => i.kind !== "noise" && i.kind !== "text")) {
                for (let rep = 0; rep < REPS; rep++) {
                    await ow.fresh();
                    const { value, riseBytes, process } = await withPeak(ow.c, () => ow.run(call("__decode", it, "true")));
                    rows.push({ id: it.id, kind: it.kind, width: it.w, height: it.h, frames: it.frames, fileBytes: value.fileBytes, rep, ms: value.ms, bitmap: `${value.bw}x${value.bh}`, riseBytes, process, load: load() });
                }
                console.log(`${it.id}: done`);
                writeRows("reply-memory.jsonl", rows);
            }
        }
    }
    ow.c.close();
} finally {
    await ext.close();
    srv.close();
}
