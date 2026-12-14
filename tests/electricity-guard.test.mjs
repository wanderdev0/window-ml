// One place turns energy into money: src/spend/electricity-price.ts (docs/spec/DYNAMIC_ELECTRICITY.md). This scans the
// extension's sources, the bench's harness and the notebooks' JavaScript for a second copy of the formula: the joules
// per kWh, a watt-hours-to-kWh divide multiplied by a rate, a rate read without the module, and a "price is set" test of
// its own.
//
// What the scan cannot see: Python (notebooks/bench/make-secrets-section.py holds its own EUR_PER_KWH, the bench lane's
// to move); tests/*.test.mjs, scripts/ and mobile/, which are not scanned; a conversion spelled another way (`* 0.001`,
// `/ 1e3`, kWh computed on one line and priced on another, a constant under another name); and code built at run time.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const MODULE = "src/spend/electricity-price.ts";
const SCANNED = [["src", /\.(ts|tsx|mjs|js)$/], ["tests/e2e/bench", /\.(mjs|js|ts|tsx)$/], ["notebooks", /\.mjs$/]];

/** Every scanned file, repo-relative, with its text. */
function files() {
    const out = [];
    const walk = (dir, ext) => {
        for (const e of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
            const rel = path.posix.join(dir, e.name);
            if (e.isDirectory()) { if (e.name !== "node_modules") walk(rel, ext); } else if (ext.test(e.name) && !/\.gen\.ts$/.test(e.name)) out.push([rel, readFileSync(path.join(ROOT, rel), "utf8")]);
        }
    };
    for (const [dir, ext] of SCANNED) walk(dir, ext);
    return out;
}

/** The lines of `text` matching `re`, as `file:line: text`. */
const hits = (file, text, re) => text.split("\n").flatMap((l, i) => (re.test(l) ? [`${file}:${i + 1}: ${l.trim()}`] : []));

const ALL = files();

// --- the formula lives in one module ---

test("the scan reaches the module and the bench's callers, so an empty result means something", () => {
    const names = ALL.map(([f]) => f);
    for (const f of [MODULE, "src/spend/energy.ts", "tests/e2e/bench/spend-predict.mjs", "tests/e2e/bench/electricity.mjs"]) assert.ok(names.includes(f), f);
});

test("the joules in a kWh are named only in the module", () => {
    const found = ALL.filter(([f]) => f !== MODULE).flatMap(([f, t]) => hits(f, t, /\bJ_PER_KWH\b|\b3\.6e6\b/));
    assert.deepEqual(found, []);
});

test("no file outside the module divides watt-hours by 1000 and multiplies by a rate", () => {
    const re = /\/\s*1000\)?\s*\*\s*[\w.]*([Rr]ate|[Pp]er[Kk]wh)\b|\b[\w.]*([Rr]ate|[Pp]er[Kk]wh)\s*\*\s*\(?[\w.]*\s*\/\s*1000\b/;
    assert.deepEqual(ALL.filter(([f]) => f !== MODULE).flatMap(([f, t]) => hits(f, t, re)), []);
});

test("a file that reads the rate at a moment takes it from the module", () => {
    const strays = ALL.filter(([f, t]) => f !== MODULE && /\b(rateAt|isOffPeak)\s*\(/.test(t) && !/from\s+["'][^"']*\/electricity-price(\.ts)?["']/.test(t));
    assert.deepEqual(strays.map(([f]) => f), []);
});

test("whether an electricity price is set is the module's one test, never a comparison of its own", () => {
    assert.deepEqual(ALL.filter(([f]) => f !== MODULE).flatMap(([f, t]) => hits(f, t, /electricityPerKwh\s*\)?\s*>\s*0/)), []);
});
