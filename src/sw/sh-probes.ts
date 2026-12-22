// sh-probes.ts — the synthetic ml.sh calls a proposed "sh" rule is judged on before it reaches the person (#2512).

// The derivation (sh-breadth.ts) says what a rule admits; these calls test it. Nothing runs: each probe is a set of facts
// built by the same code a real call's facts are (`shFacts`, `putFacts`), judged by the tree's evaluator and by the
// policy realm on the written source. A probe the tree admits that the derivation said it cannot is a defect in the
// derivation, and the rule is refused, never shown with a wrong card.

import { CONSUMER_FIELDS, type PolicyTree, type TreeField } from "../readonly-exec/policy-lift";
import { evalTree, treeVerdict, type TreeFacts } from "../readonly-exec/policy-tree";
import { evalPolicy, type PolicyEffect } from "../readonly-exec";
import { effectSet, type EffectsData } from "../effects";
import type { HostFacts, HostPathFact } from "../shell/host-protocol";
import { describeCall, type CommandSpec, type FlagSpec, type PrimarySpec, type ProgramManifest } from "../shell/program-manifest";
import { BREADTH_REACH_CAP, flagKinds, type Admitted, type ShBreadth } from "../shell/sh-breadth";
import { candidateManifests, normalPath, SHIPPED_MANIFESTS, shFacts } from "../shell/sh-call";
import { putFacts } from "../shell/sh-put";
import { randomLabel } from "./random-label";

/**
 * The most probes one proposed "sh" rule is judged on. A lifted tree's probes are counted from its admitted programs'
 * manifest flags and subcommands plus a fixed set of path, context and put probes; a tree whose count passes this cap
 * is refused as too large to describe, never judged on a sample.
 */
export const SH_PROBE_CAP = 2048;

/** What a probe varies: the program, one flag or subcommand, a path, where and how the call runs, or an `ml.sh.put`; `call` is one the run made. */
export type ShProbeKind = "program" | "flag" | "path" | "context" | "put" | "call";

/** One flag or primary a probe carries, and the subcommands it was written under. */
type ProbeFlag = { program: string; under: string[]; flag: string; spec: FlagSpec | PrimarySpec };

/** One synthetic call: its facts, and the flag it carries when it is a flag probe for one. */
export type ShProbe = { kind: ShProbeKind; facts: TreeFacts; flag?: ProbeFlag };

/** The manifests a rule is derived and probed over, by program. */
type Manifests = Readonly<Record<string, ProgramManifest>>;
/** The derived breadth of a tree within the caps. */
type Breadth = Extract<ShBreadth, { overCap: false }>;

const ROOT = CONSUMER_FIELDS.sh;
/** A call's facts as the tree's evaluator reads them: `effects`, plain data in the facts, as the set it asks. */
const viewOf = (facts: TreeFacts): TreeFacts => ({ ...facts, effects: effectSet(facts.effects as EffectsData) });
/** Whether the tree's value is true over these facts, an unknown fact included: what the card's block speaks of. */
const admits = (tree: PolicyTree, facts: TreeFacts): boolean => evalTree(tree, viewOf(facts), ROOT);

// --- the calls a tree admits, built from its own constants ---

/** How many ways of satisfying a tree are tried for a base call, and how many base calls each program's probes vary. */
const WAYS_MAX = 64, BASES_MAX = 4;   // state: fixed

/** One atom and whether it should hold. */
type Literal = { atom: PolicyTree; want: boolean };

/** Up to `WAYS_MAX` sets of atoms that together make the tree `want`: one branch of each `any`, every part of each `all`. */
function ways(t: PolicyTree, want: boolean): Literal[][] {
    if (t.op === "not") return ways(t.of, !want);
    if (t.op !== "all" && t.op !== "any") return [[{ atom: t, want }]];
    if ((t.op === "any") === want) return t.of.flatMap((x) => ways(x, want)).slice(0, WAYS_MAX);
    return t.of.reduce<Literal[][]>((acc, x) => {
        const w = ways(x, want);
        return acc.flatMap((a) => w.map((b) => [...a, ...b])).slice(0, WAYS_MAX);
    }, [[]]);
}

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

/** The call one way of satisfying the tree describes, for `program`; undefined when it names an argument no real call has. */
function draftFor(way: readonly Literal[], program: string, manifests: Manifests): Draft | undefined {
    const root = `/${randomLabel()}/${randomLabel()}`;
    const base = program.split("/").pop() || program;
    const host: HostFacts = {
        id: "", argv: [], program: { path: program.startsWith("/") ? program : `/usr/bin/${base}`, inRoot: false }, cwd: { path: root, inRoot: true },
        env: { set: [], secrets: [], free: true }, repo: null, repoConfigRunsCode: false, paths: [], effects: "unknown",
        mode: "host", sandboxed: true, placement: "host-sandbox", expiresInMs: 0,
    };
    const d: Draft = { host, version: describedVersion(program, manifests) };
    const at = new Map<number, string>([[0, program]]);
    const extra: string[] = [], pathSets: Literal[][] = [], each: Literal[] = [];
    let count: number | undefined;
    for (const lit of way) {
        const { atom, want } = lit;
        if (atom.op === "argCount") { if (want && atom.values.length) count = Math.max(...atom.values); continue; }
        if (atom.op === "some" || atom.op === "every") {
            const holds = (atom.op === "some") === want;
            for (const inner of ways(atom.test, want).slice(0, 1)) {
                if (atom.list[0] === "paths") { if (holds) pathSets.push(inner); else each.push(...inner); }
                if (atom.list[0] === "argv" && holds) for (const l of inner) { const s = stringFor(l); if (s !== undefined) extra.push(s); }
            }
            continue;
        }
        if (!("field" in atom)) continue;
        const [head, sub] = atom.field;
        if (head === "argv" && typeof sub === "number") { const s = stringFor(lit); if (s !== undefined && sub > 0) at.set(sub, s); continue; }
        const v = scalarFor(lit);
        if (v !== undefined) setFact(d, atom.field, v);
    }
    const length = Math.max(count ?? 0, ...[...at.keys()].map((k) => k + 1));
    if (length > BREADTH_REACH_CAP + 1) return undefined;
    d.host.argv = Array.from({ length }, (_, i) => at.get(i) ?? randomLabel());
    d.host.argv.push(...extra.filter((x) => !d.host.argv.includes(x)));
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

/** The base calls for one program: those the tree admits, or the first it does not when it admits none it was given. */
function basesFor(tree: PolicyTree, all: readonly Literal[][], program: string, manifests: Manifests): Draft[] {
    const drafts = all.map((w) => draftFor(w, program, manifests)).filter((d): d is Draft => d !== undefined);
    const good = drafts.filter((d) => admits(tree, factsOf(d)));
    if (good.length) return good.slice(0, BASES_MAX);
    return drafts.length ? drafts.slice(0, 1) : [draftFor([], program, manifests)!];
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
function* tokensOf(cmd: CommandSpec, under: string[] = []): Generator<{ under: string[]; token: string; spec?: FlagSpec | PrimarySpec; primary?: boolean }> {
    for (const [token, spec] of Object.entries(cmd.flags ?? {})) yield { under, token, spec };
    for (const [token, spec] of Object.entries(cmd.primaries ?? {})) yield { under, token, spec, primary: true };
    for (const [name, sub] of Object.entries(cmd.subcommands ?? {})) { yield { under, token: name }; yield* tokensOf(sub, [...under, name]); }
}

/** Where a token goes in a base call: which base, which of its spellings, and at which place after the subcommands, put in or in place of what is there. */
type Place = { base: number; form: number; at: number; over: boolean };

/** How many places one token is tried at. Every token is still one probe: this bounds the search for a call the tree admits. */
const PLACES_TRIED = 8;   // state: fixed

/** Every place a token `under` this many subcommands, with this many spellings, may go in the base calls: the first and last places before the ones between. */
function placesFor(bases: readonly Draft[], under: number, forms: number): Place[] {
    const out: Place[] = [];
    bases.forEach((d, base) => {
        const rest = Math.max(0, d.host.argv.length - 1 - under);
        const order = [...new Set([0, rest, rest - 1, ...Array.from({ length: rest }, (_, k) => k)])].filter((k) => k >= 0);
        for (const at of order) for (let form = 0; form < forms; form++) { out.push({ base, form, at, over: false }); if (at < rest) out.push({ base, form, at, over: true }); }
    });
    return out;
}

/** A base call's argv under these subcommands, with `form` at a place. */
function placed(argv: readonly string[], under: readonly string[], form: readonly string[], { at, over }: Place): string[] {
    const rest = argv.slice(1 + under.length);
    return [argv[0], ...under, ...rest.slice(0, at), ...form, ...rest.slice(at + (over ? form.length : 0))];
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

/**
 * One probe for each flag, primary and subcommand of a manifest: the first call the tree admits of the few it is tried
 * in, or the plainest when it admits none of them. A call that carries the flag past its own level is not taken: the
 * deeper level's flags have probes of their own. A tree fixes the shape of a call more often than the flag in it, so
 * the place that worked last is tried first, and each token starts its search where the one before it stopped.
 */
function* tokenProbes(tree: PolicyTree, bases: readonly Draft[], m: ProgramManifest): Generator<ShProbe> {
    const known = new Map<string, { places: Place[]; good?: Place; next: number }>();
    for (const t of tokensOf(m.command)) {
        const flag = t.spec ? { program: m.program, under: t.under, flag: t.token, spec: t.spec } : undefined;
        const formsOf = bases.map((d) => (t.spec ? flagForms(t.token, t.spec, !!t.primary, rootOf(d)) : [[t.token]]));
        const key = `${t.under.length}:${formsOf[0].length}`;
        const s = known.get(key) ?? { places: placesFor(bases, t.under.length, formsOf[0].length), next: 0 };
        known.set(key, s);
        const tries: Place[] = [...(s.good ? [s.good] : []), s.places[0]];
        for (let i = 0; tries.length < PLACES_TRIED && i < s.places.length; i++) tries.push(s.places[(s.next + i) % s.places.length]);
        s.next = (s.next + PLACES_TRIED - 2) % s.places.length;
        let plain: TreeFacts | undefined, hit: TreeFacts | undefined;
        for (const p of tries) {
            const argv = placed(bases[p.base].host.argv, t.under, formsOf[p.base][p.form], p);
            const facts = callFacts(bases[p.base], argv, m);
            if (p === s.places[0]) plain = facts;
            if (!admits(tree, facts) || (flag && pastItsLevel(argv, 1 + t.under.length + p.at, t.under, m))) continue;
            hit = facts; s.good = p; break;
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

/**
 * The calls a tree is judged on, one at a time, for the programs the tree names or its derivation admits: for each, its manifest's every
 * flag, primary and subcommand, then the program, path and context variations of the calls the tree's own constants
 * describe, and last the puts. Random names are drawn afresh each time, so no rule can name what it has to miss.
 * @param tree the lifted rule
 * @param breadth what was derived of it, read only for the programs it admits
 * @param manifests the manifests it was derived over (default: the shipped ones)
 */
export function* shProbes(tree: PolicyTree, breadth: Breadth, manifests: Manifests = SHIPPED_MANIFESTS): Generator<ShProbe> {
    const all = ways(tree, true);
    for (const program of new Set([...programsOf(tree), ...breadth.program.values, ...breadth.programPath.values])) {
        const bases = basesFor(tree, all, program, manifests);
        for (const m of candidateManifests(program, Object.values(manifests))) yield* tokenProbes(tree, bases, m);
        yield* programProbes(bases[0], manifests);
        for (const b of bases) { yield* pathProbes(tree, b); yield* contextProbes(b); }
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
    if (flag) for (const kind of flagKinds(flag.spec))
        if (!b.warnings.some((w) => w.kind === kind && w.program === flag.program && w.flag === flag.flag && w.under.join(" ") === flag.under.join(" "))) return true;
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
 * @returns nothing when every probe agrees; else that the probes passed the cap, or the kind of the first that does not
 */
export function judgeProbes(tree: PolicyTree, source: string, effect: PolicyEffect, breadth: Breadth, manifests: Manifests = SHIPPED_MANIFESTS): { overCap: true } | { disagree: ShProbeKind } | undefined {
    let n = 0;
    const held: ShProbe[] = [];
    // Counted before any is judged in the realm: a rule past the cap is refused, never judged on the first 2,048.
    for (const p of shProbes(tree, breadth, manifests)) { if (++n > SH_PROBE_CAP) return { overCap: true }; held.push(p); }
    for (const { kind, facts, flag } of held) {
        if (admits(tree, facts) && deniedByBreadth(breadth, facts, flag)) return { disagree: kind };
        const r = evalPolicy(source, facts as Record<string, unknown>, effect);
        // A source the realm cannot read over this call has no opinion on it, which only narrows an allow.
        if (!r.broken && (r.decision === effect) !== treeVerdict(tree, viewOf(facts), ROOT, effect)) return { disagree: kind };
    }
    return undefined;
}

/**
 * Whether a call the run made is one the tree admits and the derivation says it cannot: the probes' first question,
 * asked of real calls.
 * @param tree the lifted rule
 * @param breadth what was derived of it
 * @param calls the facts of the run's judged calls
 */
export const recordedDisagree = (tree: PolicyTree, breadth: Breadth, calls: readonly TreeFacts[]): boolean =>
    calls.some((facts) => admits(tree, facts) && deniedByBreadth(breadth, facts));
