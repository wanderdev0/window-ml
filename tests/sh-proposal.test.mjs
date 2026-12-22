// sh-proposal.test.mjs — propose_policy over ml.sh calls (#2512 slice 2): the per-run tool, lift-or-refuse, the probes, the
// run's sh-call record, the derived card, approval and judging, and the upgrade rows.

// Written before the build: every row is `{ todo }`, named for what it will assert. Each turns into a real row, red first,
// in the commit before the code that makes it pass. A row may move to the suite that already holds its neighbours
// (the tool's bytes beside tests/propose-policy.test.mjs, the card beside tests/background-sessions.test.js) when it is built.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const todo = (name) => test(name, { todo: "slice 2 of #2512: written before the build" }, () => {});

// --- the tool, per run ---

const { proposePolicyTool } = await import("../src/tools/propose-policy-tool.ts");
const PP = await import("../src/sw/policy-proposal.ts");
/** What the model reads of the tool: its summary, description and parameters. */
const facing = (t) => JSON.stringify({ summary: t.summary, description: t.description, parameters: t.parameters });

test("without the shell, propose_policy's description and parameters are byte-identical to main's and name no sh", () => {
    for (const t of [proposePolicyTool((d) => d), proposePolicyTool((d) => d, undefined, { shell: false })]) {
        // main at 1071269d3, hashed before this slice.
        assert.equal(createHash("sha256").update(facing(t)).digest("hex"), "a8421d87d651b3a71cc26ff78e9e62cb31aa2190163746d54e13ad7690f44cbc");
        assert.ok(!/"sh"|ml\.sh|argv/.test(facing(t)));
    }
});

test("with the shell, the consumer enum holds sh, the description its sh clause, and `when` names argv, program.path, cwd and paths, under 1,360 characters", () => {
    const t = proposePolicyTool((d) => d, undefined, { shell: true });
    const p = t.parameters.properties;
    assert.equal(p.consumer, undefined, "the one-rule form names no consumer field, as on main");
    assert.deepEqual(p.rules.items.properties.consumer.enum, ["fetch", "act", "setting", "sh"]);
    assert.match(t.description, /"sh": ml\.sh calls, put to the person only when the rule lifts/);
    for (const f of ["argv", "program.path", "cwd", "paths"]) assert.ok(p.when.description.includes(f), f);
    const text = JSON.stringify([t.description, t.parameters]);
    assert.ok(!/ {2}/.test(text), "no run of two spaces");
    assert.ok(text.length < 1360, `${text.length} characters`);
});

test("in a run without the shell, an sh proposal is refused with the sentence that names the run's consumers", () => {
    const rule = { consumer: "sh", effect: "allow", when: '(c) => c.argv[0] === "git"', label: "Run git" };
    for (const opts of [undefined, { shell: false }]) {
        assert.deepEqual(PP.checkProposal(rule, opts), { error: 'Error: "consumer" must be "fetch", "act" or "setting".' });
        assert.deepEqual(PP.checkProposals({ rules: [rule] }, opts), { error: 'Error: rule 1: "consumer" must be "fetch", "act" or "setting".' });
    }
    assert.deepEqual(PP.checkProposal({ ...rule, consumer: "shell" }, { shell: true }), { error: 'Error: "consumer" must be "fetch", "act", "setting" or "sh".' });
});
test("the tool the worker runs is built with the run's own shell flag, so what the model read and what checks the call agree", async () => {
    const W = await import("../src/sw/worker-tools.ts");
    const L = await import("../src/sw/sw-local-tools.ts");
    const rule = { consumer: "sh", effect: "allow", when: '(c) => c.argv[0] === "git"', label: "Run git" };
    for (const shell of [false, true]) {
        const id = `run-shp-${shell}`;
        const [read] = W.workerToolTexts(id, ["propose_policy"], shell);
        const [runs] = W.buildWorkerTools(id, 5, () => "https://x.example/", ["propose_policy"], undefined, shell);
        const shown = L.workerTexts(id, { tools: [{ name: "propose_policy" }], ...(shell ? { shell: true } : {}) }).get("propose_policy");
        assert.equal(facing(read), facing(proposePolicyTool((d) => d, undefined, { shell })));
        assert.equal(facing(runs), facing(read), "the tool that runs is the tool the model read");
        // What the model is shown adds the shared `title` field; the rest is the tool's own.
        const { title: _t, ...rest } = shown.parameters.properties;
        assert.equal(JSON.stringify(rest), JSON.stringify(read.parameters.properties));
        assert.equal(shown.description.includes('"sh": ml.sh calls'), shell);
        const out = String(await runs.run(rule));
        assert.equal(out.includes('"consumer" must be "fetch", "act" or "setting".'), !shell, out);
        W.dropWorkerTools(id);
    }
});

// --- lift or refuse ---

const LIFT = await import("../src/readonly-exec/policy-lift.ts");
const TREE = await import("../src/readonly-exec/policy-tree.ts");
const SHP = await import("../src/sw/sh-proposal.ts");
const { BREADTH_ATOM_CAP, BREADTH_REACH_CAP, deriveBreadth } = await import("../src/shell/sh-breadth.ts");
const SH_RULE = { consumer: "sh", effect: "allow", when: '(c) => c.argv[0] === "git"', label: "Run git" };
const SHELL = { shell: true };

todo("for each shape refusal 1 lists, a minimal pinned rule of exactly that shape lifts and reaches a card");
test("a rule that does not lift is refused with refusal 1, giving one listed reason for the lifter's, and no proposal", () => {
    for (const when of ["(c) => SEQ_SECRET_TOKEN", '(c) => c.argv[0] === "git" && c.argv[1] > "a"', "function f() {}", '(c) => c.argv[0] === "git" &&', "(c) => c.argv[0].toUpperCase() === \"GIT\""]) {
        const l = LIFT.liftPolicy(when, "sh");
        assert.ok(!l.tree, `control: ${when} does not lift`);
        const r = PP.checkProposal({ ...SH_RULE, when }, SHELL);
        assert.ok(!("proposal" in r), when);
        assert.ok(SHP.SH_LIFT_REASONS.includes(SHP.liftWhy(l.why)), l.why);
        assert.equal(r.error, SHP.SH_REFUSAL_LIFT(SHP.liftWhy(l.why)));
        assert.equal(SHP.SH_LIFT_REASONS.filter((x) => r.error === SHP.SH_REFUSAL_LIFT(x)).length, 1, "exactly one listed reason");
    }
    // The rules form names the row, and carries the same listed sentence after it.
    const r = PP.checkProposals({ rules: [{ ...SH_RULE, when: "(c) => X" }] }, SHELL);
    assert.equal(r.error, SHP.SH_REFUSAL_LIFT(SHP.liftWhy(LIFT.liftPolicy("(c) => X", "sh").why)).replace(/^Error: /, "Error: rule 1: "));
});
test("for every reason the lifter returns, refusal 1 carries no identifier, string literal or non-ASCII character of the source", async () => {
    const { readFileSync } = await import("node:fs");
    const lifter = readFileSync(new URL("../src/readonly-exec/policy-lift.ts", import.meta.url), "utf8");
    // Every fixed reason is a listed one, said whole.
    const fixed = [...lifter.matchAll(/\bno\("((?:[^"\\]|\\.)*)"\)/g)].map((m) => JSON.parse(`"${m[1]}"`));
    assert.ok(fixed.length >= 25, `control: the lifter's fixed reasons were read (${fixed.length})`);
    // Two are reworded for the model (the coordinator's ruling); the rest are said whole.
    const REWORDED = { "a call the fragment does not have": "a call the rule language does not have", "has of an operation or kind outside the algebra": "has of an operation or kind the rule language does not know" };
    for (const w of fixed) assert.equal(SHP.liftWhy(w), REWORDED[w] ?? w, `a fixed reason is listed: ${w}`);
    for (const r of SHP.SH_LIFT_REASONS) assert.ok(!/fragment|algebra/.test(r), `listed: ${r}`);
    assert.equal(SHP.SH_LIFT_REASONS.length, 45);
    // Every reason it builds from the source is mapped to a listed one whatever it quotes: each site's text with a token.
    const built = [...lifter.matchAll(/\bno\(`((?:[^`\\]|\\.)*)`\)/g)].map((m) => m[1]);
    assert.ok(built.length >= 12, `control: the lifter's built reasons were read (${built.length})`);
    const TOKEN = "SECRET_Ü_7f3a";
    for (const t of built) {
        const w = t.replace(/\$\{[^}]*\}/g, TOKEN);
        const r = SHP.liftWhy(w);
        assert.ok(SHP.SH_LIFT_REASONS.includes(r) && !r.includes(TOKEN), `a built reason is mapped: ${t}`);
    }
    // The one reason passed through from a field type (no(ft.why)) is built only by MAYBE.
    assert.equal([...lifter.matchAll(/\bno\((?![`"])/g)].length, 1, "no other reason reaches no() but its fixed and built ones and ft.why");
    assert.equal(SHP.liftWhy("lifter error: SECRET"), "the rule could not be read");
    assert.equal(SHP.liftWhy("anything else SECRET"), "a shape the rule language does not have");
    // And through the whole check, for sources whose lifter reason quotes them.
    for (const [when, tokens] of [["(c) => SEQ_SECRET_TOKEN", ["SEQ_SECRET_TOKEN"]], ['(c) => c.argv[0] === "git" && SECRET_FIELD === 1', ["SECRET_FIELD"]], ['(c) => c.argv[0] === "git" ééTOKENÜ', ["é", "Ü", "TOKEN"]], ["(c) => c.argv[0].zzSECRET()", ["zzSECRET"]], ['(c) => c.argv[0] === "git" && c.argv[1] === 7', ["7"]]]) {
        const r = PP.checkProposal({ ...SH_RULE, when }, SHELL);
        assert.match(r.error, /^Error: Not proposed: /, when);
        const why = r.error.match(/did not lift \((.*?)\), so/)[1];
        for (const t of tokens) assert.ok(!why.includes(t), `${t} in ${why}`);
        assert.ok(!/[^\x20-\x7e…]/.test(r.error), "no non-ASCII character but the ellipsis");
    }
});
test("a tree past the atom cap is refused with refusal 2, byte-identical whatever the source; the run log records over-cap with the atom count only", () => {
    const over = (prog, n, tok) => `(c) => c.argv[0] === "${prog}" && ` + Array.from({ length: n - 1 }, (_, i) => `c.argv[${i + 1}] === "${tok}${i}"`).join(" && ");
    const a = PP.checkProposal({ ...SH_RULE, when: over("git", BREADTH_ATOM_CAP + 6, "SECRET_A") }, SHELL);
    const b = PP.checkProposal({ ...SH_RULE, when: over("cat", BREADTH_ATOM_CAP + 9, "q") }, SHELL);
    assert.equal(a.error, SHP.SH_REFUSAL_BREADTH);
    assert.equal(b.error, SHP.SH_REFUSAL_BREADTH);
    assert.deepEqual(a.log, { kind: "over-cap", detail: { atoms: BREADTH_ATOM_CAP + 6 } });
    assert.deepEqual(b.log, { kind: "over-cap", detail: { atoms: BREADTH_ATOM_CAP + 9 } });
    // The rules form keeps the log beside the row's error.
    assert.deepEqual(PP.checkProposals({ rules: [{ ...SH_RULE, when: over("git", BREADTH_ATOM_CAP + 1, "x") }] }, SHELL).log, { kind: "over-cap", detail: { atoms: BREADTH_ATOM_CAP + 1 } });
    // At the cap, it is not refused for its size.
    assert.ok("proposal" in PP.checkProposal({ ...SH_RULE, when: over("git", BREADTH_ATOM_CAP, "x") }, SHELL));
});
test("a rule naming an argument position or count past the reach cap is refused with refusal 2 at once, however large the number", () => {
    const at = (n) => [`(c) => c.argv[0] === "gh" && c.argv.length === ${n}`, `(c) => c.argv[0] === "gh" && c.argv[${n}] === "SECRET_X"`];
    for (const when of at(BREADTH_REACH_CAP)) assert.ok("proposal" in PP.checkProposal({ ...SH_RULE, when }, SHELL), `control, at the cap: ${when}`);
    // Smallest first: a derivation that walks every position fails here before it reaches the numbers it would hang on.
    for (const n of [BREADTH_REACH_CAP + 1, 1024, 1e9, Number.MAX_SAFE_INTEGER]) for (const when of at(n)) {
        const r = PP.checkProposal({ ...SH_RULE, when }, SHELL);
        assert.equal(r.error, SHP.SH_REFUSAL_BREADTH, when);
        assert.deepEqual(r.log, { kind: "over-cap", detail: { atoms: 2 } });
    }
});
test("a tree that leaves the program open, or pins it to the empty string, is refused with refusal 3, byte-identical whatever the source", () => {
    for (const when of ["(c) => true", '(c) => c.argv[0] === ""', '(c) => c.argv[1] === "SECRET_SUB"', '(c) => c.argv[0] !== "rm"', '(c) => c.argv[0] === "git" || c.argv[1] === "log"']) {
        const r = PP.checkProposal({ ...SH_RULE, when }, SHELL);
        assert.equal(r.error, SHP.SH_REFUSAL_PIN, when);
        assert.equal(r.log, undefined, "nothing for the run log");
    }
    for (const when of ['(c) => c.argv[0] === "git"', '(c) => ["git","rg"].includes(c.argv[0])', '(c) => c.argv[0] === "git" && c.argv[1] === "log"'])
        assert.ok("proposal" in PP.checkProposal({ ...SH_RULE, when }, SHELL), when);
});
test("the proposal carries the rendered predicate as its source, never the model's text, and lifting it gives back the tree", () => {
    const when = 'const SUBS_SECRET = ["log", "show"];\n(c) => c.argv[0] === "git" /* SECRET_NOTE */ && SUBS_SECRET.includes(c.argv[1])';
    const r = PP.checkProposal({ ...SH_RULE, when }, SHELL);
    const { proposal: q } = r;
    const tree = LIFT.liftPolicy(when, "sh").tree;
    assert.equal(q.source, TREE.renderPredicate(tree, "sh"));
    assert.ok(!/SECRET/.test(q.source), q.source);
    assert.deepEqual(LIFT.liftPolicy(q.source, "sh").tree, tree);
    assert.deepEqual(q.sh.tree, tree);
    assert.equal(q.sh.breadth.overCap, false);
    assert.equal(q.consumer, "sh");
    assert.equal(q.label, "Run git");
});
test("a rule with an invisible, control or line-separator character in a constant is refused with refusal 2, never put to the person", () => {
    for (const cp of [0x0000, 0x200f, 0x2028, 0x2029, 0x202a, 0x202e, 0x2066]) {
        const when = `(c) => c.argv[0] === "git" && c.argv[1] === "a${String.fromCodePoint(cp)}b"`;
        assert.ok(LIFT.liftPolicy(when, "sh").tree, `control: U+${cp.toString(16)} lifts`);
        assert.deepEqual(PP.checkProposal({ ...SH_RULE, when }, SHELL), { error: SHP.SH_REFUSAL_BREADTH }, `U+${cp.toString(16)}`);
    }
    // The three the dialect can escape are written, visibly.
    const { proposal } = PP.checkProposal({ ...SH_RULE, when: '(c) => c.argv[0] === "git" && c.argv[1] === "a\\n\\r\\tb"' }, SHELL);
    assert.ok(proposal.source.includes('"a\\n\\r\\tb"'), proposal.source);
});

// --- the probes ---

const PROBES = await import("../src/sw/sh-probes.ts");
const { SHIPPED_MANIFESTS } = await import("../src/shell/sh-call.ts");
const { effectSet } = await import("../src/effects.ts");
/** A rule as checkShRule has it when its probes are judged. */
const ruleOf = (when) => {
    const tree = LIFT.liftPolicy(when, "sh").tree;
    return { tree, source: TREE.renderPredicate(tree, "sh"), breadth: deriveBreadth(tree, SHIPPED_MANIFESTS) };
};
const probesOf = (when) => { const r = ruleOf(when); return [...PROBES.shProbes(r.tree, r.breadth)]; };
const holds = (tree, facts) => TREE.evalTree(tree, { ...facts, effects: effectSet(facts.effects) }, LIFT.CONSUMER_FIELDS.sh);
const GIT = '(c) => c.argv[0] === "git"';
/** Every flag, primary and subcommand of a manifest, as "under/token". */
const tokens = (cmd, under = []) => [...Object.keys(cmd.flags ?? {}), ...Object.keys(cmd.primaries ?? {})].map((t) => [...under, t].join("/"))
    .concat(Object.entries(cmd.subcommands ?? {}).flatMap(([n, c]) => [[...under, n].join("/"), ...tokens(c, [...under, n])]));

test("a probe the tree admits that the derivation said it cannot admit refuses the proposal with refusal 2; the run log records derive-disagree with no argv, path or source", () => {
    const good = ruleOf(GIT);
    assert.equal(SHP.probeShRule(good, "allow"), undefined, "control: the true derivation agrees");
    // Each dimension of the derivation, narrowed as a defect in it would be, is found by a probe of the kind that varies it.
    const b = good.breadth;
    const defects = [
        [{ paths: { ...b.paths, outsideRoot: false } }, ["path", "flag"]],
        [{ paths: { ...b.paths, secret: false } }, ["path"]],
        [{ paths: { some: false, outsideRoot: false, secret: false } }, ["path", "flag"]],
        [{ cwd: { ...b.cwd, outsideRoot: false } }, ["context"]],
        [{ cwd: { ...b.cwd, path: { values: ["/w"], prefixes: [], other: false } } }, ["flag", "path", "context"]],
        [{ repoConfigRunsCode: [false, null] }, ["context"]],
        [{ repoConfigRunsCode: [true, false] }, ["context"]],
        [{ placement: ["host-sandbox", "container"] }, ["context"]],
        [{ mode: ["host"] }, ["context"]],
        [{ argCount: { values: [1, 2, 3], more: false } }, ["flag", "path"]],
        [{ programPath: { values: [], prefixes: ["/usr/bin/"], other: false } }, ["program"]],
        ...b.warnings.filter((w) => w.kind === "runner" || w.kind === "writes" || w.kind === "network" || w.kind === "path-flag").map((w) => [{ warnings: b.warnings.filter((x) => x !== w) }, ["flag"]]),
    ];
    assert.ok(defects.length > 30, `control: every one of git's flag warnings is dropped in turn (${defects.length})`);
    for (const [change, kinds] of defects) {
        const r = SHP.probeShRule({ ...good, breadth: { ...b, ...change } }, "allow");
        assert.equal(r?.error, SHP.SH_REFUSAL_BREADTH, JSON.stringify(change).slice(0, 200));
        assert.equal(r.log.kind, "derive-disagree");
        assert.deepEqual(Object.keys(r.log.detail).sort(), ["atoms", "probe"]);
        assert.equal(r.log.detail.atoms, 1);
        assert.ok(kinds.includes(r.log.detail.probe), `${r.log.detail.probe}, not ${kinds}`);
    }
    // One argument the rule names, narrowed.
    const two = ruleOf('(c) => c.argv[0] === "git" && ["log", "show"].includes(c.argv[1])');
    assert.equal(SHP.probeShRule(two, "allow"), undefined);
    const narrowed = { ...two.breadth, args: [{ index: 1, admitted: { values: ["log"], prefixes: [], other: false } }] };
    assert.equal(SHP.probeShRule({ ...two, breadth: narrowed }, "allow")?.log.kind, "derive-disagree");
});
test("the programs probed are the rule's own, so a derivation that leaves one out is found", () => {
    const none = { values: [], prefixes: [], other: false };
    for (const [when, change] of [[GIT, { program: none }], ['(c) => ["git", "rm"].includes(c.argv[0])', { program: { ...none, values: ["git"] } }], ['(c) => c.program.path === "/usr/bin/git"', { programPath: none }]]) {
        const r = ruleOf(when);
        assert.equal(SHP.probeShRule(r, "allow"), undefined, `control: ${when}`);
        assert.equal(SHP.probeShRule({ ...r, breadth: { ...r.breadth, ...change } }, "allow")?.log.kind, "derive-disagree", when);
    }
});
test("every probe is judged by the tree's evaluator and by the policy realm on the rendered predicate, and the two agree", () => {
    const shapes = [GIT, '(c) => c.argv[0] === "git" && c.argv[1] === "log" && c.paths.every((p) => p.inRoot && !p.secret)', '(c) => c.argv[0] === "gh" && !c.effects.has("write") && !c.effects.unknown',
        '(c) => c.argv[0] === "git" && c.cwd.inRoot && c.repoConfigRunsCode === false', '(c) => c.argv[0] === "cat" && c.paths.some((p) => p.path.startsWith("/w/src/"))',
        '(c) => c.program.path === "/usr/bin/git" && c.argv[1] === "status"', '(c) => c.argv[0] === "rg" && !(c.argv[1] === "--pre") && c.argv.length === 3', '(c) => c.argv[0] === "nosuchprogram"'];
    for (const when of shapes) for (const effect of ["allow", "deny", "ask"]) {
        const r = ruleOf(when);
        assert.equal(PROBES.judgeProbes(r.tree, r.source, effect, r.breadth), undefined, `${effect} ${when}`);
        assert.ok([...PROBES.shProbes(r.tree, r.breadth)].some((p) => holds(r.tree, p.facts)), `${when}: some probe is admitted, so the derivation is tested`);
    }
    // A stored source that says more, or less, than the tree is found.
    const r = ruleOf('(c) => c.argv[0] === "git" && c.cwd.inRoot');
    for (const source of [GIT, '(c) => c.argv[0] === "git" && c.cwd.inRoot && c.placement === "container"'])
        assert.ok("disagree" in PROBES.judgeProbes(r.tree, source, "allow", r.breadth), source);
});
test("program probes: every other manifest program, a program no manifest knows with a random name, and the same name at a program.path outside the root and inside it", () => {
    const ps = probesOf(GIT).filter((p) => p.kind === "program").map((p) => p.facts);
    const names = ps.map((f) => f.argv[0]);
    for (const p of Object.keys(SHIPPED_MANIFESTS)) assert.ok(names.includes(p), p);
    assert.equal(names.filter((n) => !(n in SHIPPED_MANIFESTS)).length, 1, "one unknown name");
    const same = ps.filter((f) => f.argv[0] === "git");
    assert.deepEqual(same.map((f) => f.program.inRoot).sort(), [false, true]);
    assert.ok(same.every((f) => f.program.path.endsWith("/git") && f.program.path !== "/usr/bin/git"));
});
test("flag probes: every flag, primary and subcommand of each admitted program at every admitted depth, each carrying it, with a value when it takes one", () => {
    for (const program of ["git", "gh", "find", "rg"]) {
        const ps = probesOf(`(c) => c.argv[0] === "${program}"`).filter((p) => p.kind === "flag");
        const want = tokens(SHIPPED_MANIFESTS[program].command);
        assert.equal(ps.length, want.length, `${program}: one probe a token`);
        const flags = new Set(ps.filter((p) => p.flag).map((p) => [...p.flag.under, p.flag.flag].join("/")));
        const subs = new Set(ps.filter((p) => !p.flag).map((p) => p.facts.argv.slice(1).join("/")));
        for (const t of want) assert.ok(flags.has(t) || subs.has(t), `${program} ${t}`);
        for (const p of ps.filter((p) => p.flag)) {
            const i = p.facts.argv.findIndex((a, k) => k > p.flag.under.length && a.startsWith(p.flag.flag));
            assert.ok(i > 0, `${program} ${p.flag.flag} is in ${JSON.stringify(p.facts.argv)}`);
            if (p.flag.spec.value) assert.ok(p.facts.argv[i] !== p.flag.flag || p.facts.argv.length > i + 1, `${program} ${p.flag.flag} has a value`);
        }
    }
    // A rule only the attached form meets is tried in that form.
    const at = probesOf('(c) => c.argv[0] === "git" && c.argv[1] === "log" && c.argv[2].startsWith("--format=")');
    assert.ok(at.some((p) => p.kind === "flag" && p.flag?.flag === "--format" && /^--format=./.test(p.facts.argv[2])));
});
test("awk and sed, whose manifests are outside SHIPPED_MANIFESTS, get no flag probes", () => {
    for (const p of ["awk", "sed"]) {
        assert.ok(!(p in SHIPPED_MANIFESTS), "control");
        assert.equal(probesOf(`(c) => c.argv[0] === "${p}"`).filter((x) => x.kind === "flag").length, 0);
    }
});
test("path probes: a sibling at every component depth, an outside-root path, a secret path, a .. form that leaves the root, and an extra operand", () => {
    const ps = probesOf('(c) => c.argv[0] === "cat" && c.paths.some((p) => p.path === "/w/src/a/b.ts")').filter((p) => p.kind === "path").map((p) => p.facts);
    const paths = ps.flatMap((f) => f.paths);
    for (const re of [/^\/w\/src\/a\/[^/]+$/, /^\/w\/src\/[^/]+$/, /^\/w\/[^/]+$/, /^\/[^/]+$/]) assert.ok(paths.some((p) => re.test(p.path) && p.path !== "/w/src/a/b.ts"), String(re));
    assert.ok(paths.some((p) => !p.inRoot && !p.given.startsWith("..")), "outside");
    assert.ok(paths.some((p) => p.secret && p.path.endsWith("/.env")), "secret");
    assert.ok(paths.some((p) => p.given.startsWith("../") && !p.inRoot), "left through ..");
    const git = probesOf(GIT).filter((p) => p.kind === "path").map((p) => p.facts);
    assert.ok(git.some((f) => f.argv.length === 2 && f.paths.length === 0), "an extra operand");
});
test("context probes: a sibling and an outside-root cwd, repoConfigRunsCode true and null, env.free false, an env.set name, and the other placement, mode and sandboxed values", () => {
    const ps = probesOf(GIT).filter((p) => p.kind === "context").map((p) => p.facts);
    const [base] = ps;
    const dir = (p) => p.split("/").slice(0, -1).join("/");
    assert.ok(ps.some((f) => f.cwd.path !== base.cwd.path && dir(f.cwd.path) === dir(base.cwd.path)), "sibling cwd");
    assert.ok(ps.some((f) => !f.cwd.inRoot && dir(f.cwd.path) !== dir(base.cwd.path)), "outside cwd");
    for (const v of [true, false, null]) assert.ok(ps.some((f) => f.repoConfigRunsCode === v), `repoConfigRunsCode ${v}`);
    assert.ok(ps.some((f) => f.env.free === false) && ps.some((f) => f.env.free && f.env.set.length === 1));
    for (const v of ["host-sandbox", "host-plain", "container"]) assert.ok(ps.some((f) => f.placement === v), v);
    for (const v of ["host", "container"]) assert.ok(ps.some((f) => f.mode === v), v);
    for (const v of [true, false]) assert.ok(ps.some((f) => f.sandboxed === v), `sandboxed ${v}`);
    assert.ok(ps.some((f) => f.program.version === null) && ps.some((f) => f.program.version !== null), "the version read and not read");
});
test("put probes (a new file, an existing file, a secret path, a nested rel) are admitted by no pinned tree, and one that is counts as a disagreement", () => {
    for (const when of [GIT, '(c) => c.program.path === "/usr/bin/git"', '(c) => ["git", "rm"].includes(c.argv[0]) && !c.effects.unknown', '(c) => c.argv[0] === "git" || c.program.path === "/bin/cp"']) {
        const r = ruleOf(when), puts = [...PROBES.shProbes(r.tree, r.breadth)].filter((p) => p.kind === "put");
        assert.equal(puts.length, 4);
        for (const p of puts) assert.equal(holds(r.tree, p.facts), false, when);
    }
    const put = probesOf(GIT).filter((p) => p.kind === "put").map((p) => p.facts.put);
    assert.deepEqual(put.map((p) => [p.exists, p.rel === ".env", p.rel.includes("/")]), [[false, false, false], [true, false, false], [false, true, false], [false, false, true]]);
    // An open tree, which the pin refuses before this, would be caught here too.
    const open = LIFT.liftPolicy("(c) => c.cwd.inRoot", "sh").tree;
    const wide = deriveBreadth(open, SHIPPED_MANIFESTS);
    assert.deepEqual(PROBES.judgeProbes(open, TREE.renderPredicate(open, "sh"), "allow", wide), { disagree: "put" });
});
test("probes carry no fixed marker: two draws share no random name", () => {
    const names = () => new Set(probesOf(GIT).flatMap((p) => [p.facts.cwd.path, ...(p.kind === "program" && !(p.facts.argv[0] in SHIPPED_MANIFESTS) ? [p.facts.argv[0]] : []), ...p.facts.paths.map((x) => x.path)]));
    const a = names(), b = names();
    assert.ok(a.size > 10, "control: names were drawn");
    assert.deepEqual([...a].filter((n) => b.has(n)), []);
});
test("a rule's probes are counted, not sampled: past the cap it is refused as over-cap, and the shipped programs each fit", () => {
    for (const p of Object.keys(SHIPPED_MANIFESTS)) assert.ok(probesOf(`(c) => c.argv[0] === "${p}"`).length <= PROBES.SH_PROBE_CAP, p);
    const many = `(c) => [${Array.from({ length: 700 }, (_, i) => `"SECRET_P${i}"`).join(",")}].includes(c.argv[0])`;
    const r = PP.checkProposal({ ...SH_RULE, when: many }, SHELL);
    assert.deepEqual(r, { error: SHP.SH_REFUSAL_BREADTH, log: { kind: "over-cap", detail: { atoms: 1 } } });
});
test("a rule pinned to gh with any subcommand is checked in under 1 s, and so is one written so that no flag of it is ever admitted", () => {
    for (const when of ['(c) => c.argv[0] === "gh"', '(c) => c.argv[0] === "gh" && c.argv.length === 24 && c.argv.every((x) => !(/^-/.test(x)))']) {
        const t0 = performance.now();
        assert.ok("proposal" in PP.checkProposal({ ...SH_RULE, when }, SHELL), when);
        const took = performance.now() - t0;
        assert.ok(took < 1000, `${Math.round(took)} ms: ${when}`);
    }
});


// --- the run's sh calls ---

todo("a judged sh call's facts are kept for its run, capped at the act record's cap");
todo("the record is worker-only in the state registry, and is in no JSON export and not in what the model reads of the run");
todo("the card reads only counts from the record, never an argv or a path; after a worker restart it counts the calls since the restart");

// --- the card ---

todo("an sh proposal's card leads with the derived block, then the sentence rendered from the tree, then the rendered predicate as code, and holds none of the model's text");
todo("the derived block has one line per dimension and says when a list is empty");
todo("the warning line names a runner flag, a writing or network flag, a path-valued flag, a path outside the folders given, a secret path and an unannotated program");
todo("a proposal of an sh rule and a fetch rule draws each rule in its own section with its own note");
todo("the card names the roots with the words Settings uses for them (\"workspace folders\"), read from the same text Settings draws");
todo("every derived part of the card is drawn as plain text, never markdown or a link, with control and format characters made visible as on the page ask card, and each part capped with the cut marker");
todo("a dimension whose list is cut says \"and N more\", and no warning item is ever dropped by a cap");
todo("a dimension the reader could not derive says \"not known\" and adds a warning item, never the narrow value");
todo("every dimension is always present, in a fixed order, so two cards compare line by line");

// --- approval and judging ---

todo("an approved sh proposal is a run policy of origin proposed whose source is the rendered predicate, and the next matching sh call runs without asking");
todo("an approved sh deny refuses a matching call of this run, and the person sees which rule stopped it");
todo("an approved sh ask puts every matching call of this run to the person");
todo("with an approved cp allow in the root, an ml.sh.put to an existing file still asks with kind put, and to a new file the built-in default decides");
todo("an approved sh proposal clears a waiting sh ask through rejudgePending");
todo("an sh proposal is for its run only: another run does not hold it");

// --- upgrade ---

todo("the store as main writes it (a global sh person policy, a run fetch proposed policy, an act policy) judges every call as before");
todo("an sh proposed record, which adds no field, is kept by main's validList and judged by its source");
todo("a stored sh proposed record whose source the current lifter refuses is judged by its source and shown on the policies page as code, marked not derived");
