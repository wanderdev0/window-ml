// readonly-reader.test.mjs — the read-only dialect reads a script as JavaScript does, or the script asks
// (src/readonly-exec/read-script.ts). V8 is the judge: hand-written shapes, and generated scripts respaced at their borders.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { dialectAnswer, disagreement, generatedScript, v8Answer } from "./dialect-scripts.mjs";

const { CONVERT, readPolicy, readScript } = await import("../src/readonly-exec/read-script.ts");
const { Denied, evalPolicy, evalReadonly, NotInDialect, ResourceStop } = await import("../src/readonly-exec.ts");
const { takeCopy } = await import("../src/readonly-exec/name-copy.ts");
const { EXEC_PARSE, pointerParser, ScriptParser } = await import("../src/pointers/pointer-macro.ts");
const root = new URL("..", import.meta.url);
const json = (path) => JSON.parse(fs.readFileSync(new URL(path, root), "utf8"));

/** Each script answers as V8 does or asks; `least` of them have to answer, so the row cannot pass by refusing. */
async function agree(scripts, least) {
    let answered = 0;
    for (const src of scripts) {
        assert.equal(await disagreement(src), null);
        if ((await dialectAnswer(src)).asks === undefined) answered++;
    }
    assert.ok(answered >= least, `${answered} of ${scripts.length} answered`);
}

// --- the grammar's whitelist: every node kind acorn can make is converted or refused by name ---

/** Read only as a part of the node that holds it (a pattern, a property, a catch clause), never on its own. */
const PARTS = ["ArrayPattern", "AssignmentPattern", "CatchClause", "ObjectPattern", "Property", "RestElement", "SpreadElement", "TemplateElement", "VariableDeclarator"];
/** Outside the dialect: a script holding one asks. */
const REFUSED = [
    "ClassBody", "ClassDeclaration", "ClassExpression", "DebuggerStatement", "EmptyStatement", "ExportAllDeclaration", "ExportDefaultDeclaration",
    "ExportNamedDeclaration", "ExportSpecifier", "ImportAttribute", "ImportDeclaration", "ImportDefaultSpecifier", "ImportExpression",
    "ImportNamespaceSpecifier", "ImportSpecifier", "MetaProperty", "MethodDefinition", "PrivateIdentifier", "PropertyDefinition",
    "StaticBlock", "Super", "SwitchCase", "SwitchStatement", "WithStatement", "YieldExpression",
];

test("every node kind the installed acorn can make is converted, a part of one that is, or refused", () => {
    const source = fs.readFileSync(new URL("node_modules/acorn/dist/acorn.mjs", root), "utf8");
    const made = new Set([...source.matchAll(/\bfinishNode(?:At)?\(([^;]*)/g)].flatMap((m) => m[1].match(/"[A-Z][A-Za-z]+"/g) ?? []).map((s) => s.slice(1, -1)));
    assert.ok(made.size > 60, `${made.size} kinds found`);
    assert.deepEqual([...made].sort(), [...new Set([...Object.keys(CONVERT), ...PARTS, ...REFUSED])].sort());
});

test("a script holding a refused kind asks", async () => {
    const scripts = {
        ClassDeclaration: "class A {}", ClassExpression: "return (class {})", DebuggerStatement: "debugger", EmptyStatement: ";;", ImportExpression: "return import('x')",
        LabeledStatement: "l: for (const x of [1]) { }", MetaProperty: "return (function () { return new.target })()", PrivateIdentifier: "class A { #a; b() { return #a in this } }",
        SequenceExpression: "return (1, 2)", SwitchStatement: "switch (1) { case 1: }", TaggedTemplateExpression: "return String.raw`a`", WithStatement: "with ({}) {}",
        YieldExpression: "return (function* () { yield 1 })", Super: "return ({ a() { return super.b } })", ExportNamedDeclaration: "export const a = 1", ImportDeclaration: "import a from 'a'",
    };
    for (const [kind, src] of Object.entries(scripts)) assert.throws(() => readScript(src), NotInDialect, kind);
});

test("acorn's version is one exact release, and its options are the pointer macro's", () => {
    const { version } = json("node_modules/acorn/package.json");
    assert.equal(json("package.json").dependencies?.acorn ?? json("package.json").devDependencies?.acorn, version);
    // What the macro accepts and refuses, the reader accepts and refuses.
    for (const src of ["await 1", "return 1", "const f = async () => { await 1 }", "super.x", "a?.b", "x ??= 1", "import.meta", "await = 1", "const a = 1, a = 2", "yield = 1"]) {
        let macro = true, reader = true;
        try { pointerParser().parse(src, EXEC_PARSE); } catch { macro = false; }
        try { readScript(src); } catch (e) { reader = !/^not JavaScript/.test(e.message); }
        assert.equal(reader, macro, src);
    }
});

// --- V8's answer, or a question ---

test("literals, comments and line ends are read as V8 reads them", () => agree([
    String.raw`return "\u00e9"`, String.raw`return "\x41"`, "return \"a\\\nb\"", String.raw`return "\0".length + "\b".charCodeAt(0)`, "return `\\u00e9`", "return 0x10", "return 1e3", "return 1_000",
    "return 0b11", "return .5", "return 010", "return 1.5.toFixed(0)", "return `a\\`b`", "return \"a\nb\"", "return ({ 1e3: 1 })[1000]",
    "const o = { n: 0 }; // c\ro.n = 5\nreturn o.n", "const o = { n: 0 }; // c\u2028o.n = 5\nreturn o.n",
    "let n = 0; const s = `${ n /* } ${ n = 5 } */ }`; return [n, s]",
    "let n = 0; const f = function (s) { n = 1; return 3 }\n`x`\nreturn n", "let n = 0; function f() { n = 5 }\n(1); return n", "let a = 1; let b = 1; a\n++b\nreturn a * 10 + b",
    "if (true) const x = 1; return 2", "const f = () => await 5; return f()", "return [1,,2].length", "return ({ \"a-b\": 1 })[\"a-b\"]", "const a = 1; const a = 2; return a",
    "const async = 1; return async", "return { a: 1 }.a", "let a = 1, b", "return 1n", "return 3in[1]",
], 19));

test("a slash divides after a value and starts a regex elsewhere", () => agree([
    "const o = { in: 64, throw: 4 }; return o.in / 8 / 2", "const o = { in: 64 }; return o?.in / 8 / 2", "const o = { throw: 4 }; return o.throw / 2", "let a = 8; a++ / 2; return a",
    "const o = { in: 64 }; let r = 0; r = o?.in\n/8/2; return r", "let r = 1; r = async function () { }\n/2/1; return r", "return (8) / 2 / 2", "return [8][0] / 2 / 2", "return /[/]/.test(\"/\")",
    "if (true) /a/.test(\"a\"); return 1", "return ((x) => { return x })(8) / 2 / 2", "const typeof1 = 8; return typeof1 / 2 / 2", "return typeof /a/", "let r = 0; { r = 1 } /a/.test(\"a\"); return r",
    "return 1 / /a/.source.length", "return `${8 / 2}/` + 1",
], 12));

test("a `/` after `?.in` and after an anonymous async function divides: the reader answers, it does not ask", async () => {
    for (const nl of [" ", "\n", "\r\n", " // c\n"]) for (const src of [
        `const o = { in: 64 }; return o?.in${nl}/ 8 / 2`, `const o = { in: 64 }; let s = 0; s = o?.in${nl}/ 8 / " / ".length; return s`,
        `let r = 1; r = async function () { }${nl}/ 2 / 1; return r`, `const f = [async function () { }${nl}/ 2 / 1]; return f`,
    ]) {
        assert.equal((await dialectAnswer(src)).asks, undefined, src);
        assert.equal(await disagreement(src), null);
    }
});

test("a pointer the macro left as written is refused in every place a name can stand", () => {
    const places = ["return P", "P", "P(1)", "f(P)", "P.a", "P[0]", "xs[P]", "o?.[P]", "return `a${P}b`", "return { P: 1 }", "return { [P]: 1 }", "return { a: P }", "return { P }", "return (x = P) => x",
        "return (P) => 1", "const P = 1", "const [P] = xs", "const { P } = o", "const a = P", "a = P", "P = 1", "P++", "!P", "typeof P", "delete P", "new P()", "await P", "a.P", "for (const x of P) { }",
        "for (const P of xs) { }", "try { } catch (P) { }", "if (P) { }", "return [...P]", "a / P / 2", "function P() { }"];
    for (const at of places) for (const ref of ["@tool:abc1234", "@tool:python_exec", '@tool:"a label"']) {
        const src = at.replace("P", () => ref);
        assert.throws(() => readScript(src), (e) => e instanceof NotInDialect && /^not JavaScript: unexpected '@' \(line 1\)$/.test(e.message), src);
        assert.throws(() => ScriptParser.parse(src, EXEC_PARSE), SyntaxError, "the parser the macro and the reader share knows no pointer");
    }
    assert.equal(evalPolicy("(c) => c.tool === @tool:abc1234", { tool: "x" }, "deny").broken !== undefined, true, "nor does a policy hold one");
});

/** Where JavaScript ends a statement at a line break: each keeps its answer with every kind of line end. */
test("a line break ends a statement where JavaScript ends it", async () => {
    const scripts = [];
    for (const nl of ["\n", "\r", "\r\n", "\u2028", "\u2029", "/*\n*/", " // c\n", " // c\r"]) scripts.push(
        `const f = () => { return${nl}5 }; return f()`, `let a = 1, b = 2; return a`, `let a = 1; let b = 5; a${nl}++b${nl}return [a, b]`, `let a = 1; let b = 5; a${nl}--b${nl}return [a, b]`,
        `let n = 0; if (false) return${nl}n = 1; return n`, `let n = 0; for (const x of [1, 2]) { if (x > 0) continue${nl}n = 1 } return n`, `let n = 0; while (n < 3) { n++; if (n > 1) break${nl}n = 9 } return n`,
        `throw${nl}1`, `let a = 1${nl}let b = 2${nl}return a + b`, `let a = 1${nl}+ 2${nl}return a`, `const a = [1, 2]${nl}[0]${nl}return a`, `const a = (x) => x${nl}(5)${nl}return typeof a`, `const a = 1${nl}/* c */ return a`,
        `const a = async${nl}function f() { return 1 }`, `do { } while (false)${nl}return 4`, `do { } while (false) return 4`, `let x = 3; if (x) { } else${nl}x = 4; return x`, `const f = (x)${nl}=> x; return f(1)`,
    );
    await agree(scripts, 70);
});

test("a script that ends a line in every ordinary way reads the same with and without its semicolons", async () => {
    const lines = ["const xs = [3, 1, 2]", "let n = 0", "for (const x of xs) n += x", "if (n > 5) n++", "else n--", "const o = { n, big: n > 5 }", "o.n = o.n * 2", "const f = (x) => x + 1", "const re = /a\\/b/g", "n = f(n) / 2", "return [n, o, re.source]"];
    const want = await v8Answer(lines.join(";\n"));
    for (const nl of ["\n", ";\n", " // note\n", ";\r\n", "\u2028"]) assert.deepEqual(await dialectAnswer(lines.join(nl)), want);
});

test("generated scripts, respaced at their token borders", async () => {
    let answered = 0;
    for (let seed = 0; seed < 6000; seed++) {
        const src = generatedScript(seed);
        assert.equal(await disagreement(src), null, `seed ${seed}`);
        if ((await dialectAnswer(src)).asks === undefined) answered++;
    }
    assert.ok(answered > 1500, `${answered} answered`);
});

// --- statements the dialect lacks: one refused statement under its condition ---

const LACKING = ["throw f(1)", "throw new Error(f(1))", "switch (f(1)) { case 1: f(1) }", "with (f(1)) f(1)", "debugger", "class A { a = f(1) }", "function* g() { f(1) }", "l: f(1)", "break l", "yield f(1)"];
const UNDER = [(s) => `if (false) ${s}`, (s) => `if (true) n = n; else ${s}`, (s) => `for (const x of []) ${s}`, (s) => `while (n > 9) ${s}`, (s) => `if (false) { ${s} }`, (s) => `const g = () => { ${s} }`];

test("a statement the dialect lacks never leaves a second statement outside its condition", async () => {
    for (const statement of LACKING) for (const under of UNDER) for (const end of [";", "\n"]) {
        const src = `let n = 0; const f = (x) => { n = n + x; return n }; ${under(statement)}${end}return n`;
        assert.equal(await disagreement(src), null);
        const d = await dialectAnswer(src);
        assert.ok(d.asks !== undefined || d.value === "0", `${src}: ${JSON.stringify(d)}`);
    }
});

test("a throw that is not reached stops nothing; one that is asks, and its expression is not run", async () => {
    assert.deepEqual(await dialectAnswer("const t = [1]; if (!t) throw new Error(\"no\"); return t.length"), { value: "1" });
    assert.deepEqual(await dialectAnswer("let n = 0; const f = () => { n = 1 }; try { throw f() } catch (e) { return n } return n"), { asks: "'throw' is not available" });
    assert.deepEqual(await dialectAnswer("const o = { throw: 1 }; return o.throw"), { value: "1" });
});

test("a throw reached after a host read asks with no value and no printed line, and its expression reads and calls nothing", async () => {
    let reads = 0, late = 0;
    const page = { get title() { reads++; return "T" }, get cookie() { late++; return "c" }, querySelector() { late++; return null } };
    const run = (src) => evalReadonly(src, page, {}).then((v) => ({ v }), (e) => ({ e }));
    assert.equal((await run("return document.title")).v.value, "T", "control: the page is read");
    for (const [word, src] of [
        ["throw", "const t = document.title; console.log(t); throw document.querySelector(\"a\")"], ["throw", "const t = document.title; console.log(t); throw document.cookie"],
        ["throw", "const t = document.title; try { throw document.cookie } catch (e) { return t } finally { console.log(t) } return t"],
    ]) {
        reads = 0; late = 0;
        const { v, e } = await run(src);
        assert.equal(v, undefined, src);
        assert.ok(e instanceof Denied, `${src}: ${e}`);
        assert.equal(e.message, `'${word}' is not available`, src);
        assert.ok(!JSON.stringify({ ...e, stack: undefined }).includes('"T"'), "the refusal carries nothing the script read");
        assert.deepEqual([reads, late], [1, 0], src);
    }
});

// --- what a refusal says ---

test("a construct the dialect lacks is refused by a sentence that names it", () => {
    const FN = "a function declaration inside a block is not supported: write `const f = (…) => …`";
    for (const [src, text] of [
        ["{ function f() {} }", FN], ["{ async function f() {} }", FN], ["if (1) function f() {}", FN], ["for (const x of [1]) { function f() {} }", FN], ["try { function f() {} } catch (e) {}", FN],
        ["function* g() {}", "a generator function is not supported"], ["class A {}", "`class` is not supported"], ["switch (1) {}", "`switch` is not supported"],
        ["with ({}) {}", "`with` is not supported"], ["debugger", "`debugger` is not supported"], ["void 0", "`void` is not supported"], ["import('x')", "`import` is not supported"],
        ["(function (...a) {})", "a rest parameter is not supported; pass an array instead"], ["(...a) => a", "a rest parameter is not supported; pass an array instead"],
        ["(function (a = 1) {})", "a default parameter value is not supported; read the argument inside the body"], ["(function ([a]) {})", "a destructured parameter is supported only in an arrow function"],
        ["var a", "a declaration without a value is not supported: write `let x = undefined`"], ["var a = 1, b", "a declaration without a value is not supported: write `let x = undefined`"],
        ["let x = 0; for (x of [1]) x", "`for…of` must declare its name: write `for (const x of iterable)`"], ["for (var i = 0; i < 1; i++) i", "a `var` inside a block or a loop is not supported: write `let` or `const`"],
        ["[1, , 2]", "unexpected token ',': an array with an empty place is not supported"], ["try {} catch ({ a }) {}", "`catch` takes a plain name: write `catch (e)`"],
        ["({ a() {} })", "expected '}': a method, a getter or a setter in an object is not supported; write `name: () => …`"],
        ...["({ 1e3: 1 })", "({ ['a']: 1 })"].map((src) => [src, "an object key must be a name, a string or plain decimal digits; for a computed key write `o[k] = v` after the object is made"]),
    ]) assert.throws(() => readScript(src), (e) => { assert.ok(e instanceof NotInDialect, src); assert.equal(e.message, text, src); return true; });
    // Every text written in the reader is a sentence, not a bare word.
    const texts = [...fs.readFileSync(new URL("src/readonly-exec/read-script.ts", root), "utf8").matchAll(/new NotInDialect\((?:"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`)/g)].map((m) => m[1] ?? m[2]);
    assert.ok(texts.length > 25, String(texts.length));
    for (const t of texts) assert.ok(t.split(" ").length >= 3, `"${t}" says too little`);
});

test("a text that is not JavaScript is refused with one character of it at most, and the line", () => {
    for (const [src, text] of [
        ["const a = 1;\na €", "unexpected '€' (line 2)"], ["return 1 function", "unexpected 'f' (line 1)"], ["return (1", "the script ends too early (line 1)"],
        ["return \"a", "unterminated string constant (line 1)"], ["const secret = 1;\nconst secret = 2", "a name is declared twice (line 2)"], ["throw\n1", "illegal newline after throw (line 1)"],
        ["return /secret(/", "a regular expression is not valid (line 1)"], ["a \u200b", "unexpected '\\u{200b}' (line 1)"], ["a \u202e", "unexpected '\\u{202e}' (line 1)"], ["a \u0007", "unexpected '\\u{7}' (line 1)"],
        ["return 😀", "unexpected '😀' (line 1)"], ["#!x", "unexpected '#' (line 1)"],
        ["return a.#secret", "it does not parse (line 1)"], ["let enum = 1", "it does not parse (line 1)"],
    ]) {
        let message = "";
        try { readScript(src); } catch (e) { assert.ok(e instanceof NotInDialect, src); message = e.message; }
        assert.equal(message, `not JavaScript: ${text}`, src);
    }
});

test("a script too deep to read asks, and a loop with no exit is a resource stop", () => {
    for (const src of ["(".repeat(20000) + "1" + ")".repeat(20000), "[".repeat(20000), "!".repeat(20000) + "1", "1" + "+1".repeat(20000)])
        assert.throws(() => readScript(src), (e) => e instanceof NotInDialect && e.message === "the script nests too deeply");
    assert.throws(() => readScript("while (true) { continue }"), ResourceStop);
});

test("an HTML-like comment is refused wherever it stands, in a script and a policy; the same signs as operators are read", async () => {
    const text = "an HTML-like comment (`<!--`, `-->`) is not supported";
    for (const src of ["--> c\nreturn 1", " --> c\nreturn 1", "\ufeff--> c\nreturn 1", "/* c */ --> c\nreturn 1", "let n = 0;\n--> n = 1\nreturn n", "/* a\n */ --> c\nreturn 1", "let n = 0;\u2028--> c\nreturn n",
        "let b = 1; const a = 2; return a <!--b\n", "<!-- c\nreturn 1", "return `${1 <!-- c\n}`", "return 1\n<!--"])
        assert.throws(() => readScript(src), (e) => e instanceof NotInDialect && e.message === text, JSON.stringify(src));
    for (const src of ["(c) => true <!-- c", "--> c\n(c) => true", "(c) => { const b = 1;\n--> c\n return true; }"])
        assert.deepEqual(evalPolicy(src, { host: "a.example" }, "allow"), { decision: undefined, broken: `not allowed in a policy: ${text}` }, src);
    await agree(["let b = 1; const a = 2; return a < !--b", "let a = 3; const b = 1; return a-- > b", "let a = 3; const b = 1; return [a-->b, a]", "return \"<!-- a\\n--> b\"", "return `<!--${1}-->`", "/* <!-- */ return 1 // -->", "return /<!--|-->/.source"], 7);
});

// --- a name and its declaration ---

test("a name read in its own block before its declaration asks; an inner name of the same spelling is its own", async () => {
    for (const src of ["let v = 0; { const w = v; let v = 2; return w }", "let v = 0; { v = 5; let v = 2 } return v", "let v = 0; { let v = v; return v }", "let v = 0; { if (true) { return v } const v = 1 }",
        "const f = (x) => { const y = z; const z = x; return y }; return f(1)", "let x = [1]; for (const x of x) return x", "let v = 0; { return { v }; let v = 1 }", "let v = 0; { const [a, v] = [v, 1]; return a }"])
        assert.match((await dialectAnswer(src)).asks ?? "", /is used before its declaration$/, src);
    await agree(["let v = 0; { { let v = 1; v++ } let v = 2; return v }", "const g = () => v; const v = 2; return g()", "let v = 1; { const w = v; return w }", "let e = 1; { try { e } catch (v) { return v } let v = 2; return v }",
        "const xs = [1]; for (const x of xs) { const y = x; return y }", "const f = (v) => { { const w = v; return w } }; const v = 9; return f(1)", "let a = 1; { let b = a; let c = b; return c }"], 7);
});

/** The dialect's answer over names earlier execs left, as `[name, value]`. */
const over = async (src, ...left) => {
    const names = { given: new Map(left.map(([name, v]) => [name, { copy: takeCopy(v, 1000).copy, home: false, isConst: false }])), declared: [], deletes: [] };
    return (await evalReadonly(src, null, {}, undefined, { realm: "worker", names })).value;
};
const asksFor = async (src, text) => assert.match((await dialectAnswer(src)).asks ?? "", text, src);
/** A policy of this source is broken, for either effect. */
const breaks = (src, text, facts = { host: "a" }) => { for (const effect of ["allow", "deny"]) assert.match(evalPolicy(src, facts, effect).broken ?? "", text, src); };
const EARLY = /is used before its declaration$/;

test("a nested function that reads a name before its block declares it asks when an outer name has that spelling", async () => {
    for (const src of ["let v = 0; { const g = () => v; const r = g(); let v = 2; return r }", "let x = 1; { let x = (() => x)(); return x }", "let x = 1; { let y = [1].map(() => x); let x = 2; return y }",
        "const f = (x) => { { const g = () => x; const r = g(); const x = 2; return r } }; return f(1)", "let x = 1; { const g = () => { x = 5 }; g(); let x = 2 } return x", "let x = 1; { const g = () => { x++ }; g(); let x = 2 } return x",
        "let x = [1]; const r = []; for (const x of [2].map(() => x)) r.push(x); return r", "try { null.a() } catch (e) { { const g = () => e; const r = g(); const e = 1; return r } }"]) await asksFor(src, EARLY);
    // The reader does not know when the function is called, so a call after the declaration asks too.
    await asksFor("let v = 0; { const g = () => v; let v = 2; return g() }", EARLY);
    breaks("(c) => { const ok = true; { const f = () => ok; const v = f(); const ok = false; return v } }", EARLY);
    await asksFor("const f = () => x; try { f() } catch (e) { return e.message } const x = 1", EARLY);
    await assert.rejects(over("const f = () => x; try { f() } catch (e) { return e.message } const x = 1"), (e) => e instanceof NotInDialect && EARLY.test(e.message));
    breaks("(c) => { const f = () => x; try { f() } catch (e) { return true } const x = 1; return false }", EARLY);
    await agree(["const f = () => g(); const g = () => 1; return f()", "{ const f = () => g(); const g = () => 1; return f() }", "const fact = (n) => n < 2 ? 1 : n * fact(n - 1); return fact(5)", "const a = (n) => n ? b(n - 1) : 0; const b = (n) => n ? a(n - 1) : 1; return a(3)",
        "let v = 0; { let v = 2; const g = () => v; return g() }", "const f = () => { n++ }; let n = 1; f(); return n"], 6);
});

test("the same read asks when it finds the environment's name or an earlier exec's, and not the script's own", async () => {
    for (const src of ["const f = () => Math; const v = f(); const Math = 1; return !!v", "const f = () => Number(\"3\"); const v = f(); const Number = 1; return v", "const f = () => [1].map(String); const v = f(); const String = 1; return v"]) await asksFor(src, EARLY);
    breaks("(c) => { const f = () => Math; const v = !!f(); const Math = 1; return v }", EARLY);
    for (const src of ["const f = () => x; const r = f(); const x = 2; return r", "const f = () => { x = 5 }; f(); let x = 2; return x", "const f = () => { x++ }; f(); let x = 2; return x", "const r = x; const x = 2; return r"])
        await assert.rejects(over(src, ["x", 1]), (e) => e instanceof NotInDialect && EARLY.test(e.message), src);
    assert.equal(await over("const f = () => x; const x = 2; return f()", ["x", 1]), 2);
    assert.equal(await over("const f = () => x; return f()", ["x", 1]), 1);
});

// --- `var`, `using`, and a constructor's name ---

test("a `var` is read directly in a function's body or the script's, before anything reads it; anywhere else it asks", async () => {
    const text = /^a `var` inside a block or a loop is not supported/;
    for (const src of ["var x = 1; { var x = 2 } return x", "if (true) { var x = 2 } return x", "if (true) var x = 2; return x", "const f = (a) => { { var a = 2 } return a }; return f(1)", "let x = 1; const f = () => { for (var x of [7]) {} return x }; return f()",
        "for (var x of [1]) {} return x", "try { var a = 1 } catch (e) {} return a", "try { null.a() } catch (e) { var e = 1 } return 1", "let n = 0; while (n < 1) { n++; var b = n } return b", "for (const y of [1]) { var z = y } return z"]) await asksFor(src, text);
    for (const src of ["let x = 1; const f = () => { const y = x; var x = 2; return y }; return f()", "let x = 1; const f = () => { x = 5; var x = 2; return 0 }; f(); return x", "let x = 1; const f = () => { const g = () => x; const r = g(); var x = 2; return r }; return f()"]) await asksFor(src, EARLY);
    await asksFor("let x = 1; const f = () => { const y = x; if (false) { var x = 2 } return y }; return f()", text);
    breaks("(c) => { var ok = true; if (c.host === 'a') { var ok = false } return ok }", /a `var` inside a block/);
    await agree(["var a = 1; var a = 2; return a", "var a = 1; a++; return a", "const f = (a) => { var a = a + 1; return a }; return f(1)", "const f = (a) => { const g = () => a; const r = g(); var a = 3; return [r, g()] }; return f(1)",
        "const f = () => { var x = 2; return x }; return f()", "var x = 1; const f = () => { var x = 2; return x }; return [f(), x]", "var f = () => g(); var g = () => 1; return f()", "var [a, b] = [1, 2]; return a + b"], 8);
});

test("`using` and `await using` are refused in every position", async () => {
    for (const src of ["for (using x of [1, 2]) {} return 1", "for (await using x of [1, 2]) {} return 1", "for (using x of [null]) return 1", "{ using x = null; } return 1", "using x = null; return 1", "{ await using x = null; } return 1", "const f = () => { using x = null; return 1 }; return f()"])
        assert.ok((await dialectAnswer(src)).asks, src);
    breaks("(c) => { for (using x of [null]) {} return true }", /not allowed in a policy/);
});

test("`new X` asks when the script or an earlier exec declares X, whatever declares it", async () => {
    const text = /^new \w+\(\): '\w+' is a name you declared; rename it$/;
    for (const src of ["const Map = (x) => x; return new Map([[1, 2]]).size", "const f = (Map) => new Map([[1, 2]]).size; return f(1)", "const f = ({ Set }) => new Set([1]).size; return f({ Set: 1 })", "const f = ([Set]) => new Set([1]).size; return f([1])", "for (const Map of [1]) { return new Map().size }",
        "const s = new Set([1]); const Set = 2; return s.size", "const f = () => new Set([1]).size; const r = f(); const Set = 2; return r", "try { null.a() } catch (Set) { return new Set([1]).size }", "var Set = 1; return new Set([1]).size", "let Date = 1; { return new Date(0) }"]) await asksFor(src, text);
    await asksFor("return (function Date() { return new Date(0) })()", /^'Date' is not available$/);
    await asksFor("function Set() { return { size: 9 } } return new Set([1]).size", text);
    breaks("(c) => { const Map = (x) => x; return new Map([[1, 2]]).size === 1 }", /is a name you declared; rename it/);
    breaks("(Set) => new Set([1]).size === 1", /is a name you declared; rename it/);
    await assert.rejects(over("return new Map([[1, 2]]).size", ["Map", 1]), (e) => e instanceof NotInDialect && text.test(e.message));
    await agree(["{ const Set = 1 } return new Set([1]).size", "{ let v = 1 } const f = () => v; const v = 2; return f()", "const f = (Set) => Set; return new Set([f(1)]).size", "return new Map([[1, 2]]).size"], 4);
});

test("a function expression whose body reads, deletes or constructs its own name asks, and an earlier exec's name of that spelling stays", async () => {
    for (const src of ["let g = 1; const f = function g() { return typeof g }; return f()", "const f = function g() { return g }; return f()", "const f = function g() { g = 1; return 1 }; return f()"]) await asksFor(src, /^'g' is not available$/);
    const names = { given: new Map([["g", { copy: takeCopy(1, 1000).copy, home: false, isConst: false }]]), declared: [], deletes: ["g"] };
    await assert.rejects(evalReadonly("const f = function g() { delete g; return 1 }; return f()", null, {}, undefined, { realm: "worker", names }), (e) => e instanceof NotInDialect && e.message === "'g' is not available");
    assert.equal(names.left, undefined, "refused where it is read, so nothing is deleted");
    await agree(["const f = function g(n) { return n + 1 }; return f(1)"], 1);
});

test("a nested `delete` of a name the script declares later asks, and deletes no earlier exec's name", async () => {
    const names = { given: new Map([["g", { copy: takeCopy(1, 1000).copy, home: false, isConst: false }]]), declared: [], deletes: ["g"] };
    await assert.rejects(evalReadonly("const f = () => delete g; const r = f(); const g = 1; return r", null, {}, undefined, { realm: "worker", names }), (e) => e instanceof NotInDialect && e.message === "delete drops only a name an earlier exec left");
    assert.equal(names.left, undefined);
});

test("`for await` asks", () => asksFor("for await (const x of [1]) return x", /^`for await` is not supported$/));

test("a generator function asks, as a value and as a declaration", async () => {
    for (const src of ["const f = function* () { return 1 }; return typeof f()", "function* f() {} return 1"]) await asksFor(src, /^a generator function is not supported$/);
});

test("a getter, a setter or a method in an object asks", async () => {
    for (const src of ["return ({ get a() { return 1 } }).a", "const o = { set a(v) {} }; return typeof o.a", "return ({ a() { return 1 } }).a()"]) await asksFor(src, /a method, a getter or a setter in an object is not supported/);
});

test("a read of `arguments` asks, whether or not a name of that spelling is bound", async () => {
    for (const src of ["let arguments = 1; return (function () { return arguments })()", "let arguments = 1; const f = function (a) { return arguments.length }; return f(1, 2)", "return (function () { return arguments[0] })(1)", "return (function () { return { arguments } })(1)"])
        await asksFor(src, /^'arguments' is not available/);
    await assert.rejects(over("return (function () { return arguments })()", ["arguments", 1]), NotInDialect);
    breaks("(c) => { let arguments = 1; return (function () { return arguments === 1 })() }", /'arguments' is not available/);
});

test("an object's number key is plain decimal digits: a leading zero asks", async () => {
    for (const src of ["return { 010: 1 }", "return { 00: 1 }", "return { 09: 1 }"]) assert.ok((await dialectAnswer(src)).asks, src);
    await agree(["return { 0: 1, 10: 2, 1.5: 3, 0.5: 4 }"], 1);
});

test("a member read of null or undefined: a survey reads undefined, a policy breaks as JavaScript does", async () => {
    // pin: the known difference of docs/dev/readonly-exec.md, "The reader".
    for (const src of ["const a = null; return (a?.b).c", "const a = { b: null }; return a?.b.c"]) {
        assert.deepEqual(await dialectAnswer(src), { value: "undefined" }, src);
        assert.match((await v8Answer(src)).threw, /Cannot read properties of/, src);
    }
    breaks("(c) => { const a = null; return (a?.b).c === undefined }", /undefined/);
    breaks("(c) => { const a = { b: null }; return a?.b.c === undefined }", /null/);
});

// --- a compound assignment ---

test("a compound assignment reads its left side before the right side runs, and evaluates its object and key once", async () => {
    await agree(["let a = 1; a += a++; return a", "let a = 1; a -= (a = 5); return a", "let total = 1; const step = () => { total = total * 10; return 2 }; total += step(); return total",
        "let o = { n: 1 }; o.n += (o.n = 5); return o.n", "let xs = [1, 2]; let i = 0; xs[i++] += (xs[0] = 9); return [xs, i]", "let k = 0; const o = { a0: 1 }; o[\"a\" + k++] *= k + 4; return [o, k]",
        "let log = []; const o = { n: 1 }; const at = (s, v) => { log.push(s); return v }; at(\"obj\", o)[at(\"key\", \"n\")] += at(\"value\", 1); return [log, o]"], 7);
    for (const op of ["||=", "&&=", "??="]) assert.equal((await dialectAnswer(`let a = 1; a ${op} 2; return a`)).asks, `unexpected token '${op}'`);
});

// --- function declarations in a script ---

test("a declared function is called before, after and inside its declaration, as V8 calls it", async () => {
    const answered = [
        "function f(n) { return n + 1 } return f(1)", "return f(1); function f(n) { return n + 1 }", "const r = f(2); const k = 1; function f(n) { return n * 2 } return r",
        "function fact(n) { return n < 2 ? 1 : n * fact(n - 1) } return fact(6)", "function even(n) { return n === 0 ? true : odd(n - 1) } function odd(n) { return n === 0 ? false : even(n - 1) } return [even(4), odd(4)]",
        "function f() { return 1 } function f() { return 2 } return f()", "const a = f(); function f() { return 1 } const b = f(); function f() { return 2 } return [a, b]",
        "function f() { return 1 } f = () => 2; return f()", "function f() { f = 3; return 1 } const a = f(); return [a, f]", "var f = 1; function f() { return 2 } return f", "function f() { return 2 } var f = 1; return f", "const r = f(); var f = 1; function f() { return 2 } return [r, f]",
        "function outer(f) { return typeof f; function f() {} } return outer(1)", "function outer(n) { return inner(n); function inner(m) { return m + n } } return outer(2)", "const g = () => { return h(); function h() { return 5 } }; return g()",
        "const k = 3; function f() { return k } return f()", "const g = () => { const a = 1; function f() { return a } return f() }; return g()", "function f() { const k = 2; return k } const k = 1; return f() + k", "function f(k) { return k } const k = 1; return f(4) + k",
        "return [3, 1, 2].map(f); function f(x) { return x * 2 }", "function f(a, b) { return [a, b] } return f(1)", "function f() {} return typeof f() + typeof f", "async function f(x) { return x + 1 } return await f(7)",
        "function Number(x) { return 9 } return Number('1')", "function Math() { return 1 } return Math()", "const x = 1; return f(); function f() { return g() } function g() { return x }", "return (function () { return f(); function f() { return 1 } })()",
        "if (true) { return f() } function f() { return 'late' }", "function f(n) { if (n > 0) { return n } return -n } return [f(2), f(-2)]",
    ];
    await agree(answered, answered.length);
});

test("a declared function that runs before a name outside it exists asks, and never reads the environment's or an earlier exec's of that spelling", async () => {
    const early = ["f(); const a = 1; function f() { return a }", "const r = f(); const a = 1; function f() { return a } return r", "const r = f(); const Math = 1; return typeof r; function f() { return Math }", "const a = 1; function f() { return b } const r = f(); const b = 2; return r",
        "f(); let a = 1; function f() { a = 2 } return a", "return g(); function g() { const r = h(); const b = 1; return r; function h() { return b } }", "const r = f(); const JSON = 2; function f() { const g = () => JSON; return g() } return r",
        "let k = 1; const h = () => { const r = f(); let k = 2; function f() { return g(); function g() { return k } } return r }; return h()"];
    for (const src of early) await asksFor(src, /^'\w+' is used before its declaration$/);
    await agree(early, 0);
    await assert.rejects(over("const r = f(); const rows = 1; function f() { return rows } return r", ["rows", 7]), (e) => e instanceof NotInDialect && /used before its declaration/.test(e.message));
    assert.equal((await over("function f() { return rows } return f()", ["rows", 7])), 7);
    assert.equal((await over("return rows(); function rows() { return 1 }", ["rows", 7])), 1);
});

test("a declaration in a block, a branch or a loop asks: JavaScript also gives its name to the function around the block", async () => {
    const scripts = ["{ function f() { return 1 } } return f()", "if (true) { function f() { return 1 } } return f()", "if (true) function f() { return 1 }", "for (const x of [1]) { function f() { return x } } return f()",
        "try { function f() { return 1 } } catch (e) { } return f()", "const g = () => { { function f() { return 1 } } return f() }; return g()", "function f() { return 1 } { function f() { return 2 } } return f()"];
    for (const src of scripts) await asksFor(src, /^a function declaration inside a block is not supported: write /);
});

test("a declared function has no `this`, no `arguments`, no `new` and no members, and its parameters are a function expression's", async () => {
    for (const [src, text] of [["function f() { return this } return f()", /^'this' is not available$/], ["function f() { return arguments[0] } return f(1)", /^'arguments' is not available/], ["function f() { return new.target } return f()", /not supported/],
        ["function f() { return 1 } return new f()", /^new f\(\): 'f' is a name you declared/], ["function f(a = 1) { return a } return f()", /^a default parameter value/], ["function f(...a) { return a } return f()", /^a rest parameter/], ["function f([a]) { return a } return f([1])", /^a destructured parameter/],
        ["function* f() { } return 1", /^a generator function is not supported$/], ["function undefined() { } return 1", /^'undefined' cannot be declared$/]]) await asksFor(src, text);
    for (const src of ["f.constructor('return 1')()", "f.prototype", "f.call(null)", "f.apply(null, [])", "f.bind(null)()", "f.__proto__", "f.caller", "f.x = 1", "Object.assign(f, { x: 1 })", "Object.getPrototypeOf(f)"]) {
        const as = (decl) => dialectAnswer(`${decl} return ${src}`);
        const declared = await as("function f() { return 1 }");
        assert.deepEqual(declared, await as("const f = () => 1;"), src);
        assert.ok(declared.asks ?? declared.threw, src);
    }
});

test("a declared function puts nothing over the environment's own values", async () => {
    const page = { title: "T" };
    for (const src of ["function document() { return 1 } return document.title", "document = 1; function f() { } return 1", "function f() { document = 1 } f(); return 1", "function f() { leaked = 1 } f(); return 1"]) {
        const got = await evalReadonly(src, page, {}, undefined, { realm: "page" }).then((r) => r.value, (e) => e);
        assert.ok(got === undefined || got instanceof Denied || got instanceof NotInDialect, `${src}: ${got}`);
    }
    assert.deepEqual(page, { title: "T" });
});

test("each other form with a declaration in it is refused by its own text, or read as JavaScript reads it", async () => {
    const twice = /^not JavaScript: a name is declared twice \(line 1\)$/;
    for (const [src, text] of [["const f = 1; function f() { }", twice], ["function f() { } let f = 1", twice], ["const g = () => { let f = 1; function f() { } return f }; return g()", twice],
        ["function* f() { }", /^a generator function is not supported$/], ["async function* f() { }", /^a generator function is not supported$/], ["l: function f() { }", /^a label is not supported$/],
        ["export default function f() { }", /^not JavaScript: /], ["export function f() { }", /^not JavaScript: /], ["class A { f() { } }", /^`class` is not supported$/]]) await asksFor(src, text);
    const read = ["async function f(x) { return x * 2 } return await f(2)", "function g(f) { function f() { return 2 } return f() } return g(() => 1)", "function g(f) { return f(); function f() { return 2 } } return g(1)", "function g(f, f2) { function h() { return f } return h() } return g(3)"];
    await agree(read, read.length);
});

test("a declared function named like one of the environment's or an earlier exec's names is the script's own, and changes nothing outside it", async () => {
    const ml = { getModel: () => "m" }, doc = { title: "T" }, before = [Object.keys(ml), ml.getModel, { ...doc }];
    for (const name of ["ml", "document", "eval", "console", "JSON", "fetch", "constructor", "toString"]) {
        const src = `const r = ${name}(); function ${name}() { return 41 } return r + 1`;
        assert.equal((await evalReadonly(src, doc, ml, undefined, { realm: "page" })).value, 42, name);
    }
    assert.deepEqual([Object.keys(ml), ml.getModel, { ...doc }], before);
    await asksFor("function undefined() { return 1 } return 1", /^'undefined' cannot be declared$/);
    await asksFor("function arguments() { return 1 } return arguments()", /^'arguments' is not available/);
});

test("a declared function leaves a later exec what the same arrow does: the name without a copy, and the earlier value as it was", async () => {
    const leaves = async (src, declared, given = []) => {
        const names = { given: new Map(given.map(([name, v]) => [name, { copy: takeCopy(v, 1000).copy, home: false, isConst: false }])), declared, deletes: [] };
        await evalReadonly(src, null, {}, undefined, { realm: "worker", names });
        return JSON.parse(JSON.stringify(names.left));
    };
    for (const given of [[], [["rows", [1, 2]]]]) {
        const declared = await leaves("function rows() { return 1 } return rows()", ["rows"], given);
        assert.deepEqual(declared, await leaves("const rows = () => 1; return rows()", ["rows"], given));
        assert.deepEqual([Object.keys(declared.put), Object.keys(declared.not), declared.deleted], [[], ["rows"], []]);
    }
    // One inside a function is no name of the script's.
    assert.deepEqual(await leaves("const g = () => { function rows() { return 1 } return rows() }; return g()", []), { put: {}, not: {}, deleted: [] });
});

test("recursion ends, as an arrow's does, and no catch keeps it going", async () => {
    // By the depth limit, the step budget, or V8's own stack, which on its default size ends about 250 calls deep, whichever is first.
    for (const src of ["function f() { return f() } return f()", "function f() { try { return f() } catch (e) { return f() } } return f()", "function a() { return b() } function b() { return a() } return a()", "function f(n) { f(n + 1); f(n + 1) } f(0)",
        "function f(x) { return [x].map(f) } return f(1)"])
        await assert.rejects(evalReadonly(src, null, {}, undefined, { realm: "worker" }), (e) => e instanceof ResourceStop || e instanceof RangeError, src);
    await assert.rejects(evalReadonly("function f(n) { return n === 0 ? 0 : f(n - 1) + f(n - 1) } return f(40)", null, {}, undefined, { realm: "worker" }), (e) => e instanceof ResourceStop && e.kind === "steps");
    await assert.rejects(evalReadonly("while (true) { function f() { return 1 } }", null, {}, undefined, { realm: "worker" }), NotInDialect);
    await assert.rejects(evalReadonly("while (true) { const g = () => { function f() { return 1 } return f() } }", null, {}, undefined, { realm: "worker" }), (e) => e instanceof ResourceStop);
});

// --- several names in one declaration, and `for (init; test; update)` ---

test("one declaration of several names gives each its value in the order written, as V8 does", async () => {
    const scripts = ["const a = 1, b = 2; return [a, b]", "let a = 1, b = a + 1, c = a + b; return [a, b, c]", "let a = 1, b = 2; a = b; b = 5; return [a, b]", "const [a, b] = [1, 2], { c } = { c: 3 }; return [a, b, c]",
        "const f = () => b, b = 2; return f()", "const g = () => { const a = 1, b = 2; return a + b }; return g()", "var a = 1, b = a; return [a, b]", "const a = 1; { const a = 2, b = a; return b }",
        "const log = [], p = (x) => { log.push(x); return x }; const a = p(1), b = p(2); return log"];
    await agree(scripts, scripts.length);
    for (const src of ["const a = b, b = 1; return a", "let b = 0; { const a = b, b = 1; return a }", "const a = a, b = 1; return b", "const f = () => b, r = f(), b = 2; return r"]) await asksFor(src, EARLY);
    for (const src of ["const a = 1, b = 2; b = 3", "const a = 1, b = 2; a = 3"]) await asksFor(src, /was declared const/);
});

test("`for (init; test; update)` answers as V8 does", async () => {
    const scripts = ["let n = 0; for (let i = 0; i < 4; i++) { n += i } return n", "const out = []; for (let i = 0, k = 3; i < k; i++) out.push([i, k]); return out", "let i = 0; for (; i < 3; i++) {} return i",
        "let i = 9; for (i = 0; i < 3; i += 2) {} return i", "let i = 0; for (; i < 3;) { i++ } return i", "for (let i = 0; ; i++) { if (i > 4) return i }", "for (let i = 5; i > 0; i--) { if (i === 2) return 'two' } return 'none'",
        "for (let i = 0; i < 0; i++) { return 1 } return 2", "const i = 7; for (let i = 0; i < 2; i++) {} return i", "for (const o = { n: 0 }; o.n < 3; o.n++) { if (o.n === 2) return o.n }", "const out = []; for (let [a, b] = [0, 5]; a < b; a++) { out.push(a + b); b = b - 1 } return out",
        "const out = []; for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) out.push([i, j]); return out", "const out = []; for (let i = 0; i < 3; i++) { const i = 'inner'; out.push(i) } return out",
        "const g = (n) => { for (let i = 0; i < n; i++) { if (i === 3) return i } return -1 }; return [g(2), g(9)]", "const out = []; for (let i = 0; i < 3; i++) { try { if (i === 1) JSON.parse('x'); out.push(i) } catch (e) { out.push('c') } finally { out.push('f') } } return out",
        "const xs = [1, 2]; for (let i = 0; i < xs.length; i++) { if (xs.length < 6) xs.push(i) } return xs", "let s = ''; for (let i = 0; i < 3; i = i + 1) s = s + (await i); return s"];
    await agree(scripts, scripts.length);
});

test("each turn of a `for` has its own copy of what its `let` declares, which a function made in the turn keeps", async () => {
    const scripts = ["const f = []; for (let i = 0; i < 3; i++) f.push(() => i); return f.map((g) => g())", "const f = []; for (let i = 0; i < 3; i++) { f.push(() => i); i++ } return f.map((g) => g())",
        "const f = []; for (let i = 0, up = () => { i++ }; i < 3; i++) { f.push(() => i); if (f.length > 5) return 'long'; up() } return f.map((g) => g())", "const f = []; for (let i = 0, g = () => i; i < 3; i++) f.push(g()); return f",
        "const f = []; for (let i = 0; f.push(() => i), i < 2; i++) {} return f.length", "const f = []; for (let i = 0; i < 2; f.push(() => i) && i++) {} return f.map((g) => g())",
        "let i = 0; const f = []; for (; i < 3; i++) f.push(() => i); return f.map((g) => g())", "const f = []; for (let i = 0; i < 3; i++) f.push(() => { i += 10; return i }); return f.map((g) => [g(), g()])"];
    await agree(scripts, scripts.length - 1);   // the comma operator asks
});

test("a name a `for` declares is not read outside it, before its own value, or assigned when it is a const", async () => {
    for (const src of ["for (let i = 0; i < 1; i++) {} return i", "for (let i = 0; i < 1; i++) { leaked = i }"]) await asksFor(src, /is not (?:available|declared)/);
    for (const src of ["let i = 1; for (let i = i; i < 1; i++) {}", "let b = 1; for (let a = b, b = 2; a < 1; a++) {}"]) await asksFor(src, EARLY);
    await asksFor("for (const i = 0; i < 1; i++) {}", /was declared const/);
    await asksFor("for (const a = 0, b = 1; b < 2;) { b = 3 }", /was declared const/);
    for (const src of ["for (document = 1; ;) { return 1 }", "for (Math = 1; ;) { return 1 }", "for (let i = 0; i < 1; Math = i) { i = 2 }"]) await asksFor(src, /cannot be assigned to|is not declared/);
    for (const src of ["for (let i = 0; i < 1; i++) [].constructor", "for (let c = [].constructor; ;) return c", "for (let i = 0; [].constructor; i++) return i", "for (let i = 0; i < 1; [].constructor) i = 1"]) await asksFor(src, /constructor/);
    await assert.rejects(over("for (rows = 1; ;) return rows", ["rows", 7]).then((v) => { assert.equal(v, 1); throw new Denied("ran") }), Denied);
});

test("a `for` halts: no exit is refused before it runs, every turn and every copied name spends steps, and a held list does not grow", async () => {
    const stops = (src, kind, stepBudget = 20_000) => assert.rejects(evalReadonly(src, null, {}, undefined, { realm: "worker", stepBudget }), (e) => { assert.ok(e instanceof ResourceStop, `${src}: ${e}`); assert.equal(e.kind, kind, src); return true; });
    for (const src of ["for (;;) {}", "for (let i = 0; ; i++) { i }", "for (; true;) {}", "for (; !0;) { const f = () => { return 1 } }"]) await stops(src, "loop");
    for (const src of ["for (let i = 0; i < 1e9; i++) {}", "for (let i = 1; i; ) {}", "for (let i = 0; ; i++) { if (i < 0) return 1 }", "try { for (let i = 1; i;) {} } catch (e) { return 1 } finally { for (let i = 1; i;) {} }",
        "const f = () => { for (let i = 1; i;) {} }; [1].map(f)"]) await stops(src, "steps");
    const names = (n) => Array.from({ length: n }, (_, i) => `a${i} = 0`).join(", ");
    const turns = `i = 0; i < 100; i++) {} return 1`;
    await stops(`for (let ${names(500)}, ${turns}`, "steps");
    assert.equal((await evalReadonly(`for (let ${names(5)}, ${turns}`, null, {}, undefined, { realm: "worker", stepBudget: 20_000 })).value, 1);
    await asksFor("const xs = [1]; for (const x of xs) { for (let i = 0; i < 3; i++) xs.push(i) }", /./);
});

test("an error in a `for` is placed on the line of the part that threw", async () => {
    for (const [src, line] of [["for (let i = JSON.parse('x');\n i < 2;\n i++) {}", 1], ["let o = { n: 1 };\nfor (let i = 0;\n o.n.toFixed();\n o = null) {\n i\n}", 3], ["for (let i = 0;\n i < 2;\n JSON.parse('x')) {\n\n i\n}", 3], ["for (let i = 0; i < 2; i++) {\n JSON.parse('x')\n}", 2]])
        await assert.rejects(evalReadonly(src, null, {}, undefined, { realm: "worker" }), (e) => { assert.equal(e.mlLine, line, `${src}: ${e}`); return true; });
});

test("a policy may declare several constants in one declaration, and has no `for (;;)`", () => {
    assert.equal(evalPolicy("const a = 'a', b = 'b'; function when(c) { return c.host === a || c.host === b }", { host: "b" }, "allow").decision, "allow");
    breaks("const a = 'a', b = a + c; function when(c) { return true }", /./);
    breaks("let a = 'a', b = 'b'; function when(c) { return true }", /./);
    for (const [one, two] of [["const a = 'b', b = a;", "const a = 'b'; const b = a;"], ["let a, b = 'b';", "let a = undefined; let b = 'b';"], ["const a = b, b = 'b';", "const a = b; const b = 'b';"]])
        for (const host of ["b", "x"]) for (const effect of ["allow", "deny"]) assert.deepEqual(evalPolicy(`(c) => { ${one} return !a || c.host === b }`, { host }, effect), evalPolicy(`(c) => { ${two} return !a || c.host === b }`, { host }, effect), one);
    breaks("(c) => { const a = b, b = 'b'; return true }", EARLY);
    for (const src of ["(c) => { for (;;) {} return true; }", "(c) => { for (let i = 0; i < 2; i++) {} return true }", "function when(c) { if (false) { for (let i = 0; i < 1; i++) {} } return true }"])
        breaks(src, /^not allowed in a policy: .*`for \(;;\)` are for scripts, not policies/);
});

// --- `let` without a value, `break` and `continue` ---

test("`let x;` holds undefined from there on; `const x;` is not JavaScript and `var x;` asks", async () => {
    const scripts = ["let x; return x === undefined", "let a, b = 2; return [typeof a, b]", "let x; x = 3; return x", "const out = []; for (const i of [1, 2]) { let x; out.push(typeof x); x = i } return out", "let n = 0; for (let i;;) { if (n++ > 2) return typeof i; i = n }", "const out = []; for (let i, k = 0; k < 2; k++) { out.push(typeof i); i = k } return out",
        "let k = 1; { let k; return typeof k }"];
    await agree(scripts, scripts.length);
    await asksFor("const x; return x", /^not JavaScript/);
    await asksFor("var x; return x", /a declaration without a value/);
    await asksFor("const r = x; let x; return r", EARLY);
});

test("`break` and `continue` do what V8 does in every loop, to the nearest one", async () => {
    const heads = ["for (let i = 0; i < 5; i++)", "for (const i of [0, 1, 2, 3, 4])", "let i = -1; while (i++ < 4)", "let i = -1; do"];
    const bodies = ["{ if (i === 2) break; out.push(i) }", "{ if (i === 2) continue; out.push(i) }", "{ out.push(i); if (i > 3) break; continue; out.push('no') }", "{ for (const j of [0, 1, 2]) { if (j === 1) break; out.push([i, j]) } }", "{ for (let j = 0; j < 3; j++) { if (j === 1) continue; out.push([i, j]) } if (i > 2) break }",
        "{ try { if (i === 1) continue; if (i === 3) break; out.push(i) } finally { out.push('f') } }", "{ try { JSON.parse('x') } catch (e) { if (i === 1) continue; if (i === 3) break } out.push(i) }", "{ try { JSON.parse('x') } finally { out.push(i); if (i < 3) continue; break } }", "{ try { return 'lost' } finally { if (i < 3) continue; break } }", "{ { { if (i > 1) break } } out.push(i) }",
        "{ [1, 2].map((x) => { for (const y of [x]) { if (y > 1) break; out.push(y) } }); if (i) break }"];
    const scripts = heads.flatMap((h) => bodies.map((b) => `const out = []; ${h === "let i = -1; do" ? `let i = -1; do { i++; ${b.slice(1)} while (i < 4)` : `${h} ${b}`}; return out`));
    const plain = ["for (;;) break; return 1", "for (;;) { break; }; return 1", "let n = 0; for (;;) { if (n++ > 3) break } return n", "let n = 0; while (true) { n++; if (n < 4) continue; break } return n", "const f = []; for (let i = 0; i < 4; i++) { if (i === 1) continue; f.push(() => i) } return f.map((g) => g())",
        "const g = (xs) => { for (const x of xs) { if (x > 1) { return x } if (x < 0) break } return 'end' }; return [g([1, 2]), g([-1, 2]), g([])]", "let n = 0; do { n++; if (n === 2) continue } while (n < 2); return n"];
    await agree([...scripts, ...plain], 0);
    // An empty statement asks, so these are also run without the `;` between the loop and the return.
    await agree([...scripts, ...plain].map((s) => s.replace(/}; return (out|1)$/, "}\nreturn $1").replace("(i < 4); return", "(i < 4)\nreturn")), scripts.length + plain.length);
});

test("`break` and `continue` outside a loop, or in a function inside one, are refused before anything runs, as JavaScript refuses them", async () => {
    for (const word of ["break", "continue"]) for (const src of [word, `if (true) { ${word} }`, `for (const x of [1]) { [1].map(() => { ${word} }) }`, `for (;;) { const f = function () { ${word} }; return f() }`, `while (true) { const f = () => { if (true) ${word} }; return 1 }`, `{ ${word} }`]) {
        assert.ok((await v8Answer(src)).error ?? true, src);
        assert.throws(() => readScript(src), (e) => e instanceof NotInDialect && /^not JavaScript: /.test(e.message), src);
    }
});

test("a refusal raised in a loop's body is never lost to a `break`, `continue` or `return` in a `finally`", async () => {
    const refusals = ["document.cookie = 'x'", "[].constructor", "nothingDeclaresThis", "throw 1", "new Function('return 1')"];
    const loops = [(b) => `for (const x of [1]) ${b}`, (b) => `for (let i = 0; i < 1; i++) ${b}`, (b) => `let i = 0; while (i++ < 1) ${b}`, (b) => `let i = 0; do ${b} while (i++ < 1)`];
    for (const r of refusals) for (const loop of loops) for (const end of ["break", "continue", "return 1"]) for (const body of [
        `{ try { ${r} } finally { ${end} } }`, `{ try { ${r} } catch (e) { ${end} } finally { ${end} } }`, `{ try { try { ${r} } finally { ${end} } } finally { ${end} } }`, `{ try { JSON.parse('x') } catch (e) { ${r} } finally { ${end} } }`, `{ try { ${end} } finally { ${r} } }`,
    ]) {
        const src = `${loop(body)}\nreturn 'swallowed'`;
        await assert.rejects(evalReadonly(src, null, {}, undefined, { realm: "worker" }), (e) => { assert.ok(e instanceof Denied || e instanceof NotInDialect, `${src}: ${e}`); return true; }, src);
    }
    // A bound tripped in the body is not lost either, and its `finally` does not run.
    await assert.rejects(evalReadonly("for (const x of [1]) { try { 'x'.repeat(20000000) } finally { break } }\nreturn 1", null, {}, undefined, { realm: "worker" }), ResourceStop);
});

test("an error a `break` in `finally` dropped does not place a later one", async () => {
    const at = async (src) => { try { await evalReadonly(src, null, {}, undefined, { realm: "worker" }); } catch (e) { return e.mlLine; } return null; };
    assert.equal(await at("for (const x of [1]) { try { JSON.parse('x') } finally { break } }\nlet a = 1;\nJSON.parse('y')"), 3);
});

test("a policy with a `break` or a `continue` is broken when it is parsed, reached or not", () => {
    for (const src of ["(c) => { for (const x of [1]) { break } return true }", "(c) => { for (const x of [1]) { if (false) continue } return true }", "function when(c) { for (const x of [1]) { if (c.host === 'z') break } return true }"])
        breaks(src, /^not allowed in a policy: `break` and `continue` are for scripts, not policies; leave a loop with `return`$/);
});

test("what the exec description says runs without asking does: `push` on the script's own list and `+=` on its own name; on a page object both ask", async () => {
    const page = { title: "T", list: [1], count: 1 };
    const run = (src) => evalReadonly(src, page, {});
    assert.deepEqual((await run("const xs = []; xs.push(1); return xs")).value, [1]);
    assert.equal((await run("let n = 1; n += 2; return n")).value, 3);
    for (const src of ["document.list.push(2)", "document.count += 1", "document.title = 'x'"]) await assert.rejects(run(src), (e) => e instanceof Denied || e instanceof NotInDialect, src);
    assert.deepEqual(page, { title: "T", list: [1], count: 1 });
});

// --- a policy written as a declared function ---

test("a policy is const declarations and one declared function, last; no other source with one is, and no script", async () => {
    const facts = { host: "docs.python.org", url: "https://docs.python.org/" }, on = (src) => evalPolicy(src, facts, "allow");
    const fn = "function when(c) { return c.host === \"docs.python.org\" }";
    const kept = json("tests/fixtures/policy-corpus.json").policies.map((p) => p.src).filter((src) => /^const allowedHosts[^\n]*\nfunction when\(c\)/.test(src));
    assert.equal(kept.length, 1);
    assert.equal(evalPolicy(kept[0], { ...facts, credentials: false }, "allow").decision, "allow");
    for (const src of [fn, `const a = 1; ${fn}`, `const a = 1; const [b] = [a]; ${fn}`, `const hosts = ["docs.python.org"]; function when(c) { return hosts.includes(c.host) }`]) assert.equal(on(src).decision, "allow", src);
    for (const src of [`let a = 1; ${fn}`, `var a = 1; ${fn}`, `1; ${fn}`, `function other(c) { return true } ${fn}`, `${fn} const a = 1`, `${fn} (c) => true`, `if (true) { ${fn} }`]) {
        assert.equal(on(src).decision, undefined, src);
        assert.match(on(src).broken, /^not allowed in a policy: /, src);
    }
    for (const src of [`let a = 1; ${fn}`, `${fn} ${fn}`, `${fn} (c) => true`, `{ ${fn} }`, `if (true) { ${fn} }`, `(c) => { ${fn} return true }`, `const a = 1; { ${fn} }`])
        assert.throws(() => readPolicy(src), (e) => e instanceof NotInDialect && e.message === "a function declaration is not supported: write `const f = (…) => …`", src);
    // As a script it declares the function and answers nothing.
    assert.deepEqual(await dialectAnswer(`const a = 1; ${fn}`), await dialectAnswer("const a = 1"));
});

test("a policy whose declared function returns a function is broken", () => {
    const sources = json("tests/fixtures/policy-corpus.json").policies.map((p) => p.src).filter((src) => src.startsWith("function validateFetch() {"));
    assert.equal(sources.length, 4);
    for (const src of sources) assert.deepEqual(evalPolicy(src, { host: "docs.python.org" }, "allow"), { decision: undefined, broken: "returned function, not true or false" });
});
