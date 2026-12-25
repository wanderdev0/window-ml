// sh-unjudged.test.mjs — the line a deny or an ask rule's card has for the calls it cannot be judged on: shown wherever a
// probe breaks the rule, left out only where the rule shows the value is there.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const { ts } = createRequire(import.meta.url)("@ts-morph/common");

globalThis.chrome = {
    runtime: { id: "test", onMessage: { addListener() {} }, getURL: (p) => p },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} }, sync: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} }, onChanged: { addListener() {} },
    },
};
const { checkShRule } = await import("../src/sw/sh-proposal.ts");
const { shProbes, deniedByBreadth } = await import("../src/sw/sh-probes.ts");
const { shCardNote, shRuleCard } = await import("../src/sw/sh-card.ts");
const { unjudgedOn } = await import("../src/sw/sh-unjudged.ts");
const { effectSet, RESOURCE_KINDS } = await import("../src/effects.ts");
const { evalPolicy } = await import("../src/readonly-exec/policy-realm.ts");

const RECORD = { calls: [], whole: true, dropped: false };
const rule = (body, effect = "deny") => { const r = checkShRule(`(c) => ${body}`, effect); assert.equal(r.error, undefined, `${body}: ${r.error}`); return r; };
const proposal = (r, effect) => ({ consumer: "sh", effect, source: r.source, label: "L", sh: { tree: r.tree, breadth: r.breadth } });
const END = " Such a call asks you, or is refused when nobody can be asked.";
const line = (r, effect) => shRuleCard(proposal(r, effect), RECORD).under.find((t) => t.includes("cannot be judged"));
const DASH = 'c.argv[1].startsWith("-")', GIT = 'c.argv[0] === "git"';
const W = (test) => `c.effects.writes.some((r) => ${test})`, IN = 'r.path.startsWith("/r/")', HOST = 'r.host.endsWith(".b.c")';

// --- what shows a value to be there, and what nearly does ---

/** A rule's body, and what it may be judged without: `args`, `fields`. Each proof is followed by its near misses. */
// Not a row: that what `some` or `every` shows of its element is dropped after it. Every list starts with nothing shown, so keeping it would change no answer.
const TABLE = [
    ["no proof", `${GIT} && ${DASH}`, [1]],
    ["no proof, negated", `${GIT} && !${DASH}`, [1]],
    ["not undefined", `${GIT} && c.argv[1] !== undefined && ${DASH}`],
    ["  a guard on another index", `${GIT} && c.argv[0] !== undefined && c.argv[2].startsWith("-")`, [2]],
    ["  a guard after the test", `${GIT} && ${DASH} && c.argv[1] !== undefined`, [1]],
    ["  a guard under a negation", `${GIT} && !(c.argv[1] !== undefined) && ${DASH}`, [1]],
    ["undefined, or the test", `${GIT} && (c.argv[1] === undefined || ${DASH})`],
    ["  the test, or undefined", `${GIT} && (${DASH} || c.argv[1] === undefined)`, [1]],
    ["  not undefined, or the test", `${GIT} && (c.argv[1] !== undefined || ${DASH})`, [1]],
    ["an equality on it", `${GIT} && c.argv[1] === "-x" && ${DASH}`],
    ["  an inequality on it", `${GIT} && c.argv[1] !== "x" && ${DASH}`, [1]],
    ["an equality on a later argument", `${GIT} && c.argv[2] === "x" && ${DASH}`],
    ["  an equality on an earlier argument", `${GIT} && c.argv[1] === "x" && c.argv[2].startsWith("-")`, [2]],
    ["one of a list", `${GIT} && ["-a", "-b"].includes(c.argv[1]) && ${DASH}`],
    ["  one of a list, or something else", `${GIT} && (["-a"].includes(c.argv[1]) || c.cwd.inRoot) && ${DASH}`, [1]],
    ["a count that has it", `${GIT} && c.argv.length === 2 && ${DASH}`],
    ["  a count one short", `${GIT} && c.argv.length === 2 && c.argv[2].startsWith("-")`, [2]],
    ["  a count that is refused", `${GIT} && c.argv.length !== 2 && ${DASH}`, [1]],
    ["  a count that is refused, on the word below it", `c.argv.length !== 2 && c.argv[0].startsWith("g") && ${GIT}`, [0]],
    ["an earlier test of the same argument", `${GIT} && c.argv.length === 2 && ${DASH} && !c.argv[1].startsWith("-o")`],
    ["an earlier test of a later argument", `${GIT} && !c.argv[2].startsWith("-") && ${DASH}`, [2]],
    ["  a later argument is not there", `${GIT} && c.argv[2] === undefined && ${DASH}`, [1]],
    ["both sides show it", `${GIT} && (c.argv[1] === "-a" || c.argv.length === 3) && ${DASH}`],
    ["  one side shows it", `${GIT} && (c.argv[1] === "-a" || c.mode === "host") && ${DASH}`, [1]],
    ["  only the last part of a refused pair shows it", `${GIT} && !(c.cwd.inRoot && c.argv[1] === undefined) && ${DASH}`, [1]],
    ["a regex that is true", `${GIT} && /^-/.test(c.argv[1]) && ${DASH}`],
    ["  a regex that is true without it", `${GIT} && /^un/.test(c.argv[1]) && ${DASH}`, [1]],
    ["  a regex that is false", `${GIT} && !/^x/.test(c.argv[1]) && ${DASH}`, [1]],
    ["  the test's own regex, false", `${GIT} && !/^-/.test(c.argv[1]) && c.argv[1].startsWith("x")`, [1]],
    ["  the test, where the regex is false", `${GIT} && (/^-/.test(c.argv[1]) || c.argv[1].startsWith("x"))`, [1]],
    ["the form that cannot fail", `${GIT} && /^-/.test(c.argv[1])`],
    ["a word of argv", `${GIT} && c.argv.some((x) => x.startsWith("-"))`],
    ["a word some element matches", `c.argv.some((x) => x.startsWith("g")) && c.argv[0].startsWith("g") && ${GIT}`],
    ["  a word no element matches", `!c.argv.some((x) => x.startsWith("x")) && c.argv[0].startsWith("g") && ${GIT}`, [0]],
    ["the program after its name", `${GIT} && c.argv[0].startsWith("g")`],
    ["  the program before its name", `c.argv[0].startsWith("g") && ${GIT}`, [0]],
    ["two arguments", `${GIT} && (!${DASH} || c.argv[3].startsWith("-"))`, [1, 3]],
    ["a path of the call", `${GIT} && c.paths.some((p) => p.path.startsWith("/r/")) && c.cwd.path.startsWith("/r/")`],
    ["a resource's path", `${GIT} && ${W(IN)}`, [], ["path"]],
    ["a resource's host", `${GIT} && ${W(HOST)}`, [], ["host"]],
    ["a resource's path, in a pair", `${GIT} && c.effects.pairs.every((e) => e.res.path.startsWith("/r/"))`, [], ["path"]],
    ["the kind that has it", `${GIT} && ${W(`r.kind === "fs" && ${IN}`)}`],
    ["  the kind of a pair", `${GIT} && c.effects.pairs.some((e) => e.op === "write" && e.res.kind === "fs" && e.res.path.startsWith("/r/"))`],
    ["  another kind", `${GIT} && ${W(`r.kind === "net" && ${IN}`)}`, [], ["path"]],
    ["  the kind is not another", `${GIT} && ${W(`r.kind !== "net" && ${IN}`)}`, [], ["path"]],
    ["  one of two kinds", `${GIT} && ${W(`["fs", "net"].includes(r.kind) && ${IN}`)}`, [], ["path"]],
    ["  the kind on one side", `${GIT} && ${W(`(r.kind === "fs" || !r.secret) && ${IN}`)}`, [], ["path"]],
    ["  the kind, after", `${GIT} && ${W(`${IN} && r.kind === "fs"`)}`, [], ["path"]],
    ["  the kind of another element", `${GIT} && ${W('r.kind === "fs"')} && ${W(IN)}`, [], ["path"]],
    ["not that kind, or the test", `${GIT} && c.effects.writes.every((r) => r.kind !== "fs" || ${IN})`],
    ["the path itself", `${GIT} && ${W(`(r.path === "/r/x" && ${IN})`)}`],
];

test("the line names what a rule tests as text without showing it is there, and is left out for each proof", () => {
    assert.equal(new Set(TABLE.map(([n]) => n)).size, TABLE.length);
    for (const [name, body, args = [], fields = []] of TABLE) {
        const r = rule(body);
        assert.deepEqual(unjudgedOn(r.tree), { args, fields }, name);
        for (const effect of ["deny", "ask"]) assert.equal(line(r, effect) !== undefined, args.length + fields.length > 0, `${effect}: ${name}`);
    }
});

test("an `every` that is false shows what its test shows where it is false, not where it is true", () => {
    // Not in TABLE: no probe is both short of argument 1 and has a write, so the call that breaks the rule is made here.
    const r = rule(`${GIT} && !c.effects.writes.every((r) => c.argv.length === 2) && ${DASH}`);
    assert.deepEqual(unjudgedOn(r.tree), { args: [1], fields: [] });
    const wrote = [...shProbes(r.tree, r.breadth)].map((p) => p.facts).find((f) => f.argv[0] === "git" && effectSet(f.effects).writes.length);
    assert.match(evalPolicy(r.source, { ...wrote, argv: ["git"] }, "deny").broken, /startsWith/);
    assert.deepEqual(evalPolicy(r.source, { ...wrote, argv: ["git", "-x", "y"] }, "deny"), { decision: "deny" }, "control: the same call with the argument");
    assert.ok([...shProbes(r.tree, r.breadth)].every((p) => !evalPolicy(r.source, p.facts, "deny").broken), "a probe breaks it now: move it to TABLE");
});

test("a resource's kind shows a field only where every resource of that kind has it, and a kind the analysis does not list shows nothing", () => {
    // The union itself, read from where it is declared: each member's kind, and the fields it always has.
    const file = ts.createSourceFile("effects.ts", readFileSync(new URL("../src/effects.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
    const union = file.statements.find((s) => ts.isTypeAliasDeclaration(s) && s.name.text === "Resource").type;
    const members = union.types.map((m) => ({ kind: m.members.find((f) => f.name.text === "kind").type.literal.text, always: m.members.filter((f) => !f.questionToken && f.type.kind === ts.SyntaxKind.StringKeyword).map((f) => f.name.text) }));
    assert.deepEqual([...new Set(members.map((m) => m.kind))].sort(), [...RESOURCE_KINDS].sort());
    const shown = [];
    for (const kind of RESOURCE_KINDS) for (const [field, t] of [["path", IN], ["host", HOST]]) {
        const body = `${GIT} && ${W(`r.kind === "${kind}" && ${t}`)}`;
        // The one kind a rule cannot name: no rule with it reaches the analysis.
        if (kind === "api") { assert.match(checkShRule(`(c) => ${body}`, "deny").error ?? "", /the resource kind api, which the rule language does not have/, field); continue; }
        const { fields } = unjudgedOn(rule(body).tree);
        if (fields.length) { assert.deepEqual(fields, [field]); continue; }
        shown.push(`${kind} ${field}`);
        for (const m of members.filter((x) => x.kind === kind)) assert.ok(m.always.includes(field), `every ${kind} resource has a ${field}`);
    }
    assert.deepEqual(shown, ["fs path", "net host"]);
});

// --- the probes hold the line to its word ---

/** What a call lacks, by the names the line uses. */
const lacks = (facts, { args, fields }) => args.some((k) => facts.argv.length <= k)
    || fields.some((f) => effectSet(facts.effects).pairs.some((e) => e.res[f] === undefined));

test("a probe that breaks a rule lacks what its line names, a rule with no line breaks on no probe, and a rule with one breaks on some", () => {
    for (const [name, body] of TABLE) {
        const r = rule(body), un = unjudgedOn(r.tree), told = un.args.length + un.fields.length > 0;
        let broke = 0;
        for (const { facts } of shProbes(r.tree, r.breadth)) if (evalPolicy(r.source, facts, "deny").broken) { broke++; assert.ok(lacks(facts, un), `${name}: ${JSON.stringify(facts.argv)}`); }
        assert.equal(broke > 0, told, `${name}: ${broke} probes break it`);
    }
});

test("a probe a rule matches is never outside the breadth its card lists", () => {
    let matched = 0;
    for (const [name, body] of TABLE) for (const effect of ["allow", "deny", "ask"]) {
        const r = rule(body, effect);
        for (const { facts, flag } of shProbes(r.tree, r.breadth)) if (evalPolicy(r.source, facts, effect).decision === effect) { matched++; assert.equal(deniedByBreadth(r.breadth, facts, flag), false, `${effect} ${name}: ${JSON.stringify(facts.argv)}`); }
    }
    assert.ok(matched > 1000, String(matched));
});

test("the probes hold a call without every argument and every field a rule tests as text", () => {
    for (const program of ["git", "curl", "zzz"]) {
        for (const k of [1, 2, 5]) for (const not of ["", "!"]) for (const test of [`c.argv[${k}].startsWith("-")`, `/^-/.test(c.argv[${k}])`]) {
            const r = rule(`c.argv[0] === "${program}" && ${not}${test}`), lengths = new Set([...shProbes(r.tree, r.breadth)].map((p) => p.facts.argv.length));
            for (let n = 1; n <= k; n++) assert.ok(lengths.has(n), `${program}, ${not}${test}: no call of ${n} word(s)`);
        }
        for (const list of ["reads", "writes", "pairs"]) for (const [f, t] of [["path", '.startsWith("/r/")'], ["host", '.endsWith(".b.c")']]) {
            const res = (x) => (list === "pairs" ? x.res : x);
            const r = rule(`c.argv[0] === "${program}" && c.effects.${list}.some((x) => x${list === "pairs" ? ".res" : ""}.${f}${t})`);
            assert.ok([...shProbes(r.tree, r.breadth)].some((p) => effectSet(p.facts.effects)[list].some((x) => res(x)[f] === undefined)), `${program} ${list} ${f}`);
        }
    }
});

// --- the words ---

test("the line's words, on the card and in its prose, for a deny and an ask; an allow has none", () => {
    for (const [body, words] of [
        [`${GIT} && ${DASH}`, "with no argument 1"],
        [`${GIT} && (!${DASH} || c.argv[3].startsWith("-"))`, "with no argument 1 or 3"],
        [`${GIT} && ${W(IN)}`, "with an effect that has no path"],
        [`${GIT} && ${DASH} && ${W(HOST)}`, "with no argument 1, or with an effect that has no host"],
        [`c.argv[0].startsWith("g") && ${GIT}`, "that runs no program"],
        // Every argument is named, however many: the line is not cut as the card's lists are.
        [[GIT, ...Array.from({ length: 14 }, (_, i) => `c.argv[${i + 1}].startsWith("-")`)].join(" && "), "with no argument 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13 or 14"],
    ]) {
        const r = rule(body), want = `This rule cannot be judged on a call ${words}.${END}`;
        for (const effect of ["deny", "ask"]) {
            assert.equal(line(r, effect), want);
            assert.ok(shCardNote(proposal(r, effect), RECORD).split("\n").includes(want), effect);
        }
        assert.equal(line(r, "allow"), undefined);
        assert.ok(!shCardNote(proposal(r, "allow"), RECORD).includes("cannot be judged"));
    }
});
