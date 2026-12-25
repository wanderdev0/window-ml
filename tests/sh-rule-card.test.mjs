// sh-rule-card.test.mjs — a proposed "sh" rule's card as fields: it says what the prose note says, and folds nothing a person needs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const { ts } = createRequire(import.meta.url)("@ts-morph/common");

const SHP = await import("../src/sw/sh-proposal.ts");
const CARD = await import("../src/sw/sh-card.ts");
const T = CARD.SH_CARD;
const RECORD = { calls: [], whole: true, dropped: false };

/** The proposal, its fields and its prose for one rule. */
function both(when, effect = "allow") {
    const r = SHP.checkShRule(`(c) => ${when}`, effect);
    assert.equal(r.error, undefined, `${when}: ${r.error}`);
    const p = { consumer: "sh", effect, source: r.source, label: "A label", sh: r };
    return { p, r, card: CARD.shRuleCard(p, RECORD), note: CARD.shCardNote(p, RECORD).split("\n") };
}
const row = (card, label) => card.rows.find((x) => x.label === label);

const INSIDE = "c.paths.every((p) => p.inRoot && !p.secret)";
/** Rules whose every condition is a row's own words: one per kind of condition the table states. */
const STATED = [
    'c.argv[0] === "git" && c.argv[1] === "log"',
    'c.argv[0] === "git" && ["log","show"].includes(c.argv[1]) && c.argv.length === 3',
    'c.argv[0] === "git" && c.argv[1] === "log" && c.cwd.path === "/w/proj" && c.placement === "host-sandbox"',
    `c.argv[0] === "git" && c.argv[1] === "log" && c.cwd.inRoot && c.repoConfigRunsCode === false && ${INSIDE}`,
    'c.argv[0] === "rg" && c.argv[1] === "TODO"',
    'c.argv[0] === "git" && c.argv[1] === "log" && c.argv[2].startsWith("--format=")',
    'c.argv[0] === "foo"',
];
/** Rules with a condition no row states: a negation, a choice between rules, a fact with no row, two conditions on one position. */
const UNSTATED = [
    // A folder a write must be below, and a missing argument that matches: no row says either.
    'c.argv[0] === "git" && c.effects.writes.some((r) => r.path.startsWith("/w/papers/"))',
    'c.argv[0] === "git" && /^un/.test(c.argv[1])',
    '["git","rg"].includes(c.argv[0]) && !(c.argv[1] === "push")',
    '(c.argv[0] === "git" && c.argv[1] === "log") || (c.argv[0] === "rg" && c.cwd.inRoot)',
    'c.argv[0] === "git" && c.argv[1] === "log" && !c.cwd.inRoot',
    'c.argv[0] === "git" && c.argv[1] === "log" && c.repoConfigRunsCode === true',
    'c.argv[0] === "git" && c.argv[1] === "log" && c.paths.some((p) => p.inRoot)',
    'c.argv[0] === "git" && c.argv[1] === "log" && c.argv[1] === "show"',
    'c.argv[0] === "git" && c.program.path === "/usr/bin/git"',
    `c.argv[0] === "git" && c.argv[1] === "log" && c.argv[2] === "${"x".repeat(300)}"`,
];

// --- the fields and the prose agree ---

test("every line of the card's fields is a line of the prose note, for each effect", () => {
    for (const when of [...STATED, ...UNSTATED]) for (const effect of ["allow", "ask", "deny"]) {
        const { card, note } = both(when, effect);
        const has = (l) => assert.ok(note.includes(l), `${effect} ${when}\n  missing: ${l}\n${note.join("\n")}`);
        for (const x of card.rows) has(`${x.label}: ${x.value}`);
        for (const u of card.under) has(u);
        for (const l of card.also?.lines ?? []) has(l.code ? `\`${l.code}\`: ${l.text}` : l.text);
        for (const e of card.also?.effects ?? []) for (const f of e.flags) assert.ok(note.some((l) => l.endsWith(`${f}\`: ${e.label.toLowerCase()}`)), `${f}: ${e.label}`);
        has(card.matches); has(`${card.label.title}: ${card.label.text}`); has(card.sentence);
    }
});

test("every warning of the derivation is in the box, or in the words of an open row", () => {
    for (const when of [...STATED, ...UNSTATED]) {
        const { card, r } = both(when);
        const lines = (card.also?.lines ?? []).map((l) => l.text), flags = (card.also?.effects ?? []).flatMap((e) => e.flags.map((f) => `${e.label.toLowerCase()} ${f}`));
        for (const w of r.breadth.warnings) {
            const at = `${when} ${JSON.stringify(w)}`;
            if (w.flag) assert.ok(flags.includes(`${T.flag[w.kind]} ${w.flag}`) || flags.includes(`${T.flag[w.kind]} ${[w.program, ...w.under, w.flag].join(" ")}`), at);
            else if (w.kind === "unannotated") assert.ok(card.also.lines.some((l) => l.code === w.program && l.text === T.unannotated), at);
            else if (w.kind === "secret-path") assert.ok(row(card, "Paths").value.includes(T.pathsSecret) || lines.includes(T.secret), at);
            else if (w.where === "paths") assert.ok(row(card, "Paths").value.includes(T.pathsOutside) || lines.includes(T.outside), at);
            else assert.ok(row(card, "Working folder").value === T.cwdAnywhere || lines.includes(T.outsideCwd), at);
        }
    }
});

test("a working folder named by its path keeps its own line in the box, since the row does not say it is outside", () => {
    const { card } = both('c.argv[0] === "git" && c.argv[1] === "log" && c.cwd.path === "/w/proj"');
    assert.equal(row(card, "Working folder").value, "/w/proj");
    assert.deepEqual(card.also.lines, [{ text: T.outsideCwd, outside: true }]);
    assert.deepEqual(both('c.argv[0] === "git" && c.argv[1] === "log"').card.also.lines, [], "control: \"anywhere\" says it");
});

test("a value that could not be said reads \"not known\" in its row", () => {
    const { p } = both('c.argv[0] === "git"');
    const card = CARD.shRuleCard({ ...p, sh: { ...p.sh, breadth: { ...p.sh.breadth, placement: ["elsewhere"] } } }, RECORD);
    assert.deepEqual(row(card, "Runs"), { label: "Runs", value: T.notKnown, wide: true });
});

// --- the options in the box ---

test("an option stands alone only when the rule admits one command, and carries its full command otherwise", () => {
    const flags = (when) => both(when).card.also.effects.flatMap((e) => e.flags);
    assert.ok(flags('c.argv[0] === "git" && c.argv[1] === "log"').includes("--output"));
    assert.ok(flags('c.argv[0] === "rg"').includes("--pre"), "a program with no subcommands is one command");
    for (const when of ['c.argv[0] === "git"', 'c.argv[0] === "git" && ["log","show"].includes(c.argv[1])', 'c.argv[0] === "git" && c.argv[1].startsWith("lo")']) {
        assert.ok(flags(when).includes("git log --output"), when);
        assert.ok(flags(when).every((f) => f.startsWith("git ")), when);
    }
    assert.ok(flags('["git","rg"].includes(c.argv[0])').every((f) => /^(git|rg) /.test(f)));
});

// --- a write to an API beside a write to a file ---

const { API_WRITES, API_WRITES_RULE } = await import("./fixtures/api-writes-manifest.mjs");
const { deriveBreadth } = await import("../src/shell/sh-breadth.ts");
const { liftPolicy } = await import("../src/readonly-exec/policy-lift.ts");
const BEFORE = JSON.parse(readFileSync(new URL("./fixtures/rule-card-before-api-writes.json", import.meta.url), "utf8"));

/** The card, its prose and its breadth for a rule over the manifest with API writes. */
function overApi(effect, source = API_WRITES_RULE) {
    const { tree } = liftPolicy(source, "sh"), breadth = deriveBreadth(tree, API_WRITES);
    const p = { consumer: "sh", effect, source, label: "Use hubber", sh: { tree, source, breadth } };
    return { breadth, card: CARD.shRuleCard(p, RECORD), note: CARD.shCardNote(p, RECORD).split("\n") };
}

test("the closed line and the box name an API write and a file write apart, and an option that does both once under each", () => {
    for (const effect of ["allow", "ask", "deny"]) {
        const { card, note } = overApi(effect);
        assert.deepEqual(card.also.effects, [
            { label: "Changes data online", flags: ["--merge", "--both"] }, { label: "Reaches the network", flags: ["--merge", "--both", "--fetch"] }, { label: "Writes a file", flags: ["--save", "--both"] },
        ]);
        // The kinds with their counts and nothing else: no total that would count `--both` twice.
        const counts = "changes data online (2), reaches the network (3), writes a file (2)", lines = card.also.lines.filter((l) => !l.outside).map((l) => l.text);
        assert.equal(card.also.closed, `${T.also[effect]} ${[counts, ...lines].join(", ")}`);
        const of = (flag) => note.filter((l) => l.startsWith(`\`hubber ${flag}\`: `)).map((l) => l.split(": ")[1]).sort();
        assert.deepEqual(of("--both"), ["changes data online", "reaches the network", "writes a file"]);
        assert.deepEqual(of("--merge"), ["changes data online", "reaches the network"]);
        assert.deepEqual(of("--save"), ["writes a file"]);
        assert.deepEqual(of("--fetch"), ["reaches the network"], "a plain network term says no more than that");
    }
});

test("every kind of option has a phrase of its own", () => {
    const words = Object.values(T.flag);
    assert.equal(new Set(words).size, words.length);
    for (const w of overApi("allow").breadth.warnings) if (w.flag) assert.ok(T.flag[w.kind], w.kind);
});

test("upgrade: a rule stored before the API phrase holds no kind, and proposing it again derives them afresh", () => {
    assert.deepEqual(Object.keys(BEFORE.policy).sort(), ["consumer", "effect", "label", "source"]);
    assert.ok(!JSON.stringify(BEFORE).includes("hanges data online"), "control: the fixture is from before the phrase");
    const { card } = overApi(BEFORE.policy.effect, BEFORE.policy.source);
    assert.ok(card.also.closed.includes("changes data online (2)"), card.also.closed);
    assert.equal(BEFORE.renderIn.card.also.effects.find((e) => e.label === "Writes a file").flags.includes("--merge"), true, "control: the old card said it of an API write");
});

// --- the sentence ---

test("the sentence is closed only when the rows say every condition of the rule", () => {
    for (const when of STATED) assert.equal(both(when).card.sentenceOpen, false, when);
    for (const when of UNSTATED) assert.equal(both(when).card.sentenceOpen, true, when);
});

test("under a closed sentence, each condition of the rule is what makes some row read as it does", () => {
    for (const when of STATED) {
        const { r, card } = both(when);
        const quoted = [...card.sentence.matchAll(/"([^"]*)"/g)].map((m) => m[1]).filter((v) => !Object.hasOwn(T.placement, v));
        for (const v of quoted) assert.ok(card.rows.some((x) => x.code && x.value.includes(v)), `${when}: ${v}`);
        const conds = when.split(" && ").length > 1 && r.tree.op === "all" ? when.replace(INSIDE, "INSIDE").split(" && ") : [];
        for (let i = 1; i < conds.length; i++) {
            const less = both(conds.filter((_, k) => k !== i).join(" && ").replace("INSIDE", INSIDE)).card;
            assert.notDeepEqual(less.rows, card.rows, `${when}: without ${conds[i]} the rows read the same`);
        }
    }
});

// --- effects and wide values ---

test("only an allow marks a wide value, and only an allow says how far it reaches and that a stricter rule wins", () => {
    const at = (e) => both('c.argv[0] === "git"', e).card;
    assert.ok(at("allow").rows.some((x) => x.wide));
    assert.deepEqual(at("allow").under, [T.describedOnly, T.stricter]);
    for (const e of ["ask", "deny"]) { assert.ok(!at(e).rows.some((x) => "wide" in x), e); assert.deepEqual(at(e).under, []); assert.equal(at(e).also.title, "This also covers"); }
    assert.equal(new Set(["allow", "ask", "deny"].map((e) => at(e).title)).size, 3);
});

// --- the closed line of the "also" box ---

/** Every warning the measure can raise, one per kind (and per place), read from its type, so a new kind is asked for in the rows below. */
const WARNINGS = (() => {
    const file = ts.createSourceFile("b.ts", readFileSync(new URL("../src/shell/sh-breadth.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
    const type = file.statements.find((s) => ts.isTypeAliasDeclaration(s) && s.name.text === "BreadthWarning").type;
    const texts = (t) => (ts.isUnionTypeNode(t) ? t.types : [t]).filter(ts.isLiteralTypeNode).map((x) => x.literal.text);
    return type.types.flatMap((m) => {
        const of = Object.fromEntries(m.members.map((x) => [x.name.text, texts(x.type)]));
        return of.kind.flatMap((kind) => (of.where ?? [undefined]).map((where) => ({ kind, flag: "flag" in of, ...(where ? { where } : {}) })));
    });
})();

/** What a closed line must say of a box: each kind with its count, and each line that is not left outside. */
const saysAll = (also) => [...also.effects.map((e) => `${e.label[0].toLowerCase()}${e.label.slice(1)} (${e.flags.length})`), ...also.lines.filter((l) => !l.outside).map((l) => l.text)];

test("the box of what else a rule covers has a closed line that names every kind in it with its count", () => {
    const { r } = both('c.argv[0] === "git"', "deny");
    const optionKinds = WARNINGS.filter((w) => w.flag).map((w) => w.kind), lineKinds = WARNINGS.filter((w) => !w.flag);
    assert.ok(optionKinds.length >= 4 && lineKinds.length >= 4, "control: the type was read");
    const flags = optionKinds.flatMap((kind, i) => Array.from({ length: i + 1 }, (_, n) => ({ kind, program: "git", under: [], flag: `--${kind}-${n}` })));
    const rest = lineKinds.map(({ flag: _, ...w }) => ({ ...w, ...(w.kind === "unannotated" ? { program: "frob" } : {}) }));
    const sh = { ...r, breadth: { ...r.breadth, warnings: [...flags, ...rest], paths: { some: false }, cwd: { ...r.breadth.cwd, outsideRoot: false } } };
    const at = (effect) => CARD.shRuleCard({ consumer: "sh", effect, source: r.source, label: "x", sh }, RECORD).also;
    for (const effect of ["ask", "deny"]) {
        const also = at(effect);
        assert.equal(also.effects.length, optionKinds.length, "each kind of option is in the box");
        assert.equal(new Set(also.lines.map((l) => l.text)).size, lineKinds.length, "each other kind has words of its own");
        assert.ok(also.lines.every((l) => typeof l.text === "string" && l.text && !/undefined/.test(l.text)));
        assert.deepEqual(also.effects.map((e) => e.flags.length), optionKinds.map((_, i) => i + 1), "the counts differ, so a swapped one shows");
        assert.equal(also.closed, `This also covers: ${saysAll(also).join(", ")}`, effect);
        for (const l of also.lines) if (l.text !== T.unannotated) assert.ok(also.closed.includes(l.text), l.text);
        assert.deepEqual(also.lines.filter((l) => l.outside), [{ code: "frob", text: T.unannotated, outside: true }], "a program no manifest describes stays outside");
        assert.ok(!/frob|--/.test(also.closed), "no text of the rule or of an option");
    }
    const allow = at("allow");
    assert.equal(allow.closed, `This also allows: ${saysAll(allow).join(", ")}`);
    assert.deepEqual(allow.effects, at("deny").effects);
    assert.deepEqual(allow.lines, at("deny").lines.map((l) => ({ ...l, outside: true })), "an allow keeps every line outside, in full");
    assert.equal(allow.lines.length, lineKinds.length);
});

test("the prose note says every option and every line of the box, for every kind of warning", () => {
    const { p } = both('c.argv[0] === "git"');
    for (const effect of ["allow", "ask", "deny"]) for (const n of [1, 30]) {
        const warnings = WARNINGS.flatMap(({ flag, ...w }) => flag
            ? Array.from({ length: n }, (_, i) => ({ ...w, program: "git", under: ["log"], flag: `--${w.kind}-${i}` }))
            : [{ ...w, ...(w.kind === "unannotated" ? { program: "frob" } : {}) }]);
        // The rows say neither "outside" nor "secret" here, so each of those is a line of the box.
        const q = { ...p, effect, sh: { ...p.sh, breadth: { ...p.sh.breadth, warnings, paths: { some: false }, cwd: { ...p.sh.breadth.cwd, outsideRoot: false } } } };
        const { also } = CARD.shRuleCard(q, RECORD), note = CARD.shCardNote(q, RECORD).split("\n");
        const options = also.effects.flatMap((e) => e.flags.map((f) => `\`${f}\`: ${e.label[0].toLowerCase()}${e.label.slice(1)}`));
        const lines = also.lines.map((l) => (l.code ? `\`${l.code}\`: ${l.text}` : l.text));
        assert.equal(options.length + lines.length, warnings.length, "control: every warning is in the box");
        assert.deepEqual([...options, ...lines].filter((l) => !note.includes(l)), [], `${effect}, ${n} of each`);
    }
});

test("a dimension that could not be read is a row of the card, in sight on every card, and never an item of the box", () => {
    for (const effect of ["allow", "ask", "deny"]) {
        const { p } = both('c.argv[0] === "git"', effect);
        const card = CARD.shRuleCard({ ...p, sh: { ...p.sh, breadth: { ...p.sh.breadth, placement: ["elsewhere"] } } }, RECORD);
        assert.equal(row(card, T.runs).value, T.notKnown, effect);
        assert.ok(!JSON.stringify(card.also).includes(T.notKnown), effect);
    }
});

test("a box with no option in it has no closed line, and a rule with nothing to add has no box", () => {
    const none = both('c.argv[0] === "frob"', "deny").card;
    assert.deepEqual(none.also.effects, []);
    assert.equal(none.also.closed, undefined);
    const { r } = both('c.argv[0] === "git"', "deny");
    assert.equal(CARD.shRuleCard({ consumer: "sh", effect: "deny", source: r.source, label: "x", sh: { ...r, breadth: { ...r.breadth, warnings: [] } } }, RECORD).also, undefined);
});

test("a rule's own text reaches the fields with its unseen characters marked", () => {
    const r = SHP.checkShRule('(c) => c.argv[0] === "git"', "allow");
    const card = CARD.shRuleCard({ consumer: "sh", effect: "allow", source: r.source, label: "a\u202Eb\nThis also allows: nothing", sh: r }, RECORD);
    assert.ok(!/[\u202E\n]/.test(card.label.text), card.label.text);
});

test("a proposal of one rule carries its card, and of several each on its own entry", () => {
    const { p } = both('c.argv[0] === "git"');
    const note = (q) => CARD.shCardNote(q, RECORD), card = (q) => q.consumer === "sh" ? CARD.shRuleCard(q, RECORD) : undefined;
    assert.deepEqual(CARD.proposalRender([p], note, card).card, card(p));
    const fetch = { consumer: "fetch", effect: "allow", source: "(c) => true", label: "x" };
    const two = CARD.proposalRender([p, fetch], (q) => q === p ? note(q) : "n", card);
    assert.deepEqual([two.card, two.rules[0].card, "card" in two.rules[1]], [undefined, card(p), false]);
});

test("a card names the rule's place in the call only where the model's text differs from the rule that is stored, and never holds that text", async () => {
    const { checkProposals } = await import("../src/sw/policy-proposal.ts");
    const { proposals: stored } = checkProposals({ consumer: "sh", effect: "allow", when: '(c) => c.argv[0] === "git"', label: "x" }, { shell: true });
    const source = stored[0].source, typed = '(c) => c.argv[0] === "git"\n  // reads \u202Eonly';
    assert.notEqual(source, typed);
    const cards = (args) => { const r = checkProposals(args, { shell: true }); assert.equal(r.error, undefined, r.error); return r.proposals.map((p) => { assert.ok(!CARD.shCardNote(p, RECORD).includes("reads"), "the prose does not carry it"); return CARD.shRuleCard(p, RECORD); }); };
    const row = (when) => ({ consumer: "sh", effect: "allow", when, label: "x" });
    const many = cards({ rules: [row(source), row(typed), row(typed + " ")] });
    assert.deepEqual(many.map((c) => c.written), [undefined, 1, 2]);
    assert.equal("written" in many[0], false);
    assert.equal(cards(row(typed))[0].written, 0, "the one-rule form is place 0");
    assert.ok(!JSON.stringify(many).includes("reads"));
});

// --- which conditions the rows state, and which leave the sentence open ---

/** The card of a rule, with its tree or breadth replaced: for a shape no source lifts to. */
function patched(when, patch) {
    const { p } = both(when);
    return CARD.shRuleCard({ ...p, sh: { ...p.sh, ...patch(p.sh) } }, RECORD);
}
const LOG = 'c.argv[0] === "git" && c.argv[1] === "log"';

test("a condition that reads like a row but is not what the row states leaves the sentence open", () => {
    const thirteen = JSON.stringify(Array.from({ length: CARD.LIST_MAX + 1 }, (_, i) => `a${i}`));
    for (const [name, when] of [
        ["every over another list", `${LOG} && ${INSIDE} && c.effects.writes.every((p) => p.inRoot && !p.secret)`],
        ["a third condition on each path", `${LOG} && ${INSIDE} && c.paths.every((p) => p.inRoot && !p.secret && p.exists)`],
        ["secret turned round", `${LOG} && ${INSIDE} && c.paths.every((p) => p.inRoot && p.secret)`],
        ["cwd.inRoot false", `${LOG} && c.cwd.inRoot && c.cwd.inRoot === false`],
        ["repoConfigRunsCode true", `${LOG} && c.repoConfigRunsCode === false && c.repoConfigRunsCode === true`],
        ["a list longer than a row draws", `${LOG} && ${thirteen}.includes(c.argv[2])`],
        ["a blank constant", `${LOG} && c.argv[2] === " "`],
        ["an empty constant", `${LOG} && c.argv[2] === ""`],
    ]) assert.equal(both(when).card.sentenceOpen, true, name);
});

test("a prefix of a placement is not the placement, and a position of another field is not an argument", () => {
    const and = (atom) => (sh) => ({ tree: { op: "all", of: [...sh.tree.of.slice(0, 2), atom] } });
    const at = (when, atom) => patched(when, and(atom)).sentenceOpen;
    const placed = `${LOG} && c.placement === "container"`;
    assert.equal(at(placed, { op: "is", field: ["placement"], value: "container" }), false, "control");
    assert.equal(at(placed, { op: "startsWith", field: ["placement"], values: ["container"] }), true);
    const third = `${LOG} && c.argv[2] === "x"`;
    assert.equal(at(third, { op: "is", field: ["argv", 2], value: "x" }), false, "control");
    assert.equal(at(third, { op: "is", field: ["other", 2], value: "x" }), true);
});

test("argv[1] is stated by the subcommand row, and no later position is", () => {
    assert.equal(both(LOG).card.sentenceOpen, false, "argv[1], which has no row of its own here");
    const card = patched(`${LOG} && c.argv[2] === "log"`, (sh) => ({ breadth: { ...sh.breadth, args: sh.breadth.args.filter((a) => a.index !== 2) } }));
    assert.equal(row(card, "Argument 2"), undefined, "control: no row for the position");
    assert.equal(card.sentenceOpen, true);
});

test("a choice between conditions leaves the sentence open, also where each of them reads as a row", () => {
    const card = both('c.argv[0] === "foo" || c.argv[0] === "foo"').card;
    assert.equal(row(card, "Program").value, "foo", "control: the row reads as each condition does");
    assert.equal(card.sentenceOpen, true);
});

// --- which rows are marked wide, and which are drawn as code ---

test("each row is marked wide only where it leaves an allow open, and is code only where it quotes the rule", () => {
    const labels = [T.program, T.subcommand, T.count, T.paths, T.cwd, T.repo, T.runs];
    /** [rule, the marks of its rows in `labels`' order, then of each argument row] */
    const table = [
        ['c.argv[0] === "git"', ["code", "wide", "", "wide", "wide", "wide", "wide"]],
        [`${LOG} && c.argv[2].startsWith("--format=") && c.argv.length === 3 && c.cwd.inRoot && c.repoConfigRunsCode === false && c.placement === "host-sandbox" && ${INSIDE}`,
            ["code", "code", "", "", "", "", ""], { 2: "code" }],
        ['c.argv[0] === "foo" && c.argv.length === 1 && c.cwd.path === "/w/proj" && c.placement === "container"', ["code", "", "", "wide", "code", "wide", ""]],
        ['c.argv[0] === "rg" && c.argv[1] === "TODO" && c.argv[2] !== "x" && c.repoConfigRunsCode === true && c.placement === "host-plain" && c.paths.every((p) => !p.secret)',
            ["code", "", "", "wide", "wide", "wide", "wide"], { 1: "code", 2: "wide" }],
        ['c.argv[0] === "git" && c.paths.every((p) => p.inRoot)', ["code", "wide", "", "wide", "wide", "wide", "wide"]],
    ];
    const marks = (x) => [x.code ? "code" : "", x.wide ? "wide" : ""].filter(Boolean).join(" ");
    for (const [when, want, args = {}] of table) {
        const { card } = both(when);
        assert.deepEqual(labels.map((l) => `${l}: ${marks(row(card, l))}`), labels.map((l, i) => `${l}: ${want[i]}`), when);
        assert.deepEqual(Object.fromEntries(card.rows.filter((x) => x.label.startsWith(`${T.argument} `)).map((x) => [x.label.slice(T.argument.length + 1), marks(x)])), args, when);
    }
});

test("a program that could not be said is \"not known\", marked wide and not drawn as code", () => {
    const card = patched(LOG, (sh) => ({ breadth: { ...sh.breadth, program: { ...sh.breadth.program, other: true } } }));
    assert.deepEqual(row(card, T.program), { label: T.program, value: T.notKnown, wide: true });
});

// --- the options' names ---

test("an option carries its full command where the program or the subcommand is not one known name, or it is another's", () => {
    const flags = (card) => card.also.effects.flatMap((e) => e.flags);
    const full = (card, name) => assert.ok(flags(card).length && flags(card).every((f) => /^(git|rg|frob) /.test(f)), `${name}: ${flags(card)}`);
    assert.ok(flags(both(LOG).card).includes("--output"), "control: one command");
    // A program with no subcommands, so nothing but the program's own name is in question.
    const program = (more) => patched('c.argv[0] === "rg"', (sh) => ({ breadth: { ...sh.breadth, program: { ...sh.breadth.program, ...more } } }));
    assert.ok(flags(program({})).includes("--pre"), "control: one command");
    full(program({ other: true }), "a program not known");
    full(program({ prefixes: ["r"] }), "a program prefix");
    full(both('["rg","frob"].includes(c.argv[0])').card, "two programs with no subcommands");
    full(patched(LOG, (sh) => ({ breadth: { ...sh.breadth, args: sh.breadth.args.map((a) => a.index === 1 ? { ...a, admitted: { ...a.admitted, other: true } } : a) } })), "a subcommand not known");
    const another = patched(LOG, (sh) => ({ breadth: { ...sh.breadth, warnings: [...sh.breadth.warnings, { kind: "writes", program: "git", under: ["diff"], flag: "--elsewhere" }] } }));
    full(another, "an option of another subcommand");
    assert.ok(flags(another).includes("git diff --elsewhere"));
});

test("an option's name and a program's name reach the fields with their unseen characters marked", () => {
    const warnings = [{ kind: "writes", program: "git", under: ["log"], flag: "--a\u202Eb" }, { kind: "unannotated", program: "fr\u200Bob" }];
    for (const [name, when] of [["the option alone", LOG], ["the full command", 'c.argv[0] === "git"']]) {
        const card = patched(when, (sh) => ({ breadth: { ...sh.breadth, warnings } }));
        const [flag] = card.also.effects[0].flags, [line] = card.also.lines;
        assert.ok(flag.includes("--a\u27E8U+202E\u27E9b") && !flag.includes("\u202E"), `${name}: ${flag}`);
        assert.equal(line.code, "fr\u27E8U+200B\u27E9ob", name);
    }
});
