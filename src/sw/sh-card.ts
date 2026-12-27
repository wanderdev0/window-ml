// sh-card.ts — the words of a proposed "sh" rule's approval card: what the rule admits, derived from its tree, never the model's text of it (#2512).

import { unjudgedOn } from "./sh-unjudged";
import { visibleControls } from "../agent/security";
import type { RenderDescriptor, RuleCard } from "../contract/contract-render";
import { evalPolicy, type PolicyEffect } from "../readonly-exec";
import type { PolicyTree } from "../readonly-exec/policy-lift";
import { laterInstants, laterLine, measureTimes, policyNow } from "../readonly-exec/policy-time";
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
        allow: "Proposed by the model for this session: run an ml.sh call without asking when this rule matches it.",
        ask: "Proposed by the model for this session: ask before an ml.sh call this rule matches.",
        deny: "Proposed by the model for this session: refuse an ml.sh call without asking when this rule matches it.",
    } satisfies Record<PolicyEffect, string>,
    /** The card's first line where it is drawn as fields ({@link shRuleCard}). */
    title: {
        allow: "Run matching ml.sh calls without asking, in this session",
        ask: "Ask before matching ml.sh calls, in this session",
        deny: "Refuse matching ml.sh calls without asking, in this session",
    } satisfies Record<PolicyEffect, string>,
    /** Under an allow's first line, when a program it admits has a manifest: how far the allow reaches. */
    describedOnly: PROPOSED_SH_REACH,
    /** Under an allow's first line: what still comes before it. */
    stricter: "A stricter rule that matches the call still wins.",
    program: "Program", subcommand: "Subcommand", argument: "Argument", count: "Arguments", paths: "Paths", cwd: "Working folder",
    repo: "Repositories whose config can run a program", runs: "Runs",
    anySubcommand: "any subcommand", anything: "anything", none: "none", notKnown: "not known", startsWith: "starts with", orMore: "or more",
    noPaths: "no path arguments", pathsInside: `only inside your ${folders}, never a secret file`, pathsOutside: `also outside your ${folders}`, pathsSecret: "also secret files",
    cwdInside: `inside your ${folders}`, cwdAnywhere: "anywhere",
    repoNo: "not matched", repoYes: "matched", repoUnread: "matched, also when the config could not be read",
    placement: { "host-sandbox": "in the sandbox on this computer", "host-plain": "on this computer without the sandbox", container: "in a container" } as Readonly<Record<string, string>>,
    /** Heads the warnings. An ask or a deny allows nothing: the same items are calls it covers. */
    also: { allow: "This also allows:", ask: "This also covers:", deny: "This also covers:" } satisfies Record<PolicyEffect, string>,
    flag: { runner: "runs a program", writes: "writes a file", "api-writes": "changes data online", network: "reaches the network", "path-flag": "names a path" },
    outside: `a path outside your ${folders}`, outsideCwd: `a working folder outside your ${folders}`, secret: "a secret file",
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
function list(xs: readonly string[], most = LIST_MAX): string {
    if (!xs.length) return SH_CARD.none;
    if (xs.length > most) return `${xs.slice(0, most).join(", ")} and ${xs.length - most} more`;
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

/** One dimension of the derived block: its head, what the rule admits there, and whether that leaves an allow open. */
interface Row { label: string; value: string; code?: boolean; wide?: boolean }

/** Whether some admitted program is known to have subcommands. */
const hasSubcommands = (b: Breadth): boolean =>
    b.program.values.some((p) => candidateManifests(p).some((m) => Object.keys(m.command.subcommands ?? {}).length > 0));

/** argv[1]'s admitted values where they name a subcommand, else undefined. */
function subcommandOf(b: Breadth): Admitted | undefined {
    const at1 = b.args.find((a) => a.index === 1)?.admitted;
    return at1 && namesSubcommand(b, at1) ? at1 : undefined;
}

/** The derived block's rows, always the same dimensions in the same order, and the heads of those that could not be said. */
function block(b: Breadth): { rows: Row[]; unknown: string[] } {
    const unknown: string[] = [];
    const say = (label: string, text: string | undefined, how: { code?: boolean; wide?: boolean } = {}): Row => {
        if (text === undefined) unknown.push(label);
        const wide = text === undefined || how.wide;
        return { label, value: text ?? SH_CARD.notKnown, ...(how.code && text !== undefined ? { code: true } : {}), ...(wide ? { wide: true } : {}) };
    };
    const sub = subcommandOf(b);
    const paths = !b.paths.some ? SH_CARD.noPaths
        : [b.paths.outsideRoot ? SH_CARD.pathsOutside : "", b.paths.secret ? SH_CARD.pathsSecret : ""].filter(Boolean).join(", ") || SH_CARD.pathsInside;
    const repo = b.repoConfigRunsCode.includes(null) ? SH_CARD.repoUnread : b.repoConfigRunsCode.includes(true) ? SH_CARD.repoYes : SH_CARD.repoNo;
    const known = b.placement.every((p) => Object.hasOwn(SH_CARD.placement, p));
    return {
        unknown,
        rows: [
            say(SH_CARD.program, b.program.other ? undefined : admitted(b.program, ""), { code: true }),
            say(SH_CARD.subcommand, sub ? admitted(sub, SH_CARD.anySubcommand) : SH_CARD.anySubcommand,
                { code: !!sub && !sub.other, wide: sub ? sub.other : hasSubcommands(b) }),
            ...b.args.filter((a) => a.index > 0 && a.admitted !== sub).sort((x, y) => x.index - y.index)
                .map((a) => say(`${SH_CARD.argument} ${a.index}`, admitted(a.admitted, SH_CARD.anything), { code: !a.admitted.other, wide: a.admitted.other })),
            say(SH_CARD.count, counts(b.argCount)),
            say(SH_CARD.paths, paths, { wide: b.paths.some && (b.paths.outsideRoot || b.paths.secret) }),
            say(SH_CARD.cwd, admitted(b.cwd.path, b.cwd.outsideRoot ? SH_CARD.cwdAnywhere : SH_CARD.cwdInside), { code: !b.cwd.path.other, wide: b.cwd.path.other && b.cwd.outsideRoot }),
            say(SH_CARD.repo, repo, { wide: repo !== SH_CARD.repoNo }),
            say(SH_CARD.runs, known ? list(b.placement.map((p) => SH_CARD.placement[p])) : undefined, { wide: b.placement.includes("host-plain") }),
        ],
    };
}

/** One warning of the derivation as its line. */
function warning(w: BreadthWarning): string {
    if (w.kind === "outside-root") return w.where === "cwd" ? SH_CARD.outsideCwd : SH_CARD.outside;
    if (w.kind === "secret-path") return SH_CARD.secret;
    if (w.kind === "unannotated") return `\`${plain(w.program)}\`: ${SH_CARD.unannotated}`;
    return `\`${plain([w.program, ...w.under, w.flag].join(" "))}\`: ${SH_CARD.flag[w.kind]}`;
}

/** How many of the run's recorded calls the rule matches, at any time it is measured at, and what the record is: counts only, never a call's facts. */
function matches(p: Pick<PolicyProposal, "source" | "effect">, r: ShCallRecord, now: string): string {
    const times = measureTimes(p.source, now);
    const n = r.calls.filter((c) => times.some((at) => { const v = evalPolicy(p.source, c as Record<string, unknown>, p.effect, { now: at }); return !v.broken && v.decision === p.effect; })).length;
    const m = r.calls.length;
    if (!m) return r.whole ? "No ml.sh calls in this run yet." : "No ml.sh calls in this run since the extension last restarted.";
    if (r.whole) return r.dropped ? `Matches ${n} of this run's last ${m} ml.sh calls.` : `Matches ${n} of this run's ${m} ml.sh calls.`;
    return `Matches ${n} of the ${r.dropped ? "last " : ""}${m} ml.sh calls this run made since the extension last restarted.`;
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

/** The rule in words. The card has no line for `program.path`, so a sentence that names one is never cut: a cut could take the path away. */
const inWords = (tree: PolicyTree): string => plain(renderSentence(tree, "sh"), namesProgramPath(tree) ? Infinity : SENTENCE_MAX);

/**
 * The card's note for an "sh" rule: what it does, what it admits by dimension, how many of the run's calls it matches,
 * what else it covers, the model's name for it, and the rule in words. The rule itself is the card's code, under it.
 * @param p the checked proposal, with its tree and breadth
 * @param record the run's judged calls
 * @param now the card's time
 * @returns the lines, each its own
 */
export function shCardNote(p: PolicyProposal, record: ShCallRecord, now: string = policyNow()): string {
    const { tree, breadth } = p.sh!;
    const { rows, unknown } = block(breadth);
    const lines = rows.map((x) => `${x.label}: ${x.value}`);
    // Never cut: the only list here that may run long is the one a person must see all of.
    const also = [...new Set([...breadth.warnings.map(warning), ...unknown.map((h) => `${h}: ${SH_CARD.notKnown}`)])];
    return [
        SH_CARD.does[p.effect], ...reach(p, now), ...lines, matches(p, record, now),
        ...(also.length ? [SH_CARD.also[p.effect], ...also] : []),
        `${SH_CARD.label}: ${plain(p.label)}`,
        inWords(tree),
    ].join("\n");
}

/**
 * What a deny or an ask says of the calls it cannot be judged on ({@link unjudgedOn}); nothing when there are none. The
 * card's rows describe the calls the rule matches, and may list a call it cannot be judged on: this line says what
 * happens to those.
 */
function unjudgedLine(tree: PolicyTree): string | undefined {
    const { args, fields } = unjudgedOn(tree), numbers = args.filter((k) => k > 0);
    const on = [
        // Only a put has no word at all.
        ...(args.includes(0) ? ["that runs no program"] : []),
        ...(numbers.length ? [`with no argument ${list(numbers.map(String), Infinity)}`] : []),
        ...(fields.length ? [`with an effect that has no ${list(fields)}`] : []),
    ];
    return on.length ? `This rule cannot be judged on a call ${on.join(", or ")}. Such a call asks you, or is refused when nobody can be asked.` : undefined;
}

/** The lines under the first line. An allow: how far it reaches, and what still comes before it. An ask or a deny: the calls it cannot be judged on, which an allow has no opinion on, as on any call it does not match. */
const reach = (p: PolicyProposal, now: string): string[] => [...reachLines(p), laterLine(laterInstants(p.source, now))].filter((x) => x !== undefined);
const reachLines = (p: PolicyProposal): string[] => p.effect !== "allow" ? [unjudgedLine(p.sh!.tree)].filter((x) => x !== undefined)
    : [...(maybeAnnotated(p.sh!.breadth) ? [SH_CARD.describedOnly] : []), SH_CARD.stricter];

/** Whether a row's own words already say this warning. A working folder named by its path does not say it is outside. */
function saidByRow(w: BreadthWarning, rows: readonly Row[]): boolean {
    const said = (label: string) => rows.find((r) => r.label === label)?.value ?? "";
    if (w.kind === "secret-path") return said(SH_CARD.paths).includes(SH_CARD.pathsSecret);
    if (w.kind !== "outside-root") return false;
    return w.where === "paths" ? said(SH_CARD.paths).includes(SH_CARD.pathsOutside) : said(SH_CARD.cwd) === SH_CARD.cwdAnywhere;
}

/** The rows that must read exactly so for one condition to be stated by the table, or undefined for one it has no row for. */
function rowFor(t: PolicyTree, rows: readonly Row[]): { row: Row | undefined; value: string } | undefined {
    const row = (label: string) => rows.find((r) => r.label === label);
    if (t.op === "argCount") return { row: row(SH_CARD.count), value: counts({ values: t.values, more: false }) };
    if (t.op === "every") {
        const parts = t.test.op === "all" ? t.test.of : [];
        const is = (a: PolicyTree, name: string, value: boolean): boolean => a.op === "not" ? is(a.of, name, !value) : a.op === "is" && a.field.join(".") === `@.${name}` && a.value === value;
        return t.list.join(".") === "paths" && parts.length === 2 && parts.some((a) => is(a, "inRoot", true)) && parts.some((a) => is(a, "secret", false)) ? { row: row(SH_CARD.paths), value: SH_CARD.pathsInside } : undefined;
    }
    if (t.op !== "is" && t.op !== "oneOf" && t.op !== "startsWith") return undefined;
    const field = t.field.join("."), given = t.op === "is" ? [t.value] : t.values;
    if (field === "cwd.inRoot") return t.op === "is" && t.value === true ? { row: row(SH_CARD.cwd), value: SH_CARD.cwdInside } : undefined;
    if (field === "repoConfigRunsCode") return t.op === "is" && t.value === false ? { row: row(SH_CARD.repo), value: SH_CARD.repoNo } : undefined;
    // A constant cut, or with nothing to see, is not stated; nor is a list past the row's own length.
    if (given.length > LIST_MAX || !given.every((v): v is string => typeof v === "string" && v.trim() !== "" && plain(v) === plain(v, Infinity))) return undefined;
    if (field === "placement") return t.op !== "startsWith" && given.every((v) => Object.hasOwn(SH_CARD.placement, v)) ? { row: row(SH_CARD.runs), value: list(given.map((v) => SH_CARD.placement[v])) } : undefined;
    const value = list(given.map((v) => t.op === "startsWith" ? `${SH_CARD.startsWith} ${plain(v)}` : plain(v)));
    if (field === "cwd.path") return { row: row(SH_CARD.cwd), value };
    if (t.field[0] !== "argv" || typeof t.field[1] !== "number") return undefined;
    if (t.field[1] === 0) return { row: row(SH_CARD.program), value };
    return { row: row(`${SH_CARD.argument} ${t.field[1]}`) ?? (t.field[1] === 1 ? row(SH_CARD.subcommand) : undefined), value };
}

/** Whether the rows state every condition of the rule: a plain "all of these", each with a row that reads exactly so. */
function rowsSayAll(tree: PolicyTree, rows: readonly Row[]): boolean {
    return (tree.op === "all" ? tree.of : [tree]).every((t) => { const r = rowFor(t, rows); return !!r?.row && r.row.value === r.value; });
}

/** Whether every option warned of belongs to the one command the rule admits, so its name alone says which call has it. */
function oneCommand(b: Breadth, flags: readonly Extract<BreadthWarning, { flag: string }>[]): boolean {
    const only = (a: Admitted | undefined): string | undefined => a && !a.other && !a.prefixes.length && a.values.length === 1 ? a.values[0] : undefined;
    const sub = only(subcommandOf(b));
    if (only(b.program) === undefined || (sub === undefined && hasSubcommands(b))) return false;
    return flags.every((w) => w.under.join(" ") === (sub ?? ""));
}

/**
 * What a rule covers besides its rows, as the card's box. The box is closed under a line that names every
 * kind in it: our words and counts, no text of the rule. A line marked `outside` is not in the closed part.
 * @param effect the rule's effect
 * @param effects each kind of effect with the options that have it
 * @param lines the warnings no option carries
 */
function alsoBox(effect: PolicyEffect, effects: ReadonlyMap<string, ReadonlySet<string>>, lines: readonly { code?: string; text: string; outside?: boolean }[]): NonNullable<RuleCard["also"]> {
    const kinds = [...effects].map(([label, f]) => `${label[0].toLowerCase()}${label.slice(1)} (${f.size})`);
    const inside = lines.filter((l) => !l.outside).map((l) => l.text);
    return {
        title: SH_CARD.also[effect].replace(/:$/, ""), effects: [...effects].map(([label, f]) => ({ label, flags: [...f] })), lines: [...lines],
        // With no option in the box the line would say all of it, so there is nothing to open.
        ...(kinds.length ? { closed: `${SH_CARD.also[effect]} ${[...kinds, ...inside].join(", ")}` } : {}),
    };
}

/**
 * The card's facts as fields, the ones {@link shCardNote} says in prose. A warning whose words a row already says is not
 * said again; every other one is.
 * @param p the checked proposal, with its tree and breadth
 * @param record the run's judged calls
 * @param now the card's time
 * @returns the card a renderer draws as a table
 */
export function shRuleCard(p: PolicyProposal, record: ShCallRecord, now: string = policyNow()): RuleCard {
    const { tree, breadth } = p.sh!;
    const { rows } = block(breadth);
    const flags = breadth.warnings.filter((w): w is Extract<BreadthWarning, { flag: string }> => "flag" in w);
    const bare = oneCommand(breadth, flags);
    const effects = new Map<string, Set<string>>();
    const lines = new Map<string, { code?: string; text: string; outside?: boolean }>();
    for (const w of breadth.warnings) {
        if ("flag" in w) {
            const words = SH_CARD.flag[w.kind], label = words[0].toUpperCase() + words.slice(1);
            effects.set(label, (effects.get(label) ?? new Set()).add(plain(bare ? w.flag : [w.program, ...w.under, w.flag].join(" "))));
        } else if (w.kind === "unannotated") lines.set(warning(w), { code: plain(w.program), text: SH_CARD.unannotated, outside: true });
        else if (!saidByRow(w, rows)) lines.set(warning(w), { text: warning(w), ...(p.effect === "allow" ? { outside: true } : {}) });   // what an allow lets run is never one click away
    }
    return {
        effect: p.effect, title: SH_CARD.title[p.effect],
        under: reach(p, now),
        // A wide value is a risk only where the rule lets a call run.
        rows: p.effect === "allow" ? rows : rows.map(({ wide: _, ...x }) => x),
        ...(effects.size || lines.size ? { also: alsoBox(p.effect, effects, [...lines.values()]) } : {}),
        matches: matches(p, record, now), label: { title: SH_CARD.label, text: plain(p.label) }, sentence: inWords(tree), sentenceOpen: !rowsSayAll(tree, rows),
        // A place in the call's arguments, never the model's text: the drawing reads that from the step's own arguments.
        ...(p.written !== undefined ? { written: p.written } : {}),
    };
}

/** What a proposed rule says when the session holds it already: accepting it adds nothing. */
export const HELD_RULE = "Already in this session, so nothing is added for this one.";

/**
 * A proposal's card: the one rule's code and note, or each rule its own section with its own note.
 * @param proposals the checked rules, a repeated one left out
 * @param noteOf one rule's measured note, by its place in the list
 * @param cardOf one rule's card as fields, for a consumer that has one
 * @param held by place, whether the session holds the rule already, which its note and its card then say first
 */
export function proposalRender(proposals: readonly PolicyProposal[], noteOf: (p: PolicyProposal, i: number) => string, cardOf: (p: PolicyProposal) => RuleCard | undefined = () => undefined, held: readonly boolean[] = []): RenderDescriptor {
    const notes = proposals.map((q, i) => (held[i] ? `${HELD_RULE}\n${noteOf(q, i)}` : noteOf(q, i))), n = proposals.length;
    const cards = proposals.map((q, i) => { const card = cardOf(q); return card ? { card: held[i] ? { ...card, under: [HELD_RULE, ...card.under] } : card } : {}; });
    const sent = proposals.some((q) => q.consumer === "sh") ? { rawNote: SH_CARD.raw } : {};
    if (n === 1) return { type: "code", text: proposals[0].source, lang: "javascript", format: true, note: notes[0], ...(held[0] ? { adds: 0 } : {}), ...sent, ...cards[0] };
    return { type: "code", text: proposals.map((q, i) => `// Rule ${i + 1} of ${n}: ${q.effect}\n${q.source}`).join("\n\n"), lang: "javascript",
        note: notes.map((t, i) => `Rule ${i + 1} of ${n}. ${t}`).join("\n\n"),
        rules: proposals.map((q, i) => ({ effect: q.effect, source: q.source, note: notes[i], ...cards[i] })), adds: proposals.filter((_, i) => !held[i]).length, ...sent };
}
