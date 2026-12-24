// sh-proof.test.mjs — that a flag the card of a proposed "sh" rule leaves out passes only when no admitted call carries it (#2512).
//
// The oracle is brute force: every call of a made-up program up to a length, and which flags describeCall lets each one
// have an effect by. It shares nothing with the proofs it checks.

import { test } from "node:test";
import assert from "node:assert/strict";

const { liftPolicy, CONSUMER_FIELDS } = await import("../src/readonly-exec/policy-lift.ts");
const { evalTree } = await import("../src/readonly-exec/policy-tree.ts");
const { describeCall, describePre } = await import("../src/shell/program-manifest.ts");
const { deriveBreadth } = await import("../src/shell/sh-breadth.ts");
const { SHIPPED_MANIFESTS } = await import("../src/shell/sh-call.ts");
const { unprovedFlags } = await import("../src/sw/sh-proof.ts");
const { freshAfter } = await import("../src/sw/sh-ways.ts");
const { shProbes } = await import("../src/sw/sh-probes.ts");
const { effectSet } = await import("../src/effects.ts");
const { DEEP_MANIFESTS, KNOT_MANIFESTS, FLAVOURED_MANIFESTS } = await import("./fixtures/deep-manifest.mjs");
const MADE_UP = { ...DEEP_MANIFESTS, ...KNOT_MANIFESTS };

/** The rule over one program's calls, lifted, with its breadth. */
const ruleOf = (when, manifests) => {
    const { tree } = liftPolicy(`(c) => ${when}`, "sh");
    assert.ok(tree, `control: the rule lifts: ${when}`);
    return { tree, breadth: deriveBreadth(tree, manifests) };
};
/** The flags left unproved, for a card that lists no flag at all, or the card given. */
const unproved = (r, programs, manifests, warnings = []) => unprovedFlags(r.tree, { ...r.breadth, warnings }, programs, manifests);
/** A linear congruential generator, so a failure names a rule that can be made again. */
const seeded = (seed) => { let s = seed; return (n) => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return Math.floor(s / 2 ** 32 * n); }; };

// --- the oracle: every call up to a length, and the flags it carries ---

/** A manifest with every effect taken away but the one of `flag` at `under`. */
function onlyFlag(m, under, flag) {
    const strip = (cmd, at) => ({ ...cmd,
        flags: Object.fromEntries(Object.entries(cmd.flags ?? {}).map(([f, s]) => [f, { ...s, effects: f === flag && at.join(" ") === under ? ["runs-code"] : [] }])),
        ...(cmd.subcommands ? { subcommands: Object.fromEntries(Object.entries(cmd.subcommands).map(([n, s]) => [n, strip(s, [...at, n])])) } : {}) });
    return { ...m, command: strip(m.command, []) };
}
/** Every "subcommands flag" of a manifest that has an effect. */
const effectful = (cmd, under = []) => [...Object.entries(cmd.flags ?? {}).filter(([, s]) => s.effects?.length).map(([f]) => ({ under: under.join(" "), flag: f, name: [...under, f].join(" ") })),
    ...Object.entries(cmd.subcommands ?? {}).flatMap(([n, s]) => effectful(s, [...under, n]))];
/** Every call of `words` up to `most` words after the program, with the names of the flags that give it an effect. */
function everyCall(m, words, most) {
    const flags = effectful(m.command).map((f) => ({ ...f, m: onlyFlag(m, f.under, f.flag) })), out = [];
    const add = (argv) => {
        out.push({ argv, carried: flags.filter((f) => describePre(argv, f.m, { version: "1.0.0" }).terms.some((t) => t.term === "runs-code")).map((f) => f.name) });
        if (argv.length <= most) for (const w of words) add([...argv, w]);
    };
    add([m.program]);
    return out;
}
const WORDS = {
    deep: ["--v0", "--v1", "--p0", "--p1", "--e0", "--e1", "--e2", "-s", "-t", "a", "b", "x", "V"],
    knot: ["-o", "-oV", "--out", "--out=V", "-q", "-qo", "-qoV", "-qr", "-r", "-n", "-nr", "a", "V"],
};
const CALLS = Object.fromEntries(Object.entries(WORDS).map(([p, words]) => [p, everyCall(MADE_UP[p], words, 3)]));
const admits = (tree, argv) => evalTree(tree, { argv, program: { path: `/bin/${argv[0]}` }, described: true, paths: [] }, CONSUMER_FIELDS.sh);
/** The names one program file may be called by. */
const calledBy = (program) => [program, `/bin/${program}`, "alias"];
/** The flags some admitted call of the oracle's carries, each with one such call. */
function carriedBy(tree, program) {
    const out = new Map(), facts = { program: { path: `/bin/${program}` }, described: true, paths: [] };
    for (const c of CALLS[program]) {
        if (c.carried.every((f) => out.has(f))) continue;
        const name = calledBy(program).find((n) => evalTree(tree, { ...facts, argv: [n, ...c.argv.slice(1)] }, CONSUMER_FIELDS.sh));
        if (name) for (const f of c.carried) out.set(f, [name, ...c.argv.slice(1)].join(" "));
    }
    return out;
}

test("control: the oracle knows the flags calls carry, in each spelling and at the level each is read at", () => {
    const of = (program, ...argv) => CALLS[program].find((c) => c.argv.slice(1).join(" ") === argv.join(" ")).carried;
    assert.deepEqual(of("deep", "-s"), ["-s"]);
    assert.deepEqual(of("deep", "a", "-s"), ["a -s"]);
    assert.deepEqual(of("deep", "a", "x", "--e2"), ["a x --e2"]);
    assert.deepEqual(of("deep", "--v0", "--e0"), [], "a value is no flag");
    for (const call of [["-oV"], ["-qoV"], ["-qo", "V"]]) assert.deepEqual(of("knot", ...call), ["-o"], call.join(" "));
    assert.deepEqual(of("knot", "a", "--out=V"), ["a --out"]);
    assert.deepEqual(of("knot", "-nr"), [], "the letters after a value's flag are its value");
});

// --- the fuzzer ---

/** A random rule over a program's words: conditions on places, on every word, on some word and on the length, some of them under an "or" or a "not". */
function randomRule(pick, program) {
    const words = WORDS[program], word = () => words[pick(words.length)], q = JSON.stringify, prefix = () => { const w = word(); return pick(3) ? w : w.slice(0, 1 + pick(w.length)); };
    const place = () => `c.argv[${1 + pick(3)}]`;
    const on = (v) => [() => `${v}.startsWith(${q(prefix())})`, () => `!${v}.startsWith(${q(prefix())})`][pick(2)]();
    const atom = () => [
        () => `c.argv[1] === ${q(word())}`, () => `${place()} === ${q(word())}`, () => `!(${place()} === ${q(word())})`,
        () => `${q([word(), word()])}.includes(${place()})`, () => on(place()),
        () => `c.argv.every((v) => !v.startsWith(${q(prefix())}))`, () => `c.argv.every((v) => !v.startsWith(${q(prefix())}) || v.startsWith(${q(word())}))`,
        () => `c.argv.every((v) => !(${Array.from({ length: 2 + pick(4) }, () => `v.startsWith(${q(prefix())})`).join(" || ")}))`,
        () => `c.argv.some((v) => v.startsWith(${q(prefix())}))`, () => `c.argv.length === ${2 + pick(3)}`,
    ][pick(10)]();
    const part = (d) => (d && !pick(3) ? (pick(3) ? `(${part(d - 1)} || ${part(d - 1)} && ${part(d - 1)})` : `!(${part(d - 1)} && ${part(d - 1)})`) : atom());
    // The program by the name it is called by, by its path, or by either, and the names it is then judged for.
    const path = `/bin/${program}`, named = `c.argv[0] === ${q(program)}`, at = `c.program.path === ${q(path)}`;
    const [head, programs] = [[named, [program]], [named, [program]], [at, [path]], [`${at} && c.argv[0] !== ${q(path)}`, [path]], [`${at} && c.argv[0].startsWith("al")`, [path]],
        [`${at} && ${named}`, [program, path]], [`(${named} && ${part(1)} || ${at} && c.argv[0].startsWith("/"))`, [program, path]]][pick(7)];
    return { when: `${head} && ${Array.from({ length: 1 + pick(4) }, () => part(2)).join(" && ")}`, programs };
}
for (const [program, seed, floor] of [["deep", 777, 150], ["knot", 424242, 80]]) test(`random rules over ${program}: no flag proved absent is in a call the rule admits, by brute force`, () => {
    const pick = seeded(seed), seen = { rules: 0, proved: 0, carried: 0 }, all = effectful(MADE_UP[program].command).map((f) => f.name);
    for (let i = 0; i < 400; i++) {
        const { when, programs } = randomRule(pick, program), { tree } = liftPolicy(`(c) => ${when}`, "sh");
        if (!tree) continue;
        const left = unprovedFlags(tree, { warnings: [] }, programs, MADE_UP), carried = carriedBy(tree, program);
        for (const [f, call] of carried) assert.ok(left.includes(f), `${f} was proved absent, and "${call}" is admitted by ${when}`);
        // A rule that admits no call says nothing of a proof.
        if (!carried.size) continue;
        seen.rules++; seen.carried += carried.size; seen.proved += all.filter((f) => !left.includes(f)).length;
    }
    assert.ok(seen.rules >= 150 && seen.carried >= 500 && seen.proved >= floor, `control: rules with both kinds were tried: ${JSON.stringify(seen)}`);
});

// --- near misses: one condition short of each proof ---

/** For each proof: the rule it holds for, the rule one condition short of it, the flag, and a call the second admits. */
const NEAR = [
    ["word: one place is left unconstrained", "deep", 'c.argv.every((v) => !v.startsWith("--e0"))', '!(c.argv[1].startsWith("--e0")) && !(c.argv[2].startsWith("--e0"))', "--e0", "--p0 --p0 --e0"],
    ["word: a longer prefix still admits the flag", "deep", 'c.argv.every((v) => !v.startsWith("--e0"))', 'c.argv.every((v) => !v.startsWith("--e0="))', "--e0", "--e0"],
    ["word: letters that stand together still carry the flag", "knot", 'c.argv.every((v) => !v.startsWith("-") || v.startsWith("--"))', 'c.argv.every((v) => !v.startsWith("-r"))', "-r", "-qr"],
    ["word: the flag's value attached is still admitted", "knot", 'c.argv.every((v) => !v.startsWith("--out"))', 'c.argv.every((v) => !v.startsWith("--out") || v.startsWith("--out="))', "--out", "--out=V"],
    ["length: only a value after the flag's `=` is still admitted at its one place", "knot", 'c.argv.every((v) => !v.startsWith("--out")) && c.argv.length === 2', 'c.argv.every((v) => !v.startsWith("--out") || v.startsWith("--out=")) && c.argv[1] !== "--out=" && c.argv.length === 2', "--out", "--out=V"],
    ["length: one late place is free", "deep", 'c.argv[1] === "--p0" && c.argv[2] === "--p0" && c.argv.length === 3', 'c.argv[1] === "--p0" && c.argv[2] === "--p0" && c.argv.length === 4', "--e0", "--p0 --p0 --e0"],
    ["length: the free place is before a listed one", "deep", 'c.argv[1] === "--p0" && c.argv[2] === "--p0" && c.argv.length === 3', 'c.argv[2] === "--p0" && c.argv.length === 3', "--e0", "--e0 --p0"],
    ["length: a word fewer than the levels still to enter need", "deep", 'c.argv[1] === "a" && c.argv.length === 3', 'c.argv[1] === "a" && c.argv.length === 4', "a x --e2", "a x --e2"],
    ["length: one of two lengths has room", "deep", 'c.argv[1] === "a" && c.argv.length === 2', 'c.argv[1] === "a" && (c.argv.length === 2 || c.argv.length === 3)', "a --e1", "a --e1"],
    ["level: the first words reach the flag's own level", "deep", 'c.argv[1] === "a" && c.argv[2] === "x"', 'c.argv[1] === "a"', "a --e1", "a --e1"],
    ["level: the first words reach a level above the flag's", "deep", 'c.argv[1] === "b"', 'c.argv[1] === "--p0"', "a --e1", "--p0 a --e1"],
    ["level: a listed word is the flag, before the subcommand", "deep", 'c.argv[1] === "--p0" && c.argv[2] === "a"', '["--p0", "--e0"].includes(c.argv[1]) && c.argv[2] === "a"', "--e0", "--e0 a"],
    ["level: the subcommand's word is a value", "deep", 'c.argv[1] === "a"', 'c.argv[1] === "--v0" && c.argv[2] === "a"', "--e0", "--v0 a --e0"],
];
for (const [name, program, proved, short, flag, call] of NEAR) test(`near miss, ${name}: the proof holds with the condition and not without it`, () => {
    const of = (rest) => ruleOf(`c.argv[0] === "${program}" && ${rest}`, MADE_UP);
    const yes = of(proved), no = of(short), argv = [program, ...call.split(" ")];
    assert.ok(CALLS[program].some((c) => c.argv.join(" ") === argv.join(" ") && c.carried.includes(flag)), "control: the call carries the flag");
    assert.ok(admits(no.tree, argv) && !carriedBy(yes.tree, program).has(flag), "control: only the second rule admits such a call");
    assert.ok(!unproved(yes, [program], MADE_UP).includes(flag), "proved with the condition");
    assert.ok(unproved(no, [program], MADE_UP).includes(flag), "not proved without it");
});
test("near miss, an \"or\" over two programs: the other program's half is set aside only when it admits none of this one's calls", () => {
    const left = (other) => unproved(ruleOf(`(${other} || c.argv[0] === "deep" && c.argv[1] === "a")`, MADE_UP), ["deep"], MADE_UP);
    assert.ok(!left('c.argv[0] === "knot"').includes("--e0"));
    for (const other of ['["knot", "deep"].includes(c.argv[0])', 'c.argv[0].startsWith("de")', '!(c.argv[0] === "knot")']) assert.ok(left(other).includes("--e0"), other);
});
test("near miss, a program named by its path: the word it is called by may be another name", () => {
    const left = (rest) => unproved(ruleOf(`c.program.path === "/usr/bin/deep" && ${rest}`, MADE_UP), ["/usr/bin/deep"], MADE_UP);
    for (const word of ['c.argv[0] !== "/usr/bin/deep"', 'c.argv[0] === "deep"', 'c.argv[0].startsWith("de")', 'c.argv.every((v) => !v.startsWith("/usr"))'])
        assert.ok(left(`${word} && c.argv[1] === "--e0" && c.argv.length === 2`).includes("--e0"), word);
    assert.ok(!left('c.argv[0] !== "/usr/bin/deep" && c.argv[1] === "a" && c.argv.length === 2').includes("--e0"), "a proof of the words still holds");
    assert.ok(!left('(c.argv[0] === "knot" && c.program.path === "/usr/bin/knot" || c.argv[1] === "a")').includes("--e0"), "a way that wants another path is set aside");
});
test("a program no manifest describes: the card says so, by whichever name the rule gives it, and not of a name the rule only rules out", () => {
    for (const [when, name] of [['c.argv[0] === "wrapper"', "wrapper"], ['c.program.path === "/bin/wrapper"', "/bin/wrapper"], ['c.program.path === "/bin/wrapper" && c.argv[0] !== "/bin/wrapper" && c.argv[1] === "--e0"', "/bin/wrapper"]]) {
        const r = ruleOf(when, MADE_UP);
        assert.deepEqual(unproved(r, [name], MADE_UP, r.breadth.warnings), [], `the true card of ${when}`);
        assert.deepEqual(unproved(r, [name], MADE_UP, r.breadth.warnings.filter((w) => w.kind !== "unannotated")), [name], when);
    }
    const other = ruleOf('c.program.path === "/bin/deep" && c.argv[0] !== "wrapper"', MADE_UP);
    assert.deepEqual(unproved(other, ["/bin/deep", "wrapper"], MADE_UP, other.breadth.warnings), []);
});
test("a flag with two spellings and a value: each spelling is proved absent on its own", () => {
    const left = (rest) => unproved(ruleOf(`c.argv[0] === "knot" && ${rest}`, MADE_UP), ["knot"], MADE_UP).filter((f) => /^-(o|-out)$/.test(f));
    assert.deepEqual(left('c.argv.every((v) => !v.startsWith("--out"))'), ["-o"]);
    assert.deepEqual(left('c.argv.every((v) => !v.startsWith("-") || v.startsWith("--"))'), ["--out"]);
    assert.deepEqual(left('c.argv.every((v) => !v.startsWith("-"))'), []);
});
test("a flag only one flavour of a program has is left unproved like any other", () => {
    assert.deepEqual(unproved(ruleOf('c.argv[0] === "tool"', FLAVOURED_MANIFESTS), ["tool"], FLAVOURED_MANIFESTS), ["--out"]);
});
test("a fresh word after a prefix begins with none of the constants that go on from it, also when they take every letter and digit", () => {
    const known = [..."0123456789abcdefghijklmnopqrstuvwxyz"].map((ch) => `--p${ch}`);
    const word = freshAfter("--p", known);
    assert.ok(word.startsWith("--p") && word.length > 3, word);
    assert.ok(!known.some((k) => word.startsWith(k)), word);
});

// --- the level fact the third proof rests on ---

/** Every word a manifest names, and some it does not. */
function wordsOf(m) {
    const words = new Set(["--", "-", "", "-5", "--zzz", "-zz", "x", "a=b"]);
    const walk = (cmd) => { for (const f of [...Object.keys(cmd.flags ?? {}), ...Object.keys(cmd.primaries ?? {})]) words.add(f); for (const [n, s] of Object.entries(cmd.subcommands ?? {})) { words.add(n); walk(s); } };
    walk(m.command);
    return [...words];
}
const EVERY_MANIFEST = [...Object.values(SHIPPED_MANIFESTS), ...Object.values(MADE_UP)];
const levelOf = (argv, m) => describeCall(argv, m).subcommand;
const begins = (level, whole) => level.every((w, i) => whole[i] === w);
test("the level describeCall reads only deepens as words are added: every call of two words after the program, three for a small manifest", () => {
    let calls = 0, deepened = 0;
    for (const m of EVERY_MANIFEST) {
        const words = wordsOf(m), most = words.length <= 40 ? 3 : 2;
        const add = (argv, level) => { for (const w of words) {
            const next = [...argv, w], now = levelOf(next, m);
            if (!begins(level, now)) assert.fail(`${next.join(" ")}: from "${level.join(" ")}" to "${now.join(" ")}"`);
            calls++; if (now.length > level.length) deepened++;
            if (next.length <= most) add(next, now);
        } };
        add([m.program], levelOf([m.program], m));
    }
    assert.ok(calls >= 200_000 && deepened >= 500, `control: ${calls} calls, ${deepened} that entered a subcommand`);
});
test("the level describeCall reads only deepens as words are added: random longer calls", () => {
    const pick = seeded(31337);
    let prefixes = 0, deep = 0;
    for (const m of EVERY_MANIFEST) {
        const names = wordsOf(m), words = [...names, ...names.map((w) => `${w}=v`), ...names.map((w) => `${w}v`)], subs = names.filter((w) => /^[a-z]/.test(w));
        for (let i = 0; i < 4000; i++) {
            const argv = [m.program, ...Array.from({ length: 3 + pick(5) }, () => { const from = pick(20) < 9 ? subs : words; return from[pick(from.length)]; })], whole = levelOf(argv, m);
            if (whole.length) deep++;
            for (let k = 1; k < argv.length; k++, prefixes++) if (!begins(levelOf(argv.slice(0, k), m), whole)) assert.fail(`${argv.slice(0, k).join(" ")} | ${argv.join(" ")}`);
        }
    }
    assert.ok(prefixes >= 200_000 && deep >= 5000, `control: ${prefixes} prefixes, ${deep} calls with a subcommand`);
});

// --- ordinary rules over the shipped programs ---

/** Rules a person or a model would write over the shipped programs. */
function ordinaryRules() {
    const p = (n) => `c.argv[0] === "${n}"`, at = (i, w) => `c.argv[${i}] === "${w}"`, oneOf = (i, ...w) => `${JSON.stringify(w)}.includes(c.argv[${i}])`;
    const roots = "c.paths.every((p) => p.inRoot && !p.secret)", no = (...f) => f.map((x) => `!c.argv.some((v) => v.startsWith("${x}"))`).join(" && ");
    const git = ["log", "diff", "show", "status", "blame", "branch", "fetch", "push", "ls-files", "rev-parse"].flatMap((s) => {
        const g = `${p("git")} && ${at(1, s)}`;
        return [g, `${g} && ${roots}`, `${g} && ${no("--output")}`, `${g} && c.argv.length === 2`, `${g} && c.mode === "host" && c.cwd.inRoot`, `${p("git")} && ${at(1, "--no-pager")} && ${at(2, s)}`, `${p("git")} && ${at(1, "-C")} && ${at(3, s)}`];
    });
    const files = ["rg", "jq", "cat", "ls", "head", "tail", "wc", "find", "rm", "cp", "mv"].flatMap((n) => [p(n), `${p(n)} && ${roots}`, `${p(n)} && ${no("-f")}`, `${p(n)} && c.argv.length === 3 && ${roots}`]);
    const gh = [["pr", "list"], ["pr", "view"], ["pr", "create"], ["pr", "diff"], ["issue", "list"], ["issue", "view"], ["issue", "create"], ["run", "view"], ["run", "list"], ["repo", "view"], ["release", "list"]]
        .flatMap(([a, b]) => { const g = `${p("gh")} && ${at(1, a)}`; return [g, `${g} && ${at(2, b)}`, `${g} && ${at(2, b)} && ${no("--web")}`]; });
    return [...new Set([...git, ...files, ...gh,
        `${p("git")} && ${oneOf(1, "log", "diff", "show", "status")}`, p("git"), `${p("git")} && !(${at(1, "push")})`, `${p("git")} && !c.effects.has("write")`,
        `${p("git")} && ${at(1, "-C")} && ${oneOf(3, "log", "diff")} && ${no("--output")}`, `${p("rg")} && ${no("--pre", "--hostname-bin", "-z", "--search-zip")} && ${roots}`,
        `${p("find")} && ${no("-exec", "-delete", "-ok", "-fprint", "-fls")} && ${roots}`, `${p("gh")} && ${oneOf(1, "pr", "issue")} && ${oneOf(2, "list", "view")}`,
        `${p("gh")} && ${at(1, "api")} && ${no("-X", "--method", "-f", "-F", "--field", "--raw-field", "--input")}`, `c.program.path === "/usr/bin/git" && ${at(1, "log")}`,
        `(${p("git")} && ${at(1, "log")} || ${p("ls")})`, `${oneOf(0, "cat", "head", "tail")} && ${roots}`])];
}
const programsOf = ({ breadth }) => new Set([...breadth.program.values, ...breadth.programPath.values.map((x) => x.split("/").pop())]);
test("ordinary rules over the shipped programs: none has an unproved flag with its own card", () => {
    const rules = ordinaryRules();
    for (const when of rules) { const r = ruleOf(when, SHIPPED_MANIFESTS); assert.deepEqual(unproved(r, programsOf(r), SHIPPED_MANIFESTS, r.breadth.warnings), [], when); }
    assert.ok(rules.length >= 140, `control: ${rules.length} rules`);
});
test("evidence, not a proof: for every warning of those rules that is proved impossible, the probes find no admitted call that carries the flag", () => {
    let proved = 0, kept = 0;
    for (const when of ordinaryRules()) {
        const r = ruleOf(when, SHIPPED_MANIFESTS), left = new Set(unproved(r, programsOf(r), SHIPPED_MANIFESTS));
        const name = (under, flag) => [...under, flag].join(" ");
        const impossible = new Set(r.breadth.warnings.filter((w) => w.flag !== undefined && !left.has(name(w.under, w.flag))).map((w) => name(w.under, w.flag)));
        proved += impossible.size; kept += left.size;
        for (const p of shProbes(r.tree, r.breadth)) if (p.flag && impossible.has(name(p.flag.under, p.flag.flag)))
            assert.ok(!evalTree(r.tree, { ...p.facts, effects: effectSet(p.facts.effects) }, CONSUMER_FIELDS.sh), `${p.facts.argv.join(" ")} is admitted by ${when}`);
    }
    assert.ok(proved >= 100 && kept >= 500, `control: ${proved} proved impossible, ${kept} not`);
});
