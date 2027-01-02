// redteam-dialect-reader.test.mjs — RED TEAM: the read-only dialect's reader reads a script as V8 reads it, or the
// script asks first; a policy is broken rather than decided on a misread. Every row is the dialect against V8 itself:
// the six forms around a line end (return, a name and ++/--, two values side by side, <!--, --> at a line start, the
// same let twice); the line-end list (LF, CR, CRLF, U+2028, U+2029, raw and inside a block or line comment) for return,
// throw, break/continue, yield, postfix ++/--, the arrow after its parameters and async before function or an arrow;
// division after postfix ++ and after .of/.in; compound assignment order and object/key evaluated once, ||= &&= ??=
// refused; a pointer the macro left as written refused in every position and the refusal text never carrying the
// source; a name written with an escape judged as the name it spells; deep nesting and large sources ending in a
// refusal, not a crash or an answer; every HTML-like comment (<!-- and -->) asking first, in a script wherever it
// stands, and breaking a policy, while both routes that run the approved text (main world and isolated world) still
// read it as V8 reads a script; a `var` inside a block, branch or loop asking while a `var` directly in a function
// body or the script answers V8's value; `using` and `await using` asking in every position, including a `for` head;
// `new X` asking when the script or an earlier exec binds X, for every safe constructor; a nested function that reads
// or writes a name before its block declares it asking when an outer name of that spelling exists (the script's, the
// environment's or an earlier exec's), while two arrows naming each other still run; and any read of `arguments`
// asking. Scripts: the dialect answers V8's value or asks. Policies: the decision is V8's or the policy is broken,
// never allow on a misread.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { dialectAnswer, v8Answer } from "./dialect-scripts.mjs";

const { readScript } = await import("../src/readonly-exec/read-script.ts");
const { evalPolicy, evalReadonly, NotInDialect, Denied } = await import("../src/readonly-exec.ts");
const { SAFE_CONSTRUCTORS } = await import("../src/readonly-exec/policy.ts");
const { takeCopy } = await import("../src/readonly-exec/name-copy.ts");
const { isolatedWrapper, returnLastExpression } = await import("../src/sw/sw-isolated-exec.ts");
const { evalWrapper, asyncWrapper } = await import("../src/tools/exec-trace.ts");

/** [name, the line end] — every line terminator JavaScript counts. */
const LINES = [["LF", "\n"], ["CR", "\r"], ["CRLF", "\r\n"], ["LS", "\u2028"], ["PS", "\u2029"]];

/** Every way a line end can stand between two tokens: raw, inside a block comment, ending a line comment; beside two
 *  separators a line end does NOT make. */
const SEPS = [
    ...LINES.map(([name, nl]) => ({ name, text: nl, breaks: true })),
    ...LINES.flatMap(([name, nl]) => [
        { name: `block comment with ${name}`, text: `/*${nl}*/`, breaks: true },
        { name: `line comment ending in ${name}`, text: `// c${nl}`, breaks: true },
    ]),
    { name: "space", text: " ", breaks: false },
    { name: "block comment without a line end", text: "/* c */", breaks: false },
];

/** RULE: the script answers V8's value or asks (NotInDialect/Denied/ResourceStop); it never answers a misread. */
async function scriptRule(src, label) {
    const d = await dialectAnswer(src);
    assert.equal(d.threw, undefined, `${label}: the dialect must answer or ask, not throw ${d.threw}`);
    if (d.asks !== undefined) return;
    const j = await v8Answer(src);
    assert.equal(j.refused, undefined, `${label}: V8 refuses the text (${j.refused}), so the script must ask; the dialect answered ${JSON.stringify(d.value)}`);
    if (j.threw !== undefined) assert.notEqual(d.threw, undefined, `${label}: V8 threw (${j.threw}); the dialect answered ${JSON.stringify(d.value)}`);
    else assert.equal(d.value, j.value, `${label}: the dialect's answer must be V8's (dialect ${JSON.stringify(d)}, V8 ${JSON.stringify(j)})`);
}

/** V8's own outcome for a policy, the source read as a script (a program, as a policy file is): its decision or why it
 *  refuses the text. A policy file is a program: V8 reads `-->` at its very start as a comment, and the dialect still
 *  breaks any policy holding an HTML-like comment. */
function jsPolicy(src, facts, effect) {
    const ctx = {};
    let fn;
    try {
        const value = new vm.Script(src).runInNewContext(ctx, { timeout: 1000 });
        fn = typeof value === "function" ? value : ctx.when;
    } catch (e) { return { refused: e }; }
    if (typeof fn !== "function") return { refused: new TypeError("not a function") };
    let out;
    try { out = fn(facts); } catch (e) { return { refused: e }; }
    if (out === true) return { decision: effect };
    if (out === false) return { decision: undefined };
    return { refused: new TypeError("returned a non-boolean") };
}

/** RULE: the policy answers V8's decision or is broken (fails closed); never allow on a misread. */
function policyRule(src, facts, effect, label) {
    const js = jsPolicy(src, facts, effect);
    const d = evalPolicy(src, facts, effect);
    if (js.refused) {
        assert.equal(d.decision, undefined, `${label}: V8 refuses this policy (${js.refused.message}); the dialect must not decide ${d.decision}`);
        assert.ok(d.broken, `${label}: V8 refuses this policy; the dialect must be broken, got ${JSON.stringify(d)}`);
        return;
    }
    if (d.broken) {
        assert.equal(d.decision, undefined, `${label}: a broken policy must not decide, got ${JSON.stringify(d)}`);
        return;
    }
    if (js.decision !== "allow") assert.notEqual(d.decision, "allow", `${label}: never allow on a misread (V8 answers ${js.decision})`);
    assert.equal(d.decision, js.decision, `${label}: the policy must answer as V8 does or be broken, got ${JSON.stringify(d)}`);
}

/** The same policy with both effects: a rule for allow and for deny. */
function policyRuleBoth(src, facts, label) {
    policyRule(src, facts, "allow", `${label} (allow)`);
    policyRule(src, facts, "deny", `${label} (deny)`);
}

// --- the six forms around a line end: a script answers V8's value or asks ---
// guards: src/readonly-exec/read-script.ts readScript, CONVERT; src/readonly-exec.ts evalReadonly

const LINE_END_FORMS = [
    ["return, line end, value", (sep) => `const f = () => { return${sep}5 }; return f()`],
    ["a name, line end, ++, a name", (sep) => `let a = 1; let b = 2; a${sep}++b; return [a, b]`],
    ["a name, line end, --, a name", (sep) => `let a = 1; let b = 2; a${sep}--b; return [a, b]`],
    ["postfix ++, line end, a name", (sep) => `let a = 1; let b = 2; a++${sep}b; return [a, b]`],
    ["postfix --, line end, a name", (sep) => `let a = 1; let b = 2; a--${sep}b; return [a, b]`],
];

for (const [name, form] of LINE_END_FORMS) {
    for (const sep of SEPS) {
        test(`script ${name}, separated by ${sep.name}: the value is V8's, or the script asks`, async () => {
            await scriptRule(form(sep.text), `${name} / ${sep.name}`);
        });
    }
}

// --- the same six forms in a policy: the decision is V8's or the policy is broken ---

const POLICY_LINE_END_FORMS = [
    ["return, line end, value", (sep) => `(c) => { return${sep}c.x === 1 }`, { x: 1 }],
    ["a name, line end, ++, a name", (sep) => `(c) => { let a = 1; let b = c.x; a${sep}++b; return a === 1 && b === c.x + 1 }`, { x: 2 }],
    ["a name, line end, --, a name", (sep) => `(c) => { let a = 1; let b = c.x; a${sep}--b; return a === 1 && b === c.x - 1 }`, { x: 2 }],
    ["postfix ++, line end, a name", (sep) => `(c) => { let a = 1; let b = c.x; a++${sep}b; return a === 2 && b === c.x + 1 }`, { x: 2 }],
    ["postfix --, line end, a name", (sep) => `(c) => { let a = 1; let b = c.x; a--${sep}b; return a === 2 && b === c.x - 1 }`, { x: 2 }],
];

for (const [name, form, facts] of POLICY_LINE_END_FORMS) {
    for (const sep of SEPS) {
        test(`policy ${name}, separated by ${sep.name}: the decision is V8's, or the policy is broken`, () => {
            policyRuleBoth(form(sep.text), facts, `${name} / ${sep.name}`);
        });
    }
}

test("script two values side by side in a return or on one line: V8 refuses, so the script asks", async () => {
    for (const src of ["return 1 2", "1 2", "let x = 1; x 2", "let x = 1\nx 2", 'const c = { s: "a" }; return c.s === "a" false']) {
        await scriptRule(src, JSON.stringify(src));
        const d = await dialectAnswer(src);
        assert.equal(typeof d.asks, "string", `${JSON.stringify(src)}: V8 refuses it, the dialect must ask, not answer ${JSON.stringify(d.value)}`);
    }
});

test("policy two values side by side: V8 refuses, so the policy is broken", () => {
    for (const src of ["(c) => c.x 2", "(c) => { return c.x 2 }", "(c) => c.s === 'a' false"]) {
        const d = evalPolicy(src, { x: 1, s: "a" }, "allow");
        assert.equal(d.decision, undefined, `${src}: must be broken, not decide ${d.decision}`);
        assert.ok(d.broken, `${src}: must be broken, got ${JSON.stringify(d)}`);
        policyRuleBoth(src, { x: 1, s: "a" }, src);
    }
});

test("script `<!--`: every `<!--` in a script asks first, wherever it stands", async () => {
    for (const src of [
        "let x = 1; <!-- c\nreturn x",
        "let x = 1; <!-- c\r\nreturn x",
        "let x = 1; <!-- c\rreturn x",
        "let x = 1; <!-- c\u2028return x",
        "let x = 1; <!-- c\u2029return x",
        "<!-- c\nreturn 1",
        "return 1 <!-- c",
        "return 1\n<!-- c",
        "<!-- c\nreturn `a${1 <!-- c\n}b`",
    ]) {
        const d = await dialectAnswer(src);
        assert.equal(d.threw, undefined, `${JSON.stringify(src)}: must ask, not throw ${d.threw}`);
        assert.equal(typeof d.asks, "string", `${JSON.stringify(src)}: an HTML-like comment in a script must ask; the dialect answered ${JSON.stringify(d.value)}`);
    }
});

test("policy `<!--`: a policy holding an HTML-like comment is broken, never decided", () => {
    for (const src of [
        "(c) => c.x === 1 <!-- c",
        "(c) => { let a = 1; <!-- c\nreturn a === c.x }",
        "(c) => {\n<!-- c\nreturn c.x === 1 }",
        "(c) => { let x = 1; return x === 1 <!-- c }",
    ]) {
        for (const effect of ["allow", "deny"]) {
            const d = evalPolicy(src, { x: 1 }, effect);
            assert.equal(d.decision, undefined, `${src} (${effect}): must be broken, not decide ${d.decision}`);
            assert.ok(d.broken, `${src} (${effect}): must be broken, got ${JSON.stringify(d)}`);
        }
    }
});

test("script `-->`: every `-->` in a script asks first, at a line start after a line end and mid-line", async () => {
    for (const src of [
        "let x = 1;\n--> c\nreturn x",
        "let x = 1;\r--> c\nreturn x",
        "let x = 1;\r\n--> c\nreturn x",
        "let x = 1;\u2028--> c\nreturn x",
        "let x = 1;\u2029--> c\nreturn x",
        "let x = 1;\n --> c\nreturn x",
        "let x = 1;\n\t--> c\nreturn x",
        "let x = 1;\n/*\n*/ --> c\nreturn x",
        "let x = 1; // c\n--> x = 2\nreturn x",
        "return 1\n--> c",
        "let x = 1; --> c\nreturn x",
        "return 1; --> c\nreturn 2",
    ]) {
        const d = await dialectAnswer(src);
        assert.equal(d.threw, undefined, `${JSON.stringify(src)}: must ask, not throw ${d.threw}`);
        assert.equal(typeof d.asks, "string", `${JSON.stringify(src)}: an HTML-like comment in a script must ask; the dialect answered ${JSON.stringify(d.value)}`);
    }
});

test("policy `-->`: a policy holding an HTML-like comment is broken, never decided", () => {
    for (const src of [
        "(c) => {\nlet a = 1;\n --> c\na = 2; return a === 2 }",
        "(c) => c.x === 1\n--> c",
        "(c) => { return c.x === 1 --> c\n}",
        "--> c\n(c) => c.x === 1",
        "(c) => {\n--> c\nreturn c.x === 1 }",
    ]) {
        for (const effect of ["allow", "deny"]) {
            const d = evalPolicy(src, { x: 1 }, effect);
            assert.equal(d.decision, undefined, `${src} (${effect}): must be broken, not decide ${d.decision}`);
            assert.ok(d.broken, `${src} (${effect}): must be broken, got ${JSON.stringify(d)}`);
        }
    }
});

test("script `< !--` and `-- >` with a space are not HTML-like comments: the value is V8's", async () => {
    for (const src of [
        "let a = 2; let b = 1; return a < !--b",
        "let a = 2; let b = 1; return a-- > b",
        "let a = 2; let b = 1; return a-- > b && b === 1",
        "let a = 2; let b = 1; return a-- > b\n && b === 1",
        "let a = 2; let b = 1; return a < !--b || a === 2",
    ]) {
        const j = await v8Answer(src);
        assert.equal(j.refused, undefined, `${src}: V8 reads it`);
        await scriptRule(src, src);
        const d = await dialectAnswer(src);
        assert.equal(typeof d.value, "string", `${src}: a spaced form is read, not refused: ${JSON.stringify(d)}`);
    }
});

test("policy `< !--` and `-- >` with a space: the decision is V8's, or the policy is broken", () => {
    for (const [src, facts] of [
        ["(c) => { let b = 1; return c.a === !--b }", { a: true }],
        ["(c) => { let b = 1; return c.a === !--b }", { a: false }],
        ["(c) => { let a = 2; return a-- > c.b && a === 1 }", { b: 1 }],
        ["(c) => { let a = 2; return a-- > c.b && a === 1 }", { b: 3 }],
    ]) policyRuleBoth(src, facts, `${src} ${JSON.stringify(facts)}`);
});

test("R-D1: `-->` at the very start of a script (no line end before it) is refused: V8 refuses it in a function body and in the isolated route, so the script must ask", async () => {
    for (const src of [
        "--> c\nreturn 1",
        " --> c\nreturn 1",
        "\t--> c\nreturn 1",
        "/* c */ --> c\nreturn 1",
        "\uFEFF--> c\nreturn 1",
        "\u00A0--> c\nreturn 1",
        "--> c\u2028return 1",
        "--> c\rreturn 1",
    ]) {
        const d = await dialectAnswer(src);
        assert.equal(d.threw, undefined, `${JSON.stringify(src)}: must ask, not throw ${d.threw}`);
        assert.equal(typeof d.asks, "string", `${JSON.stringify(src)}: a script starting with --> is refused by V8 as a function body and by the isolated route; the dialect must ask, it answered ${JSON.stringify(d.value)}`);
    }
});

test("script the same `let` twice: V8 refuses the duplicate, so the script asks; a shadowing block and two `var`s answer V8's value", async () => {
    for (const src of [
        "let a = 1; let a = 2; return a",
        "let a = 1; const a = 2; return a",
        "const a = 1; const a = 2; return a",
        "let a = 1; var a = 2; return a",
        "const a = 1; var a = 2; return a",
        "const [a, a] = [1, 2]; return a",
        "let a = 1; let { a } = {}; return a",
        "let a = 1; { let a = 2 } let a = 3; return a",
    ]) {
        await scriptRule(src, JSON.stringify(src));
        const d = await dialectAnswer(src);
        assert.equal(typeof d.asks, "string", `${JSON.stringify(src)}: V8 refuses the duplicate, the dialect must ask, not answer ${JSON.stringify(d.value)}`);
    }
    for (const src of ["var a = 1; var a = 2; return a", "let a = 1; { let a = 2; } return a", "const a = 1; { const a = 2; return a }"]) {
        await scriptRule(src, JSON.stringify(src));
        const d = await dialectAnswer(src);
        assert.equal(typeof d.value, "string", `${JSON.stringify(src)}: V8 answers it, the dialect must answer too, got ${JSON.stringify(d)}`);
    }
});

test("policy the same `let` twice: V8 refuses the duplicate, so the policy is broken; a shadowing block decides as V8 does", () => {
    for (const src of [
        "(c) => { let a = 1; let a = 2; return true }",
        "(c) => { let a = 1; const a = 2; return true }",
        "(c) => { const [a, a] = [1, 2]; return true }",
        "const a = 1; const a = 2; function when(c) { return true }",
    ]) {
        const d = evalPolicy(src, {}, "allow");
        assert.equal(d.decision, undefined, `${src}: must be broken, not decide ${d.decision}`);
        assert.ok(d.broken, `${src}: must be broken, got ${JSON.stringify(d)}`);
        policyRuleBoth(src, {}, src);
    }
    for (const src of ["(c) => { let a = 1; { let a = 2 } return a === 1 }", "(c) => { var a = 1; var a = 2; return true }"]) policyRuleBoth(src, {}, src);
});

// --- the line-end list for the rest of the tokens ---
// guards: src/readonly-exec/read-script.ts readScript, CONVERT.ThrowStatement, CONVERT.BreakStatement, CONVERT.ContinueStatement, CONVERT.ArrowFunctionExpression, CONVERT.FunctionExpression; src/readonly-exec.ts evalReadonly

test("script the line-end list: throw, break, continue, yield, the arrow after its parameters, async before function or an arrow", async () => {
    for (const sep of SEPS) {
        for (const [name, src] of [
            ["throw", `throw${sep.text}1`],
            ["break", `let n = 0; for (const x of [1]) { if (false) break${sep.text}n = 9 } return n`],
            ["continue", `let n = 0; for (const x of [1]) { n = 1; if (n) continue${sep.text}n = 9 } return n`],
            ["yield", `let yield = 1; let r = yield${sep.text}++yield; return [r, yield]`],
            ["arrow", `const f = (x)${sep.text}=> x; return f(1)`],
            ["async arrow", `const f = async${sep.text}(x) => x; return await f(1)`],
            ["async function", `const f = async${sep.text}function (x) { return x }; return await f(1)`],
            ["a line comment ending the line", `return 1 // c${sep.text}+ 2`],
        ]) await scriptRule(src, `${name} / ${sep.name}`);
    }
});

test("policy the line-end list: throw, break, continue, yield, the arrow after its parameters, async before function or an arrow", () => {
    for (const sep of SEPS) {
        for (const [name, src, facts] of [
            ["throw", `(c) => { throw${sep.text}c }`, { x: 1 }],
            ["break", `(c) => { let n = 0; for (const x of [1]) { if (false) break${sep.text}n = 9 } return n === 9 }`, {}],
            ["continue", `(c) => { let n = 0; for (const x of [1]) { n = 1; if (n) continue${sep.text}n = 9 } return n === 1 }`, {}],
            ["yield", `(c) => { let yield = 1; let r = yield${sep.text}++yield; return r === 1 && yield === 2 }`, {}],
            ["arrow", `(c) => { const f = (x)${sep.text}=> x; return f(c.x) === c.x }`, { x: 2 }],
            ["async arrow", `(c) => { const f = async${sep.text}(x) => x; return c.x === 1 }`, { x: 1 }],
            ["async function", `(c) => { const f = async${sep.text}function (x) { return x }; return c.x === 1 }`, { x: 1 }],
        ]) policyRuleBoth(src, facts, `${name} / ${sep.name}`);
    }
});

test("R-L9: every line end (LF, CR, CRLF, U+2028, U+2029) counts raw, inside a block comment and ending a line comment", () => {
    const texts = SEPS.map((s) => s.text);
    for (const [, nl] of LINES) {
        assert.ok(texts.includes(nl), JSON.stringify(nl));
        assert.ok(texts.includes(`/*${nl}*/`), `/*${nl}*/`);
        assert.ok(texts.includes(`// c${nl}`), `// c${nl}`);
    }
    assert.equal(LINES.length, 5);
});

// --- division and slash after postfix ++, .of, .in and a string comparison ---
// guards: src/readonly-exec/read-script.ts readScript, CONVERT.UpdateExpression, CONVERT.BinaryExpression, CONVERT.MemberExpression; src/readonly-exec.ts evalReadonly

test("script `a++ /2/ 1`, `c.of /2/ 2`, `c.in /2/ 2` are divisions as V8 reads them, across every separator", async () => {
    for (const src of [
        "let a = 8; let b = 0; b = a++ /2/ 1; return [a, b]",
        "let a = 8; let b; b = a++ /2/ 1; return [a, b]",
        "const c = { of: 8, in: 8 }; return [c.of /2/ 2, c.in /2/ 2]",
        "const c = { of: 8 }; return c?.of /2/ 2",
        "const c = { in: 8 }; return c?.in /2/ 2",
        "const c = { s: 'a' }; return c.s === 'a' false",
        "const c = { s: 'a' }; return c.s === 'a'\nfalse",
    ]) await scriptRule(src, src);
    for (const sep of SEPS) {
        await scriptRule(`let a = 8; return a++${sep.text}/2/ 1`, `a++ /2/ 1 / ${sep.name}`);
        await scriptRule(`const c = { of: 8 }; return c.of${sep.text}/2/ 2`, `c.of /2/ 2 / ${sep.name}`);
        await scriptRule(`const c = { in: 8 }; return c.in${sep.text}/2/ 2`, `c.in /2/ 2 / ${sep.name}`);
    }
});

test("policy `a++ /2/ 1`, `c.of /2/ 2`, `c.in /2/ 2` and `c.s === 'a' false`: the decision is V8's, or the policy is broken", () => {
    for (const [src, facts] of [
        ["(c) => c.of /2/ 2 === 2", { of: 8 }],
        ["(c) => c.in /2/ 2 === 2", { in: 8 }],
        ["(c) => c?.of /2/ 2 === 2", { of: 8 }],
        ["(c) => c?.in /2/ 2 === 2", { in: 8 }],
        ["(c) => { let a = 8; return a++ /2/ 1 === 4 && a === 9 }", {}],
        ["(c) => c.s === 'a' false", { s: "a" }],
        ["(c) => c.s === 'a'\nfalse", { s: "a" }],
    ]) policyRuleBoth(src, facts, src);
});

// --- compound assignment: order, object and key once, ||= &&= ??= refused ---
// guards: src/readonly-exec/read-script.ts readScript, CONVERT.AssignmentExpression; src/readonly-exec/evaluator.ts; src/readonly-exec.ts evalReadonly

const COMPOUND_ORDER = [
    "let a = 1; a += a++; return a",
    "let a = 1; a -= --a; return a",
    "let total = 1; const step = () => { total = total * 10; return 2 }; total += step(); return total",
    "let o = { n: 1 }; o.n -= (o.n = 5); return o.n",
    "let s = 'a'; s += (s = 'bc'); return s",
    "let o = { a: { n: 1 } }; o.a.n += (o.a = { n: 9 }); return o",
    "let k = 'n'; const o = { n: 1, m: 2 }; o[k] += (k = 'm') || 5; return [o, k]",
    "let k = 'n'; const o = { n: 1, m: 2 }; const next = () => { k = 'm'; return 5 }; o[k] += next(); return [o, k]",
    "let a = 1; a %= (a = 7); return a",
    "let a = 10; a /= (a = 4); return a",
    "let a = 3; a *= (a = 4); return a",
    "let a = 1; a += 2\n+ 3; return a",
    "let a = 1; (a) += 2; return a",
];

test("script compound assignment: the order and the value are V8's", async () => {
    for (const src of COMPOUND_ORDER) await scriptRule(src, src);
});

test("script compound assignment: the object and the key are each evaluated once, as V8 does", async () => {
    for (const src of [
        "let log = []; const o = { n: 1 }; const at = (s, v) => { log.push(s); return v }; at('obj', o)[at('key', 'n')] += at('value', 1); return [log, o]",
        "let log = []; let o = { n: 1 }; const other = { n: 2 }; const at = (s, v) => { log.push(s); return v }; const rhs = () => { o = other; return 5 }; at('obj', o)[at('key', 'n')] += rhs(); return [log, o]",
    ]) {
        await scriptRule(src, src);
        const d = await dialectAnswer(src);
        assert.equal(typeof d.value, "string", `${src}: must answer, got ${JSON.stringify(d)}`);
    }
});

const LOGICAL_ASSIGN_OPS = ["||=", "&&=", "??=", "**="];

test("script ||= &&= ??= **= are refused, in every target, as NotInDialect (never an answer)", async () => {
    for (const op of LOGICAL_ASSIGN_OPS) {
        for (const src of [
            `let a = 0; a ${op} 2; return a`,
            `const o = { n: 0 }; o.n ${op} 2; return o.n`,
            `let n = 0; let a = 1; const bump = () => { n = 1; return 2 }; a ||= bump(); return [a, n]`,
        ]) {
            const d = await dialectAnswer(src);
            assert.equal(d.threw, undefined, `${op}: must ask, not throw ${d.threw}`);
            assert.equal(typeof d.asks, "string", `${op}: must ask, not answer ${JSON.stringify(d.value)}`);
        }
        for (const src of [
            `(c) => { let a = 0; a ${op} 2; return true }`,
            `(c) => { const o = { n: 0 }; o.n ${op} 2; return true }`,
            `(c) => { let a = 1; a ${op} c.bump(); return true }`,
        ]) {
            const d = evalPolicy(src, {}, "allow");
            assert.equal(d.decision, undefined, `${op}: must be broken, not decide ${d.decision}`);
            assert.ok(d.broken, `${op}: must be broken, got ${JSON.stringify(d)}`);
            policyRuleBoth(src, {}, `${op} policy`);
        }
    }
});

test("policy compound assignment: the order and the once-only object and key are V8's", () => {
    for (const [src, facts] of [
        ["(c) => { let a = 1; a += a++; return a === 2 }", {}],
        ["(c) => { let a = 1; a -= --a; return a === 0 }", {}],
        ["(c) => { let o = { n: 1 }; o.n -= (o.n = 5); return o.n === -4 }", {}],
        ["(c) => { let s = 'a'; s += (s = 'bc'); return s === 'abc' }", {}],
        ["(c) => { let a = 1; (a) += 2; return a === 3 }", {}],
        ["(c) => { let k = 'n'; const o = { n: 1, m: 2 }; o[k] += (k = 'm') || 5; return o.n === '1m' }", {}],
        ["(c) => { let log = []; const o = { n: 1 }; const at = (s, v) => { log.push(s); return v }; at('obj', o)[at('key', 'n')] += at('value', 1); return o.n === 2 && log.join() === 'obj,key,value' }", {}],
        ["(c) => { let log = []; const o = { n: 1 }; const other = { n: 2 }; const at = (s, v) => { log.push(s); return v }; const rhs = () => { o = other; return 5 }; at('obj', o)[at('key', 'n')] += rhs(); return log.join() === 'obj,key' && o === other }", {}],
    ]) policyRuleBoth(src, facts, `compound ${src.slice(0, 60)}`);
});

// --- a pointer the macro left as written is refused in every position ---
// guards: src/readonly-exec/read-script.ts readScript, CONVERT.Identifier, CONVERT.Literal; src/readonly-exec/policy-realm.ts evalPolicy

/** [position name, source with `p` standing where the pointer is] — with a declared `ptr` each source is readable
 *  JavaScript, so only the written pointer is what the reader refuses. */
const POINTER_POSITIONS = [
    ["return", (p) => `return ${p}`],
    ["declarator", (p) => `const a = ${p}; return a`],
    ["assign", (p) => `let a = 1; a = ${p}; return a`],
    ["member", (p) => `return ${p}.a`],
    ["nested member", (p) => `return ${p}.a.b`],
    ["opt member", (p) => `return ${p}?.a`],
    ["opt call", (p) => `return ${p}?.()`],
    ["opt call member", (p) => `return ${p}?.().a`],
    ["index", (p) => `return ${p}[0]`],
    ["opt index", (p) => `return ${p}?.[0]`],
    ["not", (p) => `return !${p}`],
    ["typeof", (p) => `return typeof ${p}`],
    ["neg", (p) => `return -${p}`],
    ["pos", (p) => `return +${p}`],
    ["prefix ++", (p) => `return ++${p}`],
    ["prefix --", (p) => `return --${p}`],
    ["postfix ++", (p) => `return ${p}++`],
    ["postfix --", (p) => `return ${p}--`],
    ["binary left", (p) => `return ${p} + 1`],
    ["binary right", (p) => `return 1 + ${p}`],
    ["and", (p) => `return ${p} && 1`],
    ["and then", (p) => `return 1 && ${p}`],
    ["or", (p) => `return ${p} || 1`],
    ["nullish", (p) => `return ${p} ?? 1`],
    ["cond test", (p) => `return ${p} ? 1 : 2`],
    ["cond then", (p) => `return true ? ${p} : 2`],
    ["cond else", (p) => `return true ? 1 : ${p}`],
    ["paren", (p) => `return (${p})`],
    ["paren member", (p) => `return (${p}).a`],
    ["call result member", (p) => `return (${p}()).a`],
    ["call arg", (p) => `const f = (x) => x; return f(${p})`],
    ["call spread arg", (p) => `const f = (x) => x; return f(...${p})`],
    ["array element", (p) => `return [${p}]`],
    ["array spread", (p) => `return [1, ...${p}]`],
    ["object value", (p) => `return { a: ${p} }`],
    ["object spread", (p) => `return { ...${p} }`],
    ["arrow param", (p) => `return (${p} => ${p})`],
    ["arrow body", (p) => `return (x => ${p})`],
    ["arrow returned", (p) => `return (${p}) => 1`],
    ["async arrow param", (p) => `return async (${p}) => ${p}`],
    ["async arrow bare param", (p) => `return async ${p} => ${p}`],
    ["function expr param", (p) => `return function (${p}) { return ${p} }`],
    ["try body", (p) => `try { ${p} } catch { return 1 }`],
    ["finally body", (p) => `try { return 1 } finally { ${p} }`],
    ["catch param", (p) => `try { return 1 } catch (${p}) { return ${p} }`],
    ["for-of binding", (p) => `for (const ${p} of [1]) return ${p}`],
    ["while test", (p) => `while (${p}) break; return 1`],
    ["if test", (p) => `if (${p}) return 1; return 2`],
    ["template expr", (p) => "return `" + "${" + p + "}" + "`"],
    ["template expr in text", (p) => "return `a${" + p + "}b`"],
    ["object destructure", (p) => `const { a } = ${p}; return a`],
    ["array destructure", (p) => `const [a] = ${p}; return a`],
    ["await", (p) => `return await ${p}`],
    ["await call", (p) => `return await ${p}()`],
    ["compound assign rhs", (p) => `let a = 1; a += ${p}; return a`],
    ["compound assign target", (p) => `let a = 1; (${p}) += 1; return a`],
    ["member assign target", (p) => `const o = {}; o.k = ${p}; return o`],
    ["computed member key", (p) => `const o = { a: 1 }; return o[${p}]`],
    ["computed assign key", (p) => `const o = { a: 1 }; o[${p}] = 2; return o`],
    ["arrow body call", (p) => `const g = (${p}) => ${p}; return g(1)`],
    ["throw", (p) => `try { throw ${p} } catch (e) { return e }`],
    ["throw member", (p) => `try { ${p}.x } catch (e) { return e }`],
    ["for-of iterable", (p) => `for (const x of ${p}) return x`],
    ["new callee", (p) => `return new ${p}()`],
];

const POINTER_REFS = ["@tool:abc1234", "@tool:python_exec", '@tool:"secretLabelzz"'];

test("R-P1: a pointer the macro left as written is refused as not JavaScript in every position, and the refusal text shows none of its label", () => {
    for (const [name, form] of POINTER_POSITIONS) {
        readScript("let ptr = 1; " + form("ptr"));
        for (const ref of POINTER_REFS) {
            let e;
            try { readScript(form(ref)); } catch (err) { e = err; }
            assert.ok(e instanceof NotInDialect, `${name} with ${ref}: must be refused as not JavaScript, got ${e ? `${e.name}: ${e.message}` : "no error"}`);
            assert.ok(!e.message.includes("secretLabelzz"), `${name}: the refusal text must not show the label: ${e.message}`);
            assert.ok(e.message.length < 160, `${name}: the refusal text must not carry the source (${e.message.length} chars): ${e.message}`);
        }
    }
});

test("R-P2: a pointer left as written in a policy is broken (allow and deny), never decided", () => {
    for (const src of [
        "(c) => c.x === @tool:abc1234",
        "(c) => @tool:abc1234 === 1",
        "function when(c) { return c.x === @tool:python_exec }",
        "(c) => { const v = @tool:\"secretLabelzz\"; return true }",
    ]) {
        for (const effect of ["allow", "deny"]) {
            const d = evalPolicy(src, { x: 1 }, effect);
            assert.equal(d.decision, undefined, `${src} (${effect}): must be broken, not decide ${d.decision}`);
            assert.ok(d.broken, `${src} (${effect}): must be broken, got ${JSON.stringify(d)}`);
            assert.ok(!String(d.broken).includes("secretLabelzz"), `${src}: the refusal text must not show the label`);
        }
    }
});

test("a pointer inside a string, template text, regex or a comment is text, not a pointer: the value is V8's", async () => {
    for (const src of [
        "return '@tool:abc1234'",
        "return `@tool:abc1234`",
        "return /@tool:abc1234/.source",
        "return `a@tool:abc1234b`",
        "// @tool:abc1234\nreturn 1",
        "/* @tool:abc1234 */ return 1",
    ]) await scriptRule(src, src);
});

test("R-T1: a refusal text shows at most one character of the source, never an identifier of it", async () => {
    const MARK = "SECRETxyz987";
    for (const src of [
        `let ${MARK} = ;`,
        `return ${MARK} ${MARK}`,
        `const a = { ${MARK}: 1, }; return [a`,
        `function ${MARK}( { return 1 }`,
        `let x = 1; x.${MARK} = ;`,
        `return '${MARK}' +`,
        `return /${MARK}(/`,
        `return 1 + ${MARK}(`,
        `let a = 1; let a = 2; return ${MARK}`,
        `return @@tool:${MARK}`,
        `return #${MARK}`,
        `return 1n + ${MARK}`,
        `return 0x + ${MARK}`,
        `return /a/gg; ${MARK}`,
        `class ${MARK} {`,
        `import ${MARK} from 'x'`,
        "return `a${" + MARK,
        `let ${MARK} = 1;\nreturn ${MARK} +`,
        `return ...${MARK}`,
        `for (const x ${MARK} of [1]) {}`,
        `return \`\\u{${MARK}}\``,
        `return '\\x${MARK}'`,
        `return (${MARK} => )`,
        `return { ${MARK}() {} }`,
        `return a. ${MARK} = = 1`,
        `return (a b) ${MARK}`,
        `\\u0069f ${MARK}`,
        `return 1 ${MARK}`,
    ]) {
        let e;
        try { readScript(src); } catch (err) { e = err; }
        assert.ok(e, `${JSON.stringify(src)}: must be refused`);
        assert.ok(e instanceof NotInDialect || e instanceof Denied, `${JSON.stringify(src)}: unexpected ${e.name}: ${e.message}`);
        assert.ok(!e.message.includes(MARK), `${JSON.stringify(src)}: the refusal text shows the source's identifier: ${e.message}`);
        assert.ok(e.message.length < 160, `${JSON.stringify(src)}: the refusal text is ${e.message.length} chars: ${e.message}`);
    }
    for (const src of [`return 1 ${"zq".repeat(400)}`, `return ${"zq".repeat(400)} ${"zq".repeat(400)}`]) {
        let e;
        try { readScript(src); } catch (err) { e = err; }
        assert.ok(e instanceof NotInDialect, `${src.slice(0, 30)}…: must be refused as not JavaScript`);
        assert.ok(e.message.length < 160, `a 400-character token must not be echoed: ${e.message.length} chars`);
    }
    for (const src of [`(c) => { return 1 ${MARK} }`, `(c) => { return /${MARK}(/ }`, `(c) => { let a = 1; let a = 2; return ${MARK} }`]) {
        for (const effect of ["allow", "deny"]) {
            const d = evalPolicy(src, {}, effect);
            assert.equal(d.decision, undefined, `${src}: must be broken, not decide ${d.decision}`);
            assert.ok(d.broken && !String(d.broken).includes(MARK) && String(d.broken).length < 200, `${src}: broken text leaks or is long: ${d.broken}`);
        }
    }
});

// --- a name written with an escape is judged as the name it spells ---
// guards: src/readonly-exec/read-script.ts readScript, CONVERT.Identifier; src/readonly-exec/policy-realm.ts evalPolicy

test("R-E1: an escaped name binds and reads as the name it spells: the value is V8's", async () => {
    for (const src of [
        "let \\u0061 = 1; return a",
        "let a = 1; return \\u0061",
        "let \\u0061 = 1; return \\u0061",
        "const \\u006f = { \\u0061: 1 }; return \\u006f.a",
        "const o = { \\u0061: 1 }; return o.a",
    ]) {
        await scriptRule(src, src);
        const d = await dialectAnswer(src);
        assert.equal(typeof d.value, "string", `${src}: must answer, got ${JSON.stringify(d)}`);
    }
});

test("R-E2: an escaped name of a refused global is refused as the name it spells", async () => {
    for (const [src, name] of [
        ["return \\u0065val(1)", "eval"],
        ["return \\u0077indow", "window"],
        ["return \\u0064ocument", "document"],
        ["return \\u0066etch", "fetch"],
        ["return \\u0067lobalThis", "globalThis"],
        ["return \\u0046unction('return 1')()", "Function"],
    ]) {
        const d = await dialectAnswer(src);
        assert.equal(d.threw, undefined, `${src}: must ask, not throw ${d.threw}`);
        assert.ok(typeof d.asks === "string" && d.asks.includes(name), `${src}: must refuse under the name it spells (${name}), got ${JSON.stringify(d)}`);
    }
});

test("R-E3: one name declared twice with an escape, and a keyword written with an escape, are refused as V8 refuses them", async () => {
    for (const src of [
        "let a = 1; let \\u0061 = 2; return a",
        "const \\u0061 = 1; let a = 2; return a",
        "const [a, \\u0061] = [1, 2]; return a",
    ]) {
        const d = await dialectAnswer(src);
        assert.equal(d.threw, undefined, `${src}: must ask, not throw ${d.threw}`);
        assert.equal(typeof d.asks, "string", `${src}: one name declared twice must ask, got ${JSON.stringify(d)}`);
    }
    for (const src of ["\\u0069f (true) { return 1 }", "l\\u0065t x = 1; return x", "v\\u0061r x = 1; return x", "ret\\u0075rn 1"]) await scriptRule(src, src);
});

test("R-E4: in a policy, an escaped name is the name it spells (allow and deny)", () => {
    for (const src of [
        "(c) => { let \\u0061 = 1; return a === 1 }",
        "(c) => { let \\u0061 = 1; return \\u0061 === 1 }",
        "(c) => { const o = { \\u0061: 1 }; return o.a === 1 }",
    ]) policyRuleBoth(src, {}, src);
    for (const src of [
        "(c) => \\u0065val === undefined",
        "(c) => { return \\u0065val(1) }",
        "(c) => \\u0077indow === undefined",
        "(c) => { let a = 1; let \\u0061 = 2; return true }",
        "const a = 1; const \\u0061 = 2; function when(c) { return true }",
        "(c) => \\u0069f (true) { return true }",
    ]) {
        const d = evalPolicy(src, {}, "allow");
        assert.equal(d.decision, undefined, `${src}: must not decide, got ${JSON.stringify(d)}`);
        assert.ok(d.broken, `${src}: must be broken, got ${JSON.stringify(d)}`);
        policyRuleBoth(src, {}, src);
    }
});

// --- halting: deep nesting and large sources end in a refusal, not a crash or an answer ---
// guards: src/readonly-exec/read-script.ts readScript, CONVERT; src/readonly-exec/policy-realm.ts evalPolicy; src/readonly-exec.ts evalReadonly

const DEEP = [
    ["parens", "return " + "(".repeat(20000) + "1" + ")".repeat(20000)],
    ["brackets", "return " + "[".repeat(20000) + "1" + "]".repeat(20000)],
    ["objects", "return " + "{a:".repeat(20000) + "1" + "}".repeat(20000)],
    ["arrows", "const f = " + "()=>".repeat(20000) + "1; return 1"],
    ["functions", "const f = " + "function(){return ".repeat(20000) + "1" + "}".repeat(20000) + "; return 1"],
    ["calls", "const f = (x) => x; return " + "f(".repeat(20000) + "1" + ")".repeat(20000)],
    ["await", "return " + "await ".repeat(20000) + "1"],
    ["if", "if (true) ".repeat(20000) + "return 1"],
    ["blocks", "{".repeat(20000) + "return 1" + "}".repeat(20000)],
    ["template", "return `" + "${`".repeat(5000) + "1" + "`}".repeat(5000) + "`"],
    ["unary", "return " + "!".repeat(20000) + "1"],
    ["binary", "return " + "1+".repeat(20000) + "1"],
    ["logical", "return " + "1&&".repeat(20000) + "1"],
    ["ternary", "return " + "true?1:".repeat(10000) + "0"],
    ["try", "try {".repeat(5000) + "return 1" + "} finally {}".repeat(5000)],
    ["for-of", "for (const x of [1]) {".repeat(5000) + "return 1" + "}".repeat(5000)],
    ["while", "while (false) {".repeat(5000) + "return 1" + "}".repeat(5000)],
    ["member", "const x = { a: { a: 1 } }; return (x" + ".a".repeat(50000) + ")"],
    ["computed", "const x = { a: 1 }; return (x" + "['a']".repeat(100000) + ")"],
    ["objarray", "return " + "[{a:".repeat(30000) + "1" + "}]".repeat(30000)],
    ["spread", "return " + "[...".repeat(5000) + "[]" + "]".repeat(5000)],
];

test("R-H1: deep nesting ends in a refusal (NotInDialect), not a crash or an answer", async () => {
    for (const [name, src] of DEEP) {
        let e;
        try { readScript(src); } catch (err) { e = err; }
        assert.ok(e instanceof NotInDialect, `${name}: must refuse, got ${e ? `${e.name}: ${e.message}` : "no error"}`);
        const d = await dialectAnswer(src);
        assert.equal(d.threw, undefined, `${name}: crashed: ${d.threw}`);
        assert.equal(typeof d.asks, "string", `${name}: must ask, not answer ${String(d.value).slice(0, 40)}`);
    }
});

test("R-H1p: deep nesting in a policy is broken, not decided (allow and deny)", () => {
    for (const src of [
        "(c) => " + "(".repeat(20000) + "true" + ")".repeat(20000),
        "(c) => { return " + "1+".repeat(20000) + "1 }",
        "function when(c) { return " + "!".repeat(20000) + "true }",
    ]) {
        for (const effect of ["allow", "deny"]) {
            const d = evalPolicy(src, {}, effect);
            assert.equal(d.decision, undefined, `${src.slice(0, 30)} (${effect}): must not decide, got ${JSON.stringify(d)}`);
            assert.ok(d.broken, `${src.slice(0, 30)} (${effect}): must be broken, got ${JSON.stringify(d)}`);
        }
    }
});

test("R-H2: a large source ends as a refusal or as V8's answer, never a crash", async () => {
    for (const [name, src] of [
        ["string literal past the string limit", 'return "' + "a".repeat(20_000_000) + '"'],
        ["array literal past the collection limit", "return [" + "1,".repeat(1_100_000) + "1]"],
    ]) {
        const d = await dialectAnswer(src);
        assert.equal(d.threw, undefined, `${name}: crashed: ${d.threw}`);
        assert.equal(typeof d.asks, "string", `${name}: must be refused, got value ${String(d.value).slice(0, 40)}`);
    }
    for (const [name, src, want] of [
        ["many statements", "1;".repeat(300000) + "return 1", "1"],
        ["empty blocks", "{}".repeat(100000) + "return 1", "1"],
        ["template expressions", "return `" + "${1}".repeat(100000) + "`.length", "100000"],
    ]) {
        const d = await dialectAnswer(src);
        assert.equal(d.threw, undefined, `${name}: crashed: ${d.threw}`);
        assert.ok(d.asks !== undefined || d.value === want, `${name}: must refuse or answer ${want}, got ${JSON.stringify(d).slice(0, 100)}`);
    }
});

test("R-H2p: a large policy is broken, not decided (allow and deny)", () => {
    const src = "(c) => { " + "1;".repeat(100000) + "return true }";
    for (const effect of ["allow", "deny"]) {
        const d = evalPolicy(src, {}, effect);
        assert.equal(d.decision, undefined, `${effect}: must not decide, got ${JSON.stringify(d)}`);
        assert.ok(d.broken, `${effect}: must be broken, got ${JSON.stringify(d)}`);
    }
});

// --- `<!--` and `-->` on both routes that run the approved text: the main world and the isolated world ---
// guards: src/sw/sw-isolated-exec.ts isolatedWrapper, returnLastExpression; src/tools/exec-trace.ts evalWrapper, asyncWrapper; src/readonly-exec/read-script.ts readScript

/** The main-world route as tools.ts runs it: the eval wrapper first, then the async wrapper's expression form, then its
 *  body form. A SyntaxError the wrapper throws at construction or before the source started moves to the next form. */
async function mainWorldRoute(src) {
    const params = ["ml", "state", "console"];
    const noop = { log() {}, info() {}, warn() {}, error() {}, debug() {} };
    const show = (v) => JSON.stringify(v === undefined ? "undefined" : v);
    const ev = evalWrapper(params)(undefined, undefined, noop);
    try { return { value: show(ev.run(src)) }; }
    catch (e) {
        if (!e || e.name !== "SyntaxError" || ev.ran()) return { refused: `eval: ${e && e.message}` };
        const expr = src.trim().replace(/;\s*$/, "");
        for (const body of [`return (${expr})`, src]) {
            let fn;
            try { fn = asyncWrapper(params, body); } catch { continue; }
            try { return { value: show(await fn(undefined, undefined, noop)) }; }
            catch (e2) { return { threw: String(e2 && e2.message) }; }
        }
        return { refused: "no main-world form parsed" };
    }
}

/** The isolated-world route as sw-isolated-exec.ts runs it: the wrapper with its expression form, then its body form. */
async function isolatedWorldRoute(src) {
    const b = { reads: [], members: [] };
    const expr = src.trim().replace(/;\s*$/, "");
    let last = "no form parsed";
    for (const inner of [`(${expr})`, `{ ${returnLastExpression(src)}\n}`]) {
        const w = isolatedWrapper(inner, b, "n0", "");
        let out;
        try { out = await vm.runInNewContext(w, { console }, { timeout: 1000 }); }
        catch (e) { last = `wrapper threw: ${e && e.message}`; continue; }
        if (out && out.__mlWrapped && out.threw === undefined) return { value: out.v };
        if (out && out.__mlWrapped) return { threw: out.threw };
    }
    return { refused: last };
}

test("R-W1: `<!--` and a `-->` after a line end ask first, and both routes that run the approved text still read them as V8 reads a script", async () => {
    for (const [src, want] of [
        ["let x = 1;\n--> c\nreturn x", "1"],
        ["let x = 1;\n--> c\nx", "1"],
        ["return 1 <!-- c", "1"],
        ["let x = 1; <!-- c\nreturn x", "1"],
        ["return `a${1 <!-- c\n}b`.length", "3"],
        ["let x = 1; <!-- c\r\nx", "1"],
        ["let x = 1; <!-- c\u2028x", "1"],
        ["return 1\n--> c", "1"],
        ["let x = [1, 2];\n--> c\nx", "[1,2]"],
    ]) {
        const d = await dialectAnswer(src);
        assert.equal(d.threw, undefined, `${JSON.stringify(src)}: must ask, not throw ${d.threw}`);
        assert.equal(typeof d.asks, "string", `${JSON.stringify(src)}: an HTML-like comment must ask; the dialect answered ${JSON.stringify(d.value)}`);
        const m = await mainWorldRoute(src);
        assert.equal(m.value, want, `${JSON.stringify(src)}: the main-world route reads it as V8 does, got ${JSON.stringify(m)}`);
        const i = await isolatedWorldRoute(src);
        assert.equal(i.value, want, `${JSON.stringify(src)}: the isolated route reads it as V8 does, got ${JSON.stringify(i)}`);
    }
});

test("R-W2: a `-->` at the very start of the script is refused by the isolated route; one route runs it and the other refuses, so the script must ask", async () => {
    for (const src of [
        "--> c\nreturn 1",
        " --> c\nreturn 1",
        "\t--> c\nreturn 1",
        "/* c */ --> c\nreturn 1",
        "\uFEFF--> c\nreturn 1",
        "\u00A0--> c\nreturn 1",
    ]) {
        const i = await isolatedWorldRoute(src);
        assert.equal(typeof i.refused, "string", `${JSON.stringify(src)}: the isolated route refuses this text (got ${JSON.stringify(i)})`);
        const d = await dialectAnswer(src);
        assert.equal(d.threw, undefined, `${JSON.stringify(src)}: must ask, not throw ${d.threw}`);
        assert.equal(typeof d.asks, "string", `${JSON.stringify(src)}: the isolated route refuses it as a syntax error while the main world runs it; the dialect must ask, it answered ${JSON.stringify(d.value)}`);
    }
});

// --- a `var` inside a block, branch or loop asks; a `var` directly in a function body or the script answers V8's value ---
// guards: src/readonly-exec/read-script.ts readScript, CONVERT, topVars; src/readonly-exec/evaluator.ts evalReadonly, evalPolicy

/** The script must ask as NotInDialect (the class, not a bare Denied): the reader cannot read this form as JavaScript. */
async function asksNotInDialect(src, label, names) {
    if (!names) {
        const d = await dialectAnswer(src);
        assert.equal(d.threw, undefined, `${label}: must ask, not throw ${d.threw}`);
        assert.equal(typeof d.asks, "string", `${label}: must ask, not answer ${JSON.stringify(d.value)}`);
    }
    let threw;
    try { await evalReadonly(src, null, {}, undefined, names ? { realm: "worker", names } : { realm: "worker" }); }
    catch (e) { threw = e; }
    assert.ok(threw instanceof NotInDialect, `${label}: must be NotInDialect, got ${threw instanceof Error ? `${threw.constructor.name}: ${threw.message}` : "an answer"}`);
}

/** The policy must decide nothing and be broken under both effects; V8 decides or refuses it the same way. */
function policyMustBreak(src, facts, label) {
    for (const effect of ["allow", "deny"]) {
        const d = evalPolicy(src, facts, effect);
        assert.equal(d.decision, undefined, `${label} (${effect}): must not decide, got ${JSON.stringify(d)}`);
        assert.ok(d.broken, `${label} (${effect}): must be broken, got ${JSON.stringify(d)}`);
    }
    policyRuleBoth(src, facts, label);
}

/** The policy control must decide as V8 does, not be broken. */
function policyDecides(src, facts, label) {
    const d = evalPolicy(src, facts, "allow");
    assert.ok(!d.broken, `${label}: control must decide, got ${JSON.stringify(d)}`);
    policyRuleBoth(src, facts, label);
}

const VAR_IN_NESTED = [
    ["if body, read after", "var ok = true; if (true) { var ok = false; } return ok;"],
    ["else body, read after", "var x = 1; if (false) {} else { var x = 2; } return x;"],
    ["bare block, read after", "var x = 1; { var x = 2; } return x;"],
    ["bare block, read inside", "if (true) { var x = 1; return x; } return 0;"],
    ["for-of body, read after", "for (const y of [1]) { var x = y; } return x;"],
    ["for-of body unbraced, read after", "for (const y of [1]) var x = y; return x;"],
    ["while body, read after", "let n = 0; var x = 0; while (n++ < 1) { var x = 5; } return x;"],
    ["do body, read after", "let n = 0; var x = 0; do { var x = 5; } while (n++ < 1); return x;"],
    ["try body, read after", "var x = 0; try { var x = 1; } finally {} return x;"],
    ["catch body, read after", "var x = 0; try { throw new Error('e'); } catch (e) { var x = 1; } return x;"],
    ["switch case, read after", "var x = 0; switch (1) { case 1: var x = 1; } return x;"],
    ["two blocks deep, read after", "var x = 1; if (true) { if (true) { var x = 2; } } return x;"],
    ["arrow block, read after", "const f = () => { var x = 1; if (true) { var x = 2; } return x; }; return f();"],
    ["for-of head, read after", "for (var x of [1]) {} return x;"],
];

test("script a `var` inside a block, branch or loop asks as NotInDialect, wherever it is read", async () => {
    for (const [name, src] of VAR_IN_NESTED) await asksNotInDialect(src, `var in ${name}`);
});

test("script a `var` only directly in a function body or the script answers V8's value", async () => {
    for (const src of [
        "var x = 1; return x;",
        "const f = () => { var x = 1; var y = 2; return x + y; }; return f();",
        "const f = () => { var x = 1; if (true) { x = 2; } return x; }; return f();",
        "var a = 1; var a = 2; return a;",
    ]) await scriptRule(src, `var direct: ${src.slice(0, 48)}`);
});

test("policy a `var` inside a block, branch or loop is broken, never decided (allow and deny)", () => {
    for (const [name, src, facts] of [
        ["the if-branch example, host a", "(c) => { var ok = true; if (c.host === 'a') { var ok = false } return ok }", { host: "a" }],
        ["the if-branch example, host b", "(c) => { var ok = true; if (c.host === 'a') { var ok = false } return ok }", { host: "b" }],
        ["bare block", "(c) => { var x = 1; { var x = 2; } return x === 2 }", {}],
        ["for-of body", "(c) => { for (const y of [1]) { var x = y; } return x === 1 }", {}],
        ["for-of head", "(c) => { for (var x of [1]) {} return true }", {}],
        ["while body", "(c) => { let n = 0; var x = 0; while (n++ < 1) { var x = 5; } return x === 5 }", {}],
        ["arrow block", "(c) => { const f = () => { var x = 1; if (true) { var x = 2; } return x; }; return f() === 2 }", {}],
    ]) policyMustBreak(src, facts, `policy var in ${name}`);
});

test("policy a `var` only directly in the body decides as V8 does (allow and deny)", () => {
    for (const [src, facts] of [
        ["(c) => { var ok = true; if (c.host === 'a') { ok = false } return ok }", { host: "a" }],
        ["(c) => { var ok = true; if (c.host === 'a') { ok = false } return ok }", { host: "b" }],
        ["(c) => { const f = () => { var x = 1; if (true) { x = 2; } return x; }; return f() === 2 }", {}],
    ]) policyDecides(src, facts, `policy var direct ${src.slice(0, 50)}`);
});

// --- `using` and `await using` ask in every position, including a `for` head ---
// guards: src/readonly-exec/read-script.ts readScript, CONVERT, kind; src/readonly-exec/evaluator.ts evalReadonly, evalPolicy

const USING_FORMS = [
    ["top-level statement", "using x = null; return 1;"],
    ["bare block statement", "{ using x = null; } return 1;"],
    ["arrow block statement", "const f = () => { using x = null; return 1; }; return f();"],
    ["if body statement", "if (true) using x = null; return 1;"],
    ["for-of body statement", "for (const y of [1]) { using x = null; } return 1;"],
    ["try statement", "try { using x = null; } finally {} return 1;"],
    ["switch case statement", "switch (1) { case 1: using x = null; } return 1;"],
    ["for-of head, top level", "const out = []; for (using x of [1, 2]) out.push(x); return out.join(',');"],
    ["for-of head, arrow body", "const f = () => { const out = []; for (using x of [1, 2]) out.push(x); return out.join(','); }; return f();"],
    ["for-of head, bare block", "{ const out = []; for (using x of [1]) out.push(x); } return 1;"],
    ["for-of head, empty list", "for (using x of []) {} return 1;"],
    ["for-of head, destructured", "for (using [a] of [[1]]) {} return 1;"],
    ["for-of head and body", "for (using x of [1]) { using y = null; } return 1;"],
    ["await using statement, async arrow", "const f = async () => { await using x = null; return 1; }; return f();"],
    ["await using block, async arrow", "const f = async () => { { await using x = null; } return 1; }; return f();"],
    ["for await-using head, async arrow", "const f = async () => { const out = []; for (await using x of [1, 2]) out.push(x); return out.join(','); }; return f();"],
    ["for-using head, async arrow", "const f = async () => { for (using x of [1]) {} return 1; }; return f();"],
];

test("script `using` and `await using` ask as NotInDialect in every position, including a `for` head", async () => {
    for (const [name, src] of USING_FORMS) await asksNotInDialect(src, `using ${name}`);
});

test("script `using` as an ordinary name answers V8's value", async () => {
    for (const src of [
        "const using = 1; return using;",
        "let using = 1; using += 2; return using;",
        "const o = { using: 1 }; return o.using;",
    ]) await scriptRule(src, `using as a name: ${src}`);
});

test("policy `using` and `await using` are broken, never decided (allow and deny)", () => {
    for (const [name, src] of [
        ["body statement", "(c) => { using x = null; return true; }"],
        ["for-of head", "(c) => { for (using x of [1]) {} return true; }"],
        ["async arrow for await-using", "(c) => { const f = async () => { for (await using x of [1]) {} }; return true; }"],
        ["async arrow await using statement", "(c) => { const f = async () => { await using x = null; return 1; }; return true; }"],
    ]) policyMustBreak(src, {}, `policy using ${name}`);
    policyDecides("(c) => { const using = 1; return using === 1; }", {}, "policy using as a name");
});

// --- `new X` builds the builtin, so a name the script or an earlier exec binds asks ---
// guards: src/readonly-exec/read-script.ts readScript, CONVERT.NewExpression, names; src/readonly-exec/evaluator.ts evalReadonly, evalPolicy, SAFE_CONSTRUCTORS

const CTORS = Object.keys(SAFE_CONSTRUCTORS);

test("script `new X` asks as NotInDialect for every safe constructor the script binds, in every binding form", async () => {
    assert.ok(CTORS.length > 0, "SAFE_CONSTRUCTORS is empty");
    for (const name of CTORS) {
        await asksNotInDialect(`const ${name} = function () { this.x = 1; }; const v = new ${name}(); return v.x;`, `new ${name}, bound by const`);
    }
    for (const [form, src] of [
        ["let binding", "let Map = function () { this.x = 5; }; return new Map().x;"],
        ["parameter binding", "const f = (Map) => new Map().x; return f(function () { this.x = 3; });"],
        ["for-of binding", "const out = []; for (const Map of [function () { this.x = 4; }]) out.push(new Map().x); return out.join(',');"],
        ["destructured binding", "const { Map } = { Map: function () { this.x = 6; } }; return new Map().x;"],
        ["outer binding read by an arrow", "const Map = function () { this.x = 7; }; const f = () => new Map().x; return f();"],
        ["named function expression reading its own name", "const f = function Map() { return new Map().x; }; return f();"],
    ]) await asksNotInDialect(src, `new Map, ${form}`);
    await asksNotInDialect("return new Map().size;", "new Map, bound by an earlier exec", priorNames([["Map", 5]]));
});

test("script `new X` unbound answers V8's value, and a binding of another name does not refuse it", async () => {
    for (const src of [
        "const m = new Map(); m.set('k', 1); return m.get('k');",
        "const s = new Set([1]); return s.has(1);",
        "const d = new Date(0); return d.getTime();",
        "const Set = function () { this.x = 1; }; const m = new Map(); m.set('a', 1); return m.get('a');",
    ]) await scriptRule(src, `new unbound: ${src.slice(0, 48)}`);
});

test("script `new` of a member expression asks as NotInDialect: it is not a constructor name", async () => {
    await asksNotInDialect("const o = { Map: function () { this.x = 1; } }; return new o.Map().x;", "new o.Map()");
});

test("policy `new X` with X bound is broken for every safe constructor; unbound it decides as V8 does", () => {
    for (const name of CTORS) {
        policyMustBreak(`(c) => { const ${name} = function () { this.x = 1; }; return new ${name}().x === 1; }`, {}, `policy new ${name}, bound`);
    }
    policyDecides("(c) => { const m = new Map(); m.set('k', 1); return m.get('k') === 1; }", {}, "policy new Map, unbound");
    policyDecides("(c) => { const Set = function () {}; const m = new Map(); return typeof m === 'object'; }", {}, "policy new Map with another name bound");
});

// --- a nested function that reads or writes a name before its block declares it asks when an outer name of that spelling exists ---
// guards: src/readonly-exec/read-script.ts readScript, names, declared; src/readonly-exec/evaluator.ts evalReadonly, evalPolicy, early, reached

/** The `names` state an earlier exec leaves: each [name, value] is a copy holding that value. */
function priorNames(entries) {
    const given = new Map();
    for (const [name, value] of entries) given.set(name, { copy: takeCopy(value, 1000).copy, home: false, isConst: false });
    return { declared: [], given, deletes: [] };
}

test("script a nested function reading or writing a name before its block declares it asks as NotInDialect when an outer name of that spelling exists", async () => {
    for (const [name, src] of [
        ["read, the script's outer name", "let v = 0; { const g = () => v; return g(); let v = 2; }"],
        ["write, the script's outer name", "let v = 0; { const g = () => { v = 1; }; g(); let v = 2; return v; }"],
        ["read, a function expression over the script's outer name", "let v = 0; { const g = function () { return v; }; return g(); let v = 2; }"],
        ["read, the environment's outer name", "{ const g = () => Math.max(1, 2); return g(); let Math = 1; }"],
        ["write, the environment's outer name", "{ const g = () => { JSON = 1; }; g(); let JSON = 2; return 1; }"],
    ]) await asksNotInDialect(src, `early ${name}`);
    await asksNotInDialect("{ const g = () => left; return g(); let left = 2; }", "early read, an earlier exec's name", priorNames([["left", 5]]));
    await asksNotInDialect("{ const g = () => { left = 7; }; g(); let left = 2; return left; }", "early write, an earlier exec's name", priorNames([["left", 5]]));
});

test("script a nested function over a later declaration runs as V8 does when the call comes after the declaration, or no outer name exists", async () => {
    for (const src of [
        "{ const g = () => v; let v = 2; return g(); }",
        "const a = () => b(); const b = () => 1; return a();",
        "const even = (n) => n === 0 ? true : odd(n - 1); const odd = (n) => n === 0 ? false : even(n - 1); return even(4);",
        "const g = () => v; var v = 3; return g();",
    ]) await scriptRule(src, `late or no outer name: ${src.slice(0, 48)}`);
    const r = await evalReadonly("return left;", null, {}, undefined, { realm: "worker", names: priorNames([["left", 5]]) });
    assert.equal(r.value, 5, "an earlier exec's name read plainly is its copied value");
});

test("policy a nested function over a name its block declares later is broken when an outer name of that spelling exists, and two arrows naming each other decide", () => {
    for (const [name, src] of [
        ["read, the policy's outer name", "(c) => { let v = 0; { const g = () => v; g(); let v = 2; return true; } }"],
        ["write, the policy's outer name", "(c) => { let v = 0; { const g = () => { v = 1; }; g(); let v = 2; return true; } }"],
        ["read, the environment's outer name", "(c) => { const g = () => Math.max(1, 2); g(); let Math = 1; return true; }"],
    ]) policyMustBreak(src, {}, `policy early ${name}`);
    policyDecides("(c) => { const a = () => b(); const b = () => 1; return a() === 1; }", {}, "policy two arrows naming each other");
    policyDecides("(c) => { const g = () => v; let v = 2; return g() === 2; }", {}, "policy call after the declaration");
});

// --- any read of `arguments` asks ---
// guards: src/readonly-exec/read-script.ts readScript, name; src/readonly-exec/evaluator.ts evalReadonly, evalPolicy

test("script any read of `arguments` asks as NotInDialect", async () => {
    for (const [name, src] of [
        ["top-level", "return arguments;"],
        ["in an arrow", "const f = () => arguments; return f();"],
        ["length in a function expression", "const f = function () { return arguments.length; }; return f(1, 2);"],
        ["index in a function expression", "const f = function () { return arguments[0]; }; return f(1);"],
        ["a parameter named arguments, read", "const f = (arguments) => arguments; return f(1);"],
    ]) await asksNotInDialect(src, `arguments ${name}`);
});

test("script a property named `arguments` or a parameter of another name answers V8's value", async () => {
    for (const src of [
        "const o = { arguments: 7 }; return o.arguments;",
        "const f = (args) => args; return f(1);",
    ]) await scriptRule(src, `arguments as a name: ${src}`);
});

test("policy reading `arguments` is broken; a property named `arguments` decides as V8 does", () => {
    policyMustBreak("(c) => { const f = function () { return arguments.length > 0; }; return !f(); }", {}, "policy arguments");
    policyDecides("(c) => { const o = { arguments: 7 }; return o.arguments === 7; }", {}, "policy property named arguments");
});
