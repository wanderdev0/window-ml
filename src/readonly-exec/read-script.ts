// read-script.ts — the read-only dialect's reader: a script's source to the tree the evaluator walks.
//
// acorn reads the source as JavaScript; this file turns its tree into the dialect's own nodes. `CONVERT` is the grammar's
// whitelist: a node kind it does not list throws NotInDialect, and so does a source acorn refuses. Nothing here decides
// what a script may read or call: the evaluator does.

import { tokTypes, type AnyNode, type Options, type Token } from "acorn";
import { EXEC_PARSE, ScriptParser } from "../pointers/pointer-macro";
import { NotInDialect, ResourceStop } from "./limits";

/** A node of the dialect, as `readScript` builds it and the evaluator walks it. */
export type Node = any;

/** An acorn node, read by kind: `CONVERT` is keyed by `type`. */
type Js = any;

/** The loops and `switch`. A `break` inside one of them leaves that one and nothing around it. */
const BREAK_KINDS: ReadonlySet<string> = new Set(["ForOf", "For", "While", "DoWhile", "Switch"]);   // state: fixed

/** The compound assignments, mapped to the binary operator each one applies. No `||=`/`&&=`/`??=`: those
 *  short-circuit, so whether the write happens at all depends on the value, and a form whose effect you have to
 *  evaluate the operand to predict is the wrong one to be adding to a dialect that exists to be predictable. */
const ASSIGN: Readonly<Record<string, string>> = { "=": "=", "+=": "+", "-=": "-", "*=": "*", "/=": "/", "%=": "%", "&=": "&", "|=": "|", "^=": "^", "<<=": "<<", ">>=": ">>", ">>>=": ">>>" };   // state: fixed

const BINARY: ReadonlySet<string> = new Set(["===", "!==", "==", "!=", "<", ">", "<=", ">=", "+", "-", "*", "/", "%", "**", "&", "|", "^", "<<", ">>", ">>>"]);   // state: fixed
const UNARY: ReadonlySet<string> = new Set(["!", "-", "+", "~", "typeof"]);   // state: fixed

/** Is `test` a constant-true loop test? A truthy literal (`true`, a non-zero number, a non-empty string), or `!` of a
 *  falsy one (`false`, `0`, `""`, `null`, `undefined`). Nothing cleverer: `1 < 2` or `!!1` is not recognised, and the
 *  budget bounds such a loop instead of a refusal. */
function constantTrue(test: Node): boolean {
    const lit = (n: Node): boolean => n?.type === "Lit";
    if (lit(test)) return !!test.value && typeof test.value !== "object";
    return test?.type === "Unary" && test.op === "!" && lit(test.arg) && !test.arg.value;
}

/** Does `node` hold an exit of the loop whose body it is: a `return`, or a `break` of its own? A `continue` is none. Looks
 *  through every statement and expression but not into a function or arrow: a `return` there leaves THAT function.
 *  @param inner whether `node` stands in a loop or a `switch` inside that body, whose `break` is its own */
function hasExit(node: unknown, inner = false): boolean {
    if (node === null || typeof node !== "object") return false;
    if (Array.isArray(node)) return node.some((x) => hasExit(x, inner));
    const n = node as Node;
    if (n.type === "Arrow") return false;
    if (n.type === "Return" || n.type === "Break" && !inner) return true;
    return Object.values(n).some((x) => hasExit(x, inner || BREAK_KINDS.has(n.type)));
}

/** A `while`, `do…while` or `for (;;)` node, or a refusal when its test is constant-true (a `for` with no test has one) and its body has no exit: it could only end
 *  by spending the whole budget, so it is stopped before it runs, as an error the model reads (nothing to roll back). */
function loopWithoutExit(loop: Node): Node {
    if (constantTrue(loop.test) && !hasExit(loop.body)) throw new ResourceStop("loop");
    return loop;
}

/** One script being read: its source and tokens, which place what acorn's tree leaves out (a call's `(`, a `[`). */
class Reading {
    readonly tokens: Token[] = [];
    /** For each name the script binds around the current node, innermost last: where it starts to exist, and in which function. */
    private readonly declared = new Map<string, { from: number; fn: number }[]>();
    private fnDepth = 0;
    /** The `var` statements that stand directly in a function's body or the script's: the only ones read. */
    private readonly topVars = new Set<Js>();
    /** The declared functions around the current node, outermost first: how deep each stands, and where the statements it stands among begin. */
    private readonly hoisted: { fn: number; at: number }[] = [];
    /** @param policy read for a policy, which declares no function but the one it is (`readPolicy`) */
    constructor(readonly src: string, readonly policy = false) {}

    /** The offset of the first `type` token at or after `from`. */
    after(from: number, type: Token["type"]): number {
        let lo = 0, hi = this.tokens.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (this.tokens[mid].start < from) lo = mid + 1; else hi = mid; }
        while (lo < this.tokens.length && this.tokens[lo].type !== type) lo++;
        return this.tokens[lo]?.start ?? from;
    }

    /** The token written at `at`, as its own text. */
    word(at: number): string {
        const t = this.tokens.find((x) => x.start === at);
        return t ? this.src.slice(t.start, t.end) : "";
    }

    node(n: Js): Node {
        const convert = Object.hasOwn(CONVERT, n.type) ? CONVERT[n.type] : undefined;
        if (!convert) return this.refuse(n);
        return convert(n, this);
    }

    /** A construct the dialect does not have, named by the word or sign it starts with. */
    refuse(n: Js, word = this.word(n.start)): never {
        throw /^[A-Za-z_$]/.test(word) ? new NotInDialect(`\`${word}\` is not supported`, { name: word }) : new NotInDialect(`unexpected token '${word}'`, { name: word });
    }

    /** A statement, stamped with the line it starts on: the granularity a reader and a model both want ("line 4"). */
    statement(n: Js): Node {
        const node = this.node(n);
        if (node.ln === undefined) node.ln = n.loc.start.line;
        return node;
    }

    /** Convert something inside a block that declares `names`, each of which starts to exist at its offset. */
    within<T>(names: readonly (readonly [string, number])[], convert: () => T): T {
        for (const [name, from] of names) {
            const all = this.declared.get(name);
            if (all) all.push({ from, fn: this.fnDepth }); else this.declared.set(name, [{ from, fn: this.fnDepth }]);
        }
        const out = convert();
        for (const [name] of names) this.declared.get(name)?.pop();
        return out;
    }

    /** A name being read or written. One its own block declares only further down is not that name's value in JavaScript,
     *  where the evaluator would find an outer name. A nested function may run later, so there it asks only when the script
     *  has an outer name of that spelling; otherwise the node is marked `early`, for the evaluator to judge (`reached`).
     *  A DECLARED function can be called from the first statement beside it on, so what it reads from outside is placed there. */
    name(n: Js): Node {
        // Inside a function JavaScript gives its own `arguments`, which the dialect does not have, whatever the script binds.
        if (n.name === "arguments") throw new NotInDialect("'arguments' is not available: name the parameters", { name: "arguments" });
        const all = this.declared.get(n.name), d = all?.at(-1), node: Node = { type: "Ident", name: n.name, at: n.start };
        if (!all || !d) return node;
        const from = this.hoisted.find((h) => d.fn <= h.fn)?.at ?? n.start;
        if (from >= d.from) return node;
        if (d.fn === this.fnDepth || all.length > 1) throw new NotInDialect(`'${n.name}' is used before its declaration`, { name: n.name });
        return { ...node, early: true };
    }

    /** Does the script bind `name` around the current node? */
    binds(name: string): boolean { return !!this.declared.get(name)?.length; }

    /** A declaration's word: `const`, `let`, or a `var` JavaScript would not move out of the block it stands in. */
    kind(n: Js): string {
        if (n.kind === "var" && !this.topVars.has(n)) throw new NotInDialect("a `var` inside a block or a loop is not supported: write `let` or `const`", { name: "var" });
        if (n.kind !== "const" && n.kind !== "let" && n.kind !== "var") this.refuse(n);
        return n.kind;
    }

    /** A list of statements, read where the names it declares exist. `params` is given for a function's body and for the
     *  script's: a `var` may stand there, and one that repeats a parameter exists from the start. So may a function
     *  declaration, which exists, called or not, before the first statement: it goes to the front, the last of one name last. */
    statements(list: Js[], params?: readonly string[]): Node[] {
        const names = new Map<string, number>();
        const declares = (s: Js): boolean => !!params && !this.policy && s.type === "FunctionDeclaration" && !s.generator;
        for (const s of list) if (declares(s)) names.set(s.id.name, 0);
        for (const s of list) {
            if (s.type !== "VariableDeclaration") continue;
            if (s.kind === "var" && params) this.topVars.add(s);
            for (const d of s.declarations) for (const name of boundNames(d.id)) if (!names.has(name) && !params?.includes(name)) names.set(name, d.end);
        }
        const functions: Node[] = [], rest: Node[] = [];
        this.within([...names], () => {
            for (const s of list) if (declares(s)) functions.push(this.declaredFn(s, list[0].start)); else if (s.type === "VariableDeclaration") rest.push(...this.declarators(s)); else rest.push(this.statement(s));
        });
        return [...functions, ...rest];
    }

    /** A `const`, `let` or `var`: one node for each name it declares, in the order written, as if each had its own word.
     *  A name is read only after the declarator that gives it its value. */
    declarators(n: Js): Node[] {
        const kind = this.kind(n);
        return n.declarations.map((d: Js): Node => {
            // `let x;` holds `undefined` from there on. A `var x;` leaves what the name already holds, which the dialect does not do.
            if (!d.init && kind !== "let") throw new NotInDialect("a declaration without a value is not supported: write `let x = undefined`");
            const bound = d.id.type === "Identifier" ? { name: this.binding(d.id) } : { pattern: this.pattern(d.id) };
            return { type: "VarDecl", kind, ...bound, init: d.init ? this.node(d.init) : { type: "Lit", value: undefined }, ln: d.loc.start.line };
        });
    }

    /** A function declaration: a name that can be assigned to, holding the function. */
    declaredFn(n: Js, at: number): Node {
        const name = this.binding(n.id);
        this.hoisted.push({ fn: this.fnDepth, at });
        const init = this.fn(n);
        this.hoisted.pop();
        return { type: "VarDecl", kind: "let", name, init, ln: n.loc.start.line };
    }

    /** A name the script binds. `undefined` is read as the value everywhere, so it cannot be one. */
    binding(n: Js): string {
        if (n.type !== "Identifier") throw new NotInDialect("only a plain name can be bound here");
        if (n.name === "undefined") throw new NotInDialect("'undefined' cannot be declared", { name: "undefined" });
        return n.name;
    }

    /** `[a, , b, ...rest]` or `{ a, b, ...rest }`: simple names, holes and a trailing rest; shorthand keys only, so each bound name IS
     *  a property key read through the member-read guard. No defaults, renames or nesting. */
    pattern(n: Js): Node {
        if (n.type === "ArrayPattern") {
            const elems: (string | null)[] = [];
            let rest: string | undefined;
            for (const e of n.elements) {
                if (e === null) elems.push(null);
                else if (e.type === "RestElement") {
                    if (e.argument.type !== "Identifier") throw new NotInDialect("expected a name after `...`");
                    rest = this.binding(e.argument);
                } else if (e.type !== "Identifier") throw new NotInDialect("only simple names in array destructuring");
                else elems.push(this.binding(e));
            }
            return { type: "ArrayPattern", elems, rest };
        }
        const keys: string[] = [];
        let rest: string | undefined;
        for (const p of n.properties) {
            if (p.type === "RestElement") { rest = this.binding(p.argument); continue; }
            if (p.type !== "Property" || p.computed || p.key.type !== "Identifier") throw new NotInDialect("only shorthand `{ a, b }` destructuring is supported");
            if (!p.shorthand || p.value.type !== "Identifier") throw new NotInDialect("only shorthand `{ a, b }` destructuring — no rename/default");
            keys.push(this.binding(p.value));
        }
        return { type: "ObjectPattern", keys, rest };
    }

    /** A function expression, a declared function's function or an arrow: all are the dialect's `Arrow`. `async` is inert, since the driver awaits. */
    fn(n: Js): Node {
        if (n.generator) throw new NotInDialect("a generator function is not supported");
        const arrow = n.type === "ArrowFunctionExpression";
        const params = n.params.map((p: Js): string | Node => {
            if (p.type === "Identifier") return this.binding(p);
            if (p.type === "AssignmentPattern") {
                this.node(p.right);   // first, so a refused construct INSIDE the default is the error reported
                throw new NotInDialect("a default parameter value is not supported; read the argument inside the body");
            }
            if (arrow && (p.type === "ArrayPattern" || p.type === "ObjectPattern")) return this.pattern(p);
            if (p.type === "RestElement") throw new NotInDialect("a rest parameter is not supported; pass an array instead");
            throw new NotInDialect("a destructured parameter is supported only in an arrow function");
        });
        this.fnDepth++;
        const own = [...new Set<string>(n.params.flatMap(boundNames))];
        const body = this.within(own.map((name) => [name, 0] as const), () => n.body.type === "BlockStatement"
            ? { type: "Block", body: this.statements(n.body.body, own) } : { type: "ExprBody", expr: this.node(n.body) });
        this.fnDepth--;
        // A function expression's own name is not bound, so a body that reads it would find another binding of that name.
        if (n.type === "FunctionExpression" && n.id && names(body, n.id.name)) throw new NotInDialect(`'${n.id.name}' is not available`, { name: n.id.name });
        return { type: "Arrow", params, body };
    }

    /** What a member read or a call hangs on. A parenthesised optional chain ends there: `(a?.b).c` reads `c` of undefined. */
    head(n: Js): Node {
        let inner = n;
        while (inner.type === "ParenthesizedExpression") inner = inner.expression;
        return inner !== n && inner.type === "ChainExpression" ? { type: "ExprBody", expr: this.node(inner) } : this.node(n);
    }

    args(list: Js[]): Node[] {
        return list.map((a) => a.type === "SpreadElement" ? { type: "Spread", arg: this.node(a.argument) } : this.node(a));
    }
}

/** The names a declaration's target binds. */
function boundNames(target: Js): string[] {
    switch (target?.type) {
        case "Identifier": return [target.name];
        case "ArrayPattern": return target.elements.flatMap(boundNames);
        case "ObjectPattern": return target.properties.flatMap((p: Js) => boundNames(p.type === "RestElement" ? p : p.value));
        case "RestElement": return boundNames(target.argument);
        case "AssignmentPattern": return boundNames(target.left);
        default: return [];
    }
}

/** Does the tree read, write, delete or construct the bare name `name`? */
function names(node: unknown, name: string): boolean {
    if (node === null || typeof node !== "object") return false;
    if (Array.isArray(node)) return node.some((x) => names(x, name));
    return (["Ident", "DeleteName"].includes((node as Node).type) && (node as Node).name === name) || ((node as Node).type === "New" && (node as Node).ctor === name) || Object.values(node).some((x) => names(x, name));
}

/** A statement keyword refused when it is REACHED, like any name the script does not have: one on a branch not taken stops
 *  nothing. What follows it on its line is never read. */
const unreached = (word: string) => (n: Js, r: Reading): Node => {
    if (n.label) r.refuse(n);
    return { type: "ExprStmt", expr: { type: "Ident", name: word, at: n.start } };
};

/** Each acorn node kind the dialect reads, and the node it becomes. A kind not here is refused. */
export const CONVERT: Readonly<Record<string, (n: Js, r: Reading) => Node>> = {   // state: fixed
    Program: (n, r) => ({ type: "Program", body: r.statements(n.body, []) }),
    BlockStatement: (n, r) => ({ type: "Block", body: r.statements(n.body) }),
    ExpressionStatement: (n, r) => ({ type: "ExprStmt", expr: r.node(n.expression) }),
    IfStatement: (n, r) => ({ type: "If", test: r.node(n.test), cons: r.statement(n.consequent), alt: n.alternate ? r.statement(n.alternate) : null }),
    // `for (const x of iterable)` ONLY: it is as terminating as a spread, since no infinite iterable is reachable (no
    // generator, and `Symbol` is not in scope). `for…in` (a prototype-chain read) is refused.
    ForOfStatement: (n, r) => {
        if (n.await) throw new NotInDialect("`for await` is not supported", { name: "for" });
        if (n.left.type !== "VariableDeclaration") throw new NotInDialect("`for…of` must declare its name: write `for (const x of iterable)`", { name: "for" });
        const id = n.left.declarations[0].id, kind = r.kind(n.left);
        const bound = id.type === "Identifier" ? { name: r.binding(id) } : { pattern: r.pattern(id) };
        // The iterable is read where the loop's own names do not exist yet; the body is read where they do.
        const names = boundNames(id).map((name) => [name, n.right.end] as const);
        return r.within(names, () => ({ type: "ForOf", kind, ...bound, iter: r.node(n.right), body: r.statement(n.body) }));
    },
    // `for (init; test; update)`: as bounded as `while`, each turn spending steps. `turns` are the names every turn gets its own copy of.
    ForStatement: (n, r) => {
        const declares = n.init?.type === "VariableDeclaration";
        const names = declares ? n.init.declarations.flatMap((d: Js) => boundNames(d.id).map((name) => [name, d.end] as const)) : [];
        // Each carries its line, so what throws there after a turn is not placed on the body's last line.
        const head = (e: Js): Node => ({ ...r.node(e), ln: e.loc.start.line });
        return r.within(names, () => loopWithoutExit({
            type: "For", init: !n.init ? [] : declares ? r.declarators(n.init) : [r.node(n.init)],
            turns: declares && n.init.kind === "let" ? names.map(([name]: readonly [string, number]) => name) : [],
            test: n.test ? head(n.test) : { type: "Lit", value: true }, update: n.update ? head(n.update) : null, body: r.statement(n.body),
        }));
    },
    ForInStatement: () => { throw new NotInDialect("`for…in` is not supported — use `for (const x of Object.keys(o))` or `.map`", { name: "in" }); },
    WhileStatement: (n, r) => loopWithoutExit({ type: "While", test: r.node(n.test), body: r.statement(n.body) }),
    DoWhileStatement: (n, r) => { const body = r.statement(n.body); return loopWithoutExit({ type: "DoWhile", test: r.node(n.test), body }); },
    // `statements` and a `for` read one where it declares something; what is left is the single statement of an `if` or a loop, a `var`.
    VariableDeclaration: (n, r) => { r.kind(n); return r.refuse(n); },
    ReturnStatement: (n, r) => ({ type: "Return", arg: n.argument ? r.node(n.argument) : { type: "Lit", value: undefined } }),
    // One scope for all its cases, so a name declared directly in a case that is skipped would exist without a value, which
    // JavaScript refuses to read and the evaluator would look for further out: such a declaration asks, and in braces it is read.
    SwitchStatement: (n, r) => {
        if (n.cases.some((c: Js) => c.consequent.some((s: Js) => s.type === "VariableDeclaration" || s.type === "FunctionDeclaration")))
            throw new NotInDialect("a declaration directly in a `case` is not supported: put the case in braces, `case 1: { const x = …; break; }`", { name: "case" });
        return {
            type: "Switch", value: r.node(n.discriminant),
            cases: n.cases.map((c: Js) => ({ test: c.test ? { ...r.node(c.test), ln: c.test.loc.start.line } : null, body: c.consequent.map((s: Js) => r.statement(s)) })),
        };
    },
    ThrowStatement: unreached("throw"),
    // acorn has already refused one outside a loop or a `switch`; `LabeledStatement` refuses the label a labelled one would name.
    BreakStatement: (n, r) => n.label ? r.refuse(n) : { type: "Break" },
    ContinueStatement: (n, r) => n.label ? r.refuse(n) : { type: "Continue" },
    // The evaluator never lets a catch swallow a NotInDialect or a Denied, so `try { <denied op> } catch {}` hides nothing.
    TryStatement: (n, r) => {
        const block = r.node(n.block);
        let param: string | null = null, handler: Node | null = null;
        if (n.handler) {
            if (n.handler.param) { if (n.handler.param.type !== "Identifier") throw new NotInDialect("`catch` takes a plain name: write `catch (e)`"); param = r.binding(n.handler.param); }
            handler = r.within(param === null ? [] : [[param, 0]], () => r.node(n.handler.body));
        }
        return { type: "Try", block, param, handler, finalizer: n.finalizer ? r.node(n.finalizer) : null };
    },
    LabeledStatement: () => { throw new NotInDialect("a label is not supported"); },
    // One directly in a function's body or the script's is `statements`'. In a block JavaScript also gives the name to the function
    // around the block, once the block runs, so it is refused where it is read. A policy's own declared function is `readPolicy`'s.
    FunctionDeclaration: (n, r) => {
        if (n.generator) throw new NotInDialect("a generator function is not supported", { name: "function" });
        throw new NotInDialect(r.policy ? "a function declaration is not supported: write `const f = (…) => …`" : "a function declaration inside a block is not supported: write `const f = (…) => …`", { name: "function" });
    },

    ParenthesizedExpression: (n, r) => r.node(n.expression),
    ChainExpression: (n, r) => r.node(n.expression),
    Identifier: (n, r) => n.name === "undefined" ? { type: "Lit", value: undefined } : r.name(n),
    // A name the environment does not have: refused when it is reached.
    ThisExpression: (n) => ({ type: "Ident", name: "this", at: n.start }),
    Literal: (n) => {
        if (n.regex) return { type: "Regex", pattern: n.regex.pattern, flags: n.regex.flags };
        if (n.bigint !== undefined && n.bigint !== null) throw new NotInDialect("a BigInt is not supported");
        // Legacy octal (`"\\1"`, `010`) means one thing here and is an error in a module or a class: refused in both.
        if (typeof n.value === "string" ? /^(?:[^\\]|\\[^0-9]|\\0(?![0-9]))*\\(?:[1-9]|0[0-9])/.test(n.raw) : typeof n.value === "number" && /^0[0-9]/.test(n.raw))
            throw new NotInDialect(typeof n.value === "string" ? "a legacy octal escape is not supported" : "a number with a leading zero is not supported");
        return { type: "Lit", value: n.value };
    },
    TemplateLiteral: (n, r) => ({ type: "Template", quasis: n.quasis.map((q: Js) => q.value.cooked), exprs: n.expressions.map((e: Js) => r.node(e)) }),
    ArrayExpression: (n, r) => {
        if (n.elements.includes(null)) throw new NotInDialect("unexpected token ',': an array with an empty place is not supported", { name: "," });
        return { type: "Array", elements: r.args(n.elements) };
    },
    ObjectExpression: (n, r) => ({ type: "Object", props: n.properties.map((p: Js) => {
        if (p.type === "SpreadElement") return { spread: r.node(p.argument) };
        const k = p.key, key = k.type === "Identifier" ? k.name : k.type === "Literal" && (typeof k.value === "string" || typeof k.value === "number") ? String(k.value) : null;
        // A method, a getter or a setter.
        if (p.method || p.kind !== "init") throw new NotInDialect("expected '}': a method, a getter or a setter in an object is not supported; write `name: () => …`");
        // A number is a key only as plain digits: `{ 1e3: x }` names "1000", which nobody reading it sees.
        if (key === null || p.computed || typeof k.value === "number" && !/^(?:0|[1-9]\d*)(?:\.\d*)?$/.test(k.raw)) throw new NotInDialect("an object key must be a name, a string or plain decimal digits; for a computed key write `o[k] = v` after the object is made");
        // `{ __proto__: x }` sets the new object's PROTOTYPE to x, so reads through it reach a value the script did not
        // build; reading `__proto__` is denied, so is writing it here, in every spelling.
        if (key === "__proto__") throw new NotInDialect("a `__proto__` key: it sets the object's prototype", { name: "__proto__" });
        return { key, value: r.node(p.value) };
    }) }),
    ArrowFunctionExpression: (n, r) => r.fn(n),
    FunctionExpression: (n, r) => r.fn(n),
    MemberExpression: (n, r) => {
        if (n.object.type === "Super" || n.property.type === "PrivateIdentifier") r.refuse(n);
        const obj = r.head(n.object);
        if (n.computed) return { type: "Member", obj, prop: r.node(n.property), computed: true, optional: n.optional, at: r.after(n.object.end, tokTypes.bracketL) };
        return { type: "Member", obj, prop: n.property.name, computed: false, optional: n.optional, at: n.property.start };
    },
    CallExpression: (n, r) => {
        if (n.callee.type === "Super") r.refuse(n);
        return { type: "Call", callee: r.head(n.callee), args: r.args(n.arguments), optional: n.optional, at: r.after(n.callee.end, tokTypes.parenL) };
    },
    // A bare constructor name only; the evaluator allowlists it to pure builtins.
    NewExpression: (n, r) => {
        if (n.callee.type !== "Identifier") throw new NotInDialect("new expects a constructor name");
        const node: Node = { type: "New", ctor: n.callee.name, args: r.args(n.arguments) };
        // The evaluator builds the builtin of that name, so it refuses one the script binds.
        return r.binds(n.callee.name) ? { ...node, own: true } : node;
    },
    AwaitExpression: (n, r) => ({ type: "Await", arg: r.node(n.argument) }),
    UnaryExpression: (n, r) => {
        // `delete rows`: a name an earlier exec left, and nothing else. A member (`delete o.k`, `delete rows[0]`) is refused
        // here, whatever object it is on, so the evaluator never meets a delete that could touch one.
        if (n.operator === "delete") {
            const arg = r.node(n.argument);
            if (arg.type !== "Ident" || arg.early) throw new NotInDialect("delete drops only a name an earlier exec left", { name: "delete" });
            return { type: "DeleteName", name: arg.name };
        }
        return UNARY.has(n.operator) ? { type: "Unary", op: n.operator, arg: r.node(n.argument) } : r.refuse(n);
    },
    BinaryExpression: (n, r) => {
        if (n.operator === "in") throw new NotInDialect("'in' is not available; read the field itself, or compare it with `undefined` on an object whose keys you know", { name: "in" });
        if (n.operator === "instanceof") throw new NotInDialect("'instanceof' is not available; use Array.isArray or typeof", { name: "instanceof" });
        if (!BINARY.has(n.operator)) r.refuse(n, n.operator);
        return { type: "Binary", op: n.operator, left: r.node(n.left), right: r.node(n.right) };
    },
    LogicalExpression: (n, r) => ({ type: "Logical", op: n.operator, left: r.node(n.left), right: r.node(n.right) }),
    ConditionalExpression: (n, r) => ({ type: "Cond", cond: r.node(n.test), cons: r.node(n.consequent), alt: r.node(n.alternate) }),
    // The EVALUATOR mediates the target: a member of a container the script built, or a bare name the script declared.
    AssignmentExpression: (n, r) => {
        if (!Object.hasOwn(ASSIGN, n.operator)) r.refuse(n, n.operator);
        if (n.left.type === "ArrayPattern" || n.left.type === "ObjectPattern") throw new NotInDialect("assignment is allowed only to a name you declared, or to a property of an object/array you built (o[k] = v)");
        return { type: "Assign", op: ASSIGN[n.operator], target: r.node(n.left), value: r.node(n.right) };
    },
    SequenceExpression: () => { throw new NotInDialect("the comma operator is not supported", { name: "," }); },
    TaggedTemplateExpression: () => { throw new NotInDialect("a tagged template is not supported"); },
    UpdateExpression: (n, r) => ({ type: "Update", op: n.operator === "++" ? "+" : "-", arg: r.node(n.argument), prefix: n.prefix }),
};

/** Characters a reader cannot see or that would change how the line around them is drawn: shown as their escape. */
const UNSEEN = /^[\p{C}\p{Z}\p{M}]$/u;

const tooDeep = (): NotInDialect => new NotInDialect("the script nests too deeply");

/** Why JavaScript refuses the source, and the line. The text quotes at most ONE character of the source, the one acorn
 *  stopped at: every other acorn message that would quote a name or a pattern is replaced by a fixed one. */
function notJavaScript(e: SyntaxError & { pos?: number; loc?: { line: number } }, src: string): NotInDialect {
    if (e.message.startsWith("Not enough stack space")) return tooDeep();
    const why = e.message.replace(/ \(\d+:\d+\)$/, ""), code = src.codePointAt(e.pos ?? src.length);
    const char = code === undefined ? "" : String.fromCodePoint(code);
    const text = /^Unexpected (token|character)/.test(why) ? code === undefined ? "the script ends too early" : `unexpected '${UNSEEN.test(char) ? `\\u{${code.toString(16)}}` : char}'`
        : why.endsWith("has already been declared") ? "a name is declared twice"
            : why.startsWith("Invalid regular expression") ? "a regular expression is not valid"
                : /['"`]/.test(why) ? "it does not parse" : why[0].toLowerCase() + why.slice(1);
    return new NotInDialect(`not JavaScript: ${text} (line ${e.loc?.line ?? 1})`);
}

/**
 * Read a script as JavaScript and give the dialect's tree of it.
 * @param src the script's source, its pointers already expanded
 * @returns the `Program` node
 * @throws NotInDialect for a source JavaScript refuses and for a construct the dialect does not have
 */
export function readScript(src: string): Node {
    return read(src, (r, ast) => r.node(ast));
}

/** What may stand before a policy's function: `const` declarations and nothing else. */
export const onlyConsts = (before: Node[]): boolean => before.every((s) => s.type === "VarDecl" && s.kind === "const");

/**
 * Read a policy's source: a script, or `const` declarations and then one function declaration, which is the policy's
 * function (`const hosts = […]; function when(c) { … }`).
 * @throws NotInDialect as `readScript` does
 */
export function readPolicy(src: string): Node {
    return read(src, (r, ast) => {
        const last = ast.body.at(-1);
        if (last?.type !== "FunctionDeclaration") return r.node(ast);
        const asValue = { ...last, type: "ExpressionStatement", expression: { ...last, type: "FunctionExpression" } };
        const program = r.node({ ...ast, body: [...ast.body.slice(0, -1), asValue] });
        return onlyConsts(program.body.slice(0, -1)) ? program : r.node(ast);
    }, true);
}

/** Parse `src` and convert its tree, with every way of failing turned into the dialect's own refusal. */
function read(src: string, convert: (r: Reading, ast: Js) => Node, policy = false): Node {
    const r = new Reading(src, policy);
    // The engine runs the text inside a function's body, where a hashbang line is a syntax error.
    if (src.startsWith("#!")) throw new NotInDialect("not JavaScript: unexpected '#' (line 1)");
    // Where `<!--` and `-->` open a comment depends on what the text is wrapped in, which the reader does not know.
    let htmlComment = false;
    const options: Options = { ...EXEC_PARSE, locations: true, preserveParens: true, onToken: r.tokens,
        onComment: (_block, _text, start) => { if (src.startsWith("<!--", start) || src.startsWith("-->", start)) htmlComment = true; } };
    // Nesting deep enough to exhaust the stack is outside the dialect, so it asks like any other refusal; a bare
    // RangeError would be answered as the script's own error (sw-readonly.ts treats only NotInDialect/Denied as refused).
    try {
        let ast: AnyNode;
        try { ast = ScriptParser.parse(src, options); }
        catch (e) { if (e instanceof SyntaxError) throw notJavaScript(e, src); throw e; }
        if (htmlComment) throw new NotInDialect("an HTML-like comment (`<!--`, `-->`) is not supported");
        return convert(r, ast);
    } catch (e) {
        if (e instanceof RangeError) throw tooDeep();
        throw e;
    }
}
