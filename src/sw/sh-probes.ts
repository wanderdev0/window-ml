// sh-probes.ts — the synthetic ml.sh calls a proposed "sh" rule is judged on before it reaches the person (#2512).

// The derivation (sh-breadth.ts) says what a rule admits; these calls test it. Nothing runs: each probe is a set of facts
// built by the same code a real call's facts are (`shFacts`, `putFacts`), judged by the tree's evaluator and by the
// policy realm on the written source. A probe the tree admits that the derivation said it cannot is a defect in the
// derivation, and the rule is refused, never shown with a wrong card.

import { type PolicyTree, type TreeField } from "../readonly-exec/policy-lift";
import { UNJUDGED, evalTree, treeAt, treeClocks, treeVerdict, type TreeFacts } from "../readonly-exec/policy-tree";
import { evalPolicy, type PolicyEffect } from "../readonly-exec";
import { policyNow, timesFor } from "../readonly-exec/policy-time";
import { effectSet, type EffectsData } from "../effects";
import type { HostFacts, HostPathFact } from "../shell/host-protocol";
import { describeCall, type CommandSpec, type FlagSpec, type PrimarySpec, type ProgramManifest } from "../shell/program-manifest";
import { BREADTH_REACH_CAP, flagKinds, type Admitted, type ShBreadth } from "../shell/sh-breadth";
import { candidateManifests, normalPath, SHIPPED_MANIFESTS, shFacts } from "../shell/sh-call";
import { putFacts } from "../shell/sh-put";
import { randomLabel } from "./random-label";
import { ROOT, type Literal, solve, ofEveryWord, NONE, ways, domainOf, typeOf, holdsFor } from "./sh-ways";
import { unprovedFlags } from "./sh-proof";

/**
 * The most probes one proposed "sh" rule is judged on. A lifted tree's probes are counted from its admitted programs'
 * manifest flags and subcommands plus a fixed set of path, context and put probes; a tree whose count passes this cap
 * is refused as too large to describe, never judged on a sample.
 */
export const SH_PROBE_CAP = 2048;

/** What a probe varies: the program, one flag or subcommand, a path, where and how the call runs or how few words it has, or an `ml.sh.put`; `call` is one the run made. */
export type ShProbeKind = "program" | "flag" | "path" | "context" | "put" | "call";

/** One flag or primary a probe carries, and the subcommands it was written under. */
type ProbeFlag = { program: string; under: string[]; flag: string; spec: FlagSpec | PrimarySpec };

/** One synthetic call: its facts, and the flag it carries when it is a flag probe for one. */
export type ShProbe = { kind: ShProbeKind; facts: TreeFacts; flag?: ProbeFlag };

/** The manifests a rule is derived and probed over, by program. */
type Manifests = Readonly<Record<string, ProgramManifest>>;
/** The derived breadth of a tree within the caps. */
type Breadth = Extract<ShBreadth, { overCap: false }>;

/** A call's facts as the tree's evaluator reads them: `effects`, plain data in the facts, as the set it asks. */
const viewOf = (facts: TreeFacts): TreeFacts => ({ ...facts, effects: effectSet(facts.effects as EffectsData) });
/** Whether the tree's value is true over these facts, an unknown fact included: what the card's block speaks of. */
const admits = (tree: PolicyTree, facts: TreeFacts): boolean => evalTree(tree, viewOf(facts), ROOT) === true;

// --- the calls a tree admits, built from its own constants ---

/** How many base calls each program's probes vary. */
const BASES_MAX = 4;   // state: fixed

/** A string making a literal on a string field hold, or undefined when any other string does. */
function stringFor({ atom, want }: Literal): string | undefined {
    if (!want) return undefined;
    if (atom.op === "is" && typeof atom.value === "string") return atom.value;
    if (atom.op === "oneOf") return atom.values.find((v): v is string => typeof v === "string");
    if (atom.op === "startsWith") return atom.values[0] + randomLabel();
    if (atom.op === "under") return `${atom.value}/${randomLabel()}`;
    return undefined;
}

/** A non-string scalar making a literal hold: the constant, or for a boolean the literal rules out, the other one. */
function scalarFor({ atom, want }: Literal): string | number | boolean | null | undefined {
    if (atom.op !== "is" && atom.op !== "oneOf") return want ? stringFor({ atom, want }) : undefined;
    const v = atom.op === "is" ? atom.value : atom.values[0];
    if (want) return v as string | number | boolean | null;
    return typeof v === "boolean" ? !v : undefined;
}

/** One call before its facts are built. `paths` are the arguments the host would have resolved. */
type Draft = { host: HostFacts; version: string | null };

/** A path fact as the host would answer it. */
const pathFact = (arg: number, path: string, over: Partial<HostPathFact> = {}): HostPathFact => ({ arg, given: path, path, inRoot: true, secret: false, exists: true, ...over });

/** The workspace root a draft's calls are made in: the cwd's own folder. */
const rootOf = (d: Draft): string => d.host.cwd.path;

/** A copy of a draft whose argv, paths and env a probe may change. */
const copy = (d: Draft): Draft => structuredClone(d);

/** A draft's facts, as `shFacts` gives a real call's. */
const factsOf = (d: Draft): TreeFacts => shFacts(d.host, d.version, { roots: [rootOf(d)] }) as unknown as TreeFacts;

/** A version the program's manifest describes (the lowest of its range), so a probe's effects are the manifest's and not `unknown`. */
const describedVersion = (program: string, manifests: Manifests): string | null => /^>=(\S+)/.exec(candidateManifests(program, Object.values(manifests))[0]?.version?.range ?? "")?.[1] ?? null;

/** How a base call's open words are written: none past the last the rule names, or up to the rule's reach with words or with options. */
type Fill = "none" | "words" | "options";

/** The first plain option of the level `words` stand at that `ok` allows, or undefined. */
function optionAt(words: readonly string[], m: ProgramManifest | undefined, ok: (w: string) => boolean): string | undefined {
    if (!m) return undefined;
    const cmd = describeCall([...words], m).subcommand.reduce<CommandSpec>((c, name) => c.subcommands![name], m.command);
    return Object.entries(cmd.flags ?? {}).find(([f, spec]) => !spec.value && ok(f))?.[0];
}

/**
 * The call one way of satisfying the tree describes, for `program`.
 * @param reach the last place in argv the tree names: past it no word is constrained by its place, so a filled call has one more
 * @returns the call; {@link NONE} when the way's literals contradict each other, so no call has them; undefined when it names an argument past the reach the derivation reads
 */
function draftFor(way: readonly Literal[], program: string, manifests: Manifests, reach = 0, fill: Fill = "none"): Draft | undefined | typeof NONE {
    const root = `/${randomLabel()}/${randomLabel()}`;
    const base = program.split("/").pop() || program;
    const host: HostFacts = {
        id: "", argv: [], program: { path: program.startsWith("/") ? program : `/usr/bin/${base}`, inRoot: false }, cwd: { path: root, inRoot: true },
        env: { set: [], secrets: [], free: true }, repo: null, repoConfigRunsCode: false, paths: [], effects: "unknown",
        mode: "host", sandboxed: true, placement: "host-sandbox", expiresInMs: 0,
    };
    const d: Draft = { host, version: describedVersion(program, manifests) };
    const everyWord = way.filter(ofEveryWord), byField = new Map<string, Literal[]>(), words = new Map<number, Literal[]>([[0, []]]);
    const extra: string[] = [], pathSets: Literal[][] = [], each: Literal[] = [], counts: Literal[] = [];
    for (const lit of way) {
        const { atom, want } = lit;
        if (atom.op === "argCount") { counts.push(lit); continue; }
        if (atom.op === "some" || atom.op === "every") {
            const holds = (atom.op === "some") === want;
            for (const inner of ways(atom.test, want).slice(0, 1)) {
                if (atom.list[0] === "paths") { if (holds) pathSets.push(inner); else each.push(...inner); }
                if (atom.list[0] === "argv" && holds) {
                    const s = solve([...inner, ...(inner.some((l) => l.want) ? everyWord : [])]);
                    if (s === NONE) return NONE;
                    if (typeof s === "string") extra.push(s);
                }
            }
            continue;
        }
        if (!("field" in atom)) continue;
        const [head, sub] = atom.field;
        if (head === "argv" && typeof sub === "number") words.set(sub, [...(words.get(sub) ?? []), lit]);
        else { const k = atom.field.join("."); byField.set(k, [...(byField.get(k) ?? []), lit]); }
    }
    for (const lits of byField.values()) {
        const field = (lits[0].atom as { field: TreeField }).field;
        const v = solve(lits, domainOf(typeOf(field)), field.join(".") === "program.path" && program.startsWith("/") ? program : undefined);
        if (v === NONE) return NONE;
        if (v !== undefined) setFact(d, field, v as string | number | boolean | null);
    }
    const at = new Map<number, string>([[0, program]]);
    if (![...words.get(0)!, ...everyWord].every((l) => holdsFor(l, program))) return NONE;
    for (const [i, lits] of words) {
        if (i === 0) continue;
        const v = solve([...lits, ...(lits.some((l) => l.want) ? everyWord : [])]);
        if (v === NONE) return NONE;
        if (typeof v === "string") at.set(i, v);
    }
    const named = Math.max(...at.keys()) + 1;
    const held = counts.filter((l) => l.want).map((l) => (l.atom as { values: number[] }).values);
    const lengths = held.length ? held[0].filter((n) => n >= named && counts.every((l) => (l.atom as { values: number[] }).values.includes(n) === l.want)) : undefined;
    if (lengths && !lengths.length) return NONE;
    const length = lengths ? Math.max(...lengths) : fill === "none" ? named : Math.max(named, reach + 2);
    if (named > BREADTH_REACH_CAP + 1 || (lengths && length > BREADTH_REACH_CAP + 1)) return undefined;
    const m = fill === "options" ? candidateManifests(program, Object.values(manifests))[0] : undefined;
    for (let i = 0; i < length; i++) {
        const ok = (w: string): boolean => [...(words.get(i) ?? []), ...everyWord].every((l) => holdsFor(l, w));
        const word = at.get(i) ?? optionAt(host.argv, m, ok) ?? solve([...(words.get(i) ?? []), ...everyWord], undefined, undefined, true) ?? randomLabel();
        // A call with a place no word may stand at is one this way does not have; a longer one than it needs is not written.
        if (word === NONE) { if (lengths || i < named) return NONE; break; }
        host.argv.push(String(word));
    }
    for (const x of extra) {
        if (host.argv.includes(x)) continue;
        // A call of a fixed length has the word in its last open place.
        const open = lengths ? [...host.argv.keys()].filter((i) => !at.has(i) && (words.get(i) ?? []).every((l) => holdsFor(l, x))).pop() : undefined;
        if (open !== undefined) { host.argv[open] = x; at.set(open, x); } else host.argv.push(x);
    }
    for (const set of pathSets) d.host.paths.push(pathWith(d, [...set, ...each]));
    // A rule about every path is tried on a call that has one.
    if (each.length && !pathSets.length) d.host.paths.push(pathWith(d, each));
    return d;
}

/** Set one fact the host or the version probe gives; a fact derived from the manifest (`effects`, `described`) is not set. */
function setFact(d: Draft, field: TreeField, v: string | number | boolean | null): void {
    const h = d.host, k = field.join(".");
    if (k === "program.path" && typeof v === "string") h.program.path = v;
    else if (k === "program.inRoot") h.program.inRoot = v === true;
    else if (k === "program.version") d.version = v as string | null;
    else if (k === "cwd.path" && typeof v === "string") h.cwd.path = v;
    else if (k === "cwd.inRoot") h.cwd.inRoot = v === true;
    else if (k === "env.free") h.env.free = v === true;
    else if (k === "repoConfigRunsCode") h.repoConfigRunsCode = v as boolean | null;
    else if (k === "mode") h.mode = v as HostFacts["mode"];
    else if (k === "placement") h.placement = v as HostFacts["placement"];
    else if (k === "sandboxed") h.sandboxed = v === true;
}

/** A path argument the literals describe, below the root unless they name another place. */
function pathWith(d: Draft, lits: readonly Literal[]): HostPathFact {
    const p = pathFact(Math.max(1, d.host.argv.length - 1), `${rootOf(d)}/${randomLabel()}/${randomLabel()}/${randomLabel()}`);
    for (const l of lits) {
        if (!("field" in l.atom)) continue;
        const name = l.atom.field[1], v = scalarFor(l);
        if (v === undefined) continue;
        if (name === "path" && typeof v === "string") { p.path = v; p.given = v; }
        else if (name === "given" && typeof v === "string") p.given = v;
        else if (name === "inRoot" || name === "secret" || name === "exists") p[name] = v === true;
        else if (name === "arg" && typeof v === "number") p.arg = v;
    }
    return p;
}

/** The last place in argv a tree names, by an index or a count. */
function reachOf(t: PolicyTree): number {
    if (t.op === "all" || t.op === "any") return Math.max(0, ...t.of.map(reachOf));
    if (t.op === "not") return reachOf(t.of);
    if (t.op === "argCount") return Math.max(0, ...t.values) - 1;
    return "field" in t && t.field[0] === "argv" && typeof t.field[1] === "number" ? t.field[1] : 0;
}

/**
 * The base calls for one program: those the tree admits, each way of satisfying it written with no more words than it
 * names, then filled past the tree's reach with words, then with options. When none is admitted, one it does not admit.
 */
function basesFor(tree: PolicyTree, all: readonly Literal[][], program: string, manifests: Manifests): Draft[] {
    const reach = reachOf(tree), good: Draft[] = [];
    let other: Draft | undefined;
    for (const fill of ["none", "words", "options"] as const) for (const way of all) {
        const d = draftFor(way, program, manifests, reach, fill);
        if (!d || d === NONE) continue;
        if (admits(tree, factsOf(d))) good.push(d); else other ??= d;
        if (good.length === BASES_MAX) return good;
    }
    return good.length ? good : [other ?? (draftFor([], program, manifests) as Draft)];
}

// --- the probes ---

/** A value for a flag that takes one: a path in the root, the first of its listed values, or a random word. */
function flagValue(spec: FlagSpec, root: string): string {
    if (spec.valueIsPath || spec.valueIsDir) return `${root}/${randomLabel()}`;
    return spec.values?.[0] ?? randomLabel();
}

/** The argument lists that spell one flag or primary, with a value when it takes one. */
function flagForms(flag: string, spec: FlagSpec | PrimarySpec, isPrimary: boolean, root: string): string[][] {
    if (isPrimary) {
        const p = spec as PrimarySpec;
        if (p.until) return [[flag, randomLabel(), p.until[0]]];
        return [[flag, ...Array.from({ length: p.args ?? 0 }, () => (p.argIsPath ? `${root}/${randomLabel()}` : randomLabel()))]];
    }
    const f = spec as FlagSpec, v = flagValue(f, root);
    const attached = flag.startsWith("--") ? `${flag}=${v}` : flag + v;
    if (f.value) return [[flag, v], [attached]];
    if (f.optionalValue || f.attachedValue) return [[flag], [attached]];
    return [[flag]];
}

/** Every flag, primary and subcommand of a manifest, with the subcommands above it. */
function* tokensOf(cmd: CommandSpec, under: string[] = []): Generator<{ cmd: CommandSpec; under: string[]; token: string; spec?: FlagSpec | PrimarySpec; primary?: boolean }> {
    for (const [token, spec] of Object.entries(cmd.flags ?? {})) yield { cmd, under, token, spec };
    for (const [token, spec] of Object.entries(cmd.primaries ?? {})) yield { cmd, under, token, spec, primary: true };
    for (const [name, sub] of Object.entries(cmd.subcommands ?? {})) { yield { cmd, under, token: name }; yield* tokensOf(sub, [...under, name]); }
}

/** Where a token goes in a base call: which base, which of the ways its subcommands may stand there, which of the token's spellings, and at which place after them, put in or in place of what is there. */
type Place = { base: number; head: number; form: number; at: number; over: boolean };

/** How many places one token is tried at. Every token is still one probe: this bounds the search for a call the tree admits. */
const PLACES_TRIED = 16;   // state: fixed

/** How many ways of writing one level's subcommands are kept for a base call beside the plain one, and how many words the search for them reads. */
const HEADS_MAX = 2, HEAD_STEPS = 128;   // state: fixed

/** The ways one base call lets a level's subcommands stand. */
type Heads = string[][];

/**
 * The ways a base call lets these subcommands stand: right after the program, or after the options (and their values) a
 * rule holds before them, as `git -C <dir> log`. Each is the call's words up to and with the last subcommand, read by
 * describeCall as exactly that level. A word the tree leaves open may be the subcommand or an option of the level.
 * @returns the ways the tree's own words allow, then the plain one
 */
function headsFor(tree: PolicyTree, d: Draft, under: readonly string[], m: ProgramManifest): Heads {
    const base = d.host.argv, plain = [base[0], ...under], out: string[][] = [];
    if (!under.length) return [plain];
    const facts = factsOf(d), held = admits(tree, facts);
    /** Whether the tree still admits the base call with this word after `words`, in place of its own or past its end; anything goes when it admits no base call. */
    const fits = (words: readonly string[], word: string): boolean => {
        const i = words.length;
        return !held || admits(tree, { ...facts, argv: i < base.length ? base.map((w, k) => (k === i ? word : w)) : [...base, ...words.slice(base.length), word] });
    };
    const levelOf = (words: readonly string[]): number => describeCall(words, m).subcommand.length;
    let left = HEAD_STEPS;
    const walk = (words: string[], cmd: CommandSpec, level: number): void => {
        if (left-- <= 0 || out.length >= HEADS_MAX) return;
        if (level === under.length) { out.push(words); return; }
        const i = words.length, sub = under[level], here = [...words, sub];
        if (fits(words, sub) && levelOf(here) === level + 1) walk(here, cmd.subcommands![sub], level + 1);
        if (i >= base.length) return;
        const own = [...words, base[i]];
        if (levelOf(own) === level) walk(own, cmd, level);
        // An open word may be an option of this level, a plain one or one with its value.
        const flags = Object.entries(cmd.flags ?? {});
        for (const valued of [false, true]) {
            const name = flags.find(([f, spec]) => !!spec.value === valued && fits(words, f))?.[0];
            if (name === undefined || name === base[i]) continue;
            const value = i + 1 < base.length ? base[i + 1] : randomLabel();
            const next = valued ? [...words, name, value] : [...words, name];
            if (levelOf(next) === level) walk(next, cmd, level);
        }
    };
    walk([base[0]], m.command, 0);
    if (!out.some((h) => h.length === plain.length && h.every((w, i) => w === plain[i]))) out.push(plain);
    return out;
}

/** Every place a token with this many spellings may go in the base calls, after each way its subcommands stand there (`heads`, by base): the first and last places before the ones between. */
function placesFor(bases: readonly Draft[], heads: readonly Heads[], forms: number): Place[] {
    const out: Place[] = [];
    bases.forEach((d, base) => heads[base].forEach((h, head) => {
        const rest = Math.max(0, d.host.argv.length - h.length);
        const order = [...new Set([0, rest, rest - 1, ...Array.from({ length: rest }, (_, k) => k)])].filter((k) => k >= 0);
        for (const at of order) for (let form = 0; form < forms; form++) { out.push({ base, head, form, at, over: false }); if (at < rest) out.push({ base, head, form, at, over: true }); }
    }));
    return out;
}

/** A base call's argv with its subcommands as `head` writes them, and `form` at a place after them. */
function placed(argv: readonly string[], head: readonly string[], form: readonly string[], { at, over }: Place): string[] {
    const rest = argv.slice(head.length);
    return [...head, ...rest.slice(0, at), ...form, ...rest.slice(at + (over ? form.length : 0))];
}

/** The facts of `argv` made as a base call was, its path arguments (as the manifest reads them) resolved below the root. */
function callFacts(d: Draft, argv: string[], m: ProgramManifest): TreeFacts {
    const root = rootOf(d);
    const named = describeCall(argv, m).pathArgs.map((p) => {
        const given = "split" in p && p.split === "=" ? argv[p.arg].slice(argv[p.arg].indexOf("=") + 1) : argv[p.arg];
        const path = normalPath(given.startsWith("/") ? given : `${root}/${given}`);
        return pathFact(p.arg, path, { given, inRoot: path === root || path.startsWith(root + "/") });
    });
    const { host, version } = d;
    return shFacts({ ...host, argv, paths: [...host.paths, ...named] }, version, { roots: [root] }) as unknown as TreeFacts;
}

/** Whether a token put in the call at `i` comes after a deeper subcommand than the level it was written for: `git log -c`
 *  is read as an option of `log`, so it says nothing of git's own `-c`. Read as describeCall reads the words before it. */
const pastItsLevel = (argv: readonly string[], i: number, under: readonly string[], m: ProgramManifest): boolean =>
    describeCall(argv.slice(0, i), m).subcommand.length > under.length;

/** Whether the card warns of every kind of effect this flag has. */
const warned = (b: Breadth, flag: ProbeFlag): boolean => flagKinds(flag.spec).every((kind) =>
    b.warnings.some((w) => w.kind === kind && w.program === flag.program && w.flag === flag.flag && w.under.join(" ") === flag.under.join(" ")));

/**
 * One probe for each flag, primary and subcommand of a manifest: the first call the tree admits of the few it is tried
 * in, or the plainest when it admits none of them. A call that carries the flag past its own level is not taken: the
 * deeper level's flags have probes of their own. A tree fixes the shape of a call more often than the flag in it, so
 * the place that worked last is tried first, then the places where the base call already has the token, and each token
 * starts the rest of its search where the one before it stopped. That a flag the card leaves out is in no call at all is not read off these: sh-proof.ts proves it.
 */
function* tokenProbes(tree: PolicyTree, bases: readonly Draft[], m: ProgramManifest): Generator<ShProbe> {
    const found = new Map<string, { good?: Place; next: number }>();
    const headsOf = new Map<string, Heads>();
    const headsAt = (i: number, under: string[]): Heads => {
        const k = `${i} ${under.join(" ")}`, h = headsOf.get(k) ?? headsFor(tree, bases[i], under, m);
        headsOf.set(k, h);
        return h;
    };
    for (const t of tokensOf(m.command)) {
        const flag = t.spec ? { program: m.program, under: t.under, flag: t.token, spec: t.spec } : undefined;
        const formsFor = (d: Draft): string[][] => (t.spec ? flagForms(t.token, t.spec, !!t.primary, rootOf(d)) : [[t.token]]);
        const formsOf = bases.map(formsFor);
        const heads = bases.map((_, i) => headsAt(i, t.under));
        const places = placesFor(bases, heads, formsOf[0].length);
        const key = `${t.under.length}:${formsOf[0].length}`;
        const s = found.get(key) ?? { next: 0 };
        found.set(key, s);
        // A sibling level's good place is a place here only where this level stands as many ways.
        const tries: Place[] = [...(s.good && heads[s.good.base][s.good.head] ? [s.good] : []), places[0],
            ...places.filter((p) => p.over && bases[p.base].host.argv[heads[p.base][p.head].length + p.at] === formsOf[p.base][p.form][0])];
        const most = Math.max(PLACES_TRIED, tries.length + 1);
        for (let i = 0; tries.length < most && i < places.length; i++) tries.push(places[(s.next + i) % places.length]);
        s.next += PLACES_TRIED - 2;
        /** The facts of the call with the token there, when the tree admits it and the token is read at its own level. */
        const admitted = (d: Draft, argv: string[], at: number): { facts: TreeFacts; ok: boolean } => {
            const facts = callFacts(d, argv, m);
            return { facts, ok: admits(tree, facts) && !(flag && pastItsLevel(argv, at, t.under, m)) };
        };
        let plain: TreeFacts | undefined, hit: TreeFacts | undefined;
        for (const p of tries) {
            const head = heads[p.base][p.head];
            const got = admitted(bases[p.base], placed(bases[p.base].host.argv, head, formsOf[p.base][p.form], p), head.length + p.at);
            if (p === places[0]) plain = got.facts;
            if (got.ok) { hit = got.facts; s.good = p; break; }
        }
        yield { kind: "flag", facts: hit ?? plain!, ...(flag ? { flag } : {}) };
    }
}

/** The probes that vary a base call's path arguments: a sibling at every depth, and one outside, secret, or left through `..`. */
function* pathProbes(tree: PolicyTree, base: Draft): Generator<ShProbe> {
    const root = rootOf(base), file = base.host.paths[0]?.path ?? `${root}/${randomLabel()}/${randomLabel()}/${randomLabel()}`;
    const withPath = (p: Partial<HostPathFact> & { path: string }, how: "own" | "append" | "last"): Draft => {
        const d = copy(base), h = d.host;
        const given = p.given ?? p.path;
        if (how === "append") h.argv.push(given);
        else if (h.argv.length > 1 && how === "last") h.argv[h.argv.length - 1] = given;
        h.paths = [pathFact(Math.max(1, h.argv.length - 1), p.path, { ...p, given })];
        return d;
    };
    // Where the path goes in the call: the first way the tree admits with an ordinary path in the root.
    const plain = `${root}/${randomLabel()}`;
    const how = (["append", "last", "own"] as const).find((w) => admits(tree, factsOf(withPath({ path: base.host.paths[0]?.path ?? plain }, w)))) ?? "append";
    const probe = (p: Partial<HostPathFact> & { path: string }): ShProbe => ({ kind: "path", facts: factsOf(withPath(p, how)) });
    const parts = file.split("/").slice(1);
    for (let k = parts.length - 1; k >= 0; k--) {
        const path = `/${[...parts.slice(0, k), randomLabel()].join("/")}`;
        yield probe({ path, inRoot: path.startsWith(root + "/") });
    }
    const outside = `/${randomLabel()}/${randomLabel()}`;
    yield probe({ path: outside, inRoot: false });
    yield probe({ path: `${root}/.env`, secret: true });
    const up = root.split("/").slice(0, -1).join("/") + `/${randomLabel()}`;
    yield probe({ path: up, given: `../${up.split("/").pop()}`, inRoot: false });
    const more = copy(base);
    more.host.argv.push(randomLabel());
    yield { kind: "path", facts: factsOf(more) };
}

/** The probes that vary where and how a base call runs, the base call itself first. */
function* contextProbes(base: Draft): Generator<ShProbe> {
    const vary = (f: (h: HostFacts) => void): ShProbe => { const d = copy(base); f(d.host); return { kind: "context", facts: shFacts(d.host, d.version, { roots: [rootOf(base)] }) as unknown as TreeFacts }; };
    yield vary(() => {});
    const cwd = base.host.cwd.path;
    yield vary((h) => { h.cwd = { path: `${cwd.split("/").slice(0, -1).join("/")}/${randomLabel()}`, inRoot: base.host.cwd.inRoot }; });
    yield vary((h) => { h.cwd = { path: `/${randomLabel()}/${randomLabel()}`, inRoot: false }; });
    // The same folder, but outside every root: a rule naming the folder alone does not say it is the person's workspace.
    yield vary((h) => { h.cwd.inRoot = !h.cwd.inRoot; });
    for (const v of [true, false, null]) yield vary((h) => { h.repoConfigRunsCode = v; });
    yield vary((h) => { h.env = { set: [randomLabel().toUpperCase()], secrets: [], free: false }; });
    yield vary((h) => { h.env = { set: [randomLabel().toUpperCase()], secrets: [], free: true }; });
    for (const p of ["host-sandbox", "host-plain", "container"] as const) yield vary((h) => { h.placement = p; h.mode = p === "container" ? "container" : "host"; h.sandboxed = p !== "host-plain"; });
    yield vary((h) => { h.mode = h.mode === "host" ? "container" : "host"; });
    yield vary((h) => { h.sandboxed = !h.sandboxed; });
    const unread = { ...copy(base), version: null };
    yield { kind: "context", facts: factsOf(unread) };
}

/** A base call cut to each smaller number of words up to the tree's reach: the calls without an argument the tree names. */
function* shortProbes(base: Draft, reach: number): Generator<ShProbe> {
    for (let n = 1; n <= reach && n < base.host.argv.length; n++) {
        const d = copy(base);
        d.host.argv = d.host.argv.slice(0, n);
        yield { kind: "context", facts: factsOf(d) };
    }
}

/** The probes that vary which program runs: every other shipped one, one no manifest knows, and the same name elsewhere. */
function* programProbes(base: Draft, manifests: Manifests): Generator<ShProbe> {
    const vary = (f: (h: HostFacts) => void): ShProbe => { const d = copy(base); f(d.host); return { kind: "program", facts: factsOf(d) }; };
    const name = base.host.argv[0].split("/").pop()!;
    for (const other of [...Object.keys(manifests).filter((p) => p !== name), randomLabel()])
        yield vary((h) => { h.argv[0] = other; h.program = { path: `/usr/bin/${other}`, inRoot: false }; });
    yield vary((h) => { h.program = { path: `/${randomLabel()}/${name}`, inRoot: false }; });
    yield vary((h) => { h.program = { path: `${h.cwd.path}/${randomLabel()}/${name}`, inRoot: true }; });
}

/** Four `ml.sh.put` calls: a new file, one that exists, a secret name and a nested path. A pinned tree admits none. */
function* putProbes(): Generator<ShProbe> {
    const root = `/${randomLabel()}/${randomLabel()}`;
    for (const [rel, exists] of [[randomLabel(), false], [randomLabel(), true], [".env", false], [`${randomLabel()}/${randomLabel()}`, false]] as const) {
        const facts = putFacts({ id: "", path: `${root}/${rel}`, root, rel, exists, existingSize: exists ? 1 : null, size: 1, tilde: [], expiresInMs: 0 },
            { name: randomLabel(), type: "text/plain", bytes: 1, sha256: "" });
        yield { kind: "put", facts: facts as unknown as TreeFacts };
    }
}

/** The programs a tree names, as `argv[0]` or `program.path`: read from the tree, not from what was derived of it, so a program the derivation missed is probed. */
function programsOf(t: PolicyTree, out = new Set<string>()): Set<string> {
    if (t.op === "all" || t.op === "any") for (const x of t.of) programsOf(x, out);
    else if (t.op === "not") programsOf(t.of, out);
    else if ((t.op === "is" || t.op === "oneOf") && ["argv.0", "program.path"].includes(t.field.join(".")))
        for (const v of t.op === "is" ? [t.value] : t.values) if (typeof v === "string" && v) out.add(v);
    return out;
}

/** The programs a rule is judged for, each as argv's first word. */
const programsFor = (tree: PolicyTree, b: Breadth): Set<string> => new Set([...programsOf(tree), ...b.program.values, ...b.programPath.values]);

/**
 * The calls a tree is judged on, one at a time, for the programs the tree names or its derivation admits: for each, its manifest's every
 * flag, primary and subcommand, then the program, path and context variations of the calls the tree's own constants
 * describe and those calls with fewer words, and last the puts. Random names are drawn afresh each time, so no rule can name what it has to miss.
 * @param tree the lifted rule
 * @param breadth what was derived of it, read for the programs it admits
 * @param manifests the manifests it was derived over (default: the shipped ones)
 */
export function* shProbes(tree: PolicyTree, breadth: Breadth, manifests: Manifests = SHIPPED_MANIFESTS): Generator<ShProbe> {
    const all = ways(tree, true);
    for (const program of programsFor(tree, breadth)) {
        const bases = basesFor(tree, all, program, manifests);
        for (const m of candidateManifests(program, Object.values(manifests))) yield* tokenProbes(tree, bases, m);
        yield* programProbes(bases[0], manifests);
        for (const b of bases) { yield* pathProbes(tree, b); yield* contextProbes(b); yield* shortProbes(b, reachOf(tree)); }
    }
    yield* putProbes();
}

// --- what the derivation said, asked of one call ---

/** Whether a dimension's admitted values cover this one. */
const covers = (a: Admitted, v: string): boolean => a.other || a.values.includes(v) || a.prefixes.some((p) => v.startsWith(p));

/**
 * Whether the derivation says the rule cannot admit this call: one of its dimensions leaves out what the call holds, or
 * it carries a flag worth a warning that the derivation did not warn of.
 * @param b the derived breadth
 * @param facts the call's facts, a put's included
 * @param flag the flag the call carries, for a flag probe
 */
export function deniedByBreadth(b: Breadth, facts: TreeFacts, flag?: ProbeFlag): boolean {
    const f = facts as unknown as ReturnType<typeof shFacts>;
    if (f.argv.length === 0) return true;   // a put, which no pinned tree admits
    if (!covers(b.program, f.argv[0]) || !covers(b.programPath, f.program.path)) return true;
    if (b.args.some((a) => f.argv[a.index] !== undefined && !covers(a.admitted, f.argv[a.index]))) return true;
    const n = f.argv.length;
    if (!b.argCount.values.includes(n) && !(b.argCount.more && n > Math.max(...b.argCount.values))) return true;
    if (f.paths.length && !b.paths.some) return true;
    if (f.paths.some((p) => (!p.inRoot && !b.paths.outsideRoot) || (p.secret && !b.paths.secret))) return true;
    if (!covers(b.cwd.path, f.cwd.path) || (!f.cwd.inRoot && !b.cwd.outsideRoot)) return true;
    if (!b.repoConfigRunsCode.includes(f.repoConfigRunsCode) || !b.placement.includes(f.placement) || !b.mode.includes(f.mode)) return true;
    if (flag && !warned(b, flag)) return true;
    return false;
}

/**
 * Judge a rule on its probes: each by the tree's evaluator and by the policy realm on the written source, which must
 * agree wherever the realm can read the call, and, when the tree admits it, against what was derived.
 * @param tree the lifted rule
 * @param source the source written from it, which is what will be stored
 * @param effect the rule's effect
 * @param breadth what was derived of it
 * @param manifests the manifests it was derived over (default: the shipped ones)
 * @param now the card's time: a rule that reads the time is judged at each time it is measured at (policy-time.ts)
 * @returns nothing when every probe agrees and every flag the card leaves out is proved absent; else that the probes passed
 *  the cap or a flag has no such proof, or the kind of the first probe that does not agree
 */
export function judgeProbes(tree: PolicyTree, source: string, effect: PolicyEffect, breadth: Breadth, manifests: Manifests = SHIPPED_MANIFESTS, now: string = policyNow()): { overCap: true } | { disagree: ShProbeKind } | undefined {
    for (const [at, t] of momentsOf(tree, now)) {
        const r = judgeProbesAt(t, source, effect, breadth, manifests, at);
        if (r) return r;
    }
    return undefined;
}

/** The tree at each time its rule is measured at, by that time; a time at which it stands as at an earlier one is left out. */
function momentsOf(tree: PolicyTree, now: string): Map<string, PolicyTree> {
    const out = new Map<string, PolicyTree>(), seen = new Set<string>();
    for (const at of timesFor(treeClocks(tree), now, "sh").times) {
        const t = treeAt(tree, at), k = JSON.stringify(t);
        if (!seen.has(k)) { seen.add(k); out.set(at, t); }
    }
    return out;
}

/** {@link judgeProbes} at one instant, over a tree that reads no time. */
function judgeProbesAt(tree: PolicyTree, source: string, effect: PolicyEffect, breadth: Breadth, manifests: Manifests, now: string): { overCap: true } | { disagree: ShProbeKind } | undefined {
    let n = 0;
    const held: ShProbe[] = [];
    // Counted before any is judged in the realm: a rule past the cap is refused, never judged on the first 2,048.
    for (const p of shProbes(tree, breadth, manifests)) { if (++n > SH_PROBE_CAP) return { overCap: true }; held.push(p); }
    for (const { kind, facts, flag } of held) {
        if (admits(tree, facts) && deniedByBreadth(breadth, facts, flag)) return { disagree: kind };
        const r = evalPolicy(source, facts as Record<string, unknown>, effect, { now });
        // The realm breaks on a call exactly where the tree cannot be judged on it, and gives the tree's verdict on every other.
        const broken = evalTree(tree, viewOf(facts), ROOT) === UNJUDGED;
        if (!!r.broken !== broken || (!broken && (r.decision === effect) !== treeVerdict(tree, viewOf(facts), ROOT, effect))) return { disagree: kind };
    }
    // The probes can show a flag the card leaves out in a call; only a proof shows it in none.
    return unprovedFlags(tree, breadth, programsFor(tree, breadth), manifests).length ? { overCap: true } : undefined;
}

/**
 * Whether a call the run made is one the tree admits and the derivation says it cannot: the probes' first question,
 * asked of real calls, at each time the rule is measured at.
 * @param tree the lifted rule
 * @param breadth what was derived of it
 * @param calls the facts of the run's judged calls
 * @param now the card's time
 */
export const recordedDisagree = (tree: PolicyTree, breadth: Breadth, calls: readonly TreeFacts[], now: string = policyNow()): boolean =>
    [...momentsOf(tree, now).values()].some((t) => calls.some((facts) => admits(t, facts) && deniedByBreadth(breadth, facts)));
