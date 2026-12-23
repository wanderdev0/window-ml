// sh-card.ts — the words of a proposed "sh" rule's approval card: what the rule admits, derived from its tree, never the model's text of it (#2512).

import { visibleControls } from "../agent/security";
import type { RenderDescriptor } from "../contract/contract-render";
import { evalPolicy, type PolicyEffect } from "../readonly-exec";
import type { PolicyTree } from "../readonly-exec/policy-lift";
import { renderSentence } from "../readonly-exec/policy-tree";
import { cutText } from "../python/pkg-card";
import { PROPOSED_SH_REACH, SETTING_TEXT } from "../setting-text";
import type { Admitted, BreadthWarning, ShBreadth } from "../shell/sh-breadth";
import { candidateManifests } from "../shell/sh-call";
import type { PolicyProposal } from "./policy-proposal";
import type { ShCallRecord } from "./sh-calls";

const folders = SETTING_TEXT.shellRoots!.name.toLowerCase();

/** Every fixed phrase of the card. The folders are named as Settings names them. */
export const SH_CARD = {
    folders,
    does: {
        allow: "Proposed by the model for this run: run an ml.sh call without asking when this rule matches it.",
        ask: "Proposed by the model for this run: ask before an ml.sh call this rule matches.",
        deny: "Proposed by the model for this run: refuse an ml.sh call without asking when this rule matches it.",
    } satisfies Record<PolicyEffect, string>,
    /** Under an allow's first line, when a program it admits has a manifest: how far the allow reaches. */
    describedOnly: PROPOSED_SH_REACH,
    program: "Program", subcommand: "Subcommand", argument: "Argument", count: "Arguments", paths: "Paths", cwd: "Working folder",
    repo: "Repositories whose config can run a program", runs: "Runs",
    anySubcommand: "any subcommand", anything: "anything", none: "none", notKnown: "not known", startsWith: "starts with", orMore: "or more",
    noPaths: "no path arguments", pathsInside: `only inside your ${folders}, never a secret file`, pathsOutside: `also outside your ${folders}`, pathsSecret: "also secret files",
    cwdInside: `inside your ${folders}`, cwdAnywhere: "anywhere",
    repoNo: "not matched", repoYes: "matched", repoUnread: "matched, also when the config could not be read",
    placement: { "host-sandbox": "in the sandbox on this computer", "host-plain": "on this computer without the sandbox", container: "in a container" } as Readonly<Record<string, string>>,
    /** Heads the warnings. An ask or a deny allows nothing: the same items are calls it covers. */
    also: { allow: "This also allows:", ask: "This also covers:", deny: "This also covers:" } satisfies Record<PolicyEffect, string>,
    flag: { runner: "runs a program", writes: "writes a file", network: "reaches the network", "path-flag": "names a path" },
    outside: `a path outside your ${folders}`, secret: "a secret file",
    unannotated: "no manifest describes this program, so what it can do is unknown",
    label: "The model calls this rule",
    /** Over the step's raw view, which stands in the card's place and outlives the answer: true before it and after it. */
    raw: "What the model sent. This is not the rule put to you for approval.",
} as const;

/** Values one line lists before "and N more". */
export const LIST_MAX = 12;

/** Characters one derived part keeps before the cut marker, and the sentence. The whole rule is the code under them. */
const PART_MAX = 200, SENTENCE_MAX = 2_000;   // state: fixed

/** What visibleControls leaves that could still start a line, open a tag, end a code span or make a link where the note is read as markdown. */
const MARKUP = /[\p{Cc}\p{Zl}\p{Zp}<`]|(?<=\])\(/gu;

/**
 * Text from outside (a constant of the rule, its label) as the card may draw it: one line of plain text, each character
 * that draws nothing, reorders the text or is markup shown as `⟨U+…⟩`, and cut with the cut said.
 */
function plain(s: string, max = PART_MAX): string {
    const shown = visibleControls(s).replace(MARKUP, (c) => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`);
    return cutText(shown, max);
}

/** Phrases as "a, b or c"; past {@link LIST_MAX}, the first of them "and N more". */
function list(xs: readonly string[]): string {
    if (!xs.length) return SH_CARD.none;
    if (xs.length > LIST_MAX) return `${xs.slice(0, LIST_MAX).join(", ")} and ${xs.length - LIST_MAX} more`;
    return xs.length === 1 ? xs[0] : `${xs.slice(0, -1).join(", ")} or ${xs.at(-1)}`;
}

/** What one dimension admits, or `any` when no constant bounds it. */
const admitted = (a: Admitted, any: string): string =>
    a.other ? any : list([...a.values.map((v) => plain(v)), ...a.prefixes.map((p) => `${SH_CARD.startsWith} ${plain(p)}`)]);

/** The argument counts, the program itself not counted: "2 or 3", "2 or more". */
function counts({ values, more }: { values: readonly number[]; more: boolean }): string {
    const ns = values.map((n) => n - 1).sort((a, b) => a - b);
    if (!more || !ns.length) return list(ns.map(String));
    // The last count stands for every one past it: the unbroken run up to it is one phrase.
    let i = ns.length - 1;
    while (i > 0 && ns[i - 1] === ns[i] - 1) i--;
    return list([...ns.slice(0, i).map(String), `${ns[i]} ${SH_CARD.orMore}`]);
}

type Breadth = Extract<ShBreadth, { overCap: false }>;

/** Whether argv[1] is a subcommand for every admitted program, and no option is admitted there. */
function namesSubcommand(b: Breadth, at1: Admitted): boolean {
    const programs = b.program.values;
    return programs.length > 0 && !b.program.other && !b.program.prefixes.length
        && programs.every((p) => candidateManifests(p).some((m) => Object.keys(m.command.subcommands ?? {}).length > 0))
        && ![...at1.values, ...at1.prefixes].some((v) => v.startsWith("-") || v === "");
}

/** The derived block's lines, always the same dimensions in the same order, and the heads of those that could not be said. */
function block(b: Breadth): { lines: string[]; unknown: string[] } {
    const unknown: string[] = [];
    const say = (head: string, text: string | undefined): string => {
        if (text === undefined) unknown.push(head);
        return `${head}: ${text ?? SH_CARD.notKnown}`;
    };
    const at1 = b.args.find((a) => a.index === 1)?.admitted;
    const sub = at1 && namesSubcommand(b, at1) ? at1 : undefined;
    const paths = !b.paths.some ? SH_CARD.noPaths
        : [b.paths.outsideRoot ? SH_CARD.pathsOutside : "", b.paths.secret ? SH_CARD.pathsSecret : ""].filter(Boolean).join(", ") || SH_CARD.pathsInside;
    const repo = b.repoConfigRunsCode.includes(null) ? SH_CARD.repoUnread : b.repoConfigRunsCode.includes(true) ? SH_CARD.repoYes : SH_CARD.repoNo;
    const known = b.placement.every((p) => Object.hasOwn(SH_CARD.placement, p));
    return {
        unknown,
        lines: [
            say(SH_CARD.program, b.program.other ? undefined : admitted(b.program, "")),
            say(SH_CARD.subcommand, sub ? admitted(sub, SH_CARD.anySubcommand) : SH_CARD.anySubcommand),
            ...b.args.filter((a) => a.index > 0 && a.admitted !== sub).sort((x, y) => x.index - y.index).map((a) => say(`${SH_CARD.argument} ${a.index}`, admitted(a.admitted, SH_CARD.anything))),
            say(SH_CARD.count, counts(b.argCount)),
            say(SH_CARD.paths, paths),
            say(SH_CARD.cwd, admitted(b.cwd.path, b.cwd.outsideRoot ? SH_CARD.cwdAnywhere : SH_CARD.cwdInside)),
            say(SH_CARD.repo, repo),
            say(SH_CARD.runs, known ? list(b.placement.map((p) => SH_CARD.placement[p])) : undefined),
        ],
    };
}

/** One warning of the derivation as its line. */
function warning(w: BreadthWarning): string {
    if (w.kind === "outside-root") return SH_CARD.outside;
    if (w.kind === "secret-path") return SH_CARD.secret;
    if (w.kind === "unannotated") return `\`${plain(w.program)}\`: ${SH_CARD.unannotated}`;
    return `\`${plain([w.program, ...w.under, w.flag].join(" "))}\`: ${SH_CARD.flag[w.kind]}`;
}

/** How many of the run's recorded calls the rule matches, and what the record is: counts only, never a call's facts. */
function matches(p: Pick<PolicyProposal, "source" | "effect">, r: ShCallRecord): string {
    const n = r.calls.filter((c) => { const v = evalPolicy(p.source, c as Record<string, unknown>, p.effect); return !v.broken && v.decision === p.effect; }).length;
    const m = r.calls.length;
    if (r.whole) return r.dropped ? `Matches ${n} of this run's last ${m} sh calls.` : `Matches ${n} of this run's ${m} sh calls.`;
    return `Matches ${n} of the ${r.dropped ? "last " : ""}${m} sh calls this run made since the extension last restarted.`;
}

/** Whether some program the rule admits may have a manifest: false only when every one is named and nobody annotated it. */
const maybeAnnotated = (b: Breadth): boolean =>
    b.program.other || b.program.prefixes.length > 0 || b.program.values.some((v) => candidateManifests(v).length > 0);

/** Whether any part of the rule reads the program's resolved path. */
function namesProgramPath(t: PolicyTree): boolean {
    if (t.op === "all" || t.op === "any") return t.of.some(namesProgramPath);
    if (t.op === "not") return namesProgramPath(t.of);
    return "field" in t && t.field[0] === "program" && t.field[1] === "path";
}

/**
 * The card's note for an "sh" rule: what it does, what it admits by dimension, how many of the run's calls it matches,
 * what else it covers, the model's name for it, and the rule in words. The rule itself is the card's code, under it.
 * @param p the checked proposal, with its tree and breadth
 * @param record the run's judged calls
 * @returns the lines, each its own
 */
export function shCardNote(p: PolicyProposal, record: ShCallRecord): string {
    const { tree, breadth } = p.sh!;
    const { lines, unknown } = block(breadth);
    // Never cut: the only list here that may run long is the one a person must see all of.
    const also = [...new Set([...breadth.warnings.map(warning), ...unknown.map((h) => `${h}: ${SH_CARD.notKnown}`)])];
    // The card has no line for `program.path`, so a sentence that names one is never cut: a cut could take the path away.
    const sentence = renderSentence(tree, "sh");
    return [
        SH_CARD.does[p.effect], ...(p.effect === "allow" && maybeAnnotated(breadth) ? [SH_CARD.describedOnly] : []), ...lines, matches(p, record),
        ...(also.length ? [SH_CARD.also[p.effect], ...also] : []),
        `${SH_CARD.label}: ${plain(p.label)}`,
        plain(sentence, namesProgramPath(tree) ? Infinity : SENTENCE_MAX),
    ].join("\n");
}

/**
 * A proposal's card: the one rule's code and note, or each rule its own section with its own note.
 * @param proposals the checked rules
 * @param noteOf one rule's measured note, by its place in the list
 */
export function proposalRender(proposals: readonly PolicyProposal[], noteOf: (p: PolicyProposal, i: number) => string): RenderDescriptor {
    const notes = proposals.map(noteOf), n = proposals.length;
    const sent = proposals.some((q) => q.consumer === "sh") ? { rawNote: SH_CARD.raw } : {};
    if (n === 1) return { type: "code", text: proposals[0].source, lang: "javascript", format: true, note: notes[0], ...sent };
    return { type: "code", text: proposals.map((q, i) => `// Rule ${i + 1} of ${n}: ${q.effect}\n${q.source}`).join("\n\n"), lang: "javascript",
        note: notes.map((t, i) => `Rule ${i + 1} of ${n}. ${t}`).join("\n\n"),
        rules: proposals.map((q, i) => ({ effect: q.effect, source: q.source, note: notes[i] })), ...sent };
}
