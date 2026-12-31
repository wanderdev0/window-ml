// sh-breadth.ts — what a lifted sh policy tree admits, dimension by dimension, derived from the tree over the program manifests.

// Slice 1 of #2512 (docs/spec/POLICIES.md; the plan's "What the card leads with"): an sh proposal's card leads with this
// block, and the probes (slice 2, sw/sh-probes.ts) check it. The derivation may OVERSTATE what the tree admits, never
// understate it: each question is answered by a three-valued evaluation in which every fact the question does not fix
// is unknown, and only a definite `false` counts as "cannot admit". The program must be PINNED to literals
// (`programPin`), so a tree that leaves it open is refused before any card, and so a put (`argv: []`,
// `program.path: ""`) is never admitted.

import { CONSUMER_FIELDS, type FieldType, type PolicyTree, type TreeField } from "../readonly-exec/policy-lift";
import { typeAt } from "../readonly-exec/policy-tree";
import { flavoured, tokenFlags, type CommandSpec, type FlagSpec, type PrimarySpec, type ProgramManifest } from "./program-manifest";
import { candidateManifests } from "./sh-call";

/** Past this many atoms a tree's breadth is not derived and its proposal is refused (the plan's cap). */
export const BREADTH_ATOM_CAP = 24;

/** Past this argument position or count a tree's breadth is not derived either: every position up to the highest one a tree
 *  names is walked, once per subcommand level, and that number is the model's (`c.argv.length === 1000000000`). */
export const BREADTH_REACH_CAP = 24;

/** The facts' type an sh tree is read over. */
const ROOT = CONSUMER_FIELDS.sh;

// --- a three-valued evaluation over partly known facts ---

/** True, false, or unknown (`null`): a fact the question does not fix may make an atom either. */
type K = boolean | null;
/** A fact the question does not fix. */
const UNKNOWN = Symbol("unknown");
/** A value no constant of a tree names, so it falls in no constant's cell. Never shown to anyone. */
const FRESH = "\u0000fresh\u0000";

/** A list the question assumes holds one element with these facts (or this string, for argv). */
type Witness = { list: string; elem: string | Readonly<Record<string, unknown>> };

/** The facts a question fixes. `known` is keyed by a field's path from `c` as JSON; `hi` is the highest argv position it
 *  fixes to a string (−1 when none); `argv` fixes the whole list. */
type Env = { known: ReadonlyMap<string, unknown>; hi: number; argvLen?: number; argv?: readonly string[]; witness?: Witness };

/** Each field array's key, kept so a question asked thousands of times over one tree does not spell it again. */
const KEYS = new WeakMap<TreeField, string>();   // state: cache
const keyOf = (f: TreeField): string => {
    let k = KEYS.get(f);
    if (k === undefined) KEYS.set(f, k = JSON.stringify(f));
    return k;
};

/** A field's value under the question, or UNKNOWN. */
function lookup(f: TreeField, env: Env, elem: Witness["elem"] | undefined): unknown {
    if (f[0] === "@") {
        const rest = f.slice(1);
        if (typeof elem === "string") return rest.length === 0 ? elem : UNKNOWN;
        if (elem === undefined || rest.length === 0) return UNKNOWN;
        const k = rest.join(".");
        return Object.hasOwn(elem, k) ? elem[k] : UNKNOWN;
    }
    if (f[0] === "argv" && typeof f[1] === "number") {
        if (env.argv) return env.argv[f[1]];
        if (env.known.has(keyOf(f))) return env.known.get(keyOf(f));
        if (env.argvLen !== undefined && f[1] >= env.argvLen) return undefined;
        return UNKNOWN;
    }
    return env.known.has(keyOf(f)) ? env.known.get(keyOf(f)) : UNKNOWN;
}

const and = (xs: K[]): K => (xs.includes(false) ? false : xs.includes(null) ? null : true);
const or = (xs: K[]): K => (xs.includes(true) ? true : xs.includes(null) ? null : false);

/** The tree's value under the question: `false` only when no assignment of the unknown facts makes it true. */
function kleene(t: PolicyTree, env: Env, elem?: Witness["elem"], elemType?: FieldType): K {
    const ev = (x: PolicyTree): K => kleene(x, env, elem, elemType);
    const at = (f: TreeField): unknown => lookup(f, env, elem);
    switch (t.op) {
        case "all": return and(t.of.map(ev));
        case "any": return or(t.of.map(ev));
        case "not": { const v = ev(t.of); return v === null ? null : !v; }
        case "is": { const v = at(t.field); return v === UNKNOWN ? null : v === t.value; }
        case "oneOf": { const v = at(t.field); return v === UNKNOWN ? null : t.values.some((x) => x === v); }
        case "startsWith": { const v = at(t.field); return v === UNKNOWN ? null : typeof v === "string" && t.values.some((p) => v.startsWith(p)); }
        case "under": {
            const v = at(t.field);
            if (v === UNKNOWN) return null;
            if (typeof v !== "string") return false;
            return typeAt(ROOT, t.field, elemType).t === "host" ? v.endsWith("." + t.value) : v.startsWith(t.value + "/");
        }
        case "argCount": {
            if (env.argv) return t.values.includes(env.argv.length);
            if (env.argvLen !== undefined) return t.values.includes(env.argvLen);
            // A string fixed at position k means more than k arguments.
            return t.values.every((n) => n <= env.hi) ? false : null;
        }
        case "some": case "every": {
            const lt = typeAt(ROOT, t.list);
            const inner: FieldType = lt.t === "argv" ? { t: "str" } : (lt as Extract<FieldType, { t: "list" }>).elem;
            if (lt.t === "argv" && env.argv) {
                const vs = env.argv.map((x) => kleene(t.test, env, x, inner));
                return t.op === "some" ? or(vs) : and(vs);
            }
            if (env.witness && env.witness.list === keyOf(t.list)) {
                const v = kleene(t.test, env, env.witness.elem, inner);
                // The other elements are unknown: the witness decides `every` only when it fails, `some` only when it holds.
                return t.op === "every" ? (v === false ? false : null) : (v === true ? true : null);
            }
            return null;
        }
        case "has": case "uses": case "unknown": return null;
        // It may hold: the breadth covers every time by itself.
        case "time": return null;
        default: return null;
    }
}

/** Whether some call the question describes may be admitted. */
const may = (tree: PolicyTree, env: Env): boolean => kleene(tree, env) !== false;

/** A question fixing `known` (by field path) on top of `base`. */
function fix(base: Env, sets: readonly [TreeField, unknown][], more: Partial<Env> = {}): Env {
    const known = new Map(base.known);
    let hi = base.hi;
    for (const [f, v] of sets) {
        known.set(keyOf(f), v);
        if (f[0] === "argv" && typeof f[1] === "number" && typeof v === "string") hi = Math.max(hi, f[1]);
    }
    return { ...base, ...more, known, hi };
}

const EMPTY: Env = { known: new Map(), hi: -1 };

// --- the atoms, and the constants each field is compared with ---

/** Every atom outside a quantifier's test, and every quantifier, counted once each; a quantifier's test atoms too. */
function atomList(t: PolicyTree, out: PolicyTree[] = []): PolicyTree[] {
    if (t.op === "all" || t.op === "any") t.of.forEach((x) => atomList(x, out));
    else if (t.op === "not") atomList(t.of, out);
    else if (t.op === "some" || t.op === "every") { out.push(t); atomList(t.test, out); }
    else out.push(t);
    return out;
}

/** The atoms reading `field` directly (outside a quantifier). */
function atomsOn(tree: PolicyTree, field: TreeField): PolicyTree[] {
    const k = keyOf(field), out: PolicyTree[] = [];
    const go = (t: PolicyTree): void => {
        if (t.op === "all" || t.op === "any") t.of.forEach(go);
        else if (t.op === "not") go(t.of);
        else if ("field" in t && keyOf(t.field) === k) out.push(t);
    };
    go(tree);
    return out;
}

/** A field's admitted values: the constants it may equal, the prefixes it may start with, and whether any other value. */
export type Admitted = { values: string[]; prefixes: string[]; other: boolean };

/** What `field` may hold, under `base`: each constant named on it, each prefix extended, and a fresh value. */
function admittedOn(tree: PolicyTree, field: TreeField, base: Env = EMPTY): Admitted {
    const consts = new Set<string>(), prefixes = new Set<string>();
    for (const a of atomsOn(tree, field)) {
        if (a.op === "is" && typeof a.value === "string") consts.add(a.value);
        if (a.op === "oneOf") for (const v of a.values) if (typeof v === "string") consts.add(v);
        if (a.op === "startsWith") for (const p of a.values) prefixes.add(p);
        if (a.op === "under") prefixes.add(typeAt(ROOT, field).t === "host" ? "." + a.value : a.value + "/");
    }
    const ok = (v: string): boolean => may(tree, fix(base, [[field, v]]));
    return {
        values: [...consts].filter(ok),
        prefixes: [...prefixes].filter((p) => ok(p.startsWith(".") ? FRESH + p : p + FRESH)),
        other: ok(FRESH),
    };
}

// --- the pin ---

/** The values a program field may take that are not one of its constants: fresh, empty, and each prefix extended. */
function openValues(tree: PolicyTree, field: TreeField): string[] {
    const out = [FRESH, ""];
    for (const a of atomsOn(tree, field)) {
        if (a.op === "startsWith") for (const p of a.values) out.push(p + FRESH);
        if (a.op === "under") out.push(a.value + "/" + FRESH);
    }
    return out;
}

/**
 * Whether the tree fixes the program: every call it may admit has `argv[0]`, or `program.path`, equal to one of the
 * tree's non-empty string constants. A put (`argv: []`, `program.path: ""`) is then never admitted.
 */
export function programPin(tree: PolicyTree): boolean {
    const names: (string | undefined)[] = [...openValues(tree, ["argv", 0]), undefined];
    const paths = openValues(tree, ["program", "path"]);
    for (const n of names) for (const p of paths) {
        const env = n === undefined ? fix(EMPTY, [[["program", "path"], p]], { argvLen: 0 }) : fix(EMPTY, [[["argv", 0], n], [["program", "path"], p]]);
        if (may(tree, env)) return false;
    }
    return true;
}

// --- the breadth ---

/** One warning: a flag or primary the tree may admit that runs a program, writes a file, changes data through a declared
 *  API resource, reaches the network or names a path; a path argument (or the cwd) outside the folders given, or a
 *  secret one; or a program the tree pins that no manifest describes, whose effects are unannotated. */
export type BreadthWarning =
    | { kind: "runner" | "writes" | "api-writes" | "network" | "path-flag"; program: string; under: string[]; flag: string }
    | { kind: "outside-root"; where: "paths" | "cwd" }
    | { kind: "secret-path" }
    | { kind: "unannotated"; program: string };

/** What a flag or primary can do that is worth a warning. `writes` is a file; `api-writes` a change to a declared API resource. */
export type FlagKind = Extract<BreadthWarning, { flag: string }>["kind"];

/** What an sh tree admits, by dimension (the plan's derived block), or that it is past the atom cap or the reach cap. */
export type ShBreadth =
    | { overCap: true; atoms: number }
    | {
        overCap: false; atoms: number; pinned: boolean;
        program: Admitted; programPath: Admitted;
        /** Each argv position past the program a constant names, with what it may hold. */
        args: { index: number; admitted: Admitted }[];
        /** The argument counts admitted up to one past the highest the tree names; `more` is that last one. */
        argCount: { values: number[]; more: boolean };
        paths: { some: boolean; outsideRoot: boolean; secret: boolean };
        cwd: { path: Admitted; outsideRoot: boolean };
        repoConfigRunsCode: (boolean | null)[];
        placement: string[]; mode: string[];
        warnings: BreadthWarning[];
    };

/** The highest argv position or count a tree names. */
function argvReach(tree: PolicyTree): number {
    let hi = 0;
    for (const a of atomList(tree)) {
        if ("field" in a && a.field[0] === "argv" && typeof a.field[1] === "number") hi = Math.max(hi, a.field[1]);
        if (a.op === "argCount") hi = Math.max(hi, ...a.values);
    }
    return hi;
}

/** Why a flag or primary is worth a warning, from its manifest entry. */
export function flagKinds(spec: FlagSpec | PrimarySpec): FlagKind[] {
    const out: FlagKind[] = [];
    const eff = spec.effects ?? [];
    if (spec.runner || eff.includes("runs-code")) out.push("runner");
    // A term on a declared resource is a request to its API: every op reaches the network, and any op but a read counts as a change.
    const resourceOps = eff.flatMap((e) => (typeof e === "object" && "resource" in e ? [e.op as string] : []));
    if (eff.includes("write") || eff.includes("write-names") || (spec as FlagSpec).valueIsPath === "write" || (spec as PrimarySpec).argIsPath === "write") out.push("writes");
    if (resourceOps.some((op) => op !== "read")) out.push("api-writes");
    if (resourceOps.length || eff.some((e) => typeof e === "object" && "network" in e)) out.push("network");
    if ((spec as FlagSpec).valueIsPath || (spec as FlagSpec).valueIsDir || (spec as PrimarySpec).argIsPath) out.push("path-flag");
    return [...new Set(out)];
}

/** Every string constant a tree names, on any field, an `under` atom's also as the prefix it tests (with its `/`): the cells a spelling of a flag can fall in. */
function stringConstants(tree: PolicyTree): string[] {
    const out = new Set<string>();
    for (const a of atomList(tree)) {
        if ((a.op === "is") && typeof a.value === "string") out.add(a.value);
        if (a.op === "oneOf") for (const v of a.values) if (typeof v === "string") out.add(v);
        if (a.op === "startsWith") for (const v of a.values) out.add(v);
        if (a.op === "under") { out.add(a.value); out.add(a.value + "/"); }
    }
    return [...out];
}

/**
 * The argv tokens to try for one flag: each one `tokenFlags`, the reader describeCall applies, reads as carrying it.
 * Tried are the flag bare, with a value after `=` or attached, inside a two-letter cluster with each other one-letter
 * flag, and each string constant of the tree with those endings, so a spelling the tree singles out is tried too.
 * The tree's atoms test a string only by equality and prefix; past a single-dash constant longer than two characters
 * on a command whose short flags combine, a longer cluster may fall in a cell none of these does, and the answer is
 * `"undecided"` (the flag warns). `find`'s primaries and leading flags are read only whole.
 */
function spellings(tree: PolicyTree, cmd: CommandSpec, flag: string): string[] | "undecided" {
    if (cmd.syntax === "find") return [flag];
    const short = /^-[^-]$/.test(flag);
    const letters = Object.keys(cmd.flags ?? {}).filter((k) => /^-[^-]$/.test(k)).map((k) => k[1]);
    const consts = stringConstants(tree);
    if (short && cmd.clusters && consts.some((c) => c.length > 2 && c[0] === "-" && c[1] !== "-")) return "undecided";
    const endings = ["", FRESH, ...(short ? [flag[1], flag[1] + FRESH] : [])];
    const tries = new Set<string>([flag, `${flag}=${FRESH}`, flag + FRESH]);
    if (short && cmd.clusters) for (const b of letters) { tries.add(`-${b}${flag[1]}`); tries.add(`${flag}${b}`); tries.add(`-${b}${flag[1]}${FRESH}`); }
    for (const c of consts) for (const e of endings) tries.add(c + e);
    return [...tries].filter((t) => t.startsWith("-") && tokenFlags(cmd, t).flags.some((x) => x.name === flag));
}

/**
 * The positions from `start` on that a token need be tried at: each one the tree names, the first it does not, and the
 * first it does not whose next it does not name either. No atom tells two unnamed positions apart but an argument count,
 * which a string at a later one only narrows. What may follow does tell them apart: a subcommand whose next word the
 * tree fixes has no options of its own ({@link fixesSubcommand}), and one further on may (`c.argv[2] === "view"` admits
 * `gh --opt view pr --flag`). After the last of these positions the next word is open, so it stands for every later one.
 */
function positionsFrom(named: ReadonlySet<number>, start: number): number[] {
    let free = start;
    while (named.has(free)) free++;
    let open = free;
    while (named.has(open) || named.has(open + 1)) open++;
    return [...new Set([...[...named].filter((k) => k >= start), free, open])].sort((a, b) => a - b);
}

/**
 * Whether the tree fixes the word at `start`, the first a command level reads, to that level's own subcommands: every
 * value it may hold there is one of them, non-empty and no option. `describeCall` then reads that word as the
 * subcommand, so no option of the level and no later subcommand is in any admitted call. Tried are the tree's string
 * constants on any field, each also extended, and a fresh value; the empty word needs no try of its own, as a tree that
 * tells it from the fresh value names it as a constant. An atom over every element decides none of them, so a tree that
 * has only such an atom here fixes nothing.
 */
function fixesSubcommand(tree: PolicyTree, cmd: CommandSpec, base: Env, start: number): boolean {
    const consts = stringConstants(tree);
    const held = [...consts, ...consts.map((c) => c + FRESH), FRESH].filter((v) => may(tree, fix(base, [[["argv", start], v]])));
    return held.length > 0 && held.every((v) => v !== "" && !v.startsWith("-") && Object.hasOwn(cmd.subcommands ?? {}, v));
}

/**
 * The warnings for one admitted program's flags, walking the subcommands the tree may admit. Each level is read as
 * describeCall reads it: through `flavoured`, once for each flavour the manifest may run as (an overlay's flags are
 * flags too), with its options from `start` on (argv[2] under an interpreted script's manifest) and its subcommand at
 * any position from there, since options before a subcommand belong to the level above (`git -C /w diff`). A level
 * whose first word the tree fixes to its subcommands ({@link fixesSubcommand}) has no options and no other position.
 */
function flagWarnings(tree: PolicyTree, m: ProgramManifest, cmd: CommandSpec, under: string[], base: Env, start: number, named: ReadonlySet<number>, out: BreadthWarning[]): void {
    const fixed = fixesSubcommand(tree, cmd, base, start);
    const at = fixed ? [start] : positionsFrom(named, start);
    const levels = fixed ? [] : m.flavours ? ([undefined, "gnu", "bsd"] as const).map((f) => flavoured(cmd, m, f)) : [cmd];
    for (const level of levels) {
        const tokens: [string, FlagSpec | PrimarySpec][] = [...Object.entries(level.flags ?? {}), ...Object.entries(level.primaries ?? {})];
        for (const [flag, spec] of tokens) {
            const kinds = flagKinds(spec);
            if (!kinds.length) continue;
            const forms = spellings(tree, level, flag);
            const admitted = forms === "undecided" || forms.some((form) => {
                const witness: Witness = { list: keyOf(["argv"]), elem: form };
                for (const k of at) if (may(tree, fix(base, [[["argv", k], form]], { witness }))) return true;
                return false;
            });
            if (admitted) for (const kind of kinds) out.push({ kind, program: m.program, under, flag });
        }
    }
    for (const [name, sub] of Object.entries(cmd.subcommands ?? {})) {
        for (const k of at) {
            const env = fix(base, [[["argv", k], name]]);
            if (may(tree, env)) flagWarnings(tree, m, sub, [...under, name], env, k + 1, named, out);
        }
    }
}

/**
 * What an sh tree admits, dimension by dimension, over `manifests` (the program's flags and subcommands). It may
 * overstate, never understate: a dimension's value is left out only when the tree is false for it whatever the
 * facts it does not fix. Past `BREADTH_ATOM_CAP` atoms, or an
 * argument position past `BREADTH_REACH_CAP`, it says so and derives nothing.
 */
export function deriveBreadth(tree: PolicyTree, manifests: Readonly<Record<string, ProgramManifest>>): ShBreadth {
    const atoms = atomList(tree).length;
    if (atoms > BREADTH_ATOM_CAP) return { overCap: true, atoms };
    const reach = argvReach(tree);
    if (reach > BREADTH_REACH_CAP) return { overCap: true, atoms };
    const program = admittedOn(tree, ["argv", 0]);
    const positions = new Set<number>();
    for (const a of atomList(tree)) if ("field" in a && a.field[0] === "argv" && typeof a.field[1] === "number" && a.field[1] > 0) positions.add(a.field[1]);
    const counts: number[] = [];
    for (let n = 0; n <= reach + 1; n++) if (may(tree, fix(EMPTY, [], { argvLen: n }))) counts.push(n);
    const pathWitness = (elem: Record<string, unknown>): boolean => may(tree, fix(EMPTY, [], { witness: { list: keyOf(["paths"]), elem } }));
    const paths = { some: pathWitness({}), outsideRoot: pathWitness({ inRoot: false }), secret: pathWitness({ secret: true }) };
    const cwdOutside = may(tree, fix(EMPTY, [[["cwd", "inRoot"], false]]));
    const enumOf = (f: TreeField, vs: readonly (string | boolean | null)[]) => vs.filter((v) => may(tree, fix(EMPTY, [[f, v]])));
    const warnings: BreadthWarning[] = [];
    // A program is named by argv[0] or by program.path, a bare name or a path. Which manifest describes a call to it
    // also turns on argv[1], the cwd and the roots (an interpreted script's manifest), which the tree does not fix: so
    // every manifest `manifestFor` could choose for it warns (sh-call.ts `candidateManifests`), never only one.
    const list = Object.values(manifests);
    const pins: [TreeField, string][] = [...program.values.map((v): [TreeField, string] => [["argv", 0], v]), ...admittedOn(tree, ["program", "path"]).values.map((v): [TreeField, string] => [["program", "path"], v])];
    for (const [field, value] of pins) {
        const ms = candidateManifests(value, list);
        // A program no manifest describes has effects nobody annotated: the card says so, as empty warnings read as narrow.
        if (!ms.length) warnings.push({ kind: "unannotated", program: value });
        for (const m of ms) flagWarnings(tree, m, m.command, [], fix(EMPTY, [[field, value]]), m.entrypoint ? 2 : 1, positions, warnings);
    }
    const seen = new Set<string>();
    for (let i = warnings.length - 1; i >= 0; i--) { const k = JSON.stringify(warnings[i]); if (seen.has(k)) warnings.splice(i, 1); else seen.add(k); }
    if (paths.outsideRoot) warnings.push({ kind: "outside-root", where: "paths" });
    if (cwdOutside) warnings.push({ kind: "outside-root", where: "cwd" });
    if (paths.secret) warnings.push({ kind: "secret-path" });
    return {
        overCap: false, atoms, pinned: programPin(tree),
        program, programPath: admittedOn(tree, ["program", "path"]),
        args: [...positions].sort((a, b) => a - b).map((index) => ({ index, admitted: admittedOn(tree, ["argv", index]) })),
        argCount: { values: counts, more: counts.includes(reach + 1) },
        paths,
        cwd: { path: admittedOn(tree, ["cwd", "path"]), outsideRoot: cwdOutside },
        repoConfigRunsCode: enumOf(["repoConfigRunsCode"], [true, false, null]) as (boolean | null)[],
        placement: enumOf(["placement"], ["host-sandbox", "host-plain", "container"]) as string[],
        mode: enumOf(["mode"], ["host", "container"]) as string[],
        warnings,
    };
}
