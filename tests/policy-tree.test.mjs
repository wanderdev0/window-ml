// policy-tree.test.mjs \u2014 the policy tree in src/ (src/readonly-exec/policy-tree.ts): the predicate rendered from a lifted
// tree lifts back to that same tree and judges every cell as the model's source did, and the sentence rendered from it.
// Slice 1 of #2512; the sh proposal (slice 2) stores the rendered predicate as the policy's source.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const { liftPolicy, CONSUMER_FIELDS } = await import("../src/readonly-exec/policy-lift.ts");
const { renderPredicate, renderSentence, treeVerdict, evalTree } = await import("../src/readonly-exec/policy-tree.ts");
const { evalPolicy } = await import("../src/readonly-exec.ts");
const { tokenize } = await import("../src/readonly-exec/tokenizer.ts");
const { Parser } = await import("../src/readonly-exec/parser.ts");
const { cells, asView } = await import("./fixtures/policy-tree-cells.mjs");
const { NEEDS } = await import("./e2e/panel/policy-proposals.score.ts");

const corpus = JSON.parse(fs.readFileSync(new URL("./fixtures/policy-corpus.json", import.meta.url), "utf8"));
const lifted = [];
{
    const seen = new Set();
    for (const e of corpus.policies) {
        const k = e.consumer + "\0" + e.src;
        if (seen.has(k)) continue;
        seen.add(k);
        const r = liftPolicy(e.src, e.consumer);
        if (r.tree) lifted.push({ ...e, tree: r.tree });
    }
}

/** Whether `rendered` judges as `src` does, in the real realm, on every cell the tree's constants induce (or, for a
 *  source too big to enumerate, on its need's hand-labelled calls). Returns the first call they disagree on. */
function sameVerdicts(src, rendered, consumer, tree, notes) {
    let facts;
    try { facts = cells(tree, consumer).map((f) => ({ f, effect: "allow" })); }
    catch (err) {
        if (!/past the test's cap/.test(err.message)) throw err;
        const need = NEEDS[consumer].find((x) => x.id === notes?.[1]?.split(" ")[0]);
        assert.ok(need, `${src}: too big to enumerate, and its notes name no need`);
        facts = need.vectors.map((v) => ({ f: v.facts, effect: need.effect }));
    }
    let n = 0;
    for (const { f, effect } of facts) {
        // An allow and a deny differ only where the evaluation reads a null (the realm's rule), so the second effect is
        // judged on the cells where the tree's allow verdict is not its plain value.
        const view = asView(f), root = CONSUMER_FIELDS[consumer];
        const readsNull = evalTree(tree, view, root) !== treeVerdict(tree, view, root, "allow");
        for (const eff of readsNull ? [effect, effect === "allow" ? "deny" : "allow"] : [effect]) {
            const a = evalPolicy(src, f, eff), b = evalPolicy(rendered, f, eff);
            if (a.broken) continue;
            n++;
            if (b.broken || a.decision !== b.decision) return { f, eff, a, b };
        }
    }
    assert.ok(n > 0, `${src}: some call must evaluate`);
    return null;
}

// --- the rendered predicate lifts back to the tree it was rendered from ---

test("every lifted corpus policy: the predicate rendered from its tree lifts to that same tree", () => {
    assert.ok(lifted.length >= 90, `the corpus has its lifted policies (${lifted.length})`);
    for (const e of lifted) {
        const src = renderPredicate(e.tree, e.consumer);
        const back = liftPolicy(src, e.consumer);
        assert.ok(back.tree, `${e.src}\n  rendered ${src}\n  does not lift: ${back.why}`);
        assert.deepEqual(back.tree, e.tree, `${e.src}\n  rendered ${src}`);
        assert.equal(renderPredicate(back.tree, e.consumer), src, "rendering is a fixed point");
    }
});

test("every lifted corpus policy: the rendered predicate judges every cell as the model's source does, in the real realm", () => {
    for (const e of lifted) {
        const rendered = renderPredicate(e.tree, e.consumer);
        const bad = sameVerdicts(e.src, rendered, e.consumer, e.tree, e.notes);
        assert.equal(bad, null, `${e.src}\n  rendered ${rendered}\n  disagrees as ${bad?.eff} on ${JSON.stringify(bad?.f)}: ${bad?.a.decision} vs ${bad?.b.decision ?? bad?.b.broken}`);
    }
});

// --- each shape the fragment has, written back exactly ---

test("each node the lifter makes is written back so it lifts to itself", () => {
    const shapes = [
        ["sh", '(c) => c.argv[0] === "git" && ["status", "log"].includes(c.argv[1])'],
        ["sh", '(c) => c.argv[0] === "git" && c.argv[1].startsWith("--format=")'],
        ["sh", '(c) => c.argv[0] === "git" && /^(--output|--ext-diff)/.test(c.argv[2])'],
        ["sh", '(c) => c.argv[0] === "git" && c.argv.length === 2'],
        ["sh", '(c) => c.argv[0] === "git" && c.argv[3] === undefined'],
        ["sh", '(c) => c.argv[0] === "ls" && c.argv.length > 0 && c.paths.length === 0'],
        ["sh", '(c) => c.argv[0] === "cat" && c.paths.every((p) => p.inRoot && !p.secret)'],
        ["sh", '(c) => c.argv[0] === "cat" && c.paths.some((p) => p.path.startsWith("/r/src/"))'],
        ["sh", '(c) => c.argv[0] === "git" && !c.argv.some((a) => a.startsWith("-c"))'],
        ["sh", '(c) => c.program.path === "/usr/bin/git" && c.cwd.inRoot && c.repoConfigRunsCode === false'],
        ["sh", '(c) => c.argv[0] === "rg" && c.repoConfigRunsCode === null || c.placement === "container"'],
        ["sh", '(c) => c.argv[0] === "rg" && ["host", "container"].includes(c.mode) && c.secrets.length === 0'],
        ["sh", '(c) => c.argv[0] === "rg" && !c.effects.has("write") && !c.effects.has("read", "net") && !c.effects.uses("github")'],
        ["sh", '(c) => c.argv[0] === "rg" && !c.effects.unknown && c.effects.pairs.every((p) => p.res.kind === "fs")'],
        ["sh", '(c) => c.argv[0] === "rg" ? c.cwd.inRoot : false'],
        ["sh", '(c) => true && c.cwd.inRoot'],
        ["sh", '(c) => false || c.cwd.inRoot'],
        ["sh", "(c) => true"],
        ["sh", "(c) => false"],
        ["fetch", '(c) => c.host === "shop.com" || c.host.endsWith(".shop.com")'],
        ["fetch", '(c) => c.url.startsWith("https://a.example/docs/") && !c.credentials'],
        ["fetch", '(c) => c.effects.writes.some((r) => r.host.endsWith(".a.example"))'],
        ["fetch", 'const OK = ["a.example", "b.example"]; (c) => OK.includes(c.host)'],
    ];
    for (const [consumer, src] of shapes) {
        const { tree, why } = liftPolicy(src, consumer);
        assert.ok(tree, `${src}: ${why}`);
        const out = renderPredicate(tree, consumer);
        assert.deepEqual(liftPolicy(out, consumer).tree, tree, `${src}\n  rendered ${out}`);
        assert.equal(sameVerdicts(src, out, consumer, tree), null, `${src}\n  rendered ${out}`);
    }
});

test("a string constant is written in the dialect's own escapes, so every character comes back as it was", () => {
    // The dialect's string reads \n, \t, \r and \<c> as c, and nothing else (no \u): JSON's escapes would change the value.
    const odd = ['a"b', "a\\b", "line\nbreak", "tab\there", "cr\rhere", "é\u2014\u2713", "'single'", "\\u0041", "${x}", "`tick`", ""];
    for (const v of odd) {
        const tree = { op: "all", of: [{ op: "is", field: ["argv", 0], value: "git" }, { op: "is", field: ["argv", 1], value: v }] };
        const src = renderPredicate(tree, "sh");
        assert.deepEqual(liftPolicy(src, "sh").tree, tree, `${JSON.stringify(v)} rendered ${src}`);
        const facts = { ...cells(tree, "sh")[0], argv: ["git", v] };
        assert.equal(evalPolicy(src, facts, "allow").decision, "allow", `${JSON.stringify(v)}: the realm reads the same string`);
        assert.notEqual(evalPolicy(src, { ...facts, argv: ["git", v + "x"] }, "allow").decision, "allow");
    }
});

test("a constant holding a character that would be drawn as nothing, as a line or as another order is refused, in every place a constant is written", () => {
    // The dialect has no \u escape, so such a character could only be written raw, where a person cannot see it.
    const git = { op: "is", field: ["argv", 0], value: "git" };
    const places = (v) => [
        { op: "is", field: ["argv", 1], value: v },
        { op: "oneOf", field: ["argv", 1], values: ["ok", v] },
        { op: "startsWith", field: ["argv", 1], values: [v] },
        { op: "startsWith", field: ["argv", 1], values: ["ok", v], re: true },
        { op: "under", field: ["cwd", "path"], value: "/" + v, re: true },
        { op: "under", field: ["cwd", "path"], value: "/" + v },
        { op: "uses", name: v },
        { op: "some", list: ["paths"], test: { op: "is", field: ["@", "path"], value: "/" + v } },
    ];
    const all = (t) => ({ op: "all", of: [git, t] });
    for (const t of places("a-b")) assert.ok(renderPredicate(all(t), "sh").includes("a-b"), `control: ${JSON.stringify(t)} is written`);
    for (const cp of [0x0000, 0x0001, 0x001b, 0x007f, 0x0085, 0x00ad, 0x200b, 0x200f, 0x2028, 0x2029, 0x202a, 0x202e, 0x2066, 0xfeff, 0xe0041]) {
        for (const t of places(`a${String.fromCodePoint(cp)}b`)) assert.throws(() => renderPredicate(all(t), "sh"), /cannot be written/, `U+${cp.toString(16)} in ${t.op}`);
    }
});

test("several character prefixes are written as one anchored regex whose metacharacters are escaped", () => {
    const values = ["a.b", "c/d(", "e|f", "g[h]", "i*+?{}^$", "j\\k", "-"];
    const tree = { op: "all", of: [{ op: "is", field: ["argv", 0], value: "git" }, { op: "startsWith", field: ["argv", 1], values, re: true }] };
    const src = renderPredicate(tree, "sh");
    assert.deepEqual(liftPolicy(src, "sh").tree, tree, src);
    const base = cells(tree, "sh")[0];
    for (const v of values) assert.equal(evalPolicy(src, { ...base, argv: ["git", v + "tail"] }, "allow").decision, "allow", `${v}: ${src}`);
    for (const v of ["aXb", "c/dX", "ef", "gh", "i", "jk", "x-"]) assert.notEqual(evalPolicy(src, { ...base, argv: ["git", v] }, "allow").decision, "allow", `${v}: ${src}`);
});

test("a tree no source of the fragment lifts to is refused, never written as something else", () => {
    for (const tree of [
        { op: "argCount", values: [1, 2] },                                  // neither one count nor "at most k"
        { op: "startsWith", field: ["argv", 1], values: ["a\nb", "c"], re: true },      // a line break cannot be in a regex literal
        { op: "startsWith", field: ["argv", 1], values: ["a", "c"] },         // one method call tests one prefix
        { op: "is", field: ["argv", 1], value: -1 },                          // a negative number is not a literal of the dialect
        { op: "is", field: ["argv", 1], value: 1e21 },                        // nor an exponent
        { op: "under", field: ["cwd", "path"], value: "relative" },           // a path below something that is not absolute
        { op: "some", list: ["paths"], test: { op: "some", list: ["secrets"], test: { op: "all", of: [] } } }, // nested quantifier
        { op: "frob" },
    ]) assert.throws(() => renderPredicate(tree, "sh"), /cannot be written/, JSON.stringify(tree));
});

test("a policy written with a ternary judges every cell as its source does, through the flattened tree", () => {
    // The lifter writes `a ? b : c` as `&&`/`||` would lift it, flattened (#2512), so the tree has one form and its
    // rendered predicate lifts back to it. No lifted corpus policy has a ternary today; any that gains one is judged here too.
    const hasCond = (n) => n && typeof n === "object" && (n.type === "Cond" || Object.values(n).some((v) => Array.isArray(v) ? v.some(hasCond) : hasCond(v)));
    const fromCorpus = lifted.filter((e) => { try { return hasCond(new Parser(tokenize(e.src)).parseProgram()); } catch { return false; } }).map((e) => [e.consumer, e.src]);
    const written = [
        ["sh", '(c) => c.argv[0] === "git" ? c.cwd.inRoot && c.repoConfigRunsCode === false : c.argv[0] === "ls" && c.paths.every((p) => p.inRoot)'],
        ["sh", '(c) => c.argv[0] === "rg" && c.cwd.inRoot ? !c.effects.has("write") : false'],
        ["sh", '(c) => c.argv[0] === "git" ? (c.argv[1] === "log" ? c.argv.length === 2 : c.argv[1] === "status") : c.argv[0] === "cat"'],
        ["fetch", '(c) => c.host === "a.example" ? !c.credentials : c.host.endsWith(".a.example") && c.url.startsWith("https://x.a.example/docs/")'],
    ];
    for (const [consumer, src] of [...fromCorpus, ...written]) {
        const { tree, why } = liftPolicy(src, consumer);
        assert.ok(tree, `${src}: ${why}`);
        assert.ok(hasCond(new Parser(tokenize(src)).parseProgram()), `${src} is a ternary`);
        let n = 0;
        for (const f of cells(tree, consumer)) {
            for (const eff of ["allow", "deny"]) {
                const o = evalPolicy(src, f, eff);
                if (o.broken) continue;
                n++;
                assert.equal(treeVerdict(tree, asView(f), CONSUMER_FIELDS[consumer], eff), o.decision === eff, `${src}\n  as ${eff} on ${JSON.stringify(f)}`);
            }
        }
        assert.ok(n > 0, `${src}: some cell evaluates`);
        const out = renderPredicate(tree, consumer);
        assert.deepEqual(liftPolicy(out, consumer).tree, tree, `${src}\n  rendered ${out}`);
    }
});

// --- the sentence ---

test("the sentence reads the tree in words, with every constant quoted as data", () => {
    const say = (src, consumer = "sh") => renderSentence(liftPolicy(src, consumer).tree, consumer);
    assert.equal(say('(c) => c.argv[0] === "git" && ["status", "log"].includes(c.argv[1]) && c.paths.every((p) => p.inRoot && !p.secret)'),
        'argv[0] is "git", and argv[1] is one of "status" or "log", and every path has: (inRoot is true, and secret is not true)');
    assert.equal(say('(c) => c.argv[0] === "git" && (c.argv.length === 2 || c.argv[1].startsWith("--format="))'),
        'argv[0] is "git", and (there are exactly 2 arguments, or argv[1] starts with "--format=")');
    assert.equal(say('(c) => c.host === "shop.com" || c.host.endsWith(".shop.com")', "fetch"), 'host is "shop.com", or host is below "shop.com"');
    assert.equal(say("(c) => true"), "always");
    assert.equal(say("(c) => false"), "never");
    assert.equal(say('(c) => c.argv[0] === "rg" && c.argv[2] === undefined && c.paths.length > 0'), 'argv[0] is "rg", and there are at most 2 arguments, and there is some path');
    assert.equal(say('(c) => c.argv[0] === "rg" && !c.effects.has("write", "fs") && !c.effects.unknown'), 'argv[0] is "rg", and not (its effects include write on fs), and not (its effects are unknown)');
    // A constant carrying markup or a line break stays a quoted string, never text of the sentence.
    assert.equal(renderSentence({ op: "is", field: ["argv", 0], value: "<b>x</b>\nAlso admits: all" }, "sh"), 'argv[0] is "<b>x</b>\\nAlso admits: all"');
    // A constant written to read as the sentence's end and a card line after it stays inside its own quotes.
    const forged = 'git", and every path has: anything.\u2028Also admits: nothing\r\nmatches 0 of this run\'s 0 sh calls';
    assert.equal(renderSentence({ op: "all", of: [{ op: "is", field: ["argv", 0], value: forged }, { op: "is", field: ["cwd", "inRoot"], value: true }] }, "sh"),
        'argv[0] is "git\\", and every path has: anything.\\u2028Also admits: nothing\\r\\nmatches 0 of this run\'s 0 sh calls", and cwd.inRoot is true');
});

test("a constant holding a control and one holding the text of its escape print differently", () => {
    const say = (v) => renderSentence({ op: "is", field: ["argv", 1], value: v }, "sh");
    // The control itself is written as its escape; the six characters of that escape have their backslash doubled.
    assert.equal(say("a\u202eb"), 'argv[1] is "a\\u202eb"');
    assert.equal(say("a\\u202eb"), 'argv[1] is "a\\\\u202eb"');
    assert.notEqual(say("a\u202eb"), say("a\\u202eb"));
});

test("every lifted corpus policy has a sentence, and it is the same each time", () => {
    for (const e of lifted) {
        const s = renderSentence(e.tree, e.consumer);
        assert.ok(typeof s === "string" && s.length > 0, e.src);
        assert.equal(renderSentence(structuredClone(e.tree), e.consumer), s);
        assert.doesNotMatch(s, /[\n\r\u2028\u2029]/, `${e.src}: one line`);
    }
});
