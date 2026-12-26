// sh-proof.ts — whether a flag the card of a proposed "sh" rule leaves out is proved to be in no call the rule admits (#2512).

// The card must list every flag with an effect that an admitted call can carry. Not finding such a call proves nothing,
// so a flag left out is accepted only with a proof, for every way of satisfying the rule, and the rule is refused
// without one: a gap here refuses a good rule. There are three proofs: no WORD can carry the flag, no place is left for
// it in a call of that LENGTH, or the rule's first words already lead to a LEVEL (subcommand) the flag is not at or below.
//
// The last rests on describeCall reading a call from left to right: it enters a subcommand on a word and the words
// before it alone, and never leaves one, so the level it reads from the first words is where the whole call's begins.

import type { PolicyTree, TreeScalar } from "../readonly-exec/policy-lift";
import { describeCall, flavoured, tokenFlags, type CommandSpec, type FlagSpec, type PrimarySpec, type ProgramManifest } from "../shell/program-manifest";
import { BREADTH_REACH_CAP, flagKinds, type ShBreadth } from "../shell/sh-breadth";
import { candidateManifests, SHIPPED_MANIFESTS } from "../shell/sh-call";
import { holdsFor, NONE, ofEveryWord, solve, ways, WAYS_MAX, type Literal } from "./sh-ways";

/** One flag or primary with an effect, at the command level that reads it. */
type LeftOut = { cmd: CommandSpec; under: readonly string[]; flag: string; primary: boolean };

/** How many readings of the words a way lists from the start are followed; past it the listed words end there. */
const READINGS_MAX = 256;   // state: fixed

/** Whether this is one letter that may stand in a word with others (`-rf`). */
const inCluster = (cmd: CommandSpec, flag: string): boolean => !!cmd.clusters && /^-[^-]$/.test(flag);

/** Every beginning of a word that carries the flag: its own, or any letter of the command it may stand among. */
const beginnings = ({ cmd, flag, primary }: LeftOut): string[] =>
    !primary && inCluster(cmd, flag) ? Object.keys(cmd.flags ?? {}).filter((f) => inCluster(cmd, f)) : [flag];

/** Whether a literal is about the word at one place. */
const atPlace = ({ atom }: Literal, i: number): boolean => "field" in atom && atom.field[0] === "argv" && atom.field[1] === i;

/** Whether no word that begins as the flag's do meets what the way says of every word, and of the word at `place`. */
function noWord(way: readonly Literal[], begins: readonly string[], place?: number): boolean {
    const lits = way.filter((l) => ofEveryWord(l) || place !== undefined && atPlace(l, place));
    return begins.every((b) => solve([{ atom: { op: "startsWith", field: ["argv", 1], values: [b] }, want: true }, ...lits]) === NONE);
}

/** The words a way lists for one place, less those it rules out there; undefined when it lists none. */
function listedAt(way: readonly Literal[], i: number): string[] | undefined {
    const here = way.filter((l) => atPlace(l, i));
    for (const { atom, want } of here) {
        if (!want || atom.op !== "is" && atom.op !== "oneOf") continue;
        const values: readonly TreeScalar[] = atom.op === "is" ? [atom.value] : atom.values;
        return values.filter((v): v is string => typeof v === "string" && [...here, ...way.filter(ofEveryWord)].every((l) => holdsFor(l, v)));
    }
    return undefined;
}

/** Every reading of the words a way lists from the start of the call, the program first. */
function firstWords(way: readonly Literal[], program: string): string[][] {
    let out = [[program]];
    for (let i = 1; i <= BREADTH_REACH_CAP; i++) {
        const words = listedAt(way, i);
        if (!words || out.length * words.length > READINGS_MAX) break;
        out = out.flatMap((r) => words.map((w) => [...r, w]));
    }
    return out;
}

/** The most words a call of this way has, the program included, or undefined when it says no most. */
function mostWords(way: readonly Literal[]): number | undefined {
    const most = way.flatMap(({ atom, want }) => (atom.op === "argCount" && want ? [Math.max(...atom.values)] : []));
    return most.length ? Math.min(...most) : undefined;
}

/** Whether a way may admit a call to this program: `argv[0]` may be the name, or the way wants it of `program.path`, where
 *  `argv[0]` may be any other name the program was called by. */
function runsAs(way: readonly Literal[], program: string): boolean {
    if (way.filter((l) => ofEveryWord(l) || atPlace(l, 0)).every((l) => holdsFor(l, program))) return true;
    const path = way.filter(({ atom }) => "field" in atom && atom.field.join(".") === "program.path");
    return path.some((l) => l.want) && path.every((l) => holdsFor(l, program));
}

/** Whether no call admitted by this one way carries the flag, by one of the three proofs. */
function absentFrom(way: readonly Literal[], program: string, m: ProgramManifest, t: LeftOut): boolean {
    if (!runsAs(way, program)) return true;
    const begins = beginnings(t);
    if (noWord(way, begins)) return true;
    const levelOf = (words: readonly string[]): readonly string[] => describeCall(words, m).subcommand;
    const most = mostWords(way);
    return firstWords(way, program).every((first) => {
        // A listed word is read at the level the ones before it reach.
        for (let k = 1; k < first.length; k++) if (carries(t, first[k]) && levelOf(first.slice(0, k)).join(" ") === t.under.join(" ")) return false;
        const level = levelOf(first);
        if (!above(level, t.under)) return true;
        if (most === undefined || most > BREADTH_REACH_CAP + 1) return false;
        // Each level still to enter takes a word of its own before the flag.
        for (let k = first.length + t.under.length - level.length; k < most; k++) if (!noWord(way, begins, k)) return false;
        return true;
    });
}

/** Whether a level is the flag's own or one it is below. */
const above = (level: readonly string[], under: readonly string[]): boolean => level.length <= under.length && level.every((w, i) => under[i] === w);

/** Whether the reader describeCall applies reads this word as carrying the flag. */
const carries = ({ cmd, flag, primary }: LeftOut, word: string): boolean => (primary ? word === flag : tokenFlags(cmd, word).flags.some((f) => f.name === flag));

/** Every flag and primary with an effect that a manifest reads, at each level and under each implementation it may run as. */
function* effectFlags(m: ProgramManifest, cmd: CommandSpec = m.command, under: string[] = []): Generator<LeftOut & { spec: FlagSpec | PrimarySpec }> {
    for (const level of m.flavours ? ([undefined, "gnu", "bsd"] as const).map((f) => flavoured(cmd, m, f)) : [cmd]) {
        for (const [flag, spec] of Object.entries(level.flags ?? {})) if (flagKinds(spec).length) yield { cmd: level, under, flag, primary: false, spec };
        for (const [flag, spec] of Object.entries(level.primaries ?? {})) if (flagKinds(spec).length) yield { cmd: level, under, flag, primary: true, spec };
    }
    for (const [name, sub] of Object.entries(cmd.subcommands ?? {})) yield* effectFlags(m, sub, [...under, name]);
}

/**
 * The flags with an effect that the card leaves out and that are not proved absent from every call the rule admits, and
 * the programs no manifest describes that the card does not say so of.
 * The rule is refused when there is one.
 * @param tree the lifted rule
 * @param breadth what was derived of it, read for its warnings and the programs it admits
 * @param programs the programs to read the rule for, as argv's first word
 * @param manifests the manifests it was derived over (default: the shipped ones)
 * @returns each as "subcommands flag", or as the program; empty when the card leaves out nothing it should say
 */
export function unprovedFlags(tree: PolicyTree, breadth: Extract<ShBreadth, { overCap: false }>, programs: Iterable<string>, manifests: Readonly<Record<string, ProgramManifest>> = SHIPPED_MANIFESTS): string[] {
    const all = ways(tree, true), out: string[] = [];
    for (const program of programs) {
        const known = candidateManifests(program, Object.values(manifests));
        // Effects nobody annotated are the card's to say, where a way may admit the program.
        if (!known.length && !breadth.warnings.some((w) => w.kind === "unannotated" && w.program === program) && all.some((way) => runsAs(way, program))) out.push(program);
        for (const m of known) for (const t of effectFlags(m)) {
            const listed = flagKinds(t.spec).every((kind) => breadth.warnings.some((w) => w.kind === kind && w.program === m.program && w.flag === t.flag && w.under.join(" ") === t.under.join(" ")));
            // With ways cut off, nothing is said of the calls they admit.
            if (!listed && (all.length >= WAYS_MAX || !all.every((way) => absentFrom(way, program, m, t)))) out.push([...t.under, t.flag].join(" "));
        }
    }
    return out;
}
