// py-definitions.ts — where a Python name in one cell of a run may have been defined: cell, line and column, sure or may.

// Pure: the cells' stored sources and their `names` records in, sites out. It reads Lezer's syntax tree and runs nothing.
// The answer is DISPLAY ONLY. Wherever the source and the records cannot decide, it claims less: "may" rather than "sure",
// `incomplete` rather than a whole list, no site rather than a guess. A missing record means unknown, never "no definition".
// Code that can write a name no syntax shows is known by the words in DYNAMIC, as a name, an attribute, an import or inside a
// string. A word put together at run time (`"__glo" + "bals__"`) is not seen.

import { parser } from "@lezer/python";
import { PY_RESERVED_NAMES } from "../../python/python-env";

/** What a cell's run recorded about its namespace, the part the source cannot tell. */
export interface CellNames {
    /** Which namespace the cell ran in. Two cells are linked only when this is equal. */
    ns: string | number;
    /** The cell's place among the cells started in that namespace. May have gaps. */
    order: number;
    /** Names that are new, or hold another object than before the cell. */
    set: readonly string[];
    /** Names the cell removed. */
    gone: readonly string[];
    /** How many further names changed that do not occur in the cell's source. */
    others?: number;
    /** How many names the size limit left out. */
    cut?: number;
    /** Leftover code of an earlier cell was alive, so a change may not be this cell's. */
    unsure?: boolean;
}

/** One cell of a run as the resolver reads it. */
export interface DefinitionCell {
    /** The source as the step stores it. */
    source: string;
    /** Absent when the cell's run recorded nothing. */
    names?: CellNames;
}

/** A place in a cell's stored source: `line` from 1, `column` from 0 in UTF-16 code units (the editor's own). */
export interface SourcePosition { cell: number; line: number; column: number; }

/** One place the name may have been defined. */
export interface DefinitionSite extends SourcePosition {
    /** `sure`: the only site, it ran, and the list is complete. Anything less is `may`. */
    certainty: "sure" | "may";
}

/** The answer for one name: its possible sites, the latest first. `name` is empty when the cell could not be read. */
export interface Definitions {
    name: string;
    sites: DefinitionSite[];
    /** There may be definitions the list does not hold. */
    incomplete: boolean;
}

/** The bounds past which a cell is not read (no links), so a huge or deeply nested cell cannot hang the panel. */
export const DEFINITION_LIMITS = {
    cellChars: 100_000,
    totalChars: 2_000_000,
    nodes: 50_000,
    depth: 500,
};

/** The longest name a record can hold, so a longer one is unknown to every record. */
const MAX_RECORDED_NAME = 120;

/** Words whose use, as a name, an attribute or inside a string, means a cell can write names no syntax shows. */
// state: fixed
const DYNAMIC = new Set(["exec", "eval", "globals", "locals", "vars", "__globals__", "f_globals", "f_locals"]);

/** Names the setup binds again before every cell, so what an earlier cell set one to may be gone. */
// state: fixed
const HOST_BOUND = new Set(PY_RESERVED_NAMES);

/** A name no record can hold (name-record.ts leaves it out), so what a record does not say of it means nothing. */
const unrecordable = (name: string): boolean => name.length > MAX_RECORDED_NAME || name.startsWith("_") || name === "result";

type Node = ReturnType<typeof parser.parse>["topNode"];
type Span = readonly [from: number, to: number];

interface Scope {
    kind: "module" | "function" | "class" | "comp";
    parent: Scope | null;
    from: number;
    to: number;
    /** The walk's place when the scope was entered. */
    start: number;
    /** A function, lambda or generator expression: its free names are read at some later time. */
    deferred: boolean;
    bindings: Map<string, Binding[]>;
    locals: Set<string>;
    globals: Set<string>;
    nonlocals: Set<string>;
    typeParams: Map<string, Binding>;
}

/** A binding or a `del` of a name. */
interface Binding {
    name: string;
    del: boolean;
    /** Where the name itself is written. */
    at: number;
    /** When it happens: its place in the walk, which visits each part in the order Python runs it. */
    seq: number;
    /** A deferred scope started after this is defined after it (a `def`'s own name: when the `def` began). */
    defined: number;
    /** The conditional blocks around it: it surely ran, for a reader, only if each holds the reader. */
    regions: readonly Span[];
    /** The loops around it: a reader in one of them may see it on a later pass. */
    loops: readonly Span[];
    /** Visible only here (`except … as e`). */
    only?: Span;
    /** Written through `global` or `nonlocal` from an inner scope: it runs when that scope does. */
    remote: boolean;
}

interface Read { name: string; from: number; to: number; seq: number; scope: Scope; }

interface Analysis {
    reads: Read[];
    module: Scope;
    /** Names may be written that no syntax shows. */
    dynamic: boolean;
    /** The same, and what does it (a function, a kept `globals()`) can do it again in a later cell. A star import cannot. */
    lasting: boolean;
    lineStarts: number[];
}

interface Ctx { scope: Scope; regions: readonly Span[]; loops: readonly Span[]; }

const norm = (s: string): string => s.normalize("NFKC");

const childrenOf = (node: Node): Node[] => {
    const out: Node[] = [];
    for (let c = node.firstChild; c; c = c.nextSibling) if (c.name !== "Comment") out.push(c);
    return out;
};

const span = (n: Node): Span => [n.from, n.to];

// Half open: a block's span ends after its newline, where the next statement starts.
const within = (s: Span, at: number): boolean => at >= s[0] && at < s[1];

const newScope = (kind: Scope["kind"], parent: Scope | null, node: Node, deferred: boolean): Scope => ({
    kind, parent, from: node.from, to: node.to, start: 0, deferred,
    bindings: new Map(), locals: new Set(), globals: new Set(), nonlocals: new Set(), typeParams: new Map(),
});

/** Splits a node list at the commas. */
const commaGroups = (nodes: Node[]): Node[][] => {
    const groups: Node[][] = [[]];
    for (const n of nodes) {
        if (n.name === ",") groups.push([]);
        else groups[groups.length - 1].push(n);
    }
    return groups.filter((g) => g.length);
};

/** Thrown on a statement whose shape the walk does not know. */
class Unreadable extends Error {}

/** Reads one cell into its scopes, bindings and name reads, or null when it cannot be read whole. */
function analyse(source: string): Analysis | null {
    if (source.length > DEFINITION_LIMITS.cellChars) return null;
    const lineStarts = [0];
    for (const m of source.matchAll(/\r\n|\r|\n/g)) lineStarts.push(m.index + m[0].length);
    const tree = parser.parse(source);
    // The whole tree first: a repaired tree anywhere, or one past a bound, and the cell is not read at all.
    let nodes = 0;
    let depth = 0;
    let broken = false;
    let dynamic = false;
    let lasting = false;
    const note = (word: string): void => { if (DYNAMIC.has(word)) dynamic = lasting = true; };
    tree.iterate({
        enter(n) {
            // `getattr(f, "__globals__")`: the word may be used by what is handed the string.
            if (n.name === "String" || n.name === "FormatString") {
                for (const [word] of source.slice(n.from, n.to).matchAll(/\w+/g)) note(word);
            }
            if (n.type.isError || ++nodes > DEFINITION_LIMITS.nodes || ++depth > DEFINITION_LIMITS.depth) broken = true;
            return !broken;
        },
        leave() { depth--; },
    });
    if (broken) return null;
    const top = tree.topNode;
    const module = newScope("module", null, top, false);
    const scopes: Scope[] = [module];
    const reads: Read[] = [];
    const written: { scope: Scope; binding: Binding }[] = [];

    let seq = 0;
    const text = (n: Node): string => norm(source.slice(n.from, n.to));

    const bind = (ctx: Ctx, node: Node, more: Partial<Pick<Binding, "del" | "defined" | "only">> = {}): void => {
        const name = text(node);
        const when = ++seq;
        const binding: Binding = {
            name, del: false, at: node.from, seq: when, defined: when,
            regions: ctx.regions, loops: ctx.loops, remote: false, ...more,
        };
        ctx.scope.locals.add(name);
        written.push({ scope: ctx.scope, binding });
    };

    const read = (ctx: Ctx, node: Node): void => {
        const name = text(node);
        reads.push({ name, from: node.from, to: node.to, seq: ++seq, scope: ctx.scope });
        note(name);
    };

    const under = (ctx: Ctx, region: Node | null, loop?: Span): Ctx => ({
        ...ctx,
        regions: region ? [...ctx.regions, span(region)] : ctx.regions,
        loops: loop ? [...ctx.loops, loop] : ctx.loops,
    });

    // The loops around a scope stay: a walrus or a `global` write in it runs again on each pass.
    const enter = (ctx: Ctx, scope: Scope): Ctx => {
        scope.start = ++seq;
        scopes.push(scope);
        // A comprehension keeps the conditions around it too, for a walrus that binds outside it.
        return { scope, regions: scope.kind === "comp" ? ctx.regions : [], loops: ctx.loops };
    };

    /** An assignment's, loop's or `del`'s target: names are bound, everything else is read. */
    const target = (ctx: Ctx, node: Node, each: (name: Node) => void): void => {
        if (node.name === "VariableName") { each(node); return; }
        if (node.name === "TupleExpression" || node.name === "ArrayExpression" || node.name === "ParenthesizedExpression") {
            for (const c of childrenOf(node)) target(ctx, c, each);
            return;
        }
        visit(ctx, node);
    };

    const visitAll = (ctx: Ctx, list: readonly Node[]): void => { for (const n of list) visit(ctx, n); };

    /** The parameters: names bound in `inner`; every default is run, then every annotation, both outside. */
    const params = (outer: Ctx, inner: Ctx, list: Node): void => {
        const defaults: Node[] = [];
        const annotations: Node[] = [];
        for (const group of commaGroups(childrenOf(list).filter((c) => c.name !== "(" && c.name !== ")"))) {
            const stars = group[0].name === "*" || group[0].name === "**" ? 1 : 0;
            const name = group[stars];
            if (name?.name === "VariableName") bind(inner, name);
            const rest = group.slice(stars + 1);
            const equals = rest.findIndex((c) => c.name === "AssignOp");
            annotations.push(...(equals < 0 ? rest : rest.slice(0, equals)));
            if (equals >= 0) defaults.push(...rest.slice(equals + 1));
        }
        visitAll(outer, defaults);
        visitAll(outer, annotations);
    };

    const typeParams = (outer: Ctx, scope: Scope, list: Node): void => {
        for (const p of childrenOf(list).filter((c) => c.name === "TypeParam")) {
            const [name, ...rest] = childrenOf(p).filter((c) => c.name !== "*" && c.name !== "**");
            if (name?.name === "VariableName") {
                scope.typeParams.set(text(name), {
                    name: text(name), del: false, at: name.from, seq: 0, defined: 0,
                    regions: [], loops: [], remote: false,
                });
            }
            visitAll({ ...outer, scope }, rest);
        }
    };

    /** `def f[T]`, `class C[T]`, `type A[T]`: a scope holding the parameters, around everything that may name them. */
    const generic = (ctx: Ctx, node: Node, list: Node[]): Ctx => {
        const declared = list.find((c) => c.name === "TypeParamList");
        if (!declared) return ctx;
        const holder = newScope("comp", ctx.scope, node, false);
        const inside = { ...ctx, scope: holder };
        scopes.push(holder);
        typeParams(inside, holder, declared);
        return inside;
    };

    /** Comprehension clauses: a scope of their own, the first iterable read outside it. */
    const comprehension = (ctx: Ctx, node: Node, list: Node[], deferred: boolean): void => {
        const first = list.findIndex((c) => c.name === "for");
        const element = list.slice(0, first).filter((c) => c.name !== "async");
        const inner = enter(ctx, newScope("comp", ctx.scope, node, deferred));
        inner.loops = [...ctx.loops, span(node)];
        let outerIterable = true;
        let i = first;
        while (i < list.length) {
            const kind = list[i].name;
            if (kind === "for") {
                const inAt = list.findIndex((c, j) => j > i && c.name === "in");
                if (inAt < 0) throw new Unreadable();
                if (list[inAt + 1]) visit(outerIterable ? ctx : inner, list[inAt + 1]);
                for (const t of list.slice(i + 1, inAt)) target(inner, t, (name) => bind(inner, name));
                outerIterable = false;
                i = inAt + 2;
            } else {
                if (kind !== "if" && kind !== "async") visit(inner, list[i]);
                i++;
            }
        }
        visitAll(inner, element);
    };

    const importStatement = (ctx: Ctx, node: Node): void => {
        const list = childrenOf(node);
        const keyword = list.findIndex((c) => c.name === "import");
        if (keyword < 0) throw new Unreadable();
        if (list.some((c) => c.name === "*")) { dynamic = true; return; }
        for (const group of commaGroups(list.slice(keyword + 1).filter((c) => c.name !== "(" && c.name !== ")"))) {
            const as = group.findIndex((c) => c.name === "as");
            const name = as >= 0 ? group[as + 1] : group[0];
            if (name?.name !== "VariableName") throw new Unreadable();
            // `from builtins import exec as run`: the word is here only.
            for (const part of group) note(text(part));
            bind(ctx, name);
        }
    };

    function visit(ctx: Ctx, node: Node): void {
        const list = childrenOf(node);
        switch (node.name) {
            case "VariableName":
                read(ctx, node);
                return;
            case "PropertyName":
                note(text(node));
                return;
            case "AssignStatement": {
                const ops = list.filter((c) => c.name === "AssignOp");
                if (!ops.length) {
                    // An annotation alone binds nothing, but makes the name local to its scope.
                    for (const c of list) {
                        if (c.name === "VariableName") ctx.scope.locals.add(text(c));
                        else visit(ctx, c);
                    }
                    return;
                }
                const last = ops[ops.length - 1];
                // The value runs before the targets written to its left.
                visitAll(ctx, list.filter((c) => c.from >= last.to));
                for (const t of list.filter((c) => c.to <= last.from && c.name !== "AssignOp" && c.name !== ",")) {
                    if (t.name === "TypeDef") visit(ctx, t);
                    else target(ctx, t, (name) => bind(ctx, name));
                }
                return;
            }
            case "UpdateStatement": {
                const op = list.findIndex((c) => c.name === "UpdateOp");
                // The target is read, then the value runs, then the name is bound.
                const names: Node[] = [];
                for (const t of list.slice(0, op)) target(ctx, t, (name) => { read(ctx, name); names.push(name); });
                visitAll(ctx, list.slice(op + 1));
                for (const name of names) bind(ctx, name);
                return;
            }
            case "DeleteStatement":
                for (const t of list.slice(1)) {
                    if (t.name === ",") continue;
                    target(ctx, t, (name) => { read(ctx, name); bind(ctx, name, { del: true }); });
                }
                return;
            case "NamedExpression": {
                const name = list[0];
                visitAll(ctx, list.slice(1));
                let scope = ctx.scope;
                let regions = ctx.regions;
                while (scope.kind === "comp" && scope.parent) {
                    // Zero passes are possible, so from outside the comprehension it only may have run.
                    regions = [...regions, [scope.from, scope.to]];
                    scope = scope.parent;
                }
                if (name?.name === "VariableName") bind({ ...ctx, scope, regions }, name);
                return;
            }
            case "TypeDefinition": {
                const name = list.find((c) => c.name === "VariableName");
                const after = name ? list.slice(list.indexOf(name) + 1) : [];
                const outer = generic(ctx, node, list);
                const inner = enter(outer, newScope("function", outer.scope, node, true));
                for (const c of after) if (c.name !== "TypeParamList" && c.name !== "AssignOp") visit(inner, c);
                if (name) bind(ctx, name);
                return;
            }
            case "Decorator":
                // Only the first name of `@a.b.c(…)` is read; the parser calls the attributes names too.
                list.forEach((c, i) => { if (c.name === "ArgList" || (c.name === "VariableName" && list[i - 1]?.name === "At")) visit(ctx, c); });
                return;
            case "ImportStatement":
                importStatement(ctx, node);
                return;
            case "ScopeStatement": {
                const into = list[0]?.name === "global" ? ctx.scope.globals : ctx.scope.nonlocals;
                for (const c of list) if (c.name === "VariableName") into.add(text(c));
                return;
            }
            case "FunctionDefinition": {
                const began = ++seq;
                const name = list.find((c) => c.name === "VariableName");
                const outer = generic(ctx, node, list);
                const inner = enter(outer, newScope("function", outer.scope, node, true));
                for (const c of list) {
                    if (c === name || c.name === "def" || c.name === "async" || c.name === "TypeParamList") continue;
                    if (c.name === "ParamList") params(outer, inner, c);
                    else if (c.name === "Body") visit(inner, c);
                    else visit(outer, c);
                }
                if (name) bind(ctx, name, { defined: began });
                return;
            }
            case "ClassDefinition": {
                const began = ++seq;
                const name = list.find((c) => c.name === "VariableName");
                const outer = generic(ctx, node, list);
                const inner = enter(outer, newScope("class", outer.scope, node, false));
                for (const c of list) {
                    if (c === name || c.name === "class" || c.name === "TypeParamList") continue;
                    visit(c.name === "Body" ? inner : outer, c);
                }
                if (name) bind(ctx, name, { defined: began });
                return;
            }
            case "LambdaExpression": {
                const inner = enter(ctx, newScope("function", ctx.scope, node, true));
                for (const c of list) {
                    if (c.name === "ParamList") params(ctx, inner, c);
                    else if (c.name !== "lambda" && c.name !== ":") visit(inner, c);
                }
                return;
            }
            case "ArrayComprehensionExpression":
            case "SetComprehensionExpression":
            case "DictionaryComprehensionExpression":
            case "ComprehensionExpression":
                comprehension(ctx, node, list.slice(1, -1), node.name === "ComprehensionExpression");
                return;
            case "ArgList": {
                if (list.some((c) => c.name === "for")) { comprehension(ctx, node, list.slice(1, -1), true); return; }
                // Every positional and `*` argument is run before any keyword or `**` one, wherever each is written.
                const named: Node[] = [];
                for (const group of commaGroups(list.filter((c) => c.name !== "(" && c.name !== ")"))) {
                    // `name=` is a keyword argument's name, not a read.
                    if (group[0].name === "VariableName" && group[1]?.name === "AssignOp") named.push(...group.slice(2));
                    else if (group[0].name === "**") named.push(...group.slice(1));
                    else visitAll(ctx, group);
                }
                visitAll(ctx, named);
                return;
            }
            case "IfStatement":
                for (let i = 0; i < list.length; i++) {
                    const c = list[i];
                    if (c.name === "Body") visit(under(ctx, c), c);
                    else visit(list[i - 1]?.name === "elif" ? under(ctx, c) : ctx, c);
                }
                return;
            case "WhileStatement": {
                const loop: Span = span(node);
                let first = true;
                for (const c of list) {
                    if (c.name === "Body") {
                        visit(first ? under(ctx, c, loop) : under(ctx, c), c);
                        first = false;
                    } else {
                        visit(under(ctx, null, loop), c);
                    }
                }
                return;
            }
            case "ForStatement": {
                const forAt = list.findIndex((c) => c.name === "for");
                const inAt = list.findIndex((c) => c.name === "in");
                const bodyAt = list.findIndex((c) => c.name === "Body");
                if (inAt < 0 || bodyAt < 0) throw new Unreadable();
                const body = list[bodyAt];
                visitAll(ctx, list.slice(inAt + 1, bodyAt));
                const looped = under(ctx, body, span(body));
                for (const t of list.slice(forAt + 1, inAt)) {
                    if (t.name !== ",") target(ctx, t, (name) => bind(looped, name));
                }
                visit(looped, body);
                for (const c of list.slice(bodyAt + 1)) if (c.name === "Body") visit(under(ctx, c), c);
                return;
            }
            case "TryStatement":
                for (let i = 0; i < list.length; i++) {
                    const c = list[i];
                    if (c.name === "Body") {
                        const finallyBody = list[i - 1]?.name === "finally";
                        visit(finallyBody ? ctx : under(ctx, c), c);
                        continue;
                    }
                    if (c.name === "as") {
                        const name = list[i + 1];
                        const body = list[i + 2];
                        if (name?.name !== "VariableName" || body?.name !== "Body") throw new Unreadable();
                        bind(ctx, name, { only: span(body) });
                        i++;
                        continue;
                    }
                    if (c.name !== "*") visit(ctx, c);
                }
                return;
            case "WithStatement": {
                let item = ctx;
                for (let i = 0; i < list.length; i++) {
                    const c = list[i];
                    // An earlier item's manager may swallow what a later item raises.
                    if (list[i - 1]?.name === ",") item = { ...ctx, regions: [...ctx.regions, [c.from, node.to]] };
                    if (c.name === "as") {
                        const t = list[++i];
                        if (t) target(item, t, (name) => bind(item, name));
                        continue;
                    }
                    // A context manager may swallow an exception, so the body is not sure to have run whole.
                    visit(c.name === "Body" ? under(ctx, c) : item, c);
                }
                return;
            }
            case "MatchClause": {
                const clause = under(ctx, node);
                for (const c of list) visit(clause, c);
                return;
            }
            case "OrPattern":
                // One alternative matches, and one that failed may have bound its names first.
                for (const c of list) visit(under(ctx, c), c);
                return;
            case "CapturePattern": {
                const name = list[0];
                if (name?.name === "VariableName" && text(name) !== "_") bind(ctx, name);
                return;
            }
            case "AsPattern":
                for (let i = 0; i < list.length; i++) {
                    if (list[i].name === "as") {
                        const name = list[++i];
                        if (name?.name === "VariableName") bind(ctx, name);
                    } else {
                        visit(ctx, list[i]);
                    }
                }
                return;
            case "KeywordPattern":
                visitAll(ctx, list.filter((c, i) => !(i === 0 && c.name === "VariableName")));
                return;
            case "ConditionalExpression":
                // `a if test else b`: the test always runs, and first; each arm may not.
                visit(ctx, list[2]);
                visit(under(ctx, list[0]), list[0]);
                visit(under(ctx, list[4]), list[4]);
                return;
            case "BinaryExpression": {
                const shortCircuit = list.some((c) => c.name === "and" || c.name === "or" || c.name === "CompareOp");
                list.forEach((c, i) => visit(shortCircuit && i > 0 ? under(ctx, c) : ctx, c));
                return;
            }
            case "AssertStatement":
                visitAll(under(ctx, node), list);
                return;
            default:
                visitAll(ctx, list);
        }
    }

    try {
        visit({ scope: module, regions: [], loops: [] }, top);
    } catch (e) {
        if (e instanceof Unreadable) return null;
        throw e;
    }

    // Every scope's `global` and `nonlocal` are known now, so each binding goes to the scope that owns its name.
    for (const { scope, binding } of written) {
        let owner = scope;
        if (scope.globals.has(binding.name)) owner = module;
        else if (scope.nonlocals.has(binding.name)) {
            let s = scope.parent;
            while (s && !(s.kind === "function" && s.locals.has(binding.name) && !s.nonlocals.has(binding.name))) s = s.parent;
            if (s) owner = s;
        }
        if (owner !== scope) binding.remote = true;
        const held = owner.bindings.get(binding.name);
        if (held) held.push(binding);
        else owner.bindings.set(binding.name, [binding]);
    }
    for (const s of scopes) {
        for (const name of s.globals) s.locals.delete(name);
        for (const name of s.nonlocals) s.locals.delete(name);
    }
    return { reads, module, dynamic, lasting, lineStarts };
}

/** A candidate site inside one cell. */
interface Found { at: number; firm: boolean; }

interface Local {
    found: Found[];
    /** Nothing earlier than this cell's sites can reach the read. */
    stops: boolean;
    /** Some other value can reach the read that no site shows. */
    open: boolean;
    /** The read resolved to the module namespace, the one cells share. */
    module: boolean;
    /** Read at some later time than where it is written. */
    deferred: boolean;
}

const surely = (b: Binding, at: number): boolean => !b.remote && b.regions.every((r) => within(r, at));

const sees = (b: Binding, read: Read): boolean => (!b.only || within(b.only, read.from)) && b.seq < read.seq;

/** Sites in the scope a read runs in: what has run by the read. */
function immediate(scope: Scope, read: Read, module: boolean): Local {
    const { from: at } = read;
    const all = scope.bindings.get(read.name) ?? [];
    const visible = all.filter((b) => !b.remote && sees(b, read));
    let killer: Binding | null = null;
    for (const b of visible) if (surely(b, at) && (!killer || b.seq >= killer.seq)) killer = b;
    const floor = killer ? killer.seq : 0;
    const live = visible.filter((b) => b.seq >= floor);
    // Later passes of a loop, and writes through `global`/`nonlocal` by a function already defined.
    const extra = all.filter((b) => !live.includes(b) && (
        (b.remote && b.defined < read.seq)
        || (!b.only && !sees(b, read) && b.loops.some((l) => within(l, at)))));
    const found = [...live, ...extra].filter((b) => !b.del)
        .map((b) => ({ at: b.at, firm: b === killer && !live.some((o) => o !== b && o.del) }));
    // A `del` that may or may not have run leaves what an earlier cell set in doubt.
    const open = (!killer && live.some((b) => b.del)) || extra.some((b) => b.del && b.remote);
    return { found, stops: !!killer, open, module, deferred: false };
}

/** Sites for a read made at some later time, from a scope the walk entered at `defined`. */
function later(scope: Scope, name: string, defined: number, module: boolean): Local {
    const all = scope.bindings.get(name) ?? [];
    const bound = all.filter((b) => !b.del && !b.only);
    const only = all.length === 1 && bound.length === 1 ? bound[0] : null;
    const stops = !!only && !only.remote && !only.regions.length && only.defined < defined;
    const open = all.some((b) => b.del);
    return { found: bound.map((b) => ({ at: b.at, firm: stops })), stops, open, module, deferred: true };
}

/** Follows Python's scope rules from a read to the scope that owns the name. */
function resolveIn(a: Analysis, read: Read): Local {
    const { name } = read;
    let scope: Scope | null = read.scope;
    let deferredAt: number | null = null;
    const nowhere: Local = { found: [], stops: true, open: false, module: false, deferred: false };
    const site = (b: Binding): Local =>
        ({ found: [{ at: b.at, firm: true }], stops: true, open: false, module: false, deferred: false });
    while (scope) {
        const param = scope.typeParams.get(name);
        if (param) return site(param);
        if (scope.kind === "module" || scope.globals.has(name)) break;
        // A type parameter list's own scope sits between a generic class and what is annotated in it.
        const own = scope === read.scope || (scope === read.scope.parent && read.scope.typeParams.size > 0 && read.scope.kind === "comp");
        // A class's names are seen by its own body only.
        if (scope.kind !== "class" || own) {
            if (scope.locals.has(name)) {
                if (scope.kind === "comp") {
                    const found = (scope.bindings.get(name) ?? []).map((b) => ({ at: b.at, firm: true }));
                    return { ...nowhere, found };
                }
                if (scope.kind === "class") {
                    const local = immediate(scope, read, false);
                    if (local.stops) return local;
                    const outer = deferredAt === null ? immediate(a.module, read, true) : later(a.module, name, deferredAt, true);
                    const shared = local.found.length ? outer.found.map((f) => ({ ...f, firm: false })) : outer.found;
                    return { ...outer, open: outer.open || local.open, found: [...local.found, ...shared] };
                }
                const local = deferredAt === null ? immediate(scope, read, false) : later(scope, name, deferredAt, false);
                // A function's own names never lead to another cell.
                return { ...local, stops: true };
            }
        }
        if (scope.deferred) deferredAt = scope.start;
        scope = scope.parent;
    }
    return deferredAt === null ? immediate(a.module, read, true) : later(a.module, name, deferredAt, true);
}

const recordOf = (c: DefinitionCell): CellNames | null => {
    const r = c.names;
    return r && (typeof r.ns === "string" || typeof r.ns === "number") && Number.isFinite(r.order)
        && Array.isArray(r.set) && Array.isArray(r.gone) ? r : null;
};

const has = (list: readonly string[], name: string): boolean => list.some((n) => norm(n) === name);

const positionOf = (a: Analysis, offset: number): { line: number; column: number } => {
    let lo = 0;
    let hi = a.lineStarts.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (a.lineStarts[mid] <= offset) lo = mid;
        else hi = mid - 1;
    }
    return { line: lo + 1, column: offset - a.lineStarts[lo] };
};

/**
 * A resolver over a run's cells, in step order. It parses each cell at most once, so make one per run and ask it for every
 * name. It answers null where the position holds no name that is read (a keyword, an attribute, the left of a plain
 * assignment); past a bound, or on a source that does not parse, it answers with no sites and `incomplete`.
 * @param cells the run's Python cells, each with its stored source and its record if it has one
 */
export function definitionResolver(cells: readonly DefinitionCell[]): (position: SourcePosition) => Definitions | null {
    const analyses = new Map<number, Analysis | null>();
    let parsed = 0;
    const analysis = (i: number): Analysis | null => {
        let a = analyses.get(i);
        if (a === undefined) {
            parsed += cells[i].source.length;
            a = parsed > DEFINITION_LIMITS.totalChars ? null : analyse(cells[i].source);
            analyses.set(i, a);
        }
        return a;
    };

    return (position) => {
        const cell = cells[position.cell];
        if (!cell) return null;
        const a = analysis(position.cell);
        if (!a) return { name: "", sites: [], incomplete: true };
        const start = a.lineStarts[position.line - 1];
        if (start === undefined || position.column < 0) return null;
        const offset = start + position.column;
        if (offset >= (a.lineStarts[position.line] ?? cell.source.length + 1)) return null;
        const read = a.reads.find((r) => offset >= r.from && offset < r.to);
        if (!read) return null;
        const { name } = read;
        const local = resolveIn(a, read);
        const sites: (DefinitionSite & { firm: boolean })[] = [];
        // A cell that writes names no syntax shows may have written this one.
        let incomplete = local.open || a.dynamic;

        /** Adds one cell's sites, the latest in its text first. */
        const add = (i: number, found: readonly Found[]): void => {
            const analysed = analysis(i);
            if (!analysed) return;
            for (const f of [...found].sort((x, y) => y.at - x.at)) {
                sites.push({ cell: i, ...positionOf(analysed, f.at), certainty: "may", firm: f.firm });
            }
        };
        /** Every module-level site a cell's source holds for the name; null when the cell cannot be read. */
        const moduleSites = (i: number): Binding[] | null => {
            const other = analysis(i);
            return other ? (other.module.bindings.get(name) ?? []).filter((b) => !b.del && !b.only) : null;
        };

        add(position.cell, local.found);
        if (local.module) {
            const record = recordOf(cell);
            const unknown = unrecordable(name);
            if (record?.unsure) incomplete = true;
            // The cell changed the name and no syntax here says how.
            if (record && has(record.set, name) && !moduleSites(position.cell)?.length) incomplete = true;

            const others = cells.map((c, i) => ({ i, record: recordOf(c) })).filter((o) => o.i !== position.cell);
            const linked = record ? others.filter((o) => o.record?.ns === record.ns) : [];
            const earlier = record ? linked.filter((o) => o.record!.order < record.order)
                .sort((x, y) => y.record!.order - x.record!.order || y.i - x.i) : [];

            /** The cell may have left code that writes the name when a later cell calls it. */
            const helperWrites = (i: number): boolean => {
                const other = analysis(i);
                if (other) return other.lasting || moduleSites(i)!.some((b) => b.remote);
                // Not read. One that is known to have changed no name (a syntax error, say) left none.
                const r = recordOf(cells[i]);
                return !r || !!(r.set.length || r.gone.length || r.others || r.cut || r.unsure);
            };

            if (!local.stops) {
                let floor = -1;
                const passed: { i: number; found: Found[] }[] = [];
                if (!record) incomplete = true;
                else {
                    if (record.cut || unknown) incomplete = true;
                    if (linked.some((o) => o.record!.order === record.order)) incomplete = true;
                    for (const { i, record: r } of earlier) {
                        // Two cells with one order cannot be told apart in time.
                        if (earlier.some((o) => o.i !== i && o.record!.order === r!.order)) incomplete = true;
                        const found = moduleSites(i);
                        const set = !unknown && has(r!.set, name);
                        const gone = !unknown && has(r!.gone, name);
                        const stop = !r!.unsure && set !== gone;
                        if (r!.unsure || r!.cut || !found || (set && gone)) incomplete = true;
                        // Names it changed that its source does not hold: a cell passed by may have set this one that way.
                        if (r!.others && !stop) incomplete = true;
                        if (stop && gone) { floor = i; break; }
                        passed.push({ i, found: (found ?? []).map((b) => ({ at: b.at, firm: stop && !b.remote && !b.regions.length })) });
                        if (stop) {
                            floor = i;
                            if (!found?.length || analysis(i)!.dynamic) incomplete = true;
                            break;
                        }
                    }
                }
                // A cell with no record has no `order`: its place among the others is its step's.
                let step = position.cell - 1;
                const unrecorded = (down: number): void => {
                    for (; step > down; step--) {
                        if (recordOf(cells[step])) continue;
                        incomplete = true;
                        add(step, (moduleSites(step) ?? []).map((b) => ({ at: b.at, firm: false })));
                    }
                };
                for (const p of passed) {
                    unrecorded(Math.max(p.i, floor));
                    add(p.i, p.found);
                }
                unrecorded(floor);
                // A queued cell can start after a later step, so a later step with no record may have run first.
                for (let i = position.cell + 1; i < cells.length; i++) {
                    const found = recordOf(cells[i]) ? null : moduleSites(i);
                    if (found?.length) incomplete = true;
                }
            }

            if (earlier.some((o) => helperWrites(o.i))) incomplete = true;
            for (let i = 0; i < position.cell; i++) if (!recordOf(cells[i]) && helperWrites(i)) incomplete = true;

            if (local.deferred) {
                // The body can run in a later cell, after the name has changed.
                if (!record) incomplete = true;
                const after = others.filter((o) => o.record
                    ? !!record && o.record.ns === record.ns && o.record.order > record.order
                    : o.i > position.cell);
                // A record says nothing of such a name, and the setup before a later cell binds its own again.
                if (after.length && (unknown || HOST_BOUND.has(name))) incomplete = true;
                for (const { i, record: r } of after) {
                    const found = moduleSites(i);
                    if (!r || r.unsure || r.cut || r.others || has(r.set, name) || has(r.gone, name) || !found || found.length) {
                        incomplete = true;
                    }
                }
            }
        }

        // The value read may be the setup's own, bound again since that cell.
        if (local.module && HOST_BOUND.has(name) && sites.some((s) => s.cell !== position.cell)) incomplete = true;

        const sure = sites.length === 1 && !incomplete && sites[0].firm;
        return {
            name,
            incomplete,
            sites: sites.map(({ firm: _, ...s }) => ({ ...s, certainty: sure ? "sure" : "may" })),
        };
    };
}
