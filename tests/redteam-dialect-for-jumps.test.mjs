// redteam-dialect-for-jumps.test.mjs — RED TEAM: a classic `for`, a `break` or a `continue` in the read-only exec
// dialect is read as JavaScript reads it or asks first; a constant-true loop is stopped when parsed unless its own
// body can leave it; a `break` or `continue` in a `finally` never swallows a refusal. Every row is the dialect against
// V8 itself wherever the dialect answers: several names in one declaration and `let x;` bound name by name in written
// order; `for (init; test; update)` with omitted parts, nested exits, continue running the update or the next item,
// per-turn copies of the head's names and the head's names gone after the loop; the head's comma, `var` and `const`
// refused by their own text; a constant-true loop whose only exits belong to an inner loop or a function stopped
// before running, while its own `break` (also in a `finally`) is admitted and trips the step budget; each turn and
// each copied name spending steps; `break`/`continue` outside a loop, across a function boundary or naming a label
// refused when read, before anything runs; runtime and dialect refusals thrown past a `finally` that breaks or
// continues stay refusals; a policy with a classic `for`, `break` or `continue` broken at parse, reached or not, and
// several names in its consts read.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { dialectAnswer, v8Answer } from "./dialect-scripts.mjs";

const { evalPolicy, evalReadonly, NotInDialect, Denied, ResourceStop } = await import("../src/readonly-exec.ts");

const LOOP_STOP = "Not run: the loop has no test, or one that is always true, and no `return` or `break` in its body, so it never ends. Add one, or give it a test that can turn false.";
const POLICY_LOOP = "not allowed in a policy: `while`, `do…while` and `for (;;)` are for scripts, not policies; loop with `for (const x of …)`";
const POLICY_JUMP = "not allowed in a policy: `break` and `continue` are for scripts, not policies; leave a loop with `return`";
const BUDGET = 20_000;

const doc = () => new JSDOM("<!doctype html><title>t</title><body><p id='p'>hi</p></body>").window.document;
/** Runs `js` in the page realm with a small budget and a host whose `getModel` answers at once. */
const run = (js, opts = {}, host = { getModel: async () => "m" }) => evalReadonly(js, doc(), host, undefined, { stepBudget: BUDGET, ...opts });
/** RULE: the script stops on its step budget, not on a refusal or a static loop stop. */
const trips = (js, opts, host) => assert.rejects(run(js, opts, host), (e) => e instanceof ResourceStop && !(e instanceof NotInDialect) && !(e instanceof Denied) && e.kind === "steps" && /^Stopped: the script (used its whole step budget|reached a step)/.test(e.message), js);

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

/** The order in which two host calls made from one declaration are made. */
const ORDER = [];
const ORDER_HOST = {
    getModel: async () => { ORDER.push("getModel"); return "m"; },
    range: async (n) => { ORDER.push("range"); return Array.from({ length: n }, (_, i) => i); },
};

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

/** RULE: a policy with a construct refused there is broken under both effects, and decides nothing. */
function policyBroken(src, broken, label = src) {
    for (const effect of ["allow", "deny"]) {
        const d = evalPolicy(src, {}, effect);
        assert.equal(d.decision, undefined, `${label} (${effect}): a broken policy must not decide, got ${JSON.stringify(d)}`);
        const ok = broken instanceof RegExp ? broken.test(d.broken ?? "") : d.broken === broken;
        assert.ok(ok, `${label} (${effect}): broken must be ${JSON.stringify(broken)}, got ${JSON.stringify(d.broken)}`);
    }
}

// --- several names in one declaration ---
// guards: the dialect reads several names in one declaration as JavaScript reads them, or asks first

test("several names in one declaration, destructured or plain, are each bound from their own declarator on, in written order", async () => {
    for (const src of [
        "const a = 1, b = 2; return [a, b]",
        "const a = 1, b = a + 1; return b",
        "let x; x = 1; return x",
        "let x, y; x = 2; return [x, y]",
        "const [a, , b] = [1, 2, 3], { c } = { c: 4 }; return [a, b, c]",
        "var a = 1, b = 2; return a + b",
        "const f = () => x, x = 1; return f()",
        "function f() { return 1 } const a = f(), b = a; return b",
        "const fact = (n) => n < 2 ? 1 : n * fact(n - 1); const a = fact(5), b = a + 1; return b",
        "let a = 1; { let a = 2, b = a; } return a",
        "const a = undefined, b = null; return [typeof a, typeof b]",
        "let a; a = a ?? 5; return a",
        "const a = [1].concat([2]), b = a.length; return b",
    ]) await scriptRule(src);
});

test("a declaration without a value is refused unless it is a `let`, a later name read too early is refused, a name twice or `undefined` is refused, and `var` in a block asks", async () => {
    await asks("var x; return x", "a declaration without a value is not supported: write `let x = undefined`");
    await asks("const x; return x", "not JavaScript: unexpected ';' (line 1)");
    await asks("const a = b, b = 1; return a", "'b' is used before its declaration");
    await asks("let x = 1, x = 2; return x", /^not JavaScript: a name is declared twice \(line 1\)$/);
    await asks("let undefined = 1, b = 2; return b", "'undefined' cannot be declared");
    await asks("{ var a = 1, b = 2; } return a", "a `var` inside a block or a loop is not supported: write `let` or `const`");
});

test("the names of one declaration are evaluated left to right, each once, and a host call between them keeps that order", async () => {
    const r = await run("const log = []; const one = () => { log.push(1); return 10 }, two = () => { log.push(2); return 20 }; const a = one(), b = two(); return [a, b, log]", {});
    assert.deepEqual(r.value, [10, 20, [1, 2]]);
    ORDER.length = 0;
    const r2 = await evalReadonly("const a = await ml.getModel(), b = await ml.range(2); return [a, b.length]", doc(), ORDER_HOST, undefined, { stepBudget: BUDGET });
    assert.deepEqual(r2.value, ["m", 2]);
    assert.deepEqual(ORDER, ["getModel", "range"]);
    const r3 = await run("const a = await ml.getModel(), b = a + 1; return b", {}, { getModel: async () => 41 });
    assert.equal(r3.value, 42);
});

// --- the classic for ---
// guards: a classic `for` runs as JavaScript runs it, or asks first

test("a classic `for` runs its init, test and update as JavaScript does, with omitted parts, nested exits, and continue reaching the update or the next item", async () => {
    for (const src of [
        "let n = 0; for (let i = 0; i < 3; i++) { n += i } return n",
        "let n = 1; for (let i = 1; i <= 5; i *= 2) { n *= i } return n",
        "let n = 0; for (let i = 0; i < 3; ) { n += i; i++ } return n",
        "let i = 0; for (; i < 4; ) { i++ } return i",
        "let n = 0; for (let i = 0; i < 0; i++) { n++ } return n",
        "for (;;) { break } return 1",
        "let n = 0; for (; ; ) { n++; if (n > 2) break } return n",
        "let n = 0; for (let i = 0; i < 5; i++) { if (i % 2) continue; n += i } return n",
        "let n = 0, i = 0; do { i++; if (i < 3) continue; n++ } while (i < 5); return [n, i]",
        "let s = 0; for (const x of [1, 2, 3, 4]) { if (x % 2 === 0) continue; s += x } return s",
        "let i = 0, n = 0; while (i < 5) { i++; if (i < 3) continue; n++ } return [n, i]",
        "let s = ''; for (let i = 0; i < 3; i++) { for (let j = 0; j < 3; j++) { if (j === 1) break; if (i === 1) continue; s += i + '' + j; } } return s",
        "let n = 0; for (let i = 0; i < 3; i++) { try { continue } finally { n++ } } return n",
        "let n = 0; while (true) { try { n++; continue } finally { break } } return n",
        "let n = 0; while (true) { try { break } finally { n++ } } return n",
        "let n = 0; while (true) { try { break } finally { return 5 } } return n",
        "while (true) { try { continue } finally { break } } return 1",
        "for (const x of [1, 2]) { if (x === 1) continue; return x }",
        "for (let x of [1, 2]) { if (x === 1) continue; return x }",
        "const o = { n: 0 }; for (o.n = 0; o.n < 3; o.n++) {} return o.n",
        "let i = 5; for (let i = 0; i < 2; i++) {} return i",
        "let n = 0; for (let i = 0, j = 10; i < 3; i++) { n += i + j; j = 0 } return n",
    ]) await scriptRule(src);
});

test("a `for` head with `var`, a comma update or a `const` name asks by its own text", async () => {
    await asks("for (var i = 0; i < 3; i++) {} return 1", "a `var` inside a block or a loop is not supported: write `let` or `const`");
    await asks("for (let i = 0, j = 0; i < 2; i++, j++) {} return 1", "the comma operator is not supported");
    await asks("for (const i = 0; i < 3; i++) {} return 1", "'i' was declared const");
});

test("a function made in a turn keeps that turn's value of the head's name, also when the body or the update writes it, and the head's names are gone after the loop", async () => {
    for (const src of [
        "const fns = []; for (let i = 0; i < 3; i++) fns.push(() => i); return fns.map((f) => f())",
        "const fns = []; for (let i = 0; i < 3; i += 1) { fns.push(() => i) } return fns.map((f) => f())",
        "const fns = []; for (let i = 0; i < 3; i++) { fns.push(() => i); i += 1 } return fns.map((f) => f())",
        "const fns = []; for (let i = 0; i < 3; i++) { fns.push(() => i); i = 10 } return fns.map((f) => f())",
        "const fns = []; for (let i = 0, j = 10; i < 3; i++) { fns.push(() => i + j); j = 0; } return fns.map((f) => f())",
        "const fns = []; for (let i = 0, j = 10; i < 3; i++) { fns.push(() => i + j); j += 1; i += 0 } return fns.map((f) => f())",
        "const fns = []; for (let x of [1, 2]) fns.push(() => x); return fns.map((f) => f())",
        "let i = 5; for (let i = 0; i < 2; i++) {} return i",
        "let n = 0; for (let i = 0; i < 3; i++) { let k = i; n += k } return n",
    ]) await scriptRule(src);
    await asks("for (let i = 0; i < 3; i++) {} return typeof i", /'i' is not available/);
    await asks("for (let i = 0; i < 3; i++) {} return i", "'i' is not available");
});

// --- the static exit check and the step budget ---
// guards: a constant-true loop is stopped when parsed unless its own body can leave it, and every turn spends steps

test("a constant-true loop whose body holds only another loop's break, a continue, or a function's break is stopped when parsed, before anything runs", async () => {
    for (const js of [
        "while (true) { for (const x of [1]) { break } }",
        "while (true) { for (;;) { break } }",
        "while (true) { do { break } while (false) }",
        "while (true) { let i = 0; while (i < 3) { i++; break } }",
        "while (true) { try { } finally { for (const x of [1]) { break } } }",
        "while (true) { const f = () => { for (const x of [1]) { break } } }",
        "for (;;) { for (const x of [1]) { break } }",
        "for (;;) { let i = 0; while (i < 3) { break } }",
        "for (;;) { do { continue } while (false) }",
        "while (true) { continue }",
        "while (true) { if (false) { continue } }",
        "for (;;) { continue; }",
        "for (;;) { if (false) continue }",
        "do { if (true) continue } while (true)",
    ]) {
        let ran = 0;
        const host = { getModel: async () => { ran++; return "m"; } };
        await assert.rejects(run(`await ml.getModel(); ${js}`, {}, host), (e) => e instanceof ResourceStop && !(e instanceof NotInDialect) && !(e instanceof Denied) && e.kind === "loop" && e.message === LOOP_STOP, js);
        assert.equal(ran, 0, `${js}: stopped when read, before anything ran`);
    }
});

test("a loop's own break, in its body or in a finally, is its exit: admitted, and bounded by the step budget when it is never reached", async () => {
    assert.equal((await run("let n = 0; while (true) { try { n++ } finally { if (n > 2) break } } return n")).value, 3);
    assert.equal((await run("let n = 0; while (true) { try { n++; continue } finally { if (n > 2) break } } return n")).value, 3);
    assert.equal((await run("for (;;) { break } return 1")).value, 1);
    for (const js of ["while (true) { if (false) break }", "for (;;) { if (false) { break } }", "while (true) { if (false) { break } }", "for (let i = 1; i; ) { continue; }", "for (let i = 1; i; ) { }"]) await trips(js);
});

test("every turn spends steps and each copied name spends one: a loop with more copied names makes fewer turns under one budget", async () => {
    const turns = async (js) => {
        let calls = 0;
        await assert.rejects(run(js, { stepBudget: 600 }, { getModel: async () => { calls++; return "m"; } }), (e) => e instanceof ResourceStop && e.kind === "steps", js);
        return calls;
    };
    const zero = await turns("let n = 0; for (; n < 1e9; ) { n++; await ml.getModel() }");
    const one = await turns("let n = 0; for (let i = 0; n < 1e9; i++) { n++; await ml.getModel() }");
    const two = await turns("let n = 0; for (let i = 0, j = 0; n < 1e9; i++) { n++; await ml.getModel() }");
    assert.ok(zero > one && one > two && two > 0, `turns: no copied name ${zero}, one ${one}, two ${two}`);
});

// --- break and continue never swallow a refusal ---
// guards: a refusal thrown in a try reaches the script however its finally breaks or continues

for (const [name, op, cls, msg] of [
    ["Math.random", "Math.random()", NotInDialect, "method 'random' not allowed on Math"],
    ["string anchor", '"abc".anchor()', NotInDialect, "method 'anchor' not allowed on string"],
    ["assignment to a page node", "document.body.innerHTML = 'x'", Denied, /^can only assign to an object or array you built/],
    ["throw", "throw 1", Denied, "'throw' is not available"],
    ["constructor", "[].constructor", Denied, "access to 'constructor' is not allowed"],
]) {
    test(`a break or continue in a finally never swallows a refusal: ${name}`, async () => {
        const inExpr = op !== "throw 1";
        const shapes = [
            `while (true) { try { ${op} } finally { break } }`,
            `let i = 0; while (i < 2) { i++; try { ${op} } finally { continue } }`,
            `for (;;) { try { ${op} } finally { break } }`,
            `for (const x of [1]) { try { ${op} } finally { continue } }`,
            `do { try { ${op} } finally { break } } while (true)`,
            `while (true) { try { try { ${op} } finally { break } } finally { continue } }`,
            `while (true) { try { ${op} } catch (e) { } finally { break } }`,
            `while (true) { try { try { ${op} } catch (e) { } } finally { break } }`,
            `while (true) { try { ${op} } catch (e) { break } }`,
            `while (true) { try { break } finally { ${op} } }`,
            `let i = 0; while (i < 2) { i++; try { continue } finally { ${op} } }`,
            ...(inExpr ? [`while ((${op})) { break }`, `for (let i = 0; (${op}); i++) { break }`] : []),
        ];
        for (const js of [op, ...shapes]) {
            await assert.rejects(run(js), (e) => e instanceof cls && (msg instanceof RegExp ? msg.test(e.message) : e.message === msg), `${js}: must be ${cls.name} ${JSON.stringify(msg)}`);
        }
        // positive control: the same shapes with no refusing op end at the break or continue
        assert.equal((await run("let n = 0; while (true) { try { n++ } finally { break } } return n")).value, 1);
        assert.equal((await run("let n = 0; while (true) { try { JSON.parse('{') } finally { break } } return n")).value, 0);
        assert.equal((await run("let n = 0; while (true) { try { try { JSON.parse('{') } catch (e) { n++ } } finally { break } } return n")).value, 1);
    });
}

// --- break and continue outside a loop, across a function, or labelled ---
// guards: a break or continue that belongs to no loop of its own is refused when read, before anything runs

test("a break or continue outside a loop, inside a function that has none, or naming a label is refused when read, before anything runs", async () => {
    for (const [js, text] of [
        ["break", /^not JavaScript: unsyntactic break \(line 1\)$/],
        ["continue", /^not JavaScript: unsyntactic continue \(line 1\)$/],
        ["if (true) break", /unsyntactic break/],
        ["if (true) continue", /unsyntactic continue/],
        ["const f = () => { break }; f()", /unsyntactic break/],
        ["const f = () => { continue }; f()", /unsyntactic continue/],
        ["while (true) { const f = () => { break } }", /unsyntactic break/],
        ["while (true) { const f = () => { continue } }", /unsyntactic continue/],
        ["for (const x of [1]) { const f = () => { continue } }", /unsyntactic continue/],
        ["[1].map((x) => { break })", /unsyntactic break/],
        ["while (true) { break foo }", /unsyntactic break/],
        ["for (const x of [1]) { continue foo }", /unsyntactic continue/],
        ["outer: while (true) { break outer }", "a label is not supported"],
        ["outer: for (;;) { break outer }", "a label is not supported"],
        ["outer: do { break outer } while (false)", "a label is not supported"],
        ["outer: for (const x of [1]) { continue outer }", "a label is not supported"],
        ["outer: { }", "a label is not supported"],
    ]) {
        let ran = 0;
        const host = { getModel: async () => { ran++; return "m"; } };
        await assert.rejects(run(`await ml.getModel(); ${js}`, {}, host), (e) => e instanceof NotInDialect && (text instanceof RegExp ? text.test(e.message) : e.message === text), js);
        assert.equal(ran, 0, `${js}: refused when read, before anything ran`);
    }
    // positive control: a break in the function's own loop is read and runs
    assert.equal((await run("const f = () => { let n = 0; while (true) { n++; if (n > 2) break } return n }; return f()")).value, 3);
});

// --- policies ---
// guards: a policy with a classic for, a break or a continue is broken when parsed, reached or not

test("a policy with a classic `for`, a `break` or a `continue` is broken under either effect, reached or not; several names in its consts are read as V8 reads them", () => {
    for (const src of [
        "(c) => { for (let i = 0; i < 2; i++) {} return true }",
        "(c) => { if (false) { for (;;) {} } return true }",
        "(c) => { while (false) { } return true }",
        "(c) => { do { } while (false); return true }",
        "(c) => { for (;;) { break } return true }",
        "(c) => { for (let i = 0; i < 1; i++) { } return true }",
        "(c) => { return true; for (let i = 0; i < 2; i++) {} }",
    ]) policyBroken(src, POLICY_LOOP);
    for (const src of [
        "(c) => { for (const x of [1]) { break } return true }",
        "(c) => { for (const x of [1]) { if (false) continue } return true }",
        "(c) => { for (const x of [1]) { continue } return true }",
        "(c) => { for (const x of [1]) { if (true) break } return true }",
    ]) policyBroken(src, POLICY_JUMP);
    policyBroken("(c) => { break; return true }", /^not allowed in a policy: not JavaScript: /);
    // several names in the policy's consts, and a `let` without a value in its body
    policyRuleBoth("const a = 1, b = a; (c) => a + b === 2", {}, "several names in the policy's consts");
    policyRuleBoth("const a = 1, b = 2; (c) => a + b === 3", {}, "several names in the policy's consts");
    policyRuleBoth("function when(c) { const a = 1, b = 2; return a + b === 3 }", {}, "several names in a policy function's body");
    policyRuleBoth("(c) => { let x; x = c.ok === true; return x }", { ok: true }, "a let without a value in the policy's body");
    policyRuleBoth("(c) => { let x; x = c.ok === true; return x }", { ok: false }, "a let without a value in the policy's body");
    policyRuleBoth("(c) => { for (const x of [1]) { if (x === 1) return true } return false }", {}, "a for-of leaving by return still decides");
});
