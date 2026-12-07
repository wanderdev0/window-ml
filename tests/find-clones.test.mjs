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

// --- maximality and merging ---

test("a sub-block with as many instances as its container is dropped, so the container keeps its own label", () => {
    // With the sub-blocks kept they would be merged into the container and relabel it "run".
    const r = scan({ "a.ts": BODY("x", "first"), "b.ts": BODY("y", "second") }, "--min-tokens", "10");
    const pairs = r.groups.filter((g) => g.instances === 2);
    assert.strictEqual(pairs.length, 1);
    assert.notStrictEqual(pairs[0].label, "run", JSON.stringify(pairs));
    assert.strictEqual(pairs[0].at.length, 2);
});

test("a clone longer than the run cap comes out as ONE group, not a chain of windows", () => {
    const n = 70;
    const stmts = Array.from({ length: n }, (_, i) => `    call(${Array.from({ length: i + 1 }, () => "1").join(", ")});`).join("\n");
    const r = scan({
        "a.ts": `export function f() {\n    first();\n${stmts}\n    last(1);\n}\n`,
        "b.ts": `export function g() {\n    if (x) second();\n${stmts}\n    if (y) { other(); }\n}\n`,
    }, "--min-tokens", "30");
    const pairs = r.groups.filter((g) => g.instances === 2 && g.label === "run");
    assert.strictEqual(pairs.length, 1, JSON.stringify(pairs.map((g) => g.at)));
    assert.ok(pairs[0].at.every((a) => a.to - a.from + 1 >= n), JSON.stringify(pairs[0].at));
});

test("a clone is reported whole even when a part of it also occurs elsewhere", () => {
    // S0 and S1 occur in three files, S0 S1 S2 in two: the 2-statement window must not stand in for the 3-statement run.
    const S0 = "    const total = items.reduce((s, it) => s + it.price * it.qty, 0);";
    const S1 = "    const label = names.filter((n) => n.length > 2).map((n) => n.trim()).join(', ');";
    const S2 = "    return { total, label, count: items.length > 0 ? items.length : 0 };";
    const r = scan({
        "a.ts": `export function f(items: any[], names: string[]) {\n    start(1);\n${S0}\n${S1}\n${S2}\n}\n`,
        "b.ts": `export function g(items: any[], names: string[], k: number) {\n    if (k) stop();\n${S0}\n${S1}\n${S2}\n    // tail\n}\n`,
        "c.ts": `export function h(items: any[], names: string[]) {\n    while (more()) { go(); }\n${S0}\n${S1}\n    return null;\n}\n`,
    }, "--min-tokens", "40");
    const whole = r.groups.filter((g) => g.instances === 2 && g.label === "run");
    assert.strictEqual(whole.length, 1, JSON.stringify(r.groups));
    assert.ok(whole[0].at.every((a) => a.to - a.from === 2), JSON.stringify(whole[0].at));
});

test("a run of identical statements does not report instances that overlap each other", () => {
    const stmts = Array.from({ length: 6 }, () => "    out.push(items.map((v) => v * 2 + 1).join(','));").join("\n");
    const r = scan({ "a.ts": `export function f(items: number[], out: string[]) {\n${stmts}\n}\n` }, "--min-tokens", "20");
    assert.ok(r.groups.length > 0, "the repeated statements are found");
    for (const g of r.groups) {
        const at = [...g.at].sort((x, y) => x.from - y.from);
        for (let i = 1; i < at.length; i++) assert.ok(at[i].from > at[i - 1].to, `overlapping instances ${JSON.stringify(at)}`);
    }
});

// --- run candidates ---

test("a run of properties shared by two different object literals is found", () => {
    const shared = `    alpha: items.map((i) => i * 2),\n    beta: items.filter((i) => i > 1).length,\n    gamma: [items[0], items[1]].join("-"),`;
    const r = scan({
        "a.ts": `export const A = (items: number[]) => ({\n    head: 1,\n${shared}\n    tail: [1, 2],\n});\n`,
        "b.ts": `export function B(items: number[]) {\n    return {\n        name: "b",\n${shared}\n    };\n}\n`,
    }, "--min-tokens", "40");
    assert.ok(r.groups.some((g) => g.label === "run" && g.instances === 2 && g.kind === "exact"), JSON.stringify(r.groups));
});

test("a run of children shared by two different JSX elements is found", () => {
    const shared = `<b>{item.name}</b>\n<i title="t">{format(item.a, item.b)}</i>\n<u>{item.x.y.z}</u>`;
    const r = scan({
        "a.tsx": `export const A = (item: any) => <ul><li>head</li>\n${shared}\n</ul>;\n`,
        "b.tsx": `export const B = (item: any) => <section>\n${shared}\n<footer>end</footer></section>;\n`,
    }, "--min-tokens", "30");
    assert.ok(r.groups.some((g) => g.label === "run" && g.instances === 2 && g.kind === "exact"), JSON.stringify(r.groups));
});

// --- the parameter count and the score filter ---

test("one renamed identifier used at several places is ONE parameter", () => {
    const r = scan({ "a.ts": BODY("x", "same"), "b.ts": BODY("y", "same") }, "--min-tokens", "30");
    const g = r.groups.filter((g) => g.instances === 2);
    assert.strictEqual(g.length, 1);
    assert.strictEqual(g[0].kind, "renamed");
    assert.strictEqual(g[0].params, 1, JSON.stringify(g[0]));
});

test("a group that needs a parameter per few tokens scores zero and is not reported", () => {
    const arr = (k) => `export const A = [${Array.from({ length: 20 }, (_, i) => `${k}${i}`).join(", ")}];\n`;
    const r = scan({ "a.ts": arr("p"), "b.ts": arr("q") }, "--min-tokens", "20");
    assert.deepStrictEqual(r.groups, []);
});

// --- near misses, further ---

/** BODY with several statements changed, so it resembles BODY(…) only partly. */
const EDITED = (v, f) => BODY(v, f)
    .replace("if (v < 0) continue;".replace(/v/g, v), `if (${v} < 0) continue;\n        if (Number.isNaN(${v})) continue;\n        if (${v} > 1e9) break;`)
    .replace("out.sort((a, b) => a - b);", "out.sort((a, b) => b - a);\n    out.reverse();\n    out.length = Math.min(out.length, limit);");

test("a pair below --sim is not reported, and the same pair is reported once --sim admits it", () => {
    const files = { "a.ts": BODY("x", "first"), "b.ts": EDITED("x", "second") };
    const low = scan(files, "--min-fn-tokens", "40", "--sim", "0.3");
    assert.strictEqual(low.near.length, 1, JSON.stringify(low.near));
    assert.ok(low.near[0].jaccard < 0.9, JSON.stringify(low.near));
    const high = scan(files, "--min-fn-tokens", "40", "--sim", "0.95");
    assert.deepStrictEqual(high.near, []);
});

test("two functions of identical shape are left to the exact pass, not listed as near misses", () => {
    const r = scan({ "a.ts": BODY("x", "first"), "b.ts": BODY("y", "second") }, "--min-fn-tokens", "40", "--sim", "0.5");
    assert.deepStrictEqual(r.near, []);
    assert.ok(r.groups.some((g) => g.instances === 2));
});

test("a function nested in its own lookalike in the same file is not a pair", () => {
    const src = `export function outer(items: number[], limit: number) {\n    return function inner(items: number[], limit: number) {${BODY("x", "deep").replace("export function deep", "const unused = function").replace(/\n}\n$/, "\n};")}\n    };\n}\n`;
    const r = scan({ "a.ts": src }, "--min-fn-tokens", "40", "--sim", "0.5");
    assert.deepStrictEqual(r.near, [], JSON.stringify(r.near));
});

test("a helper pair nested inside a reported pair of functions is not reported again", () => {
    const fn = (name, v, extra) => `export function ${name}(items: number[], limit: number) {
    const helper = (list: number[]) => {
        const out: number[] = [];
        for (const ${v} of list) {
            if (${v} < 0) continue;${extra ? `\n            if (Number.isNaN(${v})) continue;` : ""}
            if (out.length >= limit) break;
            out.push(${v} * 2 + 1);
        }
        return out;
    };
    const total = items.reduce((s, it) => s + it, 0);
    const mean = total / Math.max(1, items.length);
    const spread = items.map((it) => Math.abs(it - mean)).sort((a, b) => b - a)${extra ? ".slice(0, 3)" : ""};
    const label = \`n=\${items.length} mean=\${mean.toFixed(2)}\`;
    console.log(label, spread[0], ${extra ? "spread[1]" : "spread.length"});
    return helper(items).concat(spread);
}
`;
    const r = scan({ "a.ts": fn("first", "x", false), "b.ts": fn("second", "y", true) }, "--min-fn-tokens", "40", "--sim", "0.6");
    assert.strictEqual(r.near.length, 1, JSON.stringify(r.near));
    assert.ok(r.near[0].a.name === "first" || r.near[0].b.name === "first", JSON.stringify(r.near));
});

// --- the redundant figure ---

test("with no overlapping groups, redundant is the sum of (instances − 1) · tokens", () => {
    const r = scan({ "a.ts": BODY("x", "first"), "b.ts": BODY("y", "second") }, "--min-tokens", "30");
    const sum = r.groups.reduce((s, g) => s + (g.instances - 1) * g.tokens, 0);
    assert.ok(sum > 0);
    assert.strictEqual(r.redundant, sum, JSON.stringify(r.groups));
});

test("a position inside two groups' redundant instances is counted once", () => {
    // S0 S1 S2 is a run in a and b; S1 alone occurs in four files, so it is a second group inside the run's second instance.
    const S0 = "    const total = items.reduce((s, it) => s + it.price * it.qty, 0);";
    const S1 = "    const label = names.filter((n) => n.length > 2).map((n) => n.trim()).filter((n) => n !== 'x').map((n) => n.toUpperCase()).join(', ');";
    const S2 = "    return { total, label, count: items.length > 0 ? items.length : 0 };";
    const r = scan({
        "a.ts": `export function f(items: any[], names: string[]) {\n    start(1);\n${S0}\n${S1}\n${S2}\n}\n`,
        "b.ts": `export function g(items: any[], names: string[], k: number) {\n    if (k) stop();\n${S0}\n${S1}\n${S2}\n    // tail\n}\n`,
        "c.ts": `export function h(items: any[], names: string[]) {\n    while (more()) { go(); }\n${S1}\n}\n`,
        "d.ts": `export const k = (items: any[], names: string[], z: number) => {\n    for (;;) { z++; }\n${S1}\n};\n`,
    }, "--min-tokens", "40");
    const sum = r.groups.reduce((s, g) => s + (g.instances - 1) * g.tokens, 0);
    const lower = Math.max(...r.groups.map((g) => (g.instances - 1) * g.tokens));
    const single = r.groups.filter((g) => g.instances === 4);
    assert.strictEqual(single.length, 1, JSON.stringify(r.groups));
    assert.ok(r.groups.some((g) => g.instances === 2 && g.label === "run"), JSON.stringify(r.groups));
    assert.ok(r.redundant < sum && r.redundant >= lower, `${r.redundant} vs sum ${sum}`);
    // The S1 copy inside b is already counted in the run's second instance.
    assert.strictEqual(r.redundant, sum - single[0].tokens);
});
