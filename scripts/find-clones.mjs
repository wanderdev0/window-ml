// find-clones.mjs — find duplicated code (copy-paste clones) across the sources and rank them by what extracting them would save.
//
// Two detectors over one token model.
//
// EXACT SHAPE (types 1 and 2). Every file is parsed with TypeScript's parser and flattened to its leaf tokens.
// Each token gets a NORMALISED form, where an identifier is `I`, a string `S`, a number `N`, and everything else
// is its syntax kind, so `a.foo(1)` and `b.bar(2)` share a form. A candidate is a SYNTACTIC UNIT (any node, or a
// run of consecutive statements, class members, JSX children, object properties or array elements) of at least
// `--min-tokens` tokens. Candidates whose normalised token sequences are equal (a double polynomial hash over
// prefix sums, so any span hashes in O(1)) form a group.
// A group whose every instance sits inside an instance of a larger group with at least as many instances is
// dropped (maximality), which leaves the biggest clone at each place, not each of its sub-trees.
//
// Equal shape is not yet a clone worth extracting: `{ a: x, b: y }` and `{ c: 1, d: "z" }` share it. So each group
// is scored on its PARAMETERS: the token positions where instances differ, collapsed by consistent renaming (the
// same tuple of differing texts at several positions is one parameter, as in Baker's parameterised matching). A
// group whose differing positions need 30 parameters to extract is a shape coincidence, not a copy:
//
//   score = (instances − 1) · tokens · max(0, 1 − params · PARAM_COST / tokens)
//
// that is, the tokens a single extraction would remove, discounted by what the extracted function's signature
// costs. `kind` is `exact` when the instances are textually identical up to whitespace and comments.
//
// NEAR MISS (type 3). Every function of at least `--min-fn-tokens` tokens is reduced to the set of its normalised
// k-shingles; MinHash with LSH banding proposes pairs, and each proposed pair is kept when its true Jaccard
// similarity reaches `--sim`. Pairs that are already one exact group, or nested in each other, are skipped. These
// are the copies that were pasted and then edited: an added guard, a changed call.
//
// Usage:
//   node scripts/find-clones.mjs                  # src/, top 40 exact groups, top 25 near-miss pairs
//   node scripts/find-clones.mjs src/sidebar      # any files or folders
//   node scripts/find-clones.mjs --tests          # src/ and tests/
//   node scripts/find-clones.mjs --min-tokens 60 --top 100 --json > out.json
//   node scripts/find-clones.mjs --files          # the files most covered by reported clones
// Flags: --min-tokens N (50)  --min-fn-tokens N (80)  --sim X (0.75)  --top N (40)  --top-near N (25)
//        --no-near  --snippet N (lines, 10)  --json  --files

import tsMorphCommon from "@ts-morph/common";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** @type {typeof import("@ts-morph/common").ts} */
const ts = tsMorphCommon.ts;
const SK = ts.SyntaxKind;

// --- arguments ---

/** Parse argv into options and the list of roots to scan. */
function parseArgs(argv) {
    const o = { minTokens: 50, minFnTokens: 80, sim: 0.75, top: 40, topNear: 25, near: true, snippet: 10, json: false, files: false, tests: false, roots: [] };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const num = () => Number(argv[++i]);
        if (a === "--min-tokens") o.minTokens = num();
        else if (a === "--min-fn-tokens") o.minFnTokens = num();
        else if (a === "--sim") o.sim = num();
        else if (a === "--top") o.top = num();
        else if (a === "--top-near") o.topNear = num();
        else if (a === "--snippet") o.snippet = num();
        else if (a === "--no-near") o.near = false;
        else if (a === "--json") o.json = true;
        else if (a === "--files") o.files = true;
        else if (a === "--tests") o.tests = true;
        else if (a === "-h" || a === "--help") { console.log(fs.readFileSync(new URL(import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("//")).map((l) => l.slice(3)).join("\n")); process.exit(0); }
        else if (a.startsWith("--")) { console.error(`unknown flag ${a}`); process.exit(2); }
        else o.roots.push(a);
    }
    if (!o.roots.length) o.roots = o.tests ? ["src", "tests"] : ["src"];
    return o;
}

const SOURCE_EXT = /\.(ts|tsx|js|mjs|cjs|jsx)$/;
const SKIP_FILE = /(\.gen\.ts|\.d\.ts|\.min\.js)$/;
const SKIP_DIR = new Set(["node_modules", "dist", "dist.stage", "fixtures", "vendor"]);

/** Every source file under the given roots that git tracks (so build output and test artifacts stay out). */
function listFiles(roots) {
    let tracked = null;
    try { tracked = new Set(execFileSync("git", ["ls-files", "-z", "--", ...roots], { encoding: "utf8", maxBuffer: 1 << 28 }).split("\0").filter(Boolean).map((f) => path.normalize(f))); } catch { /* not a repo: take every file */ }
    const out = [];
    const walk = (p) => {
        const st = fs.statSync(p);
        if (st.isDirectory()) {
            if (SKIP_DIR.has(path.basename(p))) return;
            for (const e of fs.readdirSync(p).sort()) walk(path.join(p, e));
        } else if (SOURCE_EXT.test(p) && !SKIP_FILE.test(p) && (!tracked || tracked.has(path.normalize(p)))) out.push(p);
    };
    for (const r of roots) walk(r);
    return out;
}

// --- tokens and hashing ---

// Two moduli under 2^26, so a product of residues stays under 2^53 and Number arithmetic is exact.
const M1 = 67108859, M2 = 67108837, B1 = 1000003, B2 = 999983;

/** Interned normalised forms: a token's form → a small integer. */
const formIds = new Map();
const formId = (s) => { let v = formIds.get(s); if (v === undefined) formIds.set(s, v = formIds.size + 1); return v; };

/** The normalised form of a leaf: identifiers and literals lose their text, everything else is its kind. */
function normalForm(node) {
    switch (node.kind) {
        case SK.Identifier: case SK.PrivateIdentifier: return "I";
        case SK.StringLiteral: case SK.NoSubstitutionTemplateLiteral: return "S";
        case SK.TemplateHead: case SK.TemplateMiddle: case SK.TemplateTail: return "T" + node.kind;
        case SK.NumericLiteral: case SK.BigIntLiteral: return "N";
        case SK.RegularExpressionLiteral: return "R";
        case SK.JsxText: return "X";
        default: return "K" + node.kind;
    }
}

const isJsDoc = (n) => n.kind >= SK.FirstJSDocNode && n.kind <= SK.LastJSDocNode;

/**
 * One parsed file: its leaf tokens (start offsets, normalised ids, concrete text) and prefix hashes over the ids.
 * @param {string} file
 */
function tokenize(file) {
    const text = fs.readFileSync(file, "utf8");
    const kind = /\.tsx$|\.jsx$/.test(file) ? ts.ScriptKind.TSX : /\.ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JS;
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
    const starts = [], ends = [], ids = [], texts = [];
    const visit = (n) => {
        if (isJsDoc(n) || n.kind === SK.EndOfFileToken || (n.kind === SK.JsxText && n.containsOnlyTriviaWhiteSpaces)) return;
        const kids = n.getChildren(sf);
        if (kids.length === 0) {
            const s = n.getStart(sf);
            if (n.end <= s) return; // an empty node (an omitted expression)
            starts.push(s); ends.push(n.end); ids.push(formId(normalForm(n)));
            texts.push(n.kind === SK.JsxText ? text.slice(s, n.end).trim() : text.slice(s, n.end));
            return;
        }
        for (const k of kids) visit(k);
    };
    visit(sf);
    const n = ids.length;
    const h1 = new Float64Array(n + 1), h2 = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) { h1[i + 1] = (h1[i] * B1 + ids[i]) % M1; h2[i + 1] = (h2[i] * B2 + ids[i]) % M2; }
    return { file, text, sf, starts, ends, ids, texts, h1, h2 };
}

const pow1 = [1], pow2 = [1];
/** B^k mod M, memoised. */
function pw(k) { while (pow1.length <= k) { pow1.push((pow1[pow1.length - 1] * B1) % M1); pow2.push((pow2[pow2.length - 1] * B2) % M2); } return [pow1[k], pow2[k]]; }

/** Hash of the normalised tokens [a, b) of a file, keyed with the length. */
function spanKey(F, a, b) {
    const [p1, p2] = pw(b - a);
    const x = ((F.h1[b] - (F.h1[a] * p1) % M1) % M1 + M1) % M1;
    const y = ((F.h2[b] - (F.h2[a] * p2) % M2) % M2 + M2) % M2;
    return `${b - a}:${x}:${y}`;
}

/** First token index whose start is ≥ pos. */
function lowerBound(arr, pos) { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < pos) lo = m + 1; else hi = m; } return lo; }

/** The token range [a, b) a node covers. */
function tokRange(F, node) { const a = lowerBound(F.starts, node.getStart(F.sf)); let b = lowerBound(F.starts, node.end); return [a, b]; }

// --- candidates ---

/** Lists whose consecutive runs are candidates too: statements, class members, JSX children, object properties and array elements. */
function runLists(node) {
    if (ts.isBlock(node) || ts.isSourceFile(node) || ts.isModuleBlock(node) || ts.isCaseClause(node) || ts.isDefaultClause(node)) return [node.statements];
    if (ts.isClassLike(node)) return [node.members];
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) return [node.children.filter((c) => !(ts.isJsxText(c) && c.containsOnlyTriviaWhiteSpaces))];
    if (ts.isObjectLiteralExpression(node)) return [node.properties];
    if (ts.isArrayLiteralExpression(node)) return [node.elements];
    return [];
}

const MAX_RUN = 60;
const FN_KINDS = new Set([SK.FunctionDeclaration, SK.FunctionExpression, SK.ArrowFunction, SK.MethodDeclaration, SK.Constructor, SK.GetAccessor, SK.SetAccessor]);

/**
 * Every candidate span of one file: syntactic nodes and statement/member runs of at least minTokens tokens, one per
 * token span. Also collects function spans for the near-miss pass.
 */
function candidates(F, fi, minTokens, minFnTokens, groups, fns) {
    const seen = new Set();
    const add = (a, b, label, line) => {
        if (b - a < minTokens) return;
        const sk = a * 1e7 + b;
        if (seen.has(sk)) return;
        seen.add(sk);
        const key = spanKey(F, a, b);
        let g = groups.get(key);
        if (!g) groups.set(key, g = []);
        g.push({ fi, a, b, label });
    };
    const visit = (node) => {
        if (isJsDoc(node)) return;
        const [a, b] = tokRange(F, node);
        if (b - a < minTokens) return; // every descendant is smaller still
        add(a, b, SK[node.kind]);
        if (FN_KINDS.has(node.kind) && b - a >= minFnTokens) fns.push({ fi, a, b, name: fnName(node) });
        for (const list of runLists(node)) {
            const r = list.map((s) => tokRange(F, s));
            for (let i = 0; i < r.length; i++) {
                for (let j = i + 1; j < r.length && j - i < MAX_RUN; j++) add(r[i][0], r[j][1], "run", 0);
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(F.sf);
}

/** A readable name for a function node, for the near-miss report. */
function fnName(node) {
    if (node.name && ts.isIdentifier(node.name)) return node.name.text;
    if (node.name) return node.name.getText();
    const p = node.parent;
    if (p && ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
    if (p && ts.isPropertyAssignment(p)) return p.name.getText();
    if (ts.isConstructorDeclaration(node)) return "constructor";
    return "(anonymous)";
}

// --- grouping, maximality, scoring ---

/** Drop instances that overlap an earlier one of the same group (a run matching itself shifted by one statement). */
function nonOverlapping(inst) {
    inst.sort((x, y) => x.fi - y.fi || x.a - y.a);
    const out = [];
    for (const c of inst) { const p = out[out.length - 1]; if (p && p.fi === c.fi && c.a < p.b) continue; out.push(c); }
    return out;
}

/** Groups of two or more instances, with every group dropped whose instances all lie in a bigger group's. */
function maximalGroups(groupMap, nFiles) {
    let groups = [];
    for (const inst of groupMap.values()) {
        if (inst.length < 2) continue;
        const ni = nonOverlapping(inst);
        if (ni.length >= 2) groups.push({ inst: ni, tokens: ni[0].b - ni[0].a });
    }
    groups.sort((x, y) => y.tokens - x.tokens);
    // Per file, the instances of the groups kept so far, sorted by start, for containment queries.
    const byFile = Array.from({ length: nFiles }, () => []);
    const kept = [];
    for (const [gi, g] of groups.entries()) {
        g.id = gi;
        // Containers of the first instance, then narrowed by the others.
        let cand = null;
        for (const c of g.inst) {
            const here = new Set();
            for (const k of byFile[c.fi]) if (k.a <= c.a && k.b >= c.b) here.add(k.g);
            cand = cand ? new Set([...cand].filter((x) => here.has(x))) : here;
            if (!cand.size) break;
        }
        const subsumed = cand && [...cand].some((h) => h.inst.length >= g.inst.length);
        if (subsumed) continue;
        kept.push(g);
        for (const c of g.inst) byFile[c.fi].push({ a: c.a, b: c.b, g });
    }
    return mergeOverlapping(kept);
}

/**
 * Merge groups that are one longer clone cut into windows: same instance count, instance k of each overlapping
 * instance k of the other at the same offset everywhere. Runs are capped at MAX_RUN statements, so a clone longer
 * than that surfaces as a chain of overlapping windows; the union of two such windows is itself a clone.
 */
function mergeOverlapping(groups) {
    const key = (g) => g.inst.map((c) => c.fi).join(",");
    const byKey = new Map();
    for (const g of groups) { let l = byKey.get(key(g)); if (!l) byKey.set(key(g), l = []); l.push(g); }
    const out = [];
    for (const list of byKey.values()) {
        list.sort((x, y) => x.inst[0].a - y.inst[0].a);
        const merged = [];
        for (const g of list) {
            const m = merged.find((h) => {
                const d = g.inst[0].a - h.inst[0].a;
                return g.inst.every((c, k) => c.a - h.inst[k].a === d && c.a < h.inst[k].b && c.b > h.inst[k].a);
            });
            if (!m) { merged.push(g); continue; }
            m.inst = m.inst.map((c, k) => ({ ...c, a: Math.min(c.a, g.inst[k].a), b: Math.max(c.b, g.inst[k].b), label: "run" }));
            m.tokens = m.inst[0].b - m.inst[0].a;
        }
        out.push(...merged);
    }
    return out;
}

const PARAM_COST = 4;

/** Parameters (distinct tuples of differing texts), exactness, and the score of one group. */
function scoreGroup(g, files) {
    const L = g.tokens;
    const tuples = new Set();
    let diffPositions = 0;
    for (let p = 0; p < L; p++) {
        const vals = g.inst.map((c) => files[c.fi].texts[c.a + p]);
        if (vals.every((v) => v === vals[0])) continue;
        diffPositions++;
        tuples.add(vals.join("\u0001"));
    }
    g.params = tuples.size;
    g.diffPositions = diffPositions;
    g.kind = diffPositions === 0 ? "exact" : "renamed";
    g.score = Math.round((g.inst.length - 1) * L * Math.max(0, 1 - (g.params * PARAM_COST) / L));
    return g;
}

/** Line range (1-based) of a token span. */
function lines(F, a, b) {
    const l1 = F.sf.getLineAndCharacterOfPosition(F.starts[a]).line + 1;
    const l2 = F.sf.getLineAndCharacterOfPosition(F.ends[b - 1]).line + 1;
    return [l1, l2];
}

// --- near miss: MinHash + LSH over function shingles ---

const SHINGLE = 7, NPERM = 96, BANDS = 24, ROWS = NPERM / BANDS;

/** A cheap 32-bit integer mix (for shingle hashing and the MinHash permutations). */
function mix(x) { x = Math.imul(x ^ (x >>> 16), 0x7feb352d); x = Math.imul(x ^ (x >>> 15), 0x846ca68b); return (x ^ (x >>> 16)) >>> 0; }

/** The set of normalised k-shingles of tokens [a, b) of a file, as 32-bit hashes. */
function shingles(F, a, b) {
    const s = new Set();
    for (let i = a; i + SHINGLE <= b; i++) {
        let h = 0x9e3779b9;
        for (let j = 0; j < SHINGLE; j++) h = mix(h ^ Math.imul(F.ids[i + j], 0x01000193));
        s.add(h);
    }
    return s;
}

/** Function pairs whose shingle sets have Jaccard similarity ≥ sim, excluding nested pairs and exact copies. */
function nearMisses(fns, files, sim) {
    const seeds = Array.from({ length: NPERM }, (_, i) => mix(i * 2654435761 + 12345));
    for (const f of fns) {
        f.sh = shingles(files[f.fi], f.a, f.b);
        const sig = new Uint32Array(NPERM).fill(0xffffffff);
        for (const h of f.sh) for (let i = 0; i < NPERM; i++) { const v = mix(h ^ seeds[i]); if (v < sig[i]) sig[i] = v; }
        f.sig = sig;
    }
    const pairs = new Map();
    for (let band = 0; band < BANDS; band++) {
        const buckets = new Map();
        for (const [i, f] of fns.entries()) {
            let k = "";
            for (let r = 0; r < ROWS; r++) k += f.sig[band * ROWS + r].toString(36) + ",";
            let b = buckets.get(k); if (!b) buckets.set(k, b = []); b.push(i);
        }
        for (const b of buckets.values()) {
            if (b.length < 2 || b.length > 50) continue; // a giant bucket is a family of tiny lookalikes
            for (let x = 0; x < b.length; x++) for (let y = x + 1; y < b.length; y++) pairs.set(b[x] * 1e6 + b[y], [b[x], b[y]]);
        }
    }
    const out = [];
    for (const [i, j] of pairs.values()) {
        const f = fns[i], g = fns[j];
        if (f.fi === g.fi && !(f.b <= g.a || g.b <= f.a)) continue; // nested
        let inter = 0;
        for (const h of f.sh) if (g.sh.has(h)) inter++;
        const jac = inter / (f.sh.size + g.sh.size - inter);
        if (jac < sim) continue;
        if (jac === 1 && f.b - f.a === g.b - g.a) continue; // same shape: the exact pass reports it
        const t = Math.min(f.b - f.a, g.b - g.a);
        out.push({ f, g, jac, score: Math.round(t * jac) });
    }
    out.sort((x, y) => y.score - x.score);
    // A pair nested inside a higher-ranked pair (a helper inside two lookalike functions) is the same finding.
    const inside = (p, q) => p.fi === q.fi && p.a >= q.a && p.b <= q.b;
    const kept = [];
    for (const p of out) {
        if (kept.some((q) => (inside(p.f, q.f) && inside(p.g, q.g)) || (inside(p.f, q.g) && inside(p.g, q.f)))) continue;
        kept.push(p);
    }
    return kept;
}

// --- report ---

/** The source lines of a span, at most n, de-indented. */
function snippet(F, a, b, n) {
    const ls = F.text.slice(F.text.lastIndexOf("\n", F.starts[a]) + 1, F.ends[b - 1]).split("\n");
    const ind = Math.min(...ls.filter((l) => l.trim()).map((l) => l.match(/^\s*/)[0].length));
    const body = ls.slice(0, n).map((l) => "      │ " + l.slice(ind));
    if (ls.length > n) body.push(`      │ … (${ls.length - n} more lines)`);
    return body.join("\n");
}

function main() {
    const o = parseArgs(process.argv.slice(2));
    const t0 = Date.now();
    const paths = listFiles(o.roots);
    const files = paths.map(tokenize);
    const groupMap = new Map(), fns = [];
    files.forEach((F, fi) => candidates(F, fi, o.minTokens, o.minFnTokens, groupMap, fns));
    const groups = maximalGroups(groupMap, files.length).map((g) => scoreGroup(g, files)).filter((g) => g.score > 0);
    groups.sort((x, y) => y.score - x.score);
    const near = o.near ? nearMisses(fns, files, o.sim) : [];
    const totalTokens = files.reduce((s, F) => s + F.ids.length, 0);
    // The headline figure: token positions a merge would remove, as a UNION over every group's instances but its first.
    // A sum of (instances − 1) · tokens counts a position twice when kept groups overlap (a run group beside the statement
    // groups inside it); the union counts it once.
    const extra = files.map((F) => new Uint8Array(F.ids.length));
    for (const g of groups) for (const c of g.inst.slice(1)) extra[c.fi].fill(1, c.a, c.b);
    const redundant = extra.reduce((s, u) => s + u.reduce((t, x) => t + x, 0), 0);

    const loc = (c) => { const F = files[c.fi]; const [l1, l2] = lines(F, c.a, c.b); return { file: F.file, from: l1, to: l2 }; };

    if (o.json) {
        console.log(JSON.stringify({
            files: files.length, tokens: totalTokens, redundant,
            groups: groups.slice(0, o.top).map((g) => ({ score: g.score, tokens: g.tokens, instances: g.inst.length, params: g.params, kind: g.kind, label: g.inst[0].label, at: g.inst.map(loc) })),
            near: near.slice(0, o.topNear).map((p) => ({ score: p.score, jaccard: +p.jac.toFixed(3), a: { name: p.f.name, ...loc(p.f) }, b: { name: p.g.name, ...loc(p.g) } })),
        }, null, 2));
        return;
    }

    // Tokens covered by a reported group's redundant instances (all but one), as a whole-codebase figure.
    const covered = Array.from({ length: files.length }, () => new Uint8Array(0));
    files.forEach((F, i) => { covered[i] = new Uint8Array(F.ids.length); });
    for (const g of groups) for (const c of g.inst) covered[c.fi].fill(1, c.a, c.b);
    const cov = covered.map((u) => u.reduce((s, x) => s + x, 0));

    console.log(`${files.length} files, ${totalTokens.toLocaleString()} tokens, ${groups.length} clone groups (min ${o.minTokens} tokens), ${near.length} near-miss function pairs (Jaccard ≥ ${o.sim}) — ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    console.log(`redundant tokens (every instance but the first, union over groups): ${redundant.toLocaleString()} (${((100 * redundant) / totalTokens).toFixed(1)}% of all tokens)\n`);

    if (o.files) {
        const rows = files.map((F, i) => ({ file: F.file, tokens: F.ids.length, cov: cov[i] })).filter((r) => r.cov > 0).sort((x, y) => y.cov - x.cov).slice(0, o.top);
        console.log("FILES BY TOKENS IN CLONES");
        for (const r of rows) console.log(`  ${String(r.cov).padStart(6)} / ${String(r.tokens).padStart(6)}  ${((100 * r.cov) / r.tokens).toFixed(0).padStart(3)}%  ${r.file}`);
        return;
    }

    console.log("EXACT-SHAPE CLONE GROUPS  (score = (n−1)·tokens·(1 − 4·params/tokens))\n");
    groups.slice(0, o.top).forEach((g, r) => {
        console.log(`#${r + 1}  score ${g.score}  ·  ${g.inst.length}× ${g.tokens} tokens  ·  ${g.params} params  ·  ${g.kind}  ·  ${g.inst[0].label}`);
        for (const c of g.inst) { const l = loc(c); console.log(`    ${l.file}:${l.from}-${l.to}`); }
        const c = g.inst[0];
        console.log(snippet(files[c.fi], c.a, c.b, o.snippet) + "\n");
    });

    if (near.length) {
        console.log(`\nNEAR-MISS FUNCTION PAIRS  (score = min tokens · Jaccard of ${SHINGLE}-shingles)\n`);
        near.slice(0, o.topNear).forEach((p, r) => {
            const a = loc(p.f), b = loc(p.g);
            console.log(`#${r + 1}  score ${p.score}  ·  J=${p.jac.toFixed(2)}  ·  ${p.f.b - p.f.a} / ${p.g.b - p.g.a} tokens`);
            console.log(`    ${p.f.name}  ${a.file}:${a.from}-${a.to}`);
            console.log(`    ${p.g.name}  ${b.file}:${b.from}-${b.to}`);
        });
    }
}

main();
