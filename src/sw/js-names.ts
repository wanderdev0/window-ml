// js-names.ts — which names a script declares, uses and deletes: the parse behind names that last across exec cells.

// docs/spec/ONE_EXECUTOR.md section 9. The model's source runs word for word, so everything the worker decides about
// names (what is kept, whether the script needs the run's scope, what is refused, what the card lists) is read here, from
// a real parse with the language's scoping, never from a regex: `rows` in a string, a property `x.rows` and a parameter
// `rows` are not uses of a kept name. Pure and chrome-free.

import { parse } from "acorn";

/** How a kept name was declared. */
export type NameKind = "const" | "let" | "var" | "function" | "class";

/** What a script does with names, read from its source. */
export interface ScriptNames {
    /** The form it runs in: a bare expression, or a function body. A script that declares anything is a body. */
    form: "expression" | "body";
    /** It opens with "use strict", which our wrapper has to repeat before any statement of its own. */
    strict: boolean;
    /** The names it leaves for later scripts, in source order. */
    declared: { name: string; kind: NameKind }[];
    /** The names it reads or writes and declares nowhere in reach, in source order. */
    uses: string[];
    /** Those of `uses` that it assigns: `=`, `+=`, `++`, a destructuring target or a loop's. In source order. */
    writes: string[];
    /** Those of `uses` that it only asks the `typeof` of, which is no error when the name is gone. */
    typeofOnly: string[];
    /** Those of `uses` that it asks the `typeof` of anywhere, whether or not it also uses them: a script that tests for a name
     *  has its own answer for when the name is missing. */
    typeofAsked: string[];
    /** The targets of `delete name` that are not a local of an inner function or block, in source order. */
    deletes: string[];
    /** It can reach names the parse cannot see: it mentions `eval` or `Function`. */
    dynamic: boolean;
}

/** Names that stay local to the script that declares them: what the wrapper binds, the page's roots and the language's
 *  built-ins, so that no earlier script decides what a later one means by them. */
const NEVER_KEPT: ReadonlySet<string> = new Set([
    "ml", "state", "console",
    "window", "document", "globalThis", "self", "location", "navigator",
    "undefined", "NaN", "Infinity", "arguments", "eval", "isFinite", "isNaN", "parseFloat", "parseInt", "decodeURI",
    "decodeURIComponent", "encodeURI", "encodeURIComponent", "escape", "unescape",
    "Object", "Function", "Boolean", "Symbol", "Number", "BigInt", "Math", "Date", "String", "RegExp", "Array", "Map",
    "Set", "WeakMap", "WeakSet", "WeakRef", "FinalizationRegistry", "ArrayBuffer", "SharedArrayBuffer", "DataView",
    "Atomics", "JSON", "Promise", "Reflect", "Proxy", "Intl", "Iterator", "AsyncIterator", "Temporal", "WebAssembly",
    "Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array",
    "Float16Array", "Float32Array", "Float64Array", "BigInt64Array", "BigUint64Array",
    "Error", "AggregateError", "SuppressedError", "EvalError", "RangeError", "ReferenceError", "SyntaxError", "TypeError",
    "URIError", "DisposableStack", "AsyncDisposableStack",
]);

/** Whether a top-level name of a script may outlive it. */
export function mayKeep(name: string): boolean { return !NEVER_KEPT.has(name); }

type Node = { type: string; start: number; end: number; [k: string]: unknown };

/** One lexical scope. `top` marks the script's own. */
interface Scope { names: Set<string>; parent: Scope | null; top: boolean }

const OPTIONS = { ecmaVersion: "latest", allowAwaitOutsideFunction: true } as const;

/** The one expression a source is, or null when it is anything else or does not parse. */
function expressionOf(src: string): Node | null {
    let body: Node[];
    try { body = (parse(src, OPTIONS) as unknown as { body: Node[] }).body; } catch { return null; }
    return body.length === 1 && body[0].type === "ExpressionStatement" ? body[0].expression as Node : null;
}

/** A script's statements, parsed as what it runs as: the body of an async function, where a top-level `using`, `await`
 *  and `return` are legal. Null when it does not parse, or closes the function itself. */
function statementsOf(code: string): Node[] | null {
    const fn = expressionOf(`(async () => {${code}\n})`);
    return fn?.type === "ArrowFunctionExpression" ? (fn.body as Node).body as Node[] : null;
}

const isNode = (v: unknown): v is Node => !!v && typeof v === "object" && typeof (v as Node).type === "string";
const isFunction = (n: Node): boolean =>
    n.type === "FunctionDeclaration" || n.type === "FunctionExpression" || n.type === "ArrowFunctionExpression";

/** A node's direct children, in source order as acorn lists them. */
function children(n: Node): Node[] {
    const out: Node[] = [];
    for (const key of Object.keys(n)) {
        const v = n[key];
        if (Array.isArray(v)) out.push(...v.filter(isNode));
        else if (isNode(v)) out.push(v);
    }
    return out;
}

/** The names a binding pattern introduces. */
function boundNames(p: Node | null | undefined): string[] {
    if (!p) return [];
    switch (p.type) {
        case "Identifier": return [p.name as string];
        case "ObjectPattern": return (p.properties as Node[]).flatMap((q) => boundNames((q.type === "RestElement" ? q.argument : q.value) as Node));
        case "ArrayPattern": return (p.elements as (Node | null)[]).flatMap(boundNames);
        case "AssignmentPattern": return boundNames(p.left as Node);
        case "RestElement": return boundNames(p.argument as Node);
        default: return [];
    }
}

/** Collect the plain names an assignment writes: its target, or those in a destructuring target. A member (`a.b`) is
 *  no name, and a declaration's own names are not targets here. */
function markTargets(p: Node, out: Set<Node>): void {
    if (p.type === "Identifier") out.add(p);
    else if (p.type === "ObjectPattern") for (const q of p.properties as Node[]) markTargets((q.type === "RestElement" ? q.argument : q.value) as Node, out);
    else if (p.type === "ArrayPattern") for (const q of p.elements as (Node | null)[]) { if (q) markTargets(q, out); }
    else if (p.type === "AssignmentPattern") markTargets(p.left as Node, out);
    else if (p.type === "RestElement") markTargets(p.argument as Node, out);
}

/** What the statements of one block declare in that block itself: `let`, `const`, `using`, classes and functions. */
function lexicalNames(body: Node[]): { name: string; kind: string }[] {
    return body.flatMap((st) => {
        if (st.type === "VariableDeclaration" && st.kind !== "var")
            return (st.declarations as Node[]).flatMap((d) => boundNames(d.id as Node)).map((name) => ({ name, kind: st.kind as string }));
        if (st.type === "ClassDeclaration") return [{ name: (st.id as Node).name as string, kind: "class" }];
        if (st.type === "FunctionDeclaration") return [{ name: (st.id as Node).name as string, kind: "function" }];
        return [];
    });
}

/** Every `var` below a node, inner functions and class bodies left out. `leaked` are the plain functions declared in a
 *  block, which a sloppy script also sees outside it: they resolve like a `var`, and are not kept. */
function varNames(nodes: Node[]): { vars: string[]; leaked: string[] } {
    const vars: string[] = [], leaked: string[] = [];
    const visit = (n: Node, nested: boolean): void => {
        if (n.type === "FunctionDeclaration") {
            if (nested && !n.async && !n.generator) leaked.push((n.id as Node).name as string);
            return;
        }
        if (isFunction(n) || n.type === "ClassBody") return;
        if (n.type === "VariableDeclaration" && n.kind === "var")
            for (const d of n.declarations as Node[]) vars.push(...boundNames(d.id as Node));
        for (const c of children(n)) visit(c, true);
    };
    for (const n of nodes) visit(n, false);
    return { vars, leaked };
}

/**
 * Read what a script does with names. Pointer macros must be expanded already: `@tool:` is no JavaScript.
 * @param code the script
 * @returns its names, or null when it does not parse (the engine reports that error itself)
 */
export function scriptNames(code: string): ScriptNames | null {
    const body = statementsOf(code), statements = body ?? [];
    const { vars, leaked } = varNames(statements);
    const lexical = lexicalNames(statements);

    // A script that declares nothing runs as an expression when it can, as `forms` (sw-isolated-exec.ts) tries it:
    // `{ a: rows }` is an object there, not a block with a label.
    const declares = vars.length + lexical.length > 0;
    const expression = declares ? null : expressionOf(`(${code.trim().replace(/;\s*$/, "")}\n)`);
    if (!body && !expression) return null;

    const order: { name: string; at: number; kind: "use" | "typeof" | "delete"; write: boolean }[] = [];
    const targets = new Set<Node>();
    let dynamic = false;

    /** Whether an inner scope, or (with `withTop`) the script itself, declares a name. */
    const bound = (name: string, scope: Scope | null, withTop: boolean): boolean => {
        for (let s = scope; s; s = s.parent) if ((withTop || !s.top) && s.names.has(name)) return true;
        return false;
    };
    const use = (id: Node, scope: Scope, kind: "use" | "typeof"): void => {
        const name = id.name as string;
        if (bound(name, scope, true)) return;
        if (name === "eval" || name === "Function") dynamic = true;
        order.push({ name, at: id.start, kind, write: targets.has(id) });
    };
    const inner = (parent: Scope, names: Iterable<string>): Scope => ({ names: new Set(names), parent, top: false });

    /** A binding pattern's own expressions: defaults and computed keys. The names in it are declarations. */
    const pattern = (p: Node | null | undefined, scope: Scope): void => {
        if (!p) return;
        if (p.type === "ObjectPattern") for (const q of p.properties as Node[]) {
            if (q.type === "RestElement") { pattern(q.argument as Node, scope); continue; }
            if (q.computed) visit(q.key as Node, scope);
            pattern(q.value as Node, scope);
        } else if (p.type === "ArrayPattern") for (const q of p.elements as (Node | null)[]) pattern(q, scope);
        else if (p.type === "AssignmentPattern") { pattern(p.left as Node, scope); visit(p.right as Node, scope); }
        else if (p.type === "RestElement") pattern(p.argument as Node, scope);
    };

    const functionScope = (n: Node, outer: Scope): void => {
        // A function expression's own name is in reach inside it only.
        const self = n.type === "FunctionExpression" && n.id ? inner(outer, [(n.id as Node).name as string]) : outer;
        const params = n.params as Node[];
        const own = inner(self, params.flatMap(boundNames));
        if (n.type !== "ArrowFunctionExpression") own.names.add("arguments");
        for (const p of params) pattern(p, own);
        const b = n.body as Node;
        if (b.type !== "BlockStatement") { visit(b, own); return; }
        // The body is a scope of its own: a parameter's default cannot see a `var` of the body.
        const list = b.body as Node[], hoisted = varNames(list);
        const inside = inner(own, [...hoisted.vars, ...hoisted.leaked, ...lexicalNames(list).map((d) => d.name)]);
        for (const st of list) visit(st, inside);
    };

    const visit = (n: Node | null | undefined, scope: Scope): void => {
        if (!n) return;
        if (isFunction(n)) { functionScope(n, scope); return; }
        switch (n.type) {
            case "Identifier": use(n, scope, "use"); return;
            case "MemberExpression":
                visit(n.object as Node, scope);
                if (n.computed) visit(n.property as Node, scope);
                return;
            case "Property": case "MethodDefinition": case "PropertyDefinition":
                if (n.computed) visit(n.key as Node, scope);
                visit(n.value as Node | null, scope);
                return;
            case "UnaryExpression": {
                const arg = n.argument as Node;
                if (arg.type === "Identifier" && n.operator === "typeof") { use(arg, scope, "typeof"); return; }
                if (arg.type === "Identifier" && n.operator === "delete") {
                    // A local of an inner scope is the language's own business: it answers false and does nothing.
                    if (!bound(arg.name as string, scope, false)) order.push({ name: arg.name as string, at: arg.start, kind: "delete", write: false });
                    return;
                }
                visit(arg, scope);
                return;
            }
            case "AssignmentExpression": case "UpdateExpression":
                markTargets((n.type === "UpdateExpression" ? n.argument : n.left) as Node, targets);
                for (const c of children(n)) visit(c, scope);
                return;
            case "VariableDeclaration":
                for (const d of n.declarations as Node[]) { pattern(d.id as Node, scope); visit(d.init as Node | null, scope); }
                return;
            case "ClassDeclaration": case "ClassExpression": {
                const own = n.id ? inner(scope, [(n.id as Node).name as string]) : scope;
                visit(n.superClass as Node | null, own);
                visit(n.body as Node, own);
                return;
            }
            case "StaticBlock": {
                const list = n.body as Node[], hoisted = varNames(list);
                const own = inner(scope, [...hoisted.vars, ...hoisted.leaked, ...lexicalNames(list).map((d) => d.name), "arguments"]);
                for (const st of list) visit(st, own);
                return;
            }
            case "BlockStatement": {
                const list = n.body as Node[], own = inner(scope, lexicalNames(list).map((d) => d.name));
                for (const st of list) visit(st, own);
                return;
            }
            case "SwitchStatement": {
                visit(n.discriminant as Node, scope);
                const cases = n.cases as Node[];
                const own = inner(scope, lexicalNames(cases.flatMap((c) => c.consequent as Node[])).map((d) => d.name));
                for (const c of cases) { visit(c.test as Node | null, own); for (const st of c.consequent as Node[]) visit(st, own); }
                return;
            }
            case "ForStatement": case "ForInStatement": case "ForOfStatement": {
                const head = (n.type === "ForStatement" ? n.init : n.left) as Node | null;
                const own = head?.type === "VariableDeclaration" ? inner(scope, lexicalNames([head]).map((d) => d.name)) : scope;
                if (head && n.type !== "ForStatement") markTargets(head, targets);
                for (const c of children(n)) visit(c, own);
                return;
            }
            case "CatchClause": {
                const own = inner(scope, boundNames(n.param as Node | null));
                pattern(n.param as Node | null, own);
                visit(n.body as Node, own);
                return;
            }
            case "LabeledStatement": visit(n.body as Node, scope); return;
            case "BreakStatement": case "ContinueStatement": case "MetaProperty": return;
            default: for (const c of children(n)) visit(c, scope);
        }
    };

    const top: Scope = { names: new Set([...vars, ...leaked, ...lexical.map((d) => d.name)]), parent: null, top: true };
    if (expression) visit(expression, top);
    else for (const st of statements) visit(st, top);

    // Source order: a `for` head or a class is not always visited in it.
    order.sort((a, b) => a.at - b.at);
    const named = (kinds: string[]): string[] => [...new Set(order.filter((o) => kinds.includes(o.kind)).map((o) => o.name))];
    const plain = new Set(named(["use"]));

    const declared = new Map<string, NameKind>();
    for (const st of statements) {
        const here = [
            ...varNames([st]).vars.map((name) => ({ name, kind: "var" })),
            // A `using` resource is disposed as the script ends, so there is nothing left to keep.
            ...lexicalNames([st]).filter((d) => d.kind !== "using" && d.kind !== "await using"),
        ];
        // `var f; function f() {}` is one variable, and the function is what it holds.
        for (const d of here) if (mayKeep(d.name) && (!declared.has(d.name) || d.kind === "function")) declared.set(d.name, d.kind as NameKind);
    }

    return {
        form: expression ? "expression" : "body",
        strict: isStrict(statements),
        declared: [...declared].map(([name, kind]) => ({ name, kind })),
        uses: named(["use", "typeof"]),
        writes: [...new Set(order.filter((o) => o.write).map((o) => o.name))],
        typeofOnly: named(["typeof"]).filter((name) => !plain.has(name)),
        typeofAsked: named(["typeof"]),
        deletes: named(["delete"]),
        dynamic,
    };
}

/** Whether a script's opening directives include "use strict", spelled without escapes as the language asks. */
function isStrict(body: Node[]): boolean {
    for (const st of body) {
        if (st.type !== "ExpressionStatement" || typeof st.directive !== "string") return false;
        if (st.directive === "use strict") return true;
    }
    return false;
}
