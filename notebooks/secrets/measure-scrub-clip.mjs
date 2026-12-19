// measure-scrub-clip.mjs — what a worker clip pays to scrub, before and after the clip-before-scrub fix: today's
// whole-text scrub (`scrubAll`, what forModel runs) against `scrubClip`, which reads only a window of N + W characters
// around its cut (src/secret-registry.ts). Text sizes up to OUTPUT_CEILING's 32M, 1/10/50 registered values of 24 and
// 512 characters, a 12000-character clip at the head and at the tail.
//
//     node --import tsx notebooks/secrets/measure-scrub-clip.mjs     (writes data/scrub-clip/scrub-clip.json)
//
// Seeded, generated values only. Node on one machine, not the extension's worker. Run it alone: timings share the CPU.

import { mkdirSync, writeFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { registrySubs, scrubAll, scrubClip, margin } from "../../src/secret-registry.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const SIZES = [12_000, 1_000_000, 8_000_000, 32_000_000];
const VALUES = [1, 10, 50];
const LENGTHS = [24, 512];
const CLIP = 12_000;
const REPEATS = 5;

/** A seeded generator (mulberry32). */
function rng(seed) {
    let a = seed >>> 0;
    return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const R = rng(2435);
const draw = (n, abc) => { let s = ""; for (let i = 0; i < n; i++) s += abc[Math.floor(R() * abc.length)]; return s; };
const PROSE = "the quick brown fox jumps over a lazy dog while logs print status lines 0123456789 ";
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** A text of `n` units: repeated prose, or a 64 KiB base64-like block repeated. */
function textOf(kind, n) {
    const unit = kind === "prose" ? PROSE : draw(1 << 16, B64 + "\n ");
    return unit.repeat(Math.ceil(n / unit.length)).slice(0, n);
}
const secrets = [{ find: "sk-config-key-0123456789abcdef", put: "[api key]" }, { find: "http://192.168.1.20:3000", put: "[server]" }];
/** The median of `REPEATS` timings of `f`, in milliseconds. */
function time(f) {
    const ts = [];
    for (let r = 0; r < REPEATS; r++) { const t = process.hrtime.bigint(); f(); ts.push(Number(process.hrtime.bigint() - t) / 1e6); }
    ts.sort((a, b) => a - b);
    return ts[Math.floor(REPEATS / 2)];
}

const out = { cpu: cpus()[0]?.model ?? "unknown", node: process.version, clip: CLIP, repeats: REPEATS, loadBefore: loadavg(), rows: [] };
for (const kind of ["prose", "base64"]) for (const size of SIZES) {
    const text = textOf(kind, size);
    for (const len of LENGTHS) for (const k of VALUES) {
        const subs = registrySubs(Array.from({ length: k }, (_, i) => ({ name: `SECRET_${i}`, value: `v${i}-${draw(len - String(i).length - 2, B64)}` })));
        const W = margin(subs, secrets) - 1;
        const whole = time(() => scrubAll(text, secrets, subs, true));
        const head = time(() => scrubClip(text, CLIP, "head", secrets, subs, true));
        const tail = time(() => scrubClip(text, CLIP, "tail", secrets, subs, true));
        const read = scrubClip(text, CLIP, "head", secrets, subs, true).read;
        out.rows.push({ kind, size, valueLength: len, values: k, W, window: read[1] - read[0], wholeMs: whole, headMs: head, tailMs: tail });
        console.log(kind, size, len, k, whole.toFixed(2), head.toFixed(3), tail.toFixed(3));
    }
}
out.loadAfter = loadavg();
mkdirSync(join(HERE, "data", "scrub-clip"), { recursive: true });
writeFileSync(join(HERE, "data", "scrub-clip", "scrub-clip.json"), JSON.stringify(out, null, 2) + "\n");
