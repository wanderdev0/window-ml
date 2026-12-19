#!/usr/bin/env node
// bench-scrub-scan.mjs — times the scrub a masked read pays (maskSource: the model's text and the person's key) over a
// large text, as the number of registered secrets grows. Every value is GENERATED here and none is printed.
//
//   node scripts/test-slot.mjs run --kind batch --max-time 10 -- node --import tsx scripts/bench-scrub-scan.mjs [--mb 8] [--n 1,10,50,200] [--reps 5]
//
// Two columns: `two scans` is the shape before the shared scan (scrubAll for the model, then scrubRegistry for the
// person, as forModel + forPerson ran), `one scan` is scrubBoth. Each row also checks the two give the same output, and
// exits 1 if they do not. Prints median milliseconds over --reps runs.

import { randomBytes } from "node:crypto";
import { registrySubs, scrubAll, scrubBoth, scrubRegistry } from "../src/secret-registry.ts";

const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const MB = Number(arg("mb", "8"));
const NS = arg("n", "1,10,50,200").split(",").map(Number);
const REPS = Number(arg("reps", "5"));

const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
/** A random alphanumeric string of length n. */
const rand = (n) => [...randomBytes(n)].map((b) => ALNUM[b % ALNUM.length]).join("");

/** A prose-like filler of about `bytes` characters: lowercase words and spaces, newlines every ~80 characters. */
function filler(bytes) {
    const words = Array.from({ length: 2000 }, () => rand(2 + (randomBytes(1)[0] % 8)).toLowerCase());
    const parts = [];
    let len = 0, line = 0;
    while (len < bytes) {
        const w = words[randomBytes(1)[0] * 7 % words.length];
        const sep = (line += w.length + 1) > 80 ? (line = 0, "\n") : " ";
        parts.push(w, sep);
        len += w.length + 1;
    }
    return parts.join("");
}

const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
const time = (f) => { const t = performance.now(); const r = f(); return [performance.now() - t, r]; };

const base = filler(MB * 1024 * 1024);
const secrets = [{ find: `https://${rand(12).toLowerCase()}.example`, put: "[server]", ci: true }, { find: `sk-${rand(40)}`, put: "[api key]" }];
console.log(`text ${(base.length / 1048576).toFixed(1)} MB, ${REPS} reps, median ms`);
console.log("N\tforms\thits\ttwo scans\tone scan\tratio");
for (const n of NS) {
    const entries = Array.from({ length: n }, (_, i) => ({ name: `GEN_${i}`, value: rand(24 + (i % 17)) }));
    const subs = registrySubs(entries);
    // About one hit per entry, at random places, so the merge and the writer are exercised too.
    let text = base;
    for (const e of entries) { const at = randomBytes(4).readUInt32LE() % text.length; text = text.slice(0, at) + e.value + text.slice(at); }
    const two = [], one = [];
    let same = true;
    for (let r = 0; r < REPS; r++) {
        const [tTwo, before] = time(() => ({ model: scrubAll(text, secrets, subs), person: scrubRegistry(text, subs) }));
        const [tOne, after] = time(() => scrubBoth(text, secrets, subs));
        two.push(tTwo); one.push(tOne);
        same &&= JSON.stringify(before) === JSON.stringify(after);
    }
    const hits = Object.values(scrubRegistry(text, subs).counts).reduce((a, b) => a + b, 0);
    console.log(`${n}\t${subs.length}\t${hits}\t${median(two).toFixed(0)}\t${median(one).toFixed(0)}\t${(median(two) / median(one)).toFixed(2)}${same ? "" : "\tDIFFERS"}`);
    if (!same) process.exitCode = 1;
}
