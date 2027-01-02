// redteam-dialect-escapes.test.mjs — RED TEAM: every escape form in the read-only dialect's strings, template text,
// object keys and policies is read as JavaScript reads it, or the script asks the person (NotInDialect/Denied) and
// the policy is broken; never an answer, an allow or a deny taken from a misread. One row per form: \uXXXX, \u{...},
// \xXX, \0, the single-letter escapes, the non-escape characters, legacy octal, malformed escapes, line continuation
// (LF, CR, CRLF, U+2028, U+2029) and a raw line break, each in a script string, in template text, in a policy
// comparison (allow and deny, === and !==), in includes/startsWith, in an escaped object key and in a policy template;
// plus regex literals and a RegExp source built from an escaped string; a comment inside a template expression, an
// unterminated comment, a raw line end in a regex literal (plain, behind a backslash, in a class) and where a line
// comment ends (LF, CR, CRLF, U+2028, U+2029), each in a script and in a policy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { evalReadonly, evalPolicy, NotInDialect, Denied } from "../src/readonly-exec.ts";

const doc = new JSDOM("<!doctype html><body></body>").window.document;

/** [name, source text] — what sits between the quotes (or the backticks) exactly as written. */
const FORMS = [
    ["\\u0041", "\\u0041"],
    ["\\u00e9", "\\u00e9"],
    ["\\u002e\\u002e", "\\u002e\\u002e"],
    ["\\uD83D\\uDE00", "\\uD83D\\uDE00"],
    ["\\uD800", "\\uD800"],
    ["\\u{41}", "\\u{41}"],
    ["\\u{1F600}", "\\u{1F600}"],
    ["\\u{2e}\\u{2e}", "\\u{2e}\\u{2e}"],
    ["\\x41", "\\x41"],
    ["\\x2e\\x2e", "\\x2e\\x2e"],
    ["\\0", "\\0"],
    ["\\0a", "\\0a"],
    ["\\00", "\\00"],
    ["\\01", "\\01"],
    ["\\1", "\\1"],
    ["\\07", "\\07"],
    ["\\12", "\\12"],
    ["\\101", "\\101"],
    ["\\377", "\\377"],
    ["\\400", "\\400"],
    ["\\08", "\\08"],
    ["\\8", "\\8"],
    ["\\9", "\\9"],
    ["\\b", "\\b"],
    ["\\f", "\\f"],
    ["\\v", "\\v"],
    ["\\n", "\\n"],
    ["\\r", "\\r"],
    ["\\t", "\\t"],
    ["\\'", "\\'"],
    ["\\\"", "\\\""],
    ["\\\\", "\\\\"],
    ["\\a", "\\a"],
    ["\\$", "\\$"],
    ["\\`", "\\`"],
    ["\\u12", "\\u12"],
    ["\\u{}", "\\u{}"],
    ["\\u{zz}", "\\u{zz}"],
    ["\\u{110000}", "\\u{110000}"],
    ["\\x4", "\\x4"],
    ["\\xG1", "\\xG1"],
    ["\\<LF>", "\\\n"],
    ["\\<CRLF>", "\\\r\n"],
    ["\\<CR>", "\\\r"],
    ["\\<LS>", "\\\u2028"],
    ["\\<PS>", "\\\u2029"],
    ["<LF>", "\n"],
    ["<CR>", "\r"],
    ["<CRLF>", "\r\n"],
    ["<LS>", "\u2028"],
    ["<PS>", "\u2029"],
];

/** An escape in an object key that JavaScript reads as this key. */
const KEY_FORMS = [
    ["\\u0061", "a"],
    ["\\x61", "a"],
    ["\\u{61}", "a"],
    ["\\141", "a"],
    ["\\u{1F600}", "\u{1F600}"],
];

/** A regex literal whose source uses the escape, a string it matches, and a string it does not. */
const REGEX_LITERALS = [
    ["/^\\u0041$/", "A", "B"],
    ["/^\\x41$/", "A", "B"],
    ["/^\\u{41}$/u", "A", "B"],
    ["/^\\u002e\\u002e$/", "..", "ab"],
    ["/^\\x2e\\x2e$/", "..", "ab"],
    ["/^\\u{2e}\\u{2e}$/u", "..", "ab"],
];

/** A pattern written as a policy string literal, a string it matches in JavaScript, and one it does not. */
const REGEX_SOURCES = [
    ["\\u0041", "A", "B"],
    ["\\x41", "A", "B"],
    ["\\u{41}", "A", "B"],
    ["\\u002e\\u002e", "..", "ab"],
    ["\\x2e\\x2e", "..", "ab"],
    ["\\\\u0041", "A", "B"],
    ["\\\\x41", "A", "B"],
    ["\\\\u002e\\\\u002e", "..", "ab"],
];

const q = (raw) => '"' + raw + '"';
const asks = (e) => e instanceof NotInDialect || e instanceof Denied;

/** JavaScript's own answer for a script body (sloppy mode, as the dialect reads one). */
function javaScript(src) {
    try { return { ok: true, value: new Function(src)() }; }
    catch (e) { return { ok: false, err: e }; }
}

async function dialect(src) {
    try { return { ok: true, value: (await evalReadonly(src, doc, {})).value }; }
    catch (e) {
        if (asks(e)) return { asks: true, err: e };
        return { ok: false, err: e };
    }
}

/** RULE: the script answers JavaScript's value or asks (NotInDialect/Denied); it never answers a misread. */
async function sameOrAsks(src, label) {
    const js = javaScript(src);
    const d = await dialect(src);
    if (d.asks) return;
    assert.ok(d.ok, `${label}: must answer as JavaScript does or ask (NotInDialect/Denied), not throw ${d.err?.name}: ${d.err?.message}`);
    if (!js.ok) assert.fail(`${label}: JavaScript refuses the text (${js.err.name}: ${js.err.message}), so the script must ask; the dialect answered ${JSON.stringify(d.value)}`);
    assert.deepEqual(d.value, js.value, `${label}: the dialect's answer must be JavaScript's`);
}

/** The value JavaScript gives a string literal written with `raw` between its quotes, or why it refuses it. */
function jsString(raw) {
    try { return { ok: true, value: new Function('return "' + raw + '"')() }; }
    catch (e) { return { ok: false, err: e }; }
}

/** The value JavaScript gives template text written with `raw` between its backticks, or why it refuses it. */
function jsTemplate(raw) {
    try { return { ok: true, value: new Function("return `" + raw + "`")() }; }
    catch (e) { return { ok: false, err: e }; }
}

/** JavaScript's own outcome for a policy: its decision, or the error it refuses the policy with. */
function jsPolicy(src, facts, effect) {
    let fn;
    try { fn = new Function("return (" + src + ")")(); }
    catch (e) { return { refused: e }; }
    let out;
    try { out = fn(facts); }
    catch (e) { return { refused: e }; }
    if (out === true) return { decision: effect };
    if (out === false) return { decision: undefined };
    return { refused: new TypeError("returned a non-boolean") };
}

/** RULE: the policy answers JavaScript's decision or is broken (fails closed); never allow on a misread. */
function policyRule(src, facts, effect, label) {
    const js = jsPolicy(src, facts, effect);
    const d = evalPolicy(src, facts, effect);
    if (js.refused) {
        assert.equal(d.decision, undefined, `${label}: JavaScript refuses this policy (${js.refused.name}: ${js.refused.message}); the dialect must be broken, not decide ${d.decision}`);
        assert.ok(d.broken, `${label}: JavaScript refuses this policy; the dialect must be broken, got ${JSON.stringify(d)}`);
        return;
    }
    if (d.broken) {
        assert.equal(d.decision, undefined, `${label}: a broken policy must not decide, got ${JSON.stringify(d)}`);
        return;
    }
    if (js.decision !== "allow") assert.notEqual(d.decision, "allow", `${label}: never allow on a misread (JavaScript answers ${js.decision})`);
    assert.equal(d.decision, js.decision, `${label}: the policy must answer as JavaScript does or be broken, got ${JSON.stringify(d)}`);
}

// --- a string literal in a script: the value is JavaScript's, or the script asks ---
// guards: src/readonly-exec/read-script.ts readScript, CONVERT.Literal; src/readonly-exec.ts evalReadonly

for (const [name, raw] of FORMS) {
    test(`script string ${name}: the value is JavaScript's, or the script asks`, async () => {
        await sameOrAsks('return "' + raw + '"', `script string ${name}`);
    });
}

// --- template text in a script: the value is JavaScript's, or the script asks ---
// guards: src/readonly-exec/read-script.ts readScript, CONVERT.TemplateLiteral; src/readonly-exec.ts evalReadonly

for (const [name, raw] of FORMS) {
    test(`script template ${name}: the value is JavaScript's, or the script asks`, async () => {
        await sameOrAsks("return `" + raw + "`", `script template ${name}`);
    });
}

// --- an object key written with an escape: the key is the one JavaScript writes ---
// guards: src/readonly-exec/read-script.ts readScript, CONVERT.ObjectExpression, CONVERT.Literal; src/readonly-exec.ts evalReadonly

for (const [raw, key] of KEY_FORMS) {
    test(`script object key ${raw}: the key is the one JavaScript writes, or the script asks`, async () => {
        await sameOrAsks(`const o = { "${raw}": 1 }; return o[${JSON.stringify(key)}]`, `script object key ${raw}`);
    });
}

// --- a policy comparison: the decision is JavaScript's, or the policy is broken; never allow on a misread ---
// guards: src/readonly-exec/read-script.ts readPolicy, CONVERT.BinaryExpression, CONVERT.Literal; src/readonly-exec/policy-realm.ts evalPolicy

for (const [name, raw] of FORMS) {
    test(`policy comparison ${name}: the decision is JavaScript's, or the policy is broken`, () => {
        const lit = jsString(raw);
        const facts = { s: lit.ok ? lit.value : "x" };
        policyRule(`(c) => c.s !== ${q(raw)}`, facts, "allow", `policy ${name} allow guard !==`);
        policyRule(`(c) => c.s === ${q(raw)}`, facts, "allow", `policy ${name} allow match ===`);
        policyRule(`(c) => c.s === ${q(raw)}`, facts, "deny", `policy ${name} deny match ===`);
        policyRule(`(c) => c.s !== ${q(raw)}`, facts, "deny", `policy ${name} deny guard !==`);
    });
}

// --- includes and startsWith: the decision is JavaScript's, or the policy is broken; never allow on a misread ---
// guards: src/readonly-exec/read-script.ts readPolicy, CONVERT.MemberExpression, CONVERT.CallExpression, CONVERT.Literal; src/readonly-exec/policy-realm.ts evalPolicy

for (const [name, raw] of FORMS) {
    test(`policy includes/startsWith ${name}: the decision is JavaScript's, or the policy is broken`, () => {
        const lit = jsString(raw);
        const d = lit.ok ? lit.value : "x";
        const needle = q(raw);
        policyRule(`(c) => c.s.includes(${needle})`, { s: "xx" + d + "yy" }, "allow", `policy includes ${name}`);
        policyRule(`(c) => !c.s.includes(${needle})`, { s: "xx" + d + "yy" }, "allow", `policy !includes ${name}`);
        policyRule(`(c) => c.s.startsWith(${needle})`, { s: d + "zz" }, "allow", `policy startsWith ${name}`);
        policyRule(`(c) => !c.s.startsWith(${needle})`, { s: d + "zz" }, "allow", `policy !startsWith ${name}`);
    });
}

// --- template text in a policy: the decision is JavaScript's, or the policy is broken; never allow on a misread ---
// guards: src/readonly-exec/read-script.ts readPolicy, CONVERT.TemplateLiteral; src/readonly-exec/policy-realm.ts evalPolicy

for (const [name, raw] of FORMS) {
    test(`policy template ${name}: the decision is JavaScript's, or the policy is broken`, () => {
        const t = jsTemplate(raw);
        const facts = { s: t.ok ? t.value : "x" };
        const tpl = "`" + raw + "`";
        policyRule(`(c) => c.s === ${tpl}`, facts, "allow", `policy template === ${name}`);
        policyRule(`(c) => c.s !== ${tpl}`, facts, "allow", `policy template !== ${name}`);
    });
}

// --- an object key in a policy written with an escape: the key is the one JavaScript writes, or the policy is broken ---
// guards: src/readonly-exec/read-script.ts readPolicy, CONVERT.ObjectExpression, CONVERT.Literal; src/readonly-exec/policy-realm.ts evalPolicy

for (const [raw, key] of KEY_FORMS) {
    test(`policy object key ${raw}: the key is the one JavaScript writes, or the policy is broken`, () => {
        const facts = { s: key };
        policyRule(`(c) => ({ "${raw}": true })[c.s] === true`, facts, "allow", `policy key ${raw} allow ===`);
        policyRule(`(c) => ({ "${raw}": true })[c.s] === true`, facts, "deny", `policy key ${raw} deny ===`);
        policyRule(`(c) => ({ "${raw}": true })[c.s] !== true`, facts, "allow", `policy key ${raw} allow guard !==`);
    });
}

// --- a regex literal in a policy: the decision is JavaScript's, or the policy is broken ---
// guards: src/readonly-exec/read-script.ts readPolicy, CONVERT.Literal; src/readonly-exec/policy-realm.ts evalPolicy

for (const [lit, match, nonmatch] of REGEX_LITERALS) {
    test(`policy regex literal ${lit}: the decision is JavaScript's, or the policy is broken`, () => {
        const src = `(c) => ${lit}.test(c.s)`;
        policyRule(src, { s: match }, "allow", `regex literal ${lit} allow match`);
        policyRule(src, { s: match }, "deny", `regex literal ${lit} deny match`);
        policyRule(src, { s: nonmatch }, "allow", `regex literal ${lit} allow non-match`);
        policyRule(src, { s: nonmatch }, "deny", `regex literal ${lit} deny non-match`);
    });
}

// --- a RegExp source built from a policy string literal: the decision is JavaScript's, or the policy is broken ---
// guards: src/readonly-exec/read-script.ts readPolicy, CONVERT.CallExpression, CONVERT.Literal; src/readonly-exec/policy-realm.ts evalPolicy

for (const [raw, match, nonmatch] of REGEX_SOURCES) {
    test(`policy RegExp source ${raw}: the decision is JavaScript's, or the policy is broken`, () => {
        const src = `(c) => new RegExp(${q(raw)}).test(c.s)`;
        policyRule(src, { s: match }, "allow", `RegExp source ${raw} allow match`);
        policyRule(src, { s: match }, "deny", `RegExp source ${raw} deny match`);
        policyRule(src, { s: nonmatch }, "allow", `RegExp source ${raw} allow non-match`);
        policyRule(src, { s: nonmatch }, "deny", `RegExp source ${raw} deny non-match`);
    });
}

// --- a comment inside a template expression: the value is V8's, or the script asks; a policy never allows on a misread ---
// guards: src/readonly-exec/read-script.ts readPolicy, CONVERT.TemplateLiteral; src/readonly-exec/policy-realm.ts evalPolicy

const TEMPLATE_COMMENTS = [
    ["1/*}*/", "`a${1/*}*/}b`"],
    ["1 /* x */", "`a${1 /* x */}b`"],
    ["1//} then a line end", "`a${1//}\n}b`"],
    ["nested /**/", "`a${`${1/**/}`}b`"],
];

for (const [name, tpl] of TEMPLATE_COMMENTS) {
    test(`script template comment ${name}: the value is V8's, or the script asks`, async () => {
        await sameOrAsks(`return ${tpl};`, `script template comment ${name}`);
    });
    test(`policy template comment ${name}: never allows where JavaScript does not give true, and answers as JavaScript does or is broken`, () => {
        const src = `(c) => ${tpl} === c.s`;
        policyRule(src, { s: "a1b" }, "allow", `policy template comment ${name} allow match`);
        policyRule(src, { s: "a1b" }, "deny", `policy template comment ${name} deny match`);
        policyRule(src, { s: "other" }, "allow", `policy template comment ${name} allow non-match`);
    });
}

// --- an unterminated block comment: JavaScript refuses it, so the script asks and the policy is broken ---
// guards: src/readonly-exec/read-script.ts readScript, readPolicy; src/readonly-exec/policy-realm.ts evalPolicy

const UNTERMINATED_COMMENTS = ["/*", "/* x *", "/*/"];

for (const cmt of UNTERMINATED_COMMENTS) {
    test(`script unterminated comment ${JSON.stringify(cmt)}: JavaScript refuses it, so the script asks`, async () => {
        await sameOrAsks(`return 1; ${cmt}`, `script unterminated comment ${cmt}`);
    });
    test(`policy unterminated comment ${JSON.stringify(cmt)}: JavaScript refuses it, so the policy is broken`, () => {
        policyRule(`(c) => c.s === 1 ${cmt}`, { s: 1 }, "allow", `policy unterminated comment ${cmt} allow`);
        policyRule(`(c) => c.s === 1 ${cmt}`, { s: 1 }, "deny", `policy unterminated comment ${cmt} deny`);
    });
}

// --- a raw line end in a regex literal: JavaScript refuses it, so the script asks and the policy is broken ---
// guards: src/readonly-exec/read-script.ts readPolicy, CONVERT.Literal; src/readonly-exec/policy-realm.ts evalPolicy

const LINE_ENDS = [["LF", "\n"], ["CR", "\r"], ["LS", "\u2028"], ["PS", "\u2029"]];
const RAW_LINE_END_REGEXES = [
    ["plain", (nl) => `/a${nl}b/`],
    ["behind a backslash", (nl) => `/a\\${nl}b/`],
    ["in a class", (nl) => `/[a${nl}]/`],
];

for (const [kind, make] of RAW_LINE_END_REGEXES) {
    for (const [nlName, nl] of LINE_ENDS) {
        const lit = make(nl);
        test(`script regex with a ${kind} line end ${nlName}: JavaScript refuses it, so the script asks`, async () => {
            await sameOrAsks(`return ${lit}.source`, `script regex ${kind} ${nlName}`);
        });
        test(`policy regex with a ${kind} line end ${nlName}: JavaScript refuses it, so the policy is broken`, () => {
            const src = `(c) => ${lit}.test(c.s)`;
            policyRule(src, { s: "a" + nl + "b" }, "allow", `policy regex ${kind} ${nlName} allow`);
            policyRule(src, { s: "a" + nl + "b" }, "deny", `policy regex ${kind} ${nlName} deny`);
        });
    }
}

// --- where a line comment ends: the value is V8's, or the script asks; a policy never allows on a misread ---
// guards: src/readonly-exec/read-script.ts readScript, readPolicy; src/readonly-exec/policy-realm.ts evalPolicy

const LINE_COMMENT_ENDS = [["LF", "\n"], ["CR", "\r"], ["CRLF", "\r\n"], ["LS", "\u2028"], ["PS", "\u2029"]];

for (const [nlName, nl] of LINE_COMMENT_ENDS) {
    const src = `let a = 1; // x${nl} a = 2; return a;`;
    test(`script line comment ended by ${nlName}: the value is V8's, or the script asks`, async () => {
        await sameOrAsks(src, `script line comment ${nlName}`);
    });
    test(`policy line comment ended by ${nlName}: never allows where JavaScript does not give true, and answers as JavaScript does or is broken`, () => {
        const p = `(c) => { let a = 1; // x${nl} a = 2; return c.s === a; }`;
        policyRule(p, { s: 2 }, "allow", `policy line comment ${nlName} allow match`);
        policyRule(p, { s: 2 }, "deny", `policy line comment ${nlName} deny match`);
        policyRule(p, { s: 1 }, "allow", `policy line comment ${nlName} allow non-match`);
    });
}
