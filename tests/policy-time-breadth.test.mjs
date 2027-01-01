// policy-time-breadth.test.mjs — what a proposed rule that compares `c.now` is said to cover: every later time counted (docs/spec/POLICIES.md, "A rule that reads the time").
import test from "node:test";
import assert from "node:assert/strict";
import { SETTING_MEASURE_STEPS, checkProposal, checkProposals, measureBreadth, breadthNote, measureActBreadth, actBreadthNote, measureSettingBreadth, measureSettingRows, settingBreadthNote } from "../src/sw/policy-proposal.ts";
import { shCardNote, shRuleCard } from "../src/sw/sh-card.ts";
import { judgeProbes, recordedDisagree } from "../src/sw/sh-probes.ts";
import { deriveBreadth } from "../src/shell/sh-breadth.ts";
import { SHIPPED_MANIFESTS } from "../src/shell/sh-call.ts";
import { liftPolicy } from "../src/readonly-exec/policy-lift.ts";
import { evalTree, renderPredicate, renderSentence, treeAt } from "../src/readonly-exec/policy-tree.ts";
import { evalPolicy } from "../src/readonly-exec.ts";
import { UNMEASURED_LINE, laterInstants, localInstant, policyNow, timesOf } from "../src/readonly-exec/policy-time.ts";
import { ROOT } from "../src/sw/sh-ways.ts";
import { DEFAULT_CONFIG } from "../src/contract/contract-config.ts";

const NOW = "2026-06-30T12:00:00Z", T = "2026-06-30T18:00:00Z", T1 = "2026-06-30T18:00:01Z", U = "2026-07-02T06:30:00Z", PAST = "2026-06-30T11:00:00Z";
const later = (n) => Array.from({ length: n }, (_, i) => policyNow(Date.parse(T) + i * 60_000));
const prop = (when, over = {}, run = {}) => { const r = checkProposal({ consumer: "fetch", effect: "allow", when, label: "x", ...over }, { now: NOW, ...run }); assert.equal(r.error, undefined, r.error); return r.proposal; };
const measureTimes = (source, now) => timesOf(source, now, "fetch").times;
const LINE = /What this rule covers changes with time, at [^.]*\. This card counts what it covers now and at any of those times\./;

// --- the times a rule is measured at ---

test("a rule is measured now and at each later second from which one of its compares answers otherwise", () => {
    for (const [op, at] of [["<", T], [">=", T], ["<=", T1], [">", T1]]) {
        assert.deepEqual(measureTimes(`(c) => c.now ${op} "${T}"`, NOW), [NOW, at], op);
        const turned = (now) => evalPolicy(`(c) => c.now ${op} "${T}"`, {}, "allow", { now }).decision;
        assert.notEqual(turned(policyNow(Date.parse(at) - 1000)), turned(at), `${op} turns at that second`);
    }
    for (const op of ["<", "<=", ">", ">="])
        assert.deepEqual(measureTimes(`(c) => !(c.now ${op} "${T}")`, NOW), measureTimes(`(c) => c.now ${op} "${T}"`, NOW), `negated ${op}`);
    assert.deepEqual(measureTimes(`(c) => "${T}" >= c.now`, NOW), [NOW, T1], "said the other way round");
    assert.deepEqual(measureTimes(`(c) => c.now >= "${T}" && c.now <= "${T}"`, NOW), [NOW, T, T1], "one second: both ends");
    assert.deepEqual(measureTimes(`(c) => c.now < "${T}" || c.now > "${PAST}"`, NOW), [NOW, T], "a past instant adds none");
    assert.deepEqual(measureTimes("(c) => true", NOW), [NOW]);
});

test("an instant equal to the card's own second is later only for a compare that has still to turn", () => {
    for (const [op, still] of [["<", false], [">=", false], ["<=", true], [">", true]])
        assert.deepEqual(laterInstants(`(c) => c.now ${op} "${NOW}"`, NOW), still ? [NOW] : [], op);
});

test("a proposal is refused for none of its reads of the time: past 8 later instants, 3 for a setting rule, the breadth is of the card's time and the fixed line says so", () => {
    const over = (ts, more = "") => `(c) => ${ts.map((t) => `c.now < "${t}"`).join(" || ")}${more}`;
    const deps = { config: DEFAULT_CONFIG, models: null };
    const said = (consumer, when) => {
        const p = prop(when, { consumer });
        const b = consumer === "act" ? measureActBreadth(p, [], ["https://other.example/"], NOW) : consumer === "setting" ? measureSettingBreadth(p, deps, [], undefined, NOW) : measureBreadth(p, [], ["https://other.example/"], NOW);
        return { b, note: consumer === "act" ? actBreadthNote(p, b) : consumer === "setting" ? settingBreadthNote(p, b) : breadthNote(p, b) };
    };
    for (const [consumer, most] of [["fetch", 8], ["act", 8], ["setting", 3]]) {
        const at = said(consumer, over([...later(most), PAST, later(1)[0]])), past = said(consumer, over(later(most + 1)));
        assert.deepEqual([at.b.later.length, at.b.unmeasured], [most, undefined], `${consumer}: counted once each, a past one not at all`);
        assert.match(at.note, LINE, consumer);
        assert.deepEqual([past.b.later, past.b.unmeasured], [[], true], consumer);
        assert.ok(past.note.includes(UNMEASURED_LINE) && !LINE.test(past.note), consumer);
    }
    assert.equal(checkProposals({ rules: [{ effect: "allow", when: over(later(8)), label: "a" }, { effect: "allow", when: over(later(9)), label: "b" }] }, { now: NOW }).proposals.length, 2);
});

test("a rule that reads the time in another way is counted now only, and the card says so for every consumer but sh, which refuses it as outside the fragment", () => {
    const other = '(c) => c.now.slice(0, 10) === "2026-06-30"', p = prop(other);
    const b = measureBreadth(p, [], ["https://other.example/"], NOW);
    assert.deepEqual([b.strays, b.unmeasured], [["https://other.example/"], true], "what it covers now is counted");
    assert.ok(breadthNote(p, b).includes(UNMEASURED_LINE));
    const act = prop(other, { consumer: "act" });
    assert.ok(actBreadthNote(act, measureActBreadth(act, [], ["https://other.example/"], NOW)).includes(UNMEASURED_LINE));
    const sh = (when) => checkProposal({ consumer: "sh", effect: "allow", when: `(c) => c.argv[0] === "git" && ${when}`, label: "x" }, { now: NOW, shell: true }).error;
    assert.ok(sh('c.now.slice(0, 10) === "2026-06-30"')?.includes("(it computes a value with a method call)"), "the reason any fact gets there");
    for (const when of [`c.now === "${T}"`, 'c.now < "2026-07-01"', "c.now !== c.argv[1]"])
        assert.ok(sh(when)?.includes("(reads now in a form other than a compare (<, <=, >, >=) with a UTC time written in the code)"), when);
    assert.ok(sh(`c.argv.some((x) => c.now < "${T}")`)?.includes("(compares now inside .some or .every)"));
});

test("a setting allow that covers nothing is refused only when its times are derived and none of them covers anything", () => {
    const deps = { config: DEFAULT_CONFIG, models: null };
    const err = (when) => measureSettingRows([prop(when, { consumer: "setting" })], deps, [], undefined, NOW).error;
    assert.match(err(`(c) => c.key === "theme" && c.now < "${PAST}"`), /covers no setting a policy can free/);
    assert.equal(err(`(c) => c.key === "theme" && c.now >= "${T}"`), undefined, "nothing now, something later");
    assert.equal(err('(c) => c.key === "theme" && c.now.slice(0, 10) === "2026-07-01"'), undefined, "nothing now, the rest not measured");
});

test("a rule that breaks only at a later time is refused as one that does not run", () => {
    assert.match(checkProposal({ effect: "allow", when: `(c) => c.now >= "${T}" && c.nope === 1`, label: "x" }, { now: NOW }).error, /^Error: the policy does not run: /);
});

// --- the breadth of each consumer ---

test("a fetch rule that starts, ends or holds for one second is counted with what it covers then", () => {
    const calls = ["https://a.example/1", "https://b.example/2"].map((url) => ({ url, rendered: false, credentials: false, outcome: "ran" }));
    const b = (when) => measureBreadth(prop(when), calls, ["https://other.example/"], NOW);
    assert.equal(b(`(c) => c.host === "a.example"`).matched.length, 1);
    for (const when of [`c.now >= "${T}"`, `c.now > "${T}"`, `(c.now >= "${T}" && c.now <= "${T}")`]) {
        const wide = b(`(c) => c.host === "a.example" || ${when}`);
        assert.equal(wide.matched.length, 2, when);
        assert.ok(wide.strays.includes("https://other.example/"), when);
        assert.deepEqual(wide.later, [T]);
    }
    assert.equal(b(`(c) => c.now < "${T}" ? c.host === "a.example" : c.host === "b.example"`).matched.length, 2, "the union, where neither time covers both");
    assert.equal(b(`(c) => c.now < "${PAST}"`).matched.length, 0);
});

test("the note says the rule changes with time, naming each instant with its date, and says nothing for a rule that does not", () => {
    const note = (when) => { const p = prop(when); return breadthNote(p, measureBreadth(p, [], ["https://other.example/"], NOW)); };
    assert.match(note(`(c) => c.now < "${T}" || c.now < "${U}"`), LINE);
    assert.ok(note(`(c) => c.now < "${T}" || c.now < "${U}"`).includes(`at ${localInstant(T, { date: true })}; ${localInstant(U, { date: true })}.`));
    for (const when of ["(c) => true", `(c) => c.now < "${PAST}"`]) assert.doesNotMatch(note(when), /changes with time/);
});

test("an act rule is counted over its later times", () => {
    const acts = [{ url: "https://a.example/", action: "click", element: { tag: "button", href: null, name: "Go" } }];
    const p = prop(`(c) => c.now >= "${T}"`, { consumer: "act" }), b = measureActBreadth(p, acts, ["https://other.example/"], NOW);
    assert.deepEqual([b.matched.length, b.strays.length, b.later], [1, 1, [T]]);
    assert.match(actBreadthNote(p, b), LINE);
});

test("a setting rule is counted over its later times, and each time spends the one step budget", () => {
    const deps = { config: DEFAULT_CONFIG, models: null };
    const theme = (b) => b.keys.find((k) => k.key === "theme");
    const plain = prop('(c) => c.key === "theme"', { consumer: "setting" }), timed = prop(`(c) => c.key === "theme" && c.now >= "${T}"`, { consumer: "setting" });
    // A sampled setting's pairs are drawn afresh for each measure, so each is held to the pairs it tried itself.
    const pairs = (b) => b.keys.reduce((n, k) => n + k.tried, 0);
    const a = measureSettingBreadth(plain, deps, [], undefined, NOW), b = measureSettingBreadth(timed, deps, [], undefined, NOW);
    assert.ok(theme(a).matched > 0);
    assert.deepEqual([theme(b).matched, theme(b).tried], [theme(a).matched, theme(a).tried]);
    assert.equal(b.evaluations, pairs(b) + theme(b).tried, "a value the rule answers without the time is tried once");
    const first = measureSettingBreadth(prop(`(c) => c.now >= "${T}" && c.key === "theme"`, { consumer: "setting" }), deps, [], undefined, NOW);
    assert.equal(first.evaluations, 2 * pairs(first), "one that reads the time first is tried at both");
    assert.match(settingBreadthNote(timed, b), LINE);
    assert.match(measureSettingRows([timed], deps, [], 200, NOW).error, /takes too long to measure over every setting/);
});

test("a setting rule at its limit of later times is measured within the budget, with both compares on every instant", () => {
    const deps = { config: DEFAULT_CONFIG, models: ["a", "b", "c"] };
    const times = later(3).map((t) => `(c.now >= "${t}" && c.now <= "${t}")`).join(" || ");
    const p = prop(`(c) => (${times}) && c.key === "theme" && c.to === "dark" && c.from !== "light"`, { consumer: "setting" });
    const r = measureSettingRows([p], deps, [], undefined, NOW);
    assert.equal(r.error, undefined);
    assert.deepEqual(r.measures[0].later, later(3));
});

test("the setting rule known to cost more than the budget at the limit is counted now only, and says so: eight keys and both compares on every instant", () => {
    const deps = { config: DEFAULT_CONFIG, models: ["a", "b", "c"] };
    const times = later(3).map((t) => `(c.now >= "${t}" && c.now <= "${t}")`).join(" || ");
    const keys = ["functionSurface", "shellEnabled", "shellRoots", "shellPath", "shellSandbox", "pierceClosedShadow", "cdp", "execDefaultWorld"].map((k) => `c.key === "${k}"`).join(" || ");
    const p = prop(`(c) => (${times}) && (${keys})`, { consumer: "setting" });
    const r = measureSettingRows([p], deps, [], undefined, NOW);
    assert.equal(r.error, undefined);
    assert.deepEqual([r.measures[0].unmeasured, r.measures[0].later, r.measures[0].exhausted], [true, [], false]);
    assert.ok(settingBreadthNote(p, r.measures[0]).includes(UNMEASURED_LINE));
    const budget = { left: 1e9 };
    const whole = measureSettingBreadth(p, deps, [], budget, NOW);
    const steps = 1e9 - budget.left;
    assert.deepEqual(r.measures[0].keys.map((k) => k.key), whole.keys.map((k) => k.key), "every setting is counted, not those the budget reached");
    // 1,193,092 to 1,360,596 when this was written: some settings' `from` and `to` are drawn at random. Below the budget, the rule would be measured at every time.
    assert.ok(steps > SETTING_MEASURE_STEPS && steps < 1_420_000, `the measure's cost changed: ${steps} steps`);
});

test("at the budget's edge: with exactly what a rule's later times cost, it is counted now only; with one step more, at every time", (t) => {
    // The time is read on every value, so the later time doubles the cost. A budget with nothing left is a budget used up.
    const deps = { config: DEFAULT_CONFIG, models: null };
    const p = prop(`(c) => c.now >= "${T}" && c.key === "theme"`, { consumer: "setting" });
    // The values a setting is tried with are drawn at random and change the cost: fixed here, so the edge is one exact step.
    t.mock.method(crypto, "getRandomValues", (a) => a.map((_, i) => { a[i] = 7919 * (i + 1); return a[i]; }));
    const b = { left: 1e9 };
    measureSettingBreadth(p, deps, [], b, NOW);
    const cost = 1e9 - b.left;
    const under = measureSettingRows([p], deps, [], cost, NOW), over = measureSettingRows([p], deps, [], cost + 1, NOW);
    assert.deepEqual([over.measures[0].unmeasured, over.measures[0].later], [undefined, [T]]);
    // Its time alone fits in less, so it is shown with the fixed line: no error, and no count of a part.
    assert.equal(under.error, undefined);
    assert.deepEqual([under.measures[0].unmeasured, under.measures[0].later, under.measures[0].exhausted], [true, [], false]);
    assert.ok(settingBreadthNote(p, under.measures[0]).includes(UNMEASURED_LINE));
});

test("the rows of one call share the budget for later times, and one it does not reach takes nothing from the others", () => {
    const deps = { config: DEFAULT_CONFIG, models: ["a", "b", "c"] };
    const times = later(3).map((t) => `(c.now >= "${t}" && c.now <= "${t}")`).join(" || ");
    const timed = prop(`(c) => (${times}) && c.key === "theme" && c.to === "dark"`, { consumer: "setting" }), plain = prop('(c) => c.key === "theme"', { consumer: "setting" });
    const r = measureSettingRows([timed, timed, plain], deps, [], undefined, NOW);
    assert.equal(r.error, undefined);
    assert.deepEqual(r.measures.map((b) => [b.later, b.unmeasured]), [[later(3), undefined], [[], true], [[], undefined]]);
});

// --- the tree ---

test("a compare with the time lifts, is written back as itself, and is said as until or from", () => {
    const tree = (when) => { const r = liftPolicy(when, "fetch"); assert.ok(r.tree, r.why); return r.tree; };
    const t = localInstant(T, { now: policyNow() });
    for (const [when, said, back] of [
        [`(c) => c.now < "${T}"`, `until ${t}`], [`(c) => c.now <= "${T}"`, `until ${t}`], [`(c) => c.now >= "${T}"`, `from ${t}`],
        [`(c) => "${T}" > c.now`, `until ${t}`, `(c) => c.now < "${T}"`], [`(c) => !(c.now < "${T}")`, `from ${t}`],
    ]) {
        assert.equal(renderSentence(tree(when), "fetch"), said, when);
        assert.equal(renderPredicate(tree(when), "fetch"), back ?? when);
    }
    assert.equal(liftPolicy(`(c) => c.argv.some((x) => c.now < "${T}")`, "sh").tree, undefined, "not inside a quantifier");
    assert.equal(liftPolicy(`(c) => c.host === "a" && c.now < "soon"`, "fetch").tree, undefined);
});

test("the tree and the source agree at every time, and with no time given neither can be judged", () => {
    for (const op of ["<", "<=", ">", ">="]) {
        const when = `(c) => c.argv[0] === "git" && c.now ${op} "${T}"`, { tree } = liftPolicy(when, "sh");
        for (const now of [NOW, T, T1]) {
            const src = evalPolicy(when, { argv: ["git"] }, "allow", { now }).decision === "allow";
            assert.equal(evalTree(tree, { argv: ["git"] }, ROOT, now), src, `${op} ${now}`);
            assert.equal(evalTree(treeAt(tree, now), { argv: ["git"] }, ROOT), src, `${op} ${now}, resolved`);
        }
        assert.equal(evalTree(tree, { argv: ["git"] }, ROOT), null);
        assert.ok(evalPolicy(when, { argv: ["git"] }, "allow").broken);
    }
});

// --- sh ---

const SH = (when, over) => prop(when, { consumer: "sh", ...over }, { shell: true });
const GIT = '(c.argv[0] === "git" && c.argv[1] === "status")', LOG = '(c.argv[0] === "git" && c.argv[1] === "log")';

test("an sh rule that widens later has the wide rule's breadth, and passes its probes at every time", () => {
    const wide = SH(`(c) => ${GIT} || ${LOG}`), timed = SH(`(c) => ${GIT} || (${LOG} && c.now >= "${T}")`);
    const { atoms: _a, ...b } = timed.sh.breadth, { atoms: _w, ...w } = wide.sh.breadth;
    assert.deepEqual(b, w);
    assert.equal(judgeProbes(timed.sh.tree, timed.source, "allow", timed.sh.breadth, SHIPPED_MANIFESTS, NOW), undefined);
});

test("a breadth that leaves out what an sh rule admits only later is refused by its probes and by the run's calls", () => {
    const { sh: { tree }, source } = SH(`(c) => ${GIT} || (c.argv[0] === "ls" && c.now >= "${T}")`);
    const narrow = deriveBreadth(liftPolicy(`(c) => ${GIT}`, "sh").tree, SHIPPED_MANIFESTS);
    assert.ok(judgeProbes(tree, source, "allow", narrow, SHIPPED_MANIFESTS, NOW), "the probes");
    assert.equal(recordedDisagree(tree, narrow, [{ argv: ["ls"], program: { path: "/bin/ls" }, paths: [], effects: [], mode: "host", sandboxed: true, placement: "host-sandbox" }], NOW), true, "a call");
});

test("an sh rule that negates a compare with the time, by `!` or by a conditional on it, is derived over both sides and passes its probes before and after the instant", () => {
    const wide = SH(`(c) => ${GIT} || ${LOG}`);
    const facts = (verb) => ({ argv: ["git", verb] });
    for (const when of [`(c) => ${GIT} || (${LOG} && !(c.now < "${T}"))`, `(c) => c.now < "${T}" ? ${GIT} : (${GIT} || ${LOG})`]) {
        const p = SH(when), { atoms: _a, ...b } = p.sh.breadth, { atoms: _w, ...w } = wide.sh.breadth;
        assert.deepEqual(b, w, when);
        for (const now of [NOW, T1]) {
            assert.equal(judgeProbes(p.sh.tree, p.source, "allow", p.sh.breadth, SHIPPED_MANIFESTS, now), undefined, `${when} at ${now}`);
            const at = treeAt(p.sh.tree, now);
            for (const verb of ["status", "log"])
                assert.equal(evalTree(at, facts(verb), ROOT), evalPolicy(p.source, facts(verb), "allow", { now }).decision === "allow", `${when}: ${verb} at ${now}`);
        }
        assert.equal(evalTree(treeAt(p.sh.tree, NOW), facts("log"), ROOT), false, `${when}: log is not yet admitted`);
        assert.equal(evalTree(treeAt(p.sh.tree, T1), facts("log"), ROOT), true, `${when}: log is admitted after`);
    }
    // A breadth of `git status` alone leaves out what each of these admits only from T on: judged at the card's time alone, nothing shows it.
    const narrow = deriveBreadth(liftPolicy(`(c) => ${GIT}`, "sh").tree, SHIPPED_MANIFESTS);
    const ls = { argv: ["ls"], program: { path: "/bin/ls" }, paths: [], effects: [], mode: "host", sandboxed: true, placement: "host-sandbox" };
    for (const when of [`(c) => ${GIT} || (c.argv[0] === "ls" && !(c.now < "${T}"))`, `(c) => c.now < "${T}" ? ${GIT} : (${GIT} || c.argv[0] === "ls")`]) {
        const { sh: { tree }, source } = SH(when);
        assert.ok(judgeProbes(tree, source, "allow", narrow, SHIPPED_MANIFESTS, NOW), `the probes: ${when}`);
        assert.equal(recordedDisagree(tree, narrow, [ls], NOW), true, `a call: ${when}`);
    }
});

test("the sh card counts a call the rule matches only later, says the line, and says it for each effect", () => {
    const record = { calls: [{ argv: ["git", "log"] }], whole: true, dropped: false };
    for (const effect of ["allow", "ask", "deny"]) {
        const p = SH(`(c) => ${GIT} || (${LOG} && c.now >= "${T}")`, { effect });
        const note = shCardNote(p, record, NOW).split("\n"), card = shRuleCard(p, record, NOW);
        assert.ok(note.some((l) => LINE.test(l)), effect);
        assert.ok(card.under.some((l) => LINE.test(l)), effect);
        assert.match(card.matches, /^Matches 1 of this run's 1 /);
        assert.match(card.sentence, /from /);
        assert.equal(card.sentenceOpen, true, "no row states a time, so the sentence is open");
    }
    assert.ok(!shCardNote(SH(`(c) => ${GIT}`), record, NOW).includes("changes with time"));
});

// --- the local time ---

test("an instant is said in local time, dated when it is not today or when asked, right on both sides of summer time", () => {
    const zone = { timeZone: "Europe/Berlin" };
    assert.equal(localInstant(T, { ...zone, now: NOW }), "20:00");
    assert.equal(localInstant(T, { ...zone, now: NOW, date: true }), "30 Jun 2026, 20:00");
    assert.equal(localInstant("2026-06-30T22:30:00Z", { ...zone, now: NOW }), "1 Jul 2026, 00:30", "tomorrow there, today in UTC");
    assert.equal(localInstant("2026-12-30T18:00:00Z", { ...zone, now: NOW }), "30 Dec 2026, 19:00");
    assert.equal(localInstant(T1, { ...zone, now: NOW }), "20:00:01");
});
