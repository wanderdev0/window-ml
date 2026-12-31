// sh-proposal.ts — what propose_policy does with an "sh" rule: lift it, pin its program, derive what it admits, or refuse it in a fixed sentence (#2512).

import { liftPolicy, type PolicyTree } from "../readonly-exec/policy-lift";
import { renderPredicate, UnseenConstant, type TreeFacts } from "../readonly-exec/policy-tree";
import { BREADTH_ATOM_CAP, BREADTH_REACH_CAP, deriveBreadth, programPin, type ShBreadth } from "../shell/sh-breadth";
import { SHIPPED_MANIFESTS } from "../shell/sh-call";
import type { PolicyEffect } from "../readonly-exec";
import { judgeProbes, recordedDisagree, type ShProbeKind } from "./sh-probes";

/** The shapes an "sh" rule may take, as the refusal for one that did not lift lists them. */
const SH_SHAPES = 'An "sh" rule is put to them only when it is one arrow `(c) => …`, after `const` literals only, built from `&&`, `||` and `!` over: `c.argv[k] === "x"`, `["x","y"].includes(c.argv[k])`, `c.argv[k].startsWith("--x=")`, `c.argv.length === n`, `c.program.path`, `c.cwd.path`, `c.cwd.inRoot`, `c.repoConfigRunsCode === false`, `c.placement`, `c.mode`, and `c.paths.every(p => p.inRoot && !p.secret)` or `.some(…)`. It must name the program: `c.argv[0] === "git"`.';

/**
 * Every reason a refusal for an "sh" rule that did not lift may give: the ONLY values {@link SH_REFUSAL_LIFT} takes. Each
 * is fixed text written here, never text of the rule, the lifter's message or a manifest: {@link liftWhy} picks one by
 * comparing the lifter's reason with fixed starts and whole strings, and returns the listed string, not the lifter's.
 */
export const SH_LIFT_REASONS = [
    "it does not parse",
    "it reads a name or a field the call does not have",
    "it computes a value with a method call",
    "an expression the rule language does not have",
    "an operator other than &&, || and !",
    "a comparison other than === and !==",
    "a constant that is not a value of the fact it is compared with",
    ".includes(…) on a list fact (write it as .some((x) => x === …))",
    "a method given something other than a string constant",
    "a quantifier given something other than (x) => …",
    "a method call the rule language does not have",
    "a prefix that does not end at a path component or segment",
    "a fact a rule cannot read",
    "a fact sent only on some calls",
    "the rule could not be read",
    "a call the rule language does not have",
    "a comparison of a fact that is not a single value",
    "a comparison that is not a fact with a constant",
    "a const that is not a literal or a list of literals",
    "a fact used as a condition that is not a boolean (truthiness)",
    "a function body with statements",
    "a length compared with a number (arithmetic over lengths)",
    "a list that is not all literals",
    "a member of something that is not a fact",
    "a non-boolean literal as a condition",
    "a prefix test of something that is not a fact",
    "a quantifier inside a quantifier",
    "a regex class or escape (\\d, \\w, …)",
    "a regex group that is not literal alternatives",
    "a regex that is not literal text",
    "a regex with flags",
    "a regex with more than one group, or an alternation outside one",
    "a spread argument",
    "a statement before the function that is not a const",
    "a string's length",
    "an index other than argv[n] with n a whole number written in the code",
    "an unanchored regex",
    "endsWith other than a host's subdomain",
    "has of an operation or kind the rule language does not know",
    "includes of something that is not a single fact",
    "optional chaining",
    "the function does not take one parameter",
    "the source is not a function (c) => …",
    "uses takes one name",
    "a shape the rule language does not have",
    // Not the lifter's: a tree past BREADTH_REACH_CAP, whose breadth is not derived.
    `an argument position or count past ${BREADTH_REACH_CAP}`,
    // Not the lifter's: a constant renderPredicate will not write, since the person could not see what it holds.
    "a constant with an invisible, control or text-direction character; write it without that character",
    // The lifter's for argv, which has no equality on an element: the forms that do lift.
    '.includes(…) on argv (no exact test for a word anywhere in it; test one place, c.argv[1] === "…", or a prefix, c.argv.some((x) => x.startsWith("…")), which also admits longer words)',
    // The lifter's. The tests name a reason by its place, so a new one goes at the end.
    "the resource kind api, which the rule language does not have",
    "reads now in a form other than a compare (<, <=, >, >=) with a UTC time written in the code",
    "compares now inside .some or .every",
] as const;

/** One of {@link SH_LIFT_REASONS}. */
export type ShLiftReason = (typeof SH_LIFT_REASONS)[number];

/**
 * The refusal for an "sh" rule that did not lift, giving one listed reason.
 * @param why the reason, from {@link SH_LIFT_REASONS}
 * @returns the error the model reads
 */
export const SH_REFUSAL_LIFT = (why: ShLiftReason): string => `Error: Not proposed: this "sh" rule did not lift (${why}), so it was not put to the person. ${SH_SHAPES}`;

/** The refusal for an "sh" rule past the atom cap, or one whose probes disagree with what was derived of it. */
export const SH_REFUSAL_BREADTH = 'Error: Not proposed: this "sh" rule is too large or too intricate to describe exactly to the person, so it was not put to them. Propose a narrower rule: one program, its subcommands, paths in the folders given.';

/** The refusal for an "sh" rule that does not pin which program it is for. */
export const SH_REFUSAL_PIN = 'Error: Not proposed: this "sh" rule does not say which program it is for, so it was not put to the person. Start it with `c.argv[0] === "<program>"` or `["a","b"].includes(c.argv[0])`.';

/**
 * The lifter's reasons that quote the source, by how each begins (or ends), with the listed reason said instead. Every
 * `no(\`…\`)` in policy-lift.ts interpolates; each one's fixed part is here (tests/sh-proposal.test.mjs reads the
 * lifter for them).
 */
const QUOTING: readonly [test: (w: string) => boolean, why: ShLiftReason][] = [
    [(w) => w.startsWith("does not parse"), "it does not parse"],
    // Before the row for any other read, which it would match too.
    [(w) => w.startsWith("reads now in a form other than"), "reads now in a form other than a compare (<, <=, >, >=) with a UTC time written in the code"],
    [(w) => w.startsWith("reads "), "it reads a name or a field the call does not have"],
    [(w) => w.startsWith("a value computed by"), "it computes a value with a method call"],
    [(w) => w.startsWith("an expression the fragment does not have"), "an expression the rule language does not have"],
    [(w) => w.startsWith("the operator"), "an operator other than &&, || and !"],
    [(w) => w.startsWith("the comparison"), "a comparison other than === and !=="],
    [(w) => w.includes("is not a value of"), "a constant that is not a value of the fact it is compared with"],
    [(w) => w.startsWith(".includes(…) on the list fact argv "), '.includes(…) on argv (no exact test for a word anywhere in it; test one place, c.argv[1] === "…", or a prefix, c.argv.some((x) => x.startsWith("…")), which also admits longer words)'],
    // A list of objects: no form of .includes to offer, since an object is not compared with a constant.
    [(w) => /^\.includes\(…\) on the list fact (?:paths|effects\.(?:pairs|reads|writes)) /.test(w), "a method call the rule language does not have"],
    [(w) => w.startsWith(".includes(…) on the list fact"), ".includes(…) on a list fact (write it as .some((x) => x === …))"],
    [(w) => w.endsWith("of something that is not a string constant"), "a method given something other than a string constant"],
    [(w) => w.includes("with something other than (x)"), "a quantifier given something other than (x) => …"],
    [(w) => w.startsWith("the call ."), "a method call the rule language does not have"],
    [(w) => w.startsWith("a character prefix of"), "a prefix that does not end at a path component or segment"],
    [(w) => w.endsWith("is not a fact an atom reads"), "a fact a rule cannot read"],
    [(w) => w.includes("is sent only on some calls"), "a fact sent only on some calls"],
    [(w) => w.startsWith("lifter error"), "the rule could not be read"],
    // Two of the lifter's fixed reasons, reworded for the model, matched whole.
    [(w) => w === "a call the fragment does not have", "a call the rule language does not have"],
    [(w) => w === "has of an operation or kind outside the algebra", "has of an operation or kind the rule language does not know"],
];

/**
 * The listed reason for the lifter's: the one its fixed part names, the same string when it is one of the lifter's fixed
 * reasons, and the generic one otherwise. The returned string is always the list's own.
 * @param why the lifter's `why`
 * @returns a reason from {@link SH_LIFT_REASONS}
 */
export function liftWhy(why: string): ShLiftReason {
    for (const [t, r] of QUOTING) if (t(why)) return r;
    return SH_LIFT_REASONS.find((r) => r === why) ?? "a shape the rule language does not have";
}

/** What the run log records of a refused "sh" rule: the cause and the atom count, never a token of the rule. */
export type ShRefusalLog = { kind: "over-cap"; detail: { atoms: number } } | { kind: "derive-disagree"; detail: { probe: ShProbeKind; atoms: number } };

/** An "sh" rule the person may be asked about: its tree, the source written from it, and what it admits. */
export type ShRule = { tree: PolicyTree; source: string; breadth: Extract<ShBreadth, { overCap: false }> };

/**
 * Test what was derived of a rule on its probes (sh-probes.ts).
 * @returns nothing when they agree; else refusal 2, and what the run log records of it: a rule with more probes than the
 *   cap as over-cap, a disagreement by the kind of the probe that found it
 */
export function probeShRule(r: ShRule, effect: PolicyEffect, now?: string): { error: string; log: ShRefusalLog } | undefined {
    const { atoms } = r.breadth;
    const j = judgeProbes(r.tree, r.source, effect, r.breadth, SHIPPED_MANIFESTS, now);
    if (!j) return undefined;
    return { error: SH_REFUSAL_BREADTH, log: "overCap" in j ? { kind: "over-cap", detail: { atoms } } : { kind: "derive-disagree", detail: { probe: j.disagree, atoms } } };
}

/**
 * Test what was derived of a rule on the calls its run made, before its card counts them.
 * @returns nothing when they agree; else refusal 2, and what the run log records of it, with no call's facts
 */
export function probeRecordedCalls(r: Pick<ShRule, "tree" | "breadth">, calls: readonly TreeFacts[], now?: string): { error: string; log: ShRefusalLog } | undefined {
    return recordedDisagree(r.tree, r.breadth, calls, now) ? { error: SH_REFUSAL_BREADTH, log: { kind: "derive-disagree", detail: { probe: "call", atoms: r.breadth.atoms } } } : undefined;
}

/**
 * Check an "sh" rule's source: lift it, measure it against the caps, pin its program, write it back, and test what was
 * derived of it on its probes. Every
 * refusal is one of the fixed sentences; the source the person approves is the one written from the tree, never the
 * model's text. Pure: a refusal the run log keeps comes back as `log`, for the host to record.
 * @param when the rule's source, as the model sent it
 * @param effect the rule's effect
 * @param now the time of the check (the worker's clock by default)
 * @returns the rule, or the error the model reads (and what the run log records of it)
 */
export function checkShRule(when: string, effect: PolicyEffect = "allow", now?: string): ShRule | { error: string; log?: ShRefusalLog } {
    const l = liftPolicy(when, "sh");
    if (!l.tree) return { error: SH_REFUSAL_LIFT(liftWhy(l.why)) };
    const tree = l.tree;
    let breadth: ShBreadth;
    try { breadth = deriveBreadth(tree, SHIPPED_MANIFESTS); } catch { return { error: SH_REFUSAL_BREADTH }; }
    // Over the caps with few enough atoms, it is the reach: a reason of its own, since a narrower rule is not the way out.
    if (breadth.overCap) return { error: breadth.atoms > BREADTH_ATOM_CAP ? SH_REFUSAL_BREADTH : SH_REFUSAL_LIFT(`an argument position or count past ${BREADTH_REACH_CAP}`), log: { kind: "over-cap", detail: { atoms: breadth.atoms } } };
    if (!programPin(tree)) return { error: SH_REFUSAL_PIN };
    // A tree no source of the fragment writes is one the person cannot read exactly. A hidden character has a reason of
    // its own: the model can take it out, and "narrower" would not tell it to.
    let source: string;
    try { source = renderPredicate(tree, "sh"); } catch (e) {
        return { error: e instanceof UnseenConstant ? SH_REFUSAL_LIFT("a constant with an invisible, control or text-direction character; write it without that character") : SH_REFUSAL_BREADTH };
    }
    const rule: ShRule = { tree, source, breadth };
    return probeShRule(rule, effect, now) ?? rule;
}
