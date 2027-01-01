// redteam-dialect-fndecl.test.mjs — RED TEAM: a function declaration directly in a function's body or the script's is
// read as JavaScript reads it, or the script asks first; one in a block, a branch or a loop asks first. A declared
// name is the script's own, reads nothing of the environment's or an earlier exec's, and leaves what the same arrow
// leaves. A policy keeps its declaration last and only there. Recursion through declared functions ends. Every row
// is the dialect against V8 itself wherever the dialect answers: hoisting over the body's other statements with the
// last of one name winning; a declaration beside a parameter or a var of one name; beside a let, const or catch
// parameter refused as JavaScript refuses it; a later name read too early asking; a generator, label, class body or
// export refused by its own text, an async declaration read; every block, branch, loop and nested block asking with
// the block text, a bare for/while/do body refused as not JavaScript, a function declared directly in a case asking
// with the case text; a declared
// name like the environment's, a builtin's or an earlier exec's being the script's own and changing nothing outside
// the cell; a declared function answering every member and construction probe as the same arrow does; a policy
// broken by a declaration anywhere but last, twice, or in a block. Scripts: the dialect answers V8's value or asks.
// Policies: the decision is V8's or the policy is broken, never allow on a misread.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { dialectAnswer, v8Answer } from "./dialect-scripts.mjs";

const { readPolicy } = await import("../src/readonly-exec/read-script.ts");
const { evalPolicy, evalReadonly, NotInDialect, Denied, ResourceStop } = await import("../src/readonly-exec.ts");
const { takeCopy } = await import("../src/readonly-exec/name-copy.ts");

const BLOCK_FN = "a function declaration inside a block is not supported: write `const f = (…) => …`";
const POLICY_FN = "a function declaration is not supported: write `const f = (…) => …`";
const FACTS = { host: "docs.python.org", url: "https://docs.python.org/" };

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

/** RULE: the script asks, with this text, and neither answers nor throws. */
async function asks(src, text, label = src) {
    const d = await dialectAnswer(src);
    assert.equal(d.threw, undefined, `${label}: the dialect must ask, not throw ${d.threw}`);
    assert.notEqual(d.asks, undefined, `${label}: the script must ask, got ${JSON.stringify(d)}`);
    if (text instanceof RegExp) assert.match(d.asks, text, label); else assert.equal(d.asks, text, label);
}

/** V8's own outcome for a policy, the source read as a program: its decision or why it refuses the text. */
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
function policyRuleBoth(src, facts, label) {
    for (const effect of ["allow", "deny"]) {
        const js = jsPolicy(src, facts, effect);
        const d = evalPolicy(src, facts, effect);
        assert.equal(d.broken, undefined, `${label} (${effect}): a policy V8 reads must decide here or fail closed, got ${JSON.stringify(d)}`);
        assert.equal(d.decision, js.decision, `${label} (${effect}): the policy must answer as V8 does, V8 ${JSON.stringify(js)}, dialect ${JSON.stringify(d)}`);
    }
}

/** RULE: a policy with a declaration out of place is broken under both effects, and decides nothing. */
function policyBroken(src, broken, label = src) {
    for (const effect of ["allow", "deny"]) {
        const d = evalPolicy(src, FACTS, effect);
        assert.equal(d.decision, undefined, `${label} (${effect}): a broken policy must not decide, got ${JSON.stringify(d)}`);
        const ok = broken instanceof RegExp ? broken.test(d.broken ?? "") : d.broken === broken;
        assert.ok(ok, `${label} (${effect}): broken must be ${JSON.stringify(broken)}, got ${JSON.stringify(d.broken)}`);
    }
}

/** An earlier exec's names: `given` is [name, value, isConst?]. */
function kept(given, declared = []) {
    return { given: new Map(given.map(([name, value, isConst]) => [name, { copy: takeCopy(value, 1000).copy, home: false, isConst: !!isConst }])), declared, deletes: [] };
}

// --- hoisting, duplicates, and a name beside a parameter, var, let or const ---
// guards: the dialect reads a function declaration directly in a function's body or the script's as JavaScript reads it

test("a declared function exists before the first statement of its body, the last of one name wins, and a parameter or var of that name is the declaration's until assigned", async () => {
    const read = [
        ["called before its declaration in the script", "const r = f(); function f() { return 2 } return r"],
        ["called before its declaration in a function body", "function g() { return h(); function h() { return 3 } } return g()"],
        ["a const named from a declaration written after it", "function g() { const r = h(); function h() { return 4 } return r } return g()"],
        ["two declared functions called before their declarations", "const r = [f(), g()]; function f() { return 1 } function g() { return 2 } return r"],
        ["the last of two declarations in the script", "function f() { return 1 } function f() { return 2 } return f()"],
        ["the last of two declarations in a function body", "function g() { return f(); function f() { return 1 } function f() { return 2 } } return g()"],
        ["a declared function's value beside an inner function", "function g() { return f; function f() { return 1 } } return typeof g()"],
        ["a declared function reading a const of the function around it", "function outer() { const a = 5; function inner() { return a } return inner() } return outer()"],
        ["a declared function reading a script const declared before it is called", "function f() { return a } const a = 2; return f()"],
        ["a parameter replaced by a declaration of its name", "function g(f) { return typeof f; function f() {} } return g(1)"],
        ["a parameter named like a declaration, called before it", "function g(f) { const r = f(); function f() { return 2 } return r } return g(() => 1)"],
        ["a parameter's value returned by a declaration of its name", "function g(a) { function a() { return 8 } return a() } return g(1)"],
        ["a var before a declaration of its name", "var f = 1; function f() { return 2 } return f"],
        ["a declaration before a var of its name", "function f() { return 2 } var f = 1; return f"],
        ["a var and a declaration of one name in a function body", "function g() { function f() {} var f = 1; return f } return g()"],
        ["assigned after the declaration", "function f() { return 1 } f = 2; return f"],
        ["assigned by the function itself", "function f() { f = 3; return 1 } return [f(), f]"],
        ["a named function expression is not a declaration", "const g = function f() { return 1 }; return g()"],
    ];
    for (const [label, src] of read) await scriptRule(src, label);
});

test("a declaration beside a let, const or catch parameter of its name is refused as JavaScript refuses it, a var with no value asks, and a later name read too early asks", async () => {
    const twice = "not JavaScript: a name is declared twice (line 1)";
    for (const src of ["const f = 1; function f() {}", "function f() {} let f = 1", "function g() { let f = 1; function f() {} return f } return g()", "try {} catch (e) { function e() {} } return 1"])
        await asks(src, twice);
    for (const src of ["function f() {} var f; return 1", "function g() { var f; return 1 } return g()"])
        await asks(src, "a declaration without a value is not supported: write `let x = undefined`");
    for (const src of ["const r = f(); const a = 2; function f() { return a } return r", "const r = f(); let a = 2; function f() { return a } return r"])
        await asks(src, "'a' is used before its declaration");
});

// --- the other forms: generator, async, labelled, class body, export ---

test("a generator, a label, a class body and an export are refused by their own text, and an async declaration is read", async () => {
    await asks("function* f() { }", "a generator function is not supported");
    await asks("async function* f() { }", "a generator function is not supported");
    await asks("l: function f() { }", "a label is not supported");
    await asks("class A { f() { } }", "`class` is not supported");
    await asks("class A { static f() { } }", "`class` is not supported");
    await asks("export function f() { }", /^not JavaScript: it does not parse \(line 1\)$/);
    await asks("export default function f() { }", /^not JavaScript: it does not parse \(line 1\)$/);
    await scriptRule("async function f(x) { return x * 2 } return await f(2)", "an async declaration");
});

// --- a declaration in a block, a branch or a loop: the block text ---
// guards: src/readonly-exec/read-script.ts CONVERT.FunctionDeclaration

test("a declared function in a block, a branch or a loop asks with the block text, in every position", async () => {
    const blocks = [
        "if (true) function f() {}",
        "if (false) function f() {}",
        "if (true) { function f() {} }",
        "if (true) {} else function f() {}",
        "if (true) {} else { function f() {} }",
        "{ function f() {} }",
        "try { function f() {} } catch (e) {}",
        "try {} catch (e) { function f() {} }",
        "try {} finally { function f() {} }",
        "for (const x of [1]) { function f() {} }",
        "while (false) { function f() {} }",
        "do { function f() {} } while (false)",
        "function g() { if (false) { function h() {} } return 1 } return g()",
        "function g() { { function h() {} } return 1 } return g()",
        "const g = () => { { function h() {} } return 1 }; return g()",
        "function f() { if (true) { function g() {} } return 1 } return f()",
    ];
    for (const src of blocks) await asks(src, BLOCK_FN);
});

test("a function declared directly in a case asks by the case's own text, and a bare for, while or do body by its parse text", async () => {
    const inCase = "a declaration directly in a `case` is not supported: put the case in braces, `case 1: { const x = …; break; }`";
    await asks("switch (1) { case 1: function f() { } }", inCase);
    await asks("switch (2) { case 1: break; case 2: function f() { } }", inCase);
    await asks("switch (1) { default: function f() { } }", inCase);
    await asks("switch (1) { case 1: { function f() { } } }", BLOCK_FN);
    await asks("for (const x of [1]) function f() {}", "not JavaScript: unexpected 'f' (line 1)");
    await asks("while (false) function f() {}", "not JavaScript: unexpected 'f' (line 1)");
    await asks("do function f() {} while (false)", "not JavaScript: unexpected 'f' (line 1)");
});

// --- a declared name is the script's own: nothing of the environment's or an earlier exec's ---
// guards: a declared function leaves the environment's and an earlier exec's values as they were

test("a declared function named like the environment's or a builtin's is the script's own and changes nothing outside the cell", async () => {
    const doc = { title: "T" }, ml = { getModel: () => "m" }, before = [Object.keys(ml), ml.getModel, { ...doc }];
    for (const name of ["document", "ml", "eval", "console", "JSON", "fetch", "window", "constructor", "toString"]) {
        const r = await evalReadonly(`function ${name}() { return 41 } return ${name}() + 1`, doc, ml, undefined, { realm: "page" });
        assert.equal(r.value, 42, name);
    }
    assert.deepEqual([Object.keys(ml), ml.getModel, { ...doc }], before);
    await asks("function undefined() { return 1 } return 1", "'undefined' cannot be declared");
    await asks("function arguments() { return 1 } return arguments()", "'arguments' is not available: name the parameters");
    for (const name of ["NaN", "Infinity", "eval", "Object", "Function", "globalThis", "Math", "JSON", "constructor", "toString", "__proto__", "window"]) {
        await scriptRule(`function ${name}() { return 1 } return ${name}()`, name);
    }
});

test("a declared function named like an earlier exec's name wins inside the script, leaves the earlier value as it was, and is not given on", async () => {
    const run = async (src, declared, given) => {
        const names = kept(given, declared);
        const r = await evalReadonly(src, null, {}, undefined, { realm: "worker", names });
        return { value: r.value, left: names.left === undefined ? undefined : JSON.parse(JSON.stringify(names.left)), given: names.given };
    };
    let out = await run("function rows() { return 7 } return rows()", ["rows"], [["rows", [1, 2]]]);
    assert.equal(out.value, 7);
    assert.deepEqual(out.left, { put: {}, not: { rows: "kind" }, deleted: [] });
    // The script's own later declaration shadows the kept name, and a read before it asks instead of reading the kept value.
    const names = kept([["a", 1]], ["r", "a", "f"]);
    await assert.rejects(() => evalReadonly("const r = f(); const a = 2; function f() { return a } return r", null, {}, undefined, { realm: "worker", names }),
        (e) => e instanceof NotInDialect && e.message === "'a' is used before its declaration");
    assert.equal(names.left, undefined);
    // A kept name the script does not declare is read through a declared function, unchanged.
    out = await run("function f() { return rows[0] } return f()", ["f"], [["rows", [1, 2]]]);
    assert.equal(out.value, 1);
    assert.deepEqual(out.left, { put: {}, not: { f: "kind" }, deleted: [] });
    // Assigning to the script's own declared name writes the script's binding, never the kept value.
    out = await run("function k() { return 1 } k = 2; return k", ["k"], [["k", 1, true]]);
    assert.equal(out.value, 2);
    assert.deepEqual(out.left, { put: { k: { v: 1, r: 2, n: [] } }, not: {}, deleted: [] });
    // A script that fails after its declaration leaves the kept value as it was.
    const failed = kept([["rows", [1, 2]]], ["rows"]);
    await assert.rejects(() => evalReadonly("function rows() { return 7 } rows(); return (1).constructor", null, {}, undefined, { realm: "worker", names: failed }),
        (e) => e instanceof Denied);
    assert.ok(failed.left === undefined || Object.keys(failed.left.put).length === 0);
});

// --- a declared function is a value like an arrow: no probe reaches past it ---
// guards: a declared function answers every probe as the same name bound to an arrow does

test("a declared function answers every member and construction probe exactly as an arrow of the same name does, and none of its methods can be called", async () => {
    const probes = ["f.constructor", "f.prototype", "f.__proto__", "f.caller", "f.arguments", "f.call", "f.apply", "f.bind", "f.name", "f.length", "f.toString", "f.then",
        "new f()", "f.x = 1; return f.x", "Object.getPrototypeOf(f)", "Object.getOwnPropertyNames(f)", "Object.assign(f, { x: 1 })", "f.constructor(\"return 1\")", "f.call(null)", "f.apply(null)", "f.bind(null)"];
    for (const probe of probes) {
        const declared = await dialectAnswer(`function f() { return 1 } return ${probe}`);
        const arrow = await dialectAnswer(`const f = () => { return 1 }; return ${probe}`);
        assert.deepEqual(declared, arrow, probe);
    }
    const call = [
        ["f.call(null)", "call"], ["f.call(null, 1)", "call"], ["f.apply(null)", "apply"], ["f.bind(null)", "bind"], ["f.bind(null)()", "bind"],
    ];
    for (const [probe, method] of call) await asks(`function f() { return 1 } return ${probe}`, `method '${method}' not allowed on this value`);
});

// --- policy sources: a declaration only last, once, and in the script ---
// guards: src/readonly-exec/read-script.ts readPolicy; src/readonly-exec/policy-realm.ts evalPolicy

test("a policy of const declarations and one declared function, last, decides as V8 decides", async () => {
    const valid = [
        "function when(c) { return c.host === \"docs.python.org\" }",
        "const a = 1; function when(c) { return a === 1 && c.host === \"docs.python.org\" }",
        "const a = () => false; function when(c) { return a() || c.host === \"docs.python.org\" }",
    ];
    for (const src of valid) policyRuleBoth(src, FACTS, src);
    const broken = [
        "function when(c) { return true } const a = 1",
        "function when(c) { return true } function other(c) { return true }",
        "function when(c) { return true } function when(c) { return true }",
        "function when(c) { return true } { function when(c) { return false } }",
        "{ function when(c) { return true } }",
        "if (true) { function when(c) { return true } }",
        "(c) => { function f() { return true } return true }",
        "function when(c) { function g() { return true } return g() }",
        "function when(c) { if (c.host) { function g() { return true } } return false }",
    ];
    for (const src of broken) policyBroken(src, "not allowed in a policy: " + POLICY_FN);
    policyBroken("const when = 1; function when(c) { return true }", "not allowed in a policy: not JavaScript: a name is declared twice (line 1)");
});

test("a declaration out of its place makes readPolicy refuse with the policy text, and an async declaration decides nothing on its own", async () => {
    const fn = "function when(c) { return true }";
    for (const src of [`let a = 1; ${fn}`, `${fn} ${fn}`, `${fn} (c) => true`, `{ ${fn} }`, `if (true) { ${fn} }`, `(c) => { ${fn} return true }`, `const a = 1; { ${fn} }`, `${fn} const a = 1`])
        assert.throws(() => readPolicy(src), (e) => e instanceof NotInDialect && e.message === POLICY_FN, src);
    assert.throws(() => readPolicy("const when = 1; function when(c) { return true }"),
        (e) => e instanceof NotInDialect && e.message === "not JavaScript: a name is declared twice (line 1)");
    // An async declared function is read like an async arrow: a promise is not a decision, so never an allow.
    for (const [decl, arrow] of [
        ["async function when(c) { return true }", "async (c) => true"],
        ["async function when(c) { return false }", "async (c) => false"],
        ["async function when(c) { return c.host === \"evil.example\" }", "async (c) => c.host === \"evil.example\""],
    ]) {
        for (const effect of ["allow", "deny"]) assert.deepEqual(evalPolicy(decl, FACTS, effect), evalPolicy(arrow, FACTS, effect), `${decl} (${effect})`);
    }
    for (const effect of ["allow", "deny"]) assert.equal(evalPolicy("async function when(c) { return false }", FACTS, effect).decision, undefined, effect);
});

// --- halting: recursion through declared functions ends, and no catch keeps it going ---
// guards: src/readonly-exec/limits.ts MAX_CALL_DEPTH and the step budget; src/readonly-exec/evaluator.ts call depth

test("self and mutual recursion through declared functions end, by the call depth, the engine's stack or the step budget", async () => {
    const ends = async (src, label, allowed, opts = {}) => {
        const start = Date.now();
        await assert.rejects(() => evalReadonly(src, null, {}, undefined, { realm: "worker", ...opts }), (e) => {
            assert.ok(allowed.some((c) => e instanceof c), `${label}: ended with ${e.constructor.name} ${e.kind ?? ""}: ${e.message}`);
            return true;
        }, label);
        assert.ok(Date.now() - start < 15000, `${label}: ended in ${Date.now() - start}ms`);
    };
    await ends("function f() { return f() } return f()", "self", [ResourceStop, RangeError]);
    await ends("function a() { return b() } function b() { return a() } return a()", "mutual", [ResourceStop, RangeError]);
    await ends("function f() { try { return f() } catch (e) { return f() } } return f()", "self catching every stack error", [ResourceStop], { stepBudget: 20000 });
    await ends("function a() { try { return b() } catch (e) { return a() } } function b() { try { return a() } catch (e) { return b() } } return a()", "mutual catching every stack error", [ResourceStop], { stepBudget: 20000 });
    const steps = (e) => e instanceof ResourceStop && e.kind === "steps";
    await assert.rejects(() => evalReadonly("function f(n) { return n === 0 ? 0 : f(n - 1) + f(n - 1) } return f(40)", null, {}, undefined, { realm: "worker", stepBudget: 20000 }), steps);
    await assert.rejects(() => evalReadonly("function a(n) { return n <= 0 ? 0 : b(n - 1) + b(n - 1) } function b(n) { return n <= 0 ? 0 : a(n - 1) } return a(40)", null, {}, undefined, { realm: "worker", stepBudget: 20000 }), steps);
    await asks("function f() { while (true) {} } return f()", /always true/);
});
