// scripts/find-clones.mjs on small fixture trees: what counts as one clone group, what its score rewards, and what
// the near-miss pass pairs. Each fixture is written to a fresh temporary folder (not a git checkout, so the tool
// reads every file there) and the tool's --json output is read back.
import { test } from "node:test";
import assert from "node:assert";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TOOL = path.resolve(import.meta.dirname, "../scripts/find-clones.mjs");

/** Run the tool over a tree of {relative path: source} and return its JSON report. */
function scan(files, ...flags) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "find-clones-"));
    try {
        for (const [rel, text] of Object.entries(files)) {
            fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
            fs.writeFileSync(path.join(dir, rel), text);
        }
        const out = execFileSync(process.execPath, [TOOL, "--json", "--top", "1000", "--top-near", "1000", ...flags, dir], { cwd: dir, encoding: "utf8" });
        return JSON.parse(out);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

const BODY = (v, f) => `
export function ${f}(items: number[], limit: number): number[] {
    const out: number[] = [];
    for (const ${v} of items) {
        if (${v} < 0) continue;
        if (out.length >= limit) break;
        out.push(${v} * 2 + 1);
    }
    out.sort((a, b) => a - b);
    return out;
}
`;

// --- grouping ---

test("a function copied into another file with its names changed is ONE renamed group of two", () => {
    const r = scan({ "a.ts": BODY("x", "first"), "b.ts": BODY("y", "second") }, "--min-tokens", "30");
    const g = r.groups.filter((g) => g.at.length === 2 && g.at.some((a) => a.file.endsWith("a.ts")) && g.at.some((a) => a.file.endsWith("b.ts")));
    assert.strictEqual(g.length, 1, JSON.stringify(r.groups));
    assert.strictEqual(g[0].kind, "renamed");
    assert.ok(g[0].params >= 1);
});

test("an unchanged copy is exact with no parameters", () => {
    const r = scan({ "a.ts": BODY("x", "same"), "b.ts": BODY("x", "same") }, "--min-tokens", "30");
    assert.ok(r.groups.some((g) => g.kind === "exact" && g.params === 0 && g.instances === 2));
});

test("the sub-blocks of a reported copy are not reported again (maximality)", () => {
    const r = scan({ "a.ts": BODY("x", "first"), "b.ts": BODY("y", "second") }, "--min-tokens", "10");
    const pairs = r.groups.filter((g) => g.instances === 2);
    assert.strictEqual(pairs.length, 1, `expected only the outermost group, got ${JSON.stringify(pairs.map((g) => g.label))}`);
});

test("a run of statements shared inside two different functions is found", () => {
    const shared = `
        const rc = cells.map((c) => ({ r: Math.floor((c - 1) / cols), c: (c - 1) % cols }));
        const minR = Math.min(...rc.map((p) => p.r)), maxR = Math.max(...rc.map((p) => p.r));
        const minC = Math.min(...rc.map((p) => p.c)), maxC = Math.max(...rc.map((p) => p.c));`;
    const r = scan({
        "a.ts": `export function f(cells: number[], cols: number) {${shared}\n    return maxR - minR + maxC - minC;\n}\n`,
        "b.ts": `export function g(cells: number[], cols: number, w: number) {\n    if (!w) return null;${shared}\n    return { minR, maxR, minC, maxC, w };\n}\n`,
    }, "--min-tokens", "30");
    assert.ok(r.groups.some((g) => g.label === "run" && g.kind === "exact" && g.instances === 2), JSON.stringify(r.groups));
});

// --- scoring ---

test("a shape coincidence that needs a parameter per value scores a small fraction of a real copy's score", () => {
    // Two object literals of the same shape and nothing else in common: every value is a parameter.
    const obj = (k) => `export const ${k} = { alpha: ${k}1, beta: "${k}2", gamma: ${k}3, delta: "${k}4", eps: ${k}5, zeta: "${k}6" };\n`;
    const r = scan({ "a.ts": obj("p"), "b.ts": obj("q") }, "--min-tokens", "20");
    for (const g of r.groups) assert.ok(g.score <= 0.1 * g.tokens * (g.instances - 1), JSON.stringify(g));
    const same = scan({ "a.ts": obj("p"), "b.ts": obj("p") }, "--min-tokens", "20");
    assert.ok(same.groups.some((g) => g.score === g.tokens), "the same literal copied verbatim keeps its full size as its score");
});

// --- near misses ---

test("two functions that differ by an added guard are a near-miss pair, not an exact group", () => {
    const edited = BODY("x", "second").replace("if (x < 0) continue;", "if (x < 0) continue;\n        if (Number.isNaN(x)) continue;");
    const r = scan({ "a.ts": BODY("x", "first"), "b.ts": edited }, "--min-fn-tokens", "40", "--sim", "0.6");
    assert.ok(r.near.some((p) => p.a.name !== p.b.name), JSON.stringify(r.near));
});
