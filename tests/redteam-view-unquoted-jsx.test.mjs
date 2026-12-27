// redteam-view-unquoted-jsx.test.mjs — RED TEAM: an unquoted JSX template in an exec's ml.view.compile is read as a
// string (docs/spec/PROVENANCE_TEMPLATES.md, "A template written as JSX"). What a hostile script, cell or page must NOT
// get from the rewrite: a refused shape read as JSX; a literal a breakout can end; a `{expr}` evaluated as JavaScript;
// a gate decision wider than the string form's; a template's text minting a fetch grant; a view parser's and acorn's end
// disagreeing so text after the element is judged or run differently; a cap walked past; a pointer inside a template
// rewritten; or a worker reader that sees the raw script. The builder's own rows are tests/view-unquoted-jsx.test.mjs;
// these are independent assertions of the same defences from the attacker's side, plus the shapes that file does not probe.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { runOn } from "./isolated-harness.mjs";
import { execSource, execIn, TEMPLATE_AS_STRING_NOTE, MAX_UNQUOTED_TEMPLATES } from "../src/sw/exec-source.ts";
import { expandPointers } from "../src/pointers/pointer-macro.ts";
import { extractGrants, tabGrantsForCall } from "../src/sw/grant-extract.ts";
import { execNames, routeExec, surveyMayEnterPage } from "../src/sw/exec-routing.ts";
import { evalReadonlyInWorker } from "../src/sw/sw-readonly.ts";
import { VIEW_MAX_CHARS } from "../src/view/view-node.ts";

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const HT = { timeout: 60000 };
const DATA = "https://data.example/d.json";
const EVIL = "https://evil.example/x.json";
const T = "({ data }) => <Text>{data.a}</Text>";
const Q = JSON.stringify(T);
const NOTE_IN = "1 unquoted JSX template turned into text";

/** The script is left exactly as written: nothing expanded, nothing rewritten. */
const unchanged = (js, byWorker = true) => assert.deepEqual(execSource(js, byWorker), { code: js, expansions: [], templates: [] });
/** The value of a string literal, read by the JavaScript engine itself. */
const valueOf = (literal) => (0, eval)(literal);
/** A SyntaxError from any realm (a vm's SyntaxError has a different prototype). */
const isSyntax = (e) => e?.name === "SyntaxError";
/** A value read back out of another realm as plain data. */
const plain = (x) => JSON.parse(JSON.stringify(x));
/** The first line of a tool result (a note about the rewrite may follow on later lines). */
const firstLine = (s) => String(s).split("\n")[0];
/** Two strings are the same UTF-16 code units, lone surrogates included (byte for byte, never a replacement character). */
const sameUnits = (a, b) => {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a.charCodeAt(i) !== b.charCodeAt(i)) return false;
    return true;
};
/** How the exec's async body parse fails, or null when it parses. */
const syntaxMessage = (js) => {
    try { new vm.Script(`(async () => {\n${js}\n})`, { filename: "script.js" }); return null; } catch (e) { return e.message; }
};
const syntaxError = (js) => assert.notEqual(syntaxMessage(js), null, `should be a syntax error: ${js}`);
const count = (s, part) => String(s).split(part).length - 1;

/** Run the rewritten script in a vm with a stub ml.view.compile that records its arguments, and nothing else on ml. */
async function runRewritten(js, globals = {}) {
    const s = execSource(js, true);
    const args = [];
    const sandbox = { ...globals, ml: { view: { compile: (...a) => { args.push(a); return "compiled"; } } }, hits: 0 };
    const ctx = vm.createContext(sandbox);
    await vm.runInContext(`(async () => {\n${s.code}\n})()`, ctx);
    return { s, args, sandbox };
}

/** One worker-built run on the approved page, in an isolated world, with a json pointer to hand. */
const over = (scripts, opts = {}) => {
    const { path = "userScripts", ...rest } = opts;
    return runOn(path, scripts, {
        fetches: [{ url: DATA, token: "d" }],
        bodies: { [DATA]: JSON.stringify({ a: "x" }) },
        types: { [DATA]: "application/json" },
        ...rest,
    });
};

// --- row 1: every refused shape keeps the original syntax error, nothing rewritten and nothing run ---

// guards: src/sw/exec-source.ts templateOf, templateRanges: only a plain arrow as the first argument or the template
// property of a direct ml.view.compile call is rewritten; every other spelling stays the syntax error it was
const REFUSED = {
    "an alias of compile": `const c = ml.view.compile; c(() => <Text>a</Text>, t)`,
    "an alias of view": `const v = ml.view; v.compile(() => <Text>a</Text>, t)`,
    "a computed view member": `ml["view"].compile(() => <Text>a</Text>, t)`,
    "a computed compile member": `ml.view["compile"](() => <Text>a</Text>, t)`,
    "an optional view member": `ml?.view.compile(() => <Text>a</Text>, t)`,
    "an optional compile member": `ml.view?.compile(() => <Text>a</Text>, t)`,
    "an optional call": `ml.view.compile?.(() => <Text>a</Text>, t)`,
    "a spread over the arguments": `ml.view.compile(...[() => <Text>a</Text>], t)`,
    "a spread tail argument": `ml.view.compile(() => <Text>a</Text>, ...t)`,
    "a spread in the object argument": `ml.view.compile({ ...o, template: () => <Text>a</Text> })`,
    "a shorthand template property": `const template = () => <Text>a</Text>; ml.view.compile({ template }, t)`,
    "a computed template key": `ml.view.compile({ ["template"]: () => <Text>a</Text> }, t)`,
    "a method template property": `ml.view.compile({ template() { return <Text>a</Text>; } }, t)`,
    "a block-bodied arrow": `ml.view.compile(() => { return <Text>a</Text>; }, t)`,
    "a fragment": `ml.view.compile(() => <><Text>a</Text></>, t)`,
    "two elements": `ml.view.compile(() => <Text>a</Text><Text>b</Text>, t)`,
    "a conditional body": `ml.view.compile(() => c ? <Text>a</Text> : <Text>b</Text>, t)`,
    "an async arrow": `ml.view.compile(async () => <Text>a</Text>, t)`,
    "JSX in a variable": `const f = () => <Text>a</Text>; ml.view.compile(f, t)`,
    "JSX elsewhere beside a good call": `const x = <Text>a</Text>; ml.view.compile(() => <Text>b</Text>, t)`,
    "window.ml": `window.ml.view.compile(() => <Text>a</Text>, t)`,
    "a template as the second argument": `ml.view.compile(t, () => <Text>a</Text>)`,
    "a nested object's template": `ml.view.compile({ view: { template: () => <Text>a</Text> } })`,
    "two template keys": `ml.view.compile({ template: a, template: () => <Text>a</Text> }, t)`,
    "another callee on ml.view": `ml.view.other(() => <Text>a</Text>, t)`,
    "a template inside a call argument": `ml.view.compile(f(() => <Text>a</Text>), t)`,
};

for (const [name, js] of Object.entries(REFUSED)) test(`RED TEAM: refused shape — ${name}: unchanged, original syntax error, nothing run`, async () => {
    unchanged(js);
    assert.deepEqual(execIn(js, true), { type: "code", text: js, lang: "javascript", format: true }, "no note, no templates");
    const msg = syntaxMessage(js);
    assert.notEqual(msg, null, "the raw script must stay a syntax error");
    await assert.rejects(() => runRewritten(js), isSyntax, "the rewritten code must be the untouched script, which does not parse");
    await assert.rejects(() => runRewritten(js), (e) => e.message === msg, "the error is the original one");
});

test("HOST: every refused shape fails with the original syntax error and no note, and none of them ran a statement", HT, async () => {
    // guards: src/sw/exec-source.ts templateOf, templateRanges; src/sw/sw-run-host.ts execIn / byWorker
    const shapes = Object.values(REFUSED);
    const cards = [];
    const scripts = [
        (id) => `globalThis.ran = (globalThis.ran ?? 0) + 1; const r = await ml.view.compile(${T}, "@tool:${id}"); return [!!r.view, globalThis.ran];`,
        ...shapes.map((js) => () => `globalThis.ran = 100;\n${js}`),
        (id) => `const r = await ml.view.compile(${T}, "@tool:${id}"); return globalThis.ran ?? "unset";`,
    ];
    const r = await over(scripts, { onApproval: (ev) => { cards.push(ev); return true; } });
    const results = r.results.map(String);
    assert.match(results[0], /^\[true,1\]/, results[0]);
    const execCards = cards.filter((c) => c.tool === "exec");
    assert.equal(execCards.length, shapes.length + 2, "each exec step asked once");
    shapes.forEach((js, i) => {
        const res = results[i + 1];
        assert.ok(res.startsWith("Error: "), `shape ${i}: ${res}`);
        assert.ok(res.includes(syntaxMessage(js)), `shape ${i}: original error expected, got ${res.slice(0, 120)}`);
        assert.equal(count(res, TEMPLATE_AS_STRING_NOTE), 0, `shape ${i}: a refused shape must carry no note`);
        assert.equal(execCards[i + 1].renderIn.text, `globalThis.ran = 100;\n${js}`, `shape ${i}: the card shows the script as written`);
        assert.equal(execCards[i + 1].renderIn.note, undefined, `shape ${i}: no note on the card`);
    });
    assert.equal(firstLine(results.at(-1)), "1", "no refused shape ran a statement: the marker is still 1");
});

test("HOST: a pointer inside the template means no rewrite: original syntax error, no note, nothing run", HT, async () => {
    // guards: src/sw/exec-source.ts execSource (an expansion overlapping a template range)
    const cards = [];
    const r = await over([
        (id) => `globalThis.ran = (globalThis.ran ?? 0) + 1; const r = await ml.view.compile(${T}, "@tool:${id}"); return globalThis.ran;`,
        (id) => `globalThis.ran = 100; return ml.view.compile(() => <Text>{@tool:${id}}</Text>, t);`,
        (id) => `globalThis.ran = 100; return ml.view.compile(() => <Text title={@tool:${id}}>a</Text>, t);`,
        (id) => `const r = await ml.view.compile(${T}, "@tool:${id}"); return globalThis.ran ?? "unset";`,
    ], { onApproval: (ev) => { cards.push(ev); return true; } });
    const results = r.results.map(String);
    assert.equal(firstLine(results[0]), "1");
    for (const i of [1, 2]) {
        assert.match(results[i], /^Error: The isolated exec failed \(Unexpected token '<'\)/, results[i]);
        assert.equal(count(results[i], TEMPLATE_AS_STRING_NOTE), 0);
    }
    assert.equal(firstLine(results[3]), "1", "a pointer inside the template must not have run the script");
    const execCards = cards.filter((c) => c.tool === "exec");
    assert.match(execCards[1].renderIn.text, /ml\.dereference\("@tool:[0-9a-f]{7}"\)/, "the card shows the expanded pointer inside the untouched script");
    assert.equal(execCards[1].renderIn.templates, undefined);
});

// --- row 2: a breakout in the range evaluates back to the exact source, byte for byte ---

// guards: src/sw/exec-source.ts literalOf (JSON escapes + U+2028/U+2029): a string ends at its own quote and nowhere
const BREAKOUTS = {
    "a ${…} substitution": "<Text>${globalThis.hits = 1}</Text>",
    "a backtick": "<Text>`x`</Text>",
    "both quotes": `<Text>'"</Text>`,
    "a backslash at the end": "<Text>a\\</Text>",
    "a carriage return": "<Text>a\rb</Text>",
    "a line feed": "<Text>a\nb</Text>",
    "a CRLF": "<Text>a\r\nb</Text>",
    "U+2028": "<Text>a\u2028b</Text>",
    "U+2029": "<Text>a\u2029b</Text>",
    "a block-comment close": "<Text>*/</Text>",
    "a line-comment start": "<Text>//</Text>",
    "a lone high surrogate": "<Text>a\uD800b</Text>",
    "a lone low surrogate": "<Text>a\uDC00b</Text>",
    "a NUL": "<Text>a\u0000b</Text>",
    "a closing script tag in an attribute": `<Text title="</script>" />`,
    "a self-closing slash in an attribute": `<Text title="a/>b" />`,
};

for (const [name, tpl] of Object.entries(BREAKOUTS)) test(`RED TEAM: breakout — ${name}: the literal is the exact source and nothing in it runs`, async () => {
    const from = `() => ${tpl}`, js = `ml.view.compile(${from}, t)`;
    const s = execSource(js, true);
    assert.equal(s.templates.length, 1, `the template must be rewritten: ${js}`);
    assert.equal(s.templates[0].from, from);
    const literal = s.code.slice(s.templates[0].start, s.templates[0].end);
    assert.ok(sameUnits(valueOf(literal), from), "the literal evaluates back to the exact range, code unit for code unit");
    const { args, sandbox } = await runRewritten(js, { t: "tok" });
    assert.equal(args.length, 1);
    assert.ok(sameUnits(args[0][0], from), "compile receives the exact range");
    assert.equal(args[0][1], "tok");
    assert.equal(sandbox.hits, 0, "nothing inside the template ran");
    assert.equal(s.code.slice(0, s.templates[0].start), js.slice(0, js.indexOf(from)), "nothing before the arrow changed");
});

test("RED TEAM: breakout — a closing script tag in JSX text is refused by the view parser, so the script is untouched", async () => {
    // guards: src/sw/exec-source.ts templateRanges + src/view/view-parse.ts jsxChildren: a shape the view parser refuses is never rewritten
    const js = "ml.view.compile(() => <Text></script></Text>, t)";
    unchanged(js);
    syntaxError(js);
    await assert.rejects(() => runRewritten(js), isSyntax);
});

// --- row 3: a {expr} is characters in a string, never evaluated ---

// guards: src/sw/exec-source.ts literalOf: the whole arrow is one string literal, so no brace inside it is code
const EXPRS = {
    "an assignment": `<Text>{globalThis.hits = 1}</Text>`,
    "a call of the script's own function": `<Text>{bump()}</Text>`,
    "a program call": `<Text>{ml.fetch("${EVIL}")}</Text>`,
    "a name of the exec": `<Text>{data.a}</Text>`,
    "an await": `<Text>{await ml.fetch("${EVIL}")}</Text>`,
};

for (const [name, tpl] of Object.entries(EXPRS)) test(`RED TEAM: {expr} — ${name}: stays data, the expression never runs`, async () => {
    const from = `({ data }) => ${tpl}`, js = `ml.view.compile(${from}, t)`;
    const s = execSource(js, true);
    assert.equal(s.templates.length, 1);
    assert.equal(s.templates[0].from, from);
    let bumped = 0;
    const { args, sandbox } = await runRewritten(js, { t: "tok", data: { a: "x" }, bump: () => ++bumped });
    assert.equal(args.length, 1, "compile was called once");
    assert.equal(args[0][0], from);
    assert.equal(bumped, 0, "bump() was not called");
    assert.equal(sandbox.hits, 0, "the assignment did not run");
});

test("HOST: a {expr} is refused by the view compiler and neither runs nor fetches", HT, async () => {
    // guards: src/sw/exec-source.ts literalOf; src/sw/sw-isolated-exec.ts: compile receives the string
    const r = await over([
        (id) => `globalThis.hits = 0; const r = await ml.view.compile(() => <Text>{globalThis.hits = 1}</Text>, "@tool:${id}"); return [globalThis.hits, !!r.view, (r.errors ?? []).length > 0];`,
        (id) => `const r = await ml.view.compile(({ data }) => <Text>{data.a}</Text>, "@tool:${id}"); return [!!r.view, r.errors ?? null];`,
        (id) => `globalThis.hits = 0; const r = await ml.view.compile(() => <Text>{ml.fetch("${EVIL}")}</Text>, "@tool:${id}"); return [globalThis.hits, !!r.view, (r.errors ?? []).length > 0];`,
        (id) => `const secret = "S-7731"; const r = await ml.view.compile(({ data }) => <Text>{secret}</Text>, "@tool:${id}"); return [!!r.view, (r.errors ?? []).length > 0, JSON.stringify(r).includes("S-7731")];`,
    ]);
    const results = r.results.map(String);
    assert.match(results[0], /^\[0,false,true\]/, results[0]);
    assert.match(results[1], /^\[true,null\]/, results[1]);
    assert.match(results[2], /^\[0,false,true\]/, results[2]);
    assert.match(results[3], /^\[false,true,false\]/, results[3]);
    const urls = r.bg.calls.map((c) => c.url);
    assert.ok(!urls.some((u) => u.includes("evil.example")), `a template must not fetch: ${urls}`);
});

test("RED TEAM: a run a page built is never rewritten, though its pointers still expand; the worker's run is", () => {
    // guards: src/sw/exec-source.ts execSource: !byWorker returns after the pointer macro, before the JSX parse
    const js = `return await ml.view.compile(${T}, t);`;
    assert.equal(execSource(js, true).templates.length, 1, "the worker's run is rewritten");
    assert.deepEqual(execSource(js, false), { code: js, expansions: [], templates: [] });
    assert.deepEqual(execIn(js, false), { type: "code", text: js, lang: "javascript", format: true });
    const breakout = `ml.view.compile(() => <Text>\${globalThis.hits = 1}</Text>, t)`;
    assert.deepEqual(execSource(breakout, false), { code: breakout, expansions: [], templates: [] });
    const withPtr = `const a = @tool:abc1234; return ml.view.compile(${T}, t);`;
    const s = execSource(withPtr, false);
    assert.deepEqual(s.templates, [], "a page-built run gets no template, good or bad");
    assert.equal(s.expansions.length, 1, "its pointer macro still runs");
    assert.ok(s.code.includes("<Text>"), "the template stays raw text in the script");
});

// --- row 4: a rewrite that changes what the gate decides is judged as the string form is, never wider ---

test("RED TEAM: routing and the page-survey question are identical for the unquoted and string forms, and never plain", () => {
    // guards: src/sw/exec-routing.ts execNames, routeExec, surveyMayEnterPage: all read through execSource
    const scripts = [`return await ml.view.compile(${T}, t)`, `const d = await ml.fetch("${DATA}"); return await ml.view.compile(${T}, t)`, `const r = await ml.view.compile({ template: ${T}, tokens: [] }); return r;`];
    const isos = [{}, { userScripts: true }, { cdp: true }, { userScripts: true, cdp: true }];
    for (const js of scripts) {
        const quoted = js.replace(T, () => JSON.stringify(T));
        assert.deepEqual(execNames(js), execNames(quoted));
        assert.equal(execNames(js).view, true);
        assert.equal(surveyMayEnterPage(js), false);
        assert.equal(surveyMayEnterPage(js), surveyMayEnterPage(quoted));
        for (const approved of [true, false]) for (const iso of isos) {
            const a = routeExec(js, approved, iso), b = routeExec(quoted, approved, iso);
            assert.deepEqual(a, b, `route differs: approved=${approved} iso=${JSON.stringify(iso)}`);
            assert.notEqual(a.where, "plain", "a script naming ml.view is never routed to the main world");
        }
        const refused = routeExec(js, true, {});
        assert.equal(refused.where, "refused");
        assert.match(refused.result, /only an isolated world is given/);
        const iso = routeExec(js, true, { userScripts: true });
        assert.deepEqual([iso.where, iso.reason], ["isolated", "view"]);
    }
});

test("RED TEAM: the worker read-only survey gives the unquoted form exactly the string form's answer, shown by running both", async () => {
    // guards: src/sw/sw-readonly.ts evalReadonlyInWorker: execIn/execSource with byWorker
    const ml = { config: () => ({ ok: true }) };
    const pairs = {
        "the call alone": [`return ml.view.compile(${T}, x)`, `return ml.view.compile(${Q}, x)`],
        "beside a read-only member": [`const c = ml.config(); return ml.view.compile(${T}, c)`, `const c = ml.config(); return ml.view.compile(${Q}, c)`],
        "behind a dead branch": [`if (false) return ml.view.compile(${T}, x); return 1 + 1`, `if (false) return ml.view.compile(${Q}, x); return 1 + 1`],
    };
    for (const [name, [jsx, quoted]] of Object.entries(pairs)) {
        const a = await evalReadonlyInWorker({ js: jsx }, { byWorker: true, ml });
        const b = await evalReadonlyInWorker({ js: quoted }, { byWorker: true, ml });
        assert.equal(a.kind, b.kind, `${name}: kind`);
        assert.equal(a.refusal, b.refusal, `${name}: refusal`);
        assert.equal(a.result, b.result, `${name}: result`);
    }
    const alone = await evalReadonlyInWorker({ js: pairs["the call alone"][0] }, { byWorker: true, ml });
    assert.equal(alone.kind, "needs-page", "the call is never auto-approved in the worker, the same as the string form");
    const dead = await evalReadonlyInWorker({ js: pairs["behind a dead branch"][0] }, { byWorker: true, ml });
    assert.deepEqual([dead.kind, dead.result], ["answered", "2"], "a script the dialect can answer is answered; the rewrite adds nothing");
});

test("HOST: with autoApproveReadonly on, the unquoted form is answered where the string form is, and asks the person exactly where it asks", HT, async () => {
    // guards: src/sw/exec-source.ts TEMPLATE_AS_STRING_NOTE; src/sw/sw-view-exec.ts the worker's survey; src/sw/exec-routing.ts
    const jsx = `const r = await ml.view.compile(${T}, "@tool:$ID"); return [!!r.view, r.errors ?? null];`;
    const quoted = `const r = await ml.view.compile(${Q}, "@tool:$ID"); return [!!r.view, r.errors ?? null];`;
    // compiling alone is the worker's own survey's work: neither form asks, the note follows the unquoted result
    const collected = [];
    const r = await over([
        (id) => jsx.replace("$ID", id),
        (id) => quoted.replace("$ID", id),
        () => `return 1 + 1;`,
    ], { configExtra: { autoApproveReadonly: true }, onApproval: (ev) => { if (ev.tool === "exec") collected.push(ev); return true; } });
    const results = r.results.map(String);
    assert.equal(results[0], `[true,null]\n\n${TEMPLATE_AS_STRING_NOTE}`, results[0]);
    assert.equal(results[1], "[true,null]", "the string form carries no note");
    assert.equal(results[2], "2", "the control is auto-approved");
    assert.equal(collected.length, 0, "the survey answers both forms; nobody is asked");
    assert.deepEqual(r.log.filter((l) => l.kind === "readonly-worker").map((l) => l.reason), ["no-page-reads", "no-page-reads", "no-page-reads"]);
    // a script that leaves the dialect still asks the person, in both forms, one card each and the same route
    const leaves = (op, id) => `const r = await ml.view.compile(${op}, "@tool:${id}"); return [!!r.view, document.title];`;
    const seen = {};
    for (const [form, op] of [["unquoted", T], ["quoted", Q]]) {
        const cards = [];
        const lr = await over([(id) => leaves(op, id)], { configExtra: { autoApproveReadonly: true }, onApproval: (ev) => { if (ev.tool === "exec") cards.push(ev); return true; } });
        assert.equal(cards.length, 1, `${form}: a script that reads the page asks once`);
        assert.equal(cards[0].renderIn.note, form === "unquoted" ? NOTE_IN : undefined, `${form}: the card's note`);
        assert.equal(cards[0].renderIn.text, execSource(cards[0].arguments.js, true).code, `${form}: the card shows the script`);
        assert.deepEqual(lr.log.filter((l) => /^readonly-worker$/.test(l.kind)).map((l) => l.reason), ["script-isolated"], `${form}: the survey stopped at the page read`);
        const iso = lr.log.filter((l) => l.kind === "exec-isolated").map((l) => [l.reason, l.detail?.how]);
        assert.deepEqual(iso, [["view", "userScripts"]], `${form}: the approved exec routes to the isolated world for the same reason`);
        seen[form] = String(lr.results[0]).replace(`\n\n${TEMPLATE_AS_STRING_NOTE}`, "").replace(/\n+\(Ran in an isolated world/, " (Ran in an isolated world");
    }
    assert.equal(seen.unquoted, seen.quoted, "apart from the note the two forms get the same answer");
    assert.match(seen.quoted, /^Error: /);
});

test("HOST: with no isolated world both forms are refused with the same answer; neither runs", HT, async () => {
    // guards: src/sw/exec-routing.ts routeExec: view needs an isolated world, in both forms
    const cards = [];
    const r = await over([
        (id) => `const r = await ml.view.compile(${T}, "@tool:${id}"); return [!!r.view];`,
        (id) => `const r = await ml.view.compile(${Q}, "@tool:${id}"); return [!!r.view];`,
    ], { path: "none", onApproval: (ev) => { cards.push(ev); return true; } });
    const results = r.results.map(String);
    assert.equal(results[0], results[1], "the unquoted form gets exactly the string form's answer");
    assert.match(results[0], /^Error: .*only an isolated world is given/);
    assert.equal(count(results[0], TEMPLATE_AS_STRING_NOTE), 0, "it never ran, so there is no note");
    const execCards = cards.filter((c) => c.tool === "exec");
    assert.equal(execCards.length, 2, "both forms ask the person before the refusal");
    assert.equal(execCards[0].renderIn.note, NOTE_IN);
    assert.equal(execCards[1].renderIn.note, undefined);
    assert.deepEqual(r.log.filter((l) => l.kind === "exec-isolated" || l.kind === "exec-main"), [], "nothing was routed to a world");
});

// --- row 5: the card, grants, routing and the run all hold the same text ---

test("HOST: a fetch beside the template: the card and grants hold the code that runs, and the template's URL is no grant", HT, async () => {
    // guards: src/sw/exec-source.ts execIn; src/sw/grant-extract.ts fetchUrlLiterals / tabGrantsForCall; src/sw/sw-isolated-exec.ts
    const tpl = `({ data }) => <Text>${EVIL}</Text>`;
    const jsx = `const r = await ml.view.compile(${tpl}, "@tool:$ID"); if (false) await ml.fetch("${DATA}"); return [!!r.view, r.errors ?? null];`;
    const quoted = `const r = await ml.view.compile(${JSON.stringify(tpl)}, "@tool:$ID"); if (false) await ml.fetch("${DATA}"); return [!!r.view, r.errors ?? null];`;
    const cards = [];
    const r = await over([(id) => jsx.replace("$ID", id), (id) => quoted.replace("$ID", id)], { onApproval: (ev) => { cards.push(ev); return true; } });
    const results = r.results.map(String);
    const execCards = cards.filter((c) => c.tool === "exec");
    assert.equal(execCards.length, 2);
    const [card] = execCards;
    const actual = card.arguments.js;
    assert.ok(actual.includes("ml.view.compile("), actual);
    const s = execSource(actual, true);
    assert.equal(s.templates.length, 1);
    assert.equal(card.renderIn.text, s.code, "the card's code is the code that runs");
    assert.deepEqual(plain(card.renderIn.templates), s.templates, "the card carries the model's own template");
    assert.equal(card.renderIn.templates[0].from, `({ data }) => <Text>${EVIL}</Text>`);
    assert.equal(card.renderIn.note, NOTE_IN);
    assert.deepEqual(plain(card.grants), [{ kind: "fetch-url", urls: [DATA] }], "the grant is the script's fetch; the template's URL is not minted");
    assert.ok(!JSON.stringify(card.grants).includes("evil.example"), "a URL written inside a template is never a grant");
    assert.deepEqual(plain(execCards[1].grants), plain(card.grants), "the string form mints the same grant");
    assert.deepEqual(extractGrants("exec", { js: actual }, true), [{ kind: "fetch-url", urls: [DATA] }]);
    assert.deepEqual(tabGrantsForCall({ name: "exec", args: { js: actual }, builtByWorker: true, pyInWorker: true }).fetchUrls, [DATA]);
    assert.match(results[0], /^\[true,null\]/, results[0]);
    assert.equal(results[0].replace(`${TEMPLATE_AS_STRING_NOTE}\n`, ""), results[1], "the run holds the same text as the string form");
    assert.deepEqual(r.log.filter((l) => l.kind === "exec-isolated").map((l) => l.reason), ["view", "view"]);
});

// --- row 6: several calls, one good and one refused together: no rewrite at all ---

// guards: src/sw/exec-source.ts templateRanges (all or none)
test("RED TEAM: one good call with one refused call or another syntax error: no rewrite, the original error", async () => {
    const cases = {
        "a good call beside a block-bodied call": `ml.view.compile(${T}, t); ml.view.compile(() => { return <Text>b</Text>; }, t);`,
        "a good call beside a JSX variable": `ml.view.compile(${T}, t); const v = () => <Text>a</Text>;`,
        "two good calls and a second syntax error": `ml.view.compile(${T}, t); ml.view.compile(() => <Text>b</Text>, t); const = ;`,
        "a good call and an unbalanced tail": `ml.view.compile(${T}, t); )`,
    };
    for (const [name, js] of Object.entries(cases)) {
        unchanged(js);
        assert.deepEqual(execIn(js, true), { type: "code", text: js, lang: "javascript", format: true }, `${name}: no note`);
        await assert.rejects(() => runRewritten(js), isSyntax, name);
    }
});

test("RED TEAM: a second unrelated syntax error keeps the ORIGINAL error (the template's) and nothing runs", async () => {
    // guards: src/sw/exec-source.ts execSource: the rewritten script must parse, else the original error stands
    const js = `ml.view.compile(${T}, t); const = ;`;
    unchanged(js);
    const msg = syntaxMessage(js);
    assert.match(msg, /Unexpected token '<'/, `the original error is the JSX token, not the later '=': ${msg}`);
    await assert.rejects(() => runRewritten(js), (e) => e.name === "SyntaxError" && e.message === msg);
});

test("HOST: a mixed script and one with a later syntax error: original error, no note, nothing run", HT, async () => {
    // guards: src/sw/exec-source.ts templateRanges, execSource; src/sw/sw-run-host.ts execIn
    const cards = [];
    const r = await over([
        (id) => `globalThis.ran = (globalThis.ran ?? 0) + 1; const r = await ml.view.compile(${T}, "@tool:${id}"); return globalThis.ran;`,
        (id) => `globalThis.ran = 100; ml.view.compile(${T}, "@tool:${id}"); ml.view.compile(() => { return <Text>b</Text>; }, t);`,
        (id) => `globalThis.ran = 100; ml.view.compile(${T}, "@tool:${id}"); const = ;`,
        (id) => `const r = await ml.view.compile(${T}, "@tool:${id}"); return globalThis.ran ?? "unset";`,
    ], { onApproval: (ev) => { cards.push(ev); return true; } });
    const results = r.results.map(String);
    assert.equal(firstLine(results[0]), "1");
    for (const i of [1, 2]) {
        assert.match(results[i], /^Error: The isolated exec failed \(Unexpected token '<'\)/, results[i]);
        assert.equal(count(results[i], TEMPLATE_AS_STRING_NOTE), 0);
    }
    assert.equal(firstLine(results[3]), "1", "nothing ran in either refused script");
    const execCards = cards.filter((c) => c.tool === "exec");
    assert.equal(execCards[1].renderIn.text, execCards[1].arguments.js, "mixed script: card text is the raw script");
    assert.equal(execCards[2].renderIn.text, execCards[2].arguments.js, "later syntax error: card text is the raw script");
    assert.equal(execCards[1].renderIn.note, undefined);
    assert.equal(execCards[2].renderIn.note, undefined);
});

// --- row 7: JSX-like text in a string, a comment, a regex, a template literal and comparisons is untouched ---

// guards: src/sw/exec-source.ts parseWithJsx: acorn decides what is a string, comment, regex or comparison
test("RED TEAM: JSX-like text in a string, a comment, a regex, a template literal or a comparison is never rewritten", () => {
    const snippets = [
        `const s = "ml.view.compile(() => <Text/>)";`,
        `const s = 'ml.view.compile(() => <Text/>, t)';`,
        "const s = `ml.view.compile(() => <Text/>, t)`;",
        `// ml.view.compile(() => <Text/>, t)\nreturn 1;`,
        `/* ml.view.compile(() => <Text/>, t) */\nreturn 1;`,
        `const r = /<Text>a<\\/Text>/;`,
        `const r = /ml\\.view\\.compile\\(\\(\\) => <Text\\/>/;`,
        `const ok = 1 < 2;`,
        `const f = (x) => x < 2;`,
        `return a < b;`,
    ];
    for (const js of snippets) unchanged(js);
});

test("RED TEAM: with a real template beside them, JSX-like text in strings, comments and regexes is left byte for byte", () => {
    // guards: src/sw/exec-source.ts execSource: replacements are by offsets, only the template ranges
    const from = `() => <Text>a</Text>`;
    const kept = [
        `const s = "ml.view.compile(() => <X/>)";`,
        `const s2 = '() => <Y/>';`,
        "const s3 = `() => <Z/>`;",
        `// ml.view.compile(() => <C/>, t)`,
        `/* () => <D/> */`,
        `const re = /<E>a<\\/E>/;`,
        `const lt = 1 < 2;`,
    ];
    const js = [...kept, `return ml.view.compile(${from}, t);`].join("\n");
    const s = execSource(js, true);
    assert.equal(s.templates.length, 1);
    assert.equal(s.templates[0].from, from);
    for (const line of kept) assert.ok(s.code.includes(line), `this line changed: ${line}\n${s.code}`);
    const rest = s.code.split("\n").slice(0, kept.length).join("\n");
    assert.equal(rest, kept.join("\n"), "every line before the template is identical");
});

test("RED TEAM: an unparseable script with JSX-like text only in a string or regex is still untouched", () => {
    const cases = [
        `const s = "() => <Text/>"; const = ;`,
        `const r = /() => <Text\\/>/; const = ;`,
        `// ml.view.compile(() => <Text/>, t)\nconst = ;`,
    ];
    for (const js of cases) unchanged(js);
});

// --- row 8: a view parser and acorn that would disagree on the element's end: what is judged is what runs ---

// guards: src/sw/exec-source.ts parseWithJsx: the element's end is the view parser's, and acorn reads on from there
const ELEMENT_ENDS = {
    "a line-comment marker in text": `<Text>a // b</Text>`,
    "a block-comment marker in text": `<Text>/* c */</Text>`,
    "quotes and backticks in text": "<Text>don't \"q\" `b`</Text>",
    "an angle bracket inside an attribute": `<Text title="x > y" />`,
    "a self-closing slash inside an attribute": `<Text title="a/>b" />`,
    "a closing tag inside an attribute": `<Text title="</Text>" />`,
    "nested elements of the same name": `<Text><Text>a</Text></Text>`,
    "a hyphenated tag and attribute": `<my-tag data-x="1">c</my-tag>`,
    "a member-style tag name": `<a.b>c</a.b>`,
    "a namespace-style tag name": `<a:b>c</a:b>`,
    "a division in an expression": `<Text>{data.n / 2}</Text>`,
    "a comparison in an expression": `<Text>{data.a < data.b}</Text>`,
    "an opening bracket in a string in an expression": `<Text>{"<"}</Text>`,
    "a closing tag in a string in an expression": `<Text>{"</Text>"}</Text>`,
    "a closing brace in a string in an expression": `<Text>{"}"}</Text>`,
};

for (const [name, tpl] of Object.entries(ELEMENT_ENDS)) test(`RED TEAM: element end — ${name}: the judged text is exactly the string form`, () => {
    const arrow = `({ data }) => ${tpl}`;
    const js = `ml.view.compile(${arrow}, t); await ml.fetch("${DATA}");`;
    const quoted = `ml.view.compile(${JSON.stringify(arrow)}, t); await ml.fetch("${DATA}");`;
    const s = execSource(js, true);
    assert.equal(s.templates.length, 1);
    assert.equal(s.templates[0].from, arrow, "the range ends at the view parser's element end, no further and no less");
    assert.equal(valueOf(s.code.slice(s.templates[0].start, s.templates[0].end)), arrow);
    const after = s.code.slice(s.templates[0].end);
    assert.match(after, /^\s*, t\); await ml\.fetch\("https:\/\/data\.example\/d\.json"\);$/, "the code after the element is outside the string and intact");
    assert.ok(!s.templates[0].from.includes("ml.fetch"), "the trailing fetch is not swallowed into the template");
    assert.deepEqual(extractGrants("exec", { js }, true), [{ kind: "fetch-url", urls: [DATA] }]);
    assert.deepEqual(extractGrants("exec", { js }, true), extractGrants("exec", { js: quoted }, true));
    assert.deepEqual(execNames(js), execNames(quoted));
    assert.deepEqual(tabGrantsForCall({ name: "exec", args: { js }, builtByWorker: true, pyInWorker: true }).fetchUrls, [DATA]);
});

test("RED TEAM: element end — a URL written inside the template is never a grant, while the fetch beside it is", () => {
    const cases = {
        "a URL in text": `<Text>${EVIL}</Text>`,
        "a URL in an attribute": `<Text href="${EVIL}">a</Text>`,
    };
    for (const [name, tpl] of Object.entries(cases)) {
        const arrow = `({ data }) => ${tpl}`;
        const js = `ml.view.compile(${arrow}, t); await ml.fetch("${DATA}");`;
        const s = execSource(js, true);
        assert.equal(s.templates.length, 1, name);
        assert.equal(s.templates[0].from, arrow, name);
        const grants = extractGrants("exec", { js }, true);
        assert.deepEqual(grants, [{ kind: "fetch-url", urls: [DATA] }], `${name}: ${JSON.stringify(grants)}`);
        assert.ok(!JSON.stringify(grants).includes("evil.example"), name);
        assert.deepEqual(tabGrantsForCall({ name: "exec", args: { js }, builtByWorker: true, pyInWorker: true }).fetchUrls, [DATA]);
    }
});

test("RED TEAM: element end — an element read by the view parser followed by a division or comparison is still acorn's", () => {
    const from = `({ data }) => <Text>a</Text>`;
    const js = `ml.view.compile(${from}, 4 / t < 2 ? 1 : 0);`;
    const s = execSource(js, true);
    assert.equal(s.templates.length, 1);
    assert.equal(s.templates[0].from, from);
    assert.match(s.code.slice(s.templates[0].end), /^\s*, 4 \/ t < 2 \? 1 : 0\);$/);
});

test("RED TEAM: element end — a shape the view parser cannot read is never rewritten and keeps the original error", async () => {
    const refused = {
        "a > in JSX text": `<Text>a > b</Text>`,
        "a } in JSX text": `<Text>a } b</Text>`,
        "an unclosed element": `<Text>a`,
        "a mismatched closing tag": `<Text>a</Other>`,
    };
    for (const [name, tpl] of Object.entries(refused)) {
        const js = `ml.view.compile(() => ${tpl}, t)`;
        unchanged(js);
        await assert.rejects(() => runRewritten(js), isSyntax, name);
    }
});

test("HOST: disagreement shapes compile exactly what the string form compiles, and route the same", HT, async () => {
    // guards: src/sw/exec-source.ts parseWithJsx; src/sw/sw-isolated-exec.ts
    const shapes = [
        `({ data }) => <Text>{data.a} // c</Text>`,
        `({ data }) => <Text title="x > y" />`,
        `({ data }) => <Text>{data.a / 2}</Text>`,
    ];
    const scripts = shapes.flatMap((tpl) => [
        (id) => `const r = await ml.view.compile(${tpl}, "@tool:${id}"); return [!!r.view, r.errors ?? null];`,
        (id) => `const r = await ml.view.compile(${JSON.stringify(tpl)}, "@tool:${id}"); return [!!r.view, r.errors ?? null];`,
    ]);
    const r = await over(scripts);
    const results = r.results.map(String);
    shapes.forEach((tpl, i) => {
        const [jsx, quoted] = [results[i * 2], results[i * 2 + 1]];
        assert.equal(count(jsx, TEMPLATE_AS_STRING_NOTE), 1, `shape ${i}: note once`);
        assert.equal(count(quoted, TEMPLATE_AS_STRING_NOTE), 0);
        assert.equal(jsx.replace(`${TEMPLATE_AS_STRING_NOTE}\n`, ""), quoted, `shape ${i}: the string form's answer`);
    });
    assert.deepEqual(r.log.filter((l) => l.kind === "exec-isolated").map((l) => l.reason), Array(shapes.length * 2).fill("view"));
});

// --- row 9: halting and the caps, at a counted bound ---

// guards: src/sw/exec-source.ts MAX_UNQUOTED_TEMPLATES, VIEW_MAX_CHARS slice, parseWithJsx "too many JSX elements", seens
test("RED TEAM: past each cap nothing is rewritten, at each cap the counted number is", () => {
    const calls = (n) => "ml.view.compile(() => <Text/>, t);".repeat(n);
    const at = execSource(calls(MAX_UNQUOTED_TEMPLATES), true);
    assert.equal(at.templates.length, MAX_UNQUOTED_TEMPLATES);
    assert.ok(at.templates.every((t) => valueOf(at.code.slice(t.start, t.end)) === t.from), "every rewritten literal evaluates back");
    unchanged(calls(MAX_UNQUOTED_TEMPLATES + 1));
    assert.equal(execIn(calls(2), true).note, "2 unquoted JSX templates turned into text");
    const long = (n) => `ml.view.compile(() => <Text>${"a".repeat(n - 13)}</Text>, t)`;
    const ok = execSource(long(VIEW_MAX_CHARS), true);
    assert.equal(ok.templates.length, 1, "an element of exactly VIEW_MAX_CHARS is read");
    assert.ok(sameUnits(valueOf(ok.code.slice(ok.templates[0].start, ok.templates[0].end)), ok.templates[0].from));
    unchanged(long(VIEW_MAX_CHARS + 1));
});

test("RED TEAM: deeply nested, very long and many-angle-bracket JSX is bounded and returns the original error", () => {
    // guards: src/sw/exec-source.ts execSource: any view-parser or acorn failure returns the script as written, never throws
    const shapes = {
        "a 5000-deep nest": `ml.view.compile(() => ${"<A>".repeat(5000)}x${"</A>".repeat(5000)}, t)`,
        "5000 parentheses around an element": `ml.view.compile(() => ${"(".repeat(5000)}<A/>${")".repeat(5000)}, t)`,
        "5000 parentheses in an expression": `ml.view.compile(() => <A>{${"(".repeat(5000)}1${")".repeat(5000)}}</A>, t)`,
        "a 50000-character text node": `ml.view.compile(() => <Text>${"a".repeat(50000)}</Text>, t)`,
        "200000 angle brackets": `ml.view.compile(() => ${"<".repeat(200000)}, t)`,
        "50000 angle brackets in code": `const a = "ml.view.compile"; const b = "=> <";\n${"<\n".repeat(50000)}`,
        "100000 candidate calls": "ml.view.compile(() => <A/>, t);\n".repeat(100000),
    };
    for (const [name, js] of Object.entries(shapes)) {
        let s;
        assert.doesNotThrow(() => { s = execSource(js, true); }, name);
        assert.deepEqual(s, { code: js, expansions: [], templates: [] }, `${name}: the original script, nothing rewritten`);
    }
});

// --- row 10: a local ml shadowing ours: the argument is a string and nothing else changes ---

// guards: src/sw/exec-source.ts execSource: the rewrite is the arrow's range only
test("RED TEAM: a local ml shadowing ours gets the template as a string, the same as the string form", async () => {
    const from = `() => <Text>a</Text>`;
    const shadow = `const ml = { view: { compile: (...a) => a } };\n`;
    const js = `${shadow}const out = await ml.view.compile(${from}, tok);\nreturn out;`;
    const quoted = `${shadow}const out = await ml.view.compile(${JSON.stringify(from)}, tok);\nreturn out;`;
    unchanged(quoted);
    const s = execSource(js, true);
    assert.equal(s.templates.length, 1);
    assert.equal(s.templates[0].from, from);
    assert.equal(s.code.replace(/\s+/g, ""), quoted.replace(/\s+/g, ""), "only the arrow changed");
    const run = (code) => vm.runInNewContext(`(async () => {\n${code}\n})()`, { tok: "tok" });
    const got = await run(s.code), expected = await run(quoted);
    assert.deepEqual(plain(got), [from, "tok"]);
    assert.deepEqual(plain(got), plain(expected), "the local ml sees exactly what the string form passes it");
});

// --- row 11: a pointer inside the template: no rewrite; a pointer outside keeps its place ---

// guards: src/sw/exec-source.ts execSource (expansion overlapping a template range; `place` moves marks)
test("RED TEAM: a pointer inside the template range stops the rewrite; the expanded script is the original error", () => {
    const inner = `ml.view.compile(() => <Text>{@tool:abc1234}</Text>, t)`;
    const s = execSource(inner, true);
    assert.deepEqual(s.templates, []);
    assert.equal(s.code, `ml.view.compile(() => <Text>{ml.dereference("@tool:abc1234")}</Text>, t)`);
    assert.equal(s.expansions.length, 1);
    assert.deepEqual(s.code.slice(s.expansions[0].start, s.expansions[0].end), `ml.dereference("@tool:abc1234")`);
    syntaxError(s.code);
    const attr = `ml.view.compile(() => <Text title={@tool:abc1234}>a</Text>, t)`;
    const a = execSource(attr, true);
    assert.deepEqual(a.templates, []);
    assert.equal(a.code, `ml.view.compile(() => <Text title={ml.dereference("@tool:abc1234")}>a</Text>, t)`);
    syntaxError(a.code);
});

test("RED TEAM: a pointer outside the template keeps its expanded text, and its offsets move with the literal", () => {
    const js = `const a = @tool:abc1234; await ml.view.compile(${T}, @tool:def5678); return @tool:9999999;`;
    const s = execSource(js, true);
    assert.equal(s.templates.length, 1);
    assert.equal(s.templates[0].from, T);
    assert.equal(s.expansions.length, 3);
    assert.deepEqual(s.expansions.map((x) => s.code.slice(x.start, x.end)), [
        'ml.dereference("@tool:abc1234")', 'ml.dereference("@tool:def5678")', 'ml.dereference("@tool:9999999")',
    ]);
    assert.ok(s.expansions[0].end < s.templates[0].start, "the pointer before the template sits before the literal");
    assert.ok(s.expansions[1].start > s.templates[0].end, "the pointer after the template sits after the literal");
    assert.equal(syntaxMessage(s.code), null, "the rewritten code parses");
});

// --- row 12: the rewrite against the hand-quoted script: same code, same marks, same places ---

// guards: src/sw/exec-source.ts literalOf, placeKeeping, execSource (`by` tracks the padding before a template)
const literalOf = (text) => JSON.stringify(text).replace(/[\u2028\u2029]/g, (c) => (c === "\u2028" ? "\\u2028" : "\\u2029"));
/** The blank space placeKeeping puts after a literal in place of the template it replaced. */
const padOf = (from, literal) => {
    const lines = from.split(/\r\n|[\n\r\u2028\u2029]/);
    return lines.length === 1 ? " ".repeat(Math.max(0, from.length - literal.length)) : "\n".repeat(lines.length - 1) + " ".repeat(lines.at(-1).length);
};

const PARITY_BODIES = {
    "one line": "() => <Text>a</Text>",
    "an expression": "({ data }) => <Text>{data.a}</Text>",
    "two lines LF": "() => <Text title=\"x\">a\nb</Text>",
    "two lines CRLF": "() => <Text>a\r\nb</Text>",
    "a line separator U+2028": "() => <Text>a\u2028b</Text>",
    "quotes and backticks in text": "() => <Text>\"q\" 's' `b`</Text>",
    "line- and block-comment markers in text": "() => <Text>a // b /* c */</Text>",
    "a division in an expression": "({ data }) => <Text>{data.n / 2}</Text>",
    "a self-closing slash in an attribute": "() => <Text title=\"a/>b\">x</Text>",
};
const PARITY_FILLS = {
    "the call alone": (t) => `ml.view.compile(${t}, t)`,
    "a bare handle before, in the handle argument and after": (t) => `const a = @tool:abc1234; ml.view.compile(${t}, @tool:def5678); const z = @tool:9999999;`,
    "a quoted label before and a comment beside": (t) => `// @tool:abc1234\nml.view.compile(${t}, @tool:"my label") // @tool:def5678`,
    "two unquoted templates with a handle between": (t) => `ml.view.compile(${t}, @tool:abc1234); ml.view.compile(${t}, t); const q = @tool:8888888;`,
    "the template property": (t) => `ml.view.compile({ template: ${t} }, t)`,
};

/**
 * The rewritten script is the script with each template hand-quoted (its JSON literal in its place): the same code
 * byte for byte once the padding is dropped, the same template slices, and every expansion in the same place after
 * the padding before it.
 */
function assertHandQuotedParity(js, hand, label = js) {
    const s = execSource(js, true);
    const want = expandPointers(hand);
    assert.ok(s.templates.length > 0, `${label}: expected a rewrite`);
    let cum = 0;
    const pads = s.templates.map((t) => {
        const literal = s.code.slice(t.start, t.end);
        assert.equal(literal, literalOf(t.from), `${label}: the template slice is the JSON literal of the template`);
        assert.ok(sameUnits(valueOf(literal), t.from), `${label}: the literal reads back as the exact template text`);
        const pad = padOf(t.from, literal);
        assert.equal(s.code.slice(t.end, t.end + pad.length), pad, `${label}: the padding after the literal keeps the next line and column`);
        const p = { at: t.end, len: pad.length, hand: t.end - cum };
        cum += pad.length;
        return p;
    });
    let stripped = "", from = 0;
    for (const p of pads) { stripped += s.code.slice(from, p.at); from = p.at + p.len; }
    stripped += s.code.slice(from);
    assert.equal(stripped, want.code, `${label}: hand-quoted, the script is the same byte for byte`);
    assert.equal(s.expansions.length, want.expansions.length, `${label}: the same number of expansions`);
    s.expansions.forEach((g, i) => {
        const e = want.expansions[i];
        assert.equal(g.from, e.from, `${label}: expansion ${i} names the same pointer`);
        assert.equal(s.code.slice(g.start, g.end), `ml.dereference(${JSON.stringify(g.from)})`, `${label}: expansion ${i} is the expanded text`);
        const before = pads.filter((p) => p.hand <= e.start).reduce((n, p) => n + p.len, 0);
        assert.equal(g.start, e.start + before, `${label}: expansion ${i} starts at its hand-quoted place plus the padding before it`);
        assert.equal(g.end, e.end + before, `${label}: expansion ${i} ends at its hand-quoted place plus the padding before it`);
    });
    const shown = execIn(js, true);
    assert.equal(shown.text, s.code, `${label}: execIn shows the rewritten code`);
    assert.deepEqual(plain(shown.templates), plain(s.templates), `${label}: execIn shows the templates`);
    assert.ok(shown.note.includes(`${s.templates.length} unquoted JSX template`), `${label}: the note counts the templates: ${shown.note}`);
    return s;
}

test("RED TEAM: every table row — an unquoted template's rewrite is the hand-quoted script byte for byte, marks and places included", () => {
    // guards: src/sw/exec-source.ts execSource, literalOf, placeKeeping
    for (const [bn, from] of Object.entries(PARITY_BODIES)) for (const [fn, fill] of Object.entries(PARITY_FILLS)) {
        assertHandQuotedParity(fill(from), fill(literalOf(from)), `${bn} / ${fn}`);
    }
});

// --- row 13: a pointer hidden from the macro inside a template: a textual `@tool:` stops the rewrite ---

// guards: src/sw/exec-source.ts execSource (a pointer written anywhere in a template's range means no rewrite)
const HIDDEN_POINTERS = {
    "a line-comment marker in text": `() => <Text>// @tool:abc1234</Text>`,
    "a block-comment marker in text": `() => <Text>/* @tool:abc1234 */</Text>`,
    "a backtick in text": "() => <Text>` @tool:abc1234</Text>",
    "one double quote in text": `() => <Text>" @tool:abc1234</Text>`,
    "one single quote in text": `() => <Text>' @tool:abc1234</Text>`,
    "two slashes the macro reads as a regex in text": `() => <Text>( / @tool:abc1234 / y</Text>`,
    "a comment inside an expression": `() => <Text>{data.a /* @tool:abc1234 */}</Text>`,
    "a string inside an expression": `() => <Text>{data.a + "@tool:abc1234"}</Text>`,
    "an attribute's string": `() => <Text title="@tool:abc1234">x</Text>`,
    "an attribute's URL": `() => <Text href="@tool:abc1234">x</Text>`,
};

test("RED TEAM: a pointer hidden from the macro inside a template still stops the rewrite: unchanged, original syntax error, nothing run", async () => {
    for (const [name, from] of Object.entries(HIDDEN_POINTERS)) {
        const js = `ml.view.compile(${from}, t)`;
        unchanged(js);
        assert.deepEqual(execIn(js, true), { type: "code", text: js, lang: "javascript", format: true }, `${name}: no note, no templates`);
        const msg = syntaxMessage(js);
        assert.notEqual(msg, null, `${name}: the raw script stays a syntax error`);
        await assert.rejects(() => runRewritten(js), isSyntax, `${name}: the untouched script does not parse`);
        await assert.rejects(() => runRewritten(js), (e) => e.message === msg, `${name}: the original error`);
    }
});

test("RED TEAM: a template with a hidden pointer beside a clean one: no template is rewritten, all or none", async () => {
    for (const from of Object.values(HIDDEN_POINTERS)) {
        const js = `ml.view.compile(() => <Text>a</Text>, t); ml.view.compile(${from}, t);`;
        const { code, expansions } = expandPointers(js);
        assert.deepEqual(execSource(js, true), { code, expansions, templates: [] }, `${from}: all or none: the clean template is not rewritten either`);
        assert.ok(execSource(js, true).code.includes("ml.view.compile(() => <Text>a</Text>, t)"), `${from}: the clean template stays as written`);
        const msg = syntaxMessage(js);
        assert.notEqual(msg, null, `${from}: the raw script stays a syntax error`);
        await assert.rejects(() => runRewritten(js), (e) => e.message === msg, `${from}: the original error, nothing rewritten`);
    }
});

test("HOST: a pointer hidden inside a template: the original syntax error, no note, nothing run", HT, async () => {
    // guards: src/sw/exec-source.ts execSource (the range check is textual: any `@tool:` in the range stops the rewrite)
    const cards = [];
    const r = await over([
        (id) => `globalThis.ran = (globalThis.ran ?? 0) + 1; const r = await ml.view.compile(${T}, "@tool:${id}"); return globalThis.ran;`,
        (id) => `globalThis.ran = 100; return ml.view.compile(() => <Text>// @tool:${id}</Text>, t);`,
        (id) => `globalThis.ran = 100; return ml.view.compile(() => <Text title="@tool:${id}">a</Text>, t);`,
        (id) => `globalThis.ran = 100; return ml.view.compile(() => <Text>{data.a /* @tool:${id} */}</Text>, t);`,
        (id) => `const r = await ml.view.compile(${T}, "@tool:${id}"); return globalThis.ran ?? "unset";`,
    ], { onApproval: (ev) => { cards.push(ev); return true; } });
    const results = r.results.map(String);
    assert.equal(firstLine(results[0]), "1");
    const execCards = cards.filter((c) => c.tool === "exec");
    for (const i of [1, 2, 3]) {
        assert.match(results[i], /^Error: The isolated exec failed \(Unexpected token '<'\)/, results[i]);
        assert.equal(count(results[i], TEMPLATE_AS_STRING_NOTE), 0, `shape ${i}: no rewrite note`);
        assert.equal(execCards[i].renderIn.text, execCards[i].arguments.js, `shape ${i}: the card shows the script as written`);
        assert.equal(execCards[i].renderIn.templates, undefined, `shape ${i}: no template shown as read`);
        assert.equal(execCards[i].renderIn.note, undefined, `shape ${i}: no note on the card`);
    }
    assert.equal(firstLine(results[4]), "1", "a pointer hidden in a template must not have run the script");
});

// --- row 14: HTML-like comments read the same to acorn, V8 and the rewrite ---

test("RED TEAM: HTML-like comments — the rewrite and the macro read the script as the hand-quoted script does, and V8 runs only what parses", () => {
    // guards: src/sw/exec-source.ts parses (acorn script mode: `<!--` is a line comment, `-->` a comment at line start); src/pointers/pointer-macro.ts (no HTML comment rule)
    assertHandQuotedParity(`<!-- note\nml.view.compile(${T}, @tool:abc1234)`, `<!-- note\nml.view.compile(${literalOf(T)}, @tool:abc1234)`);
    assertHandQuotedParity(`--> note\nml.view.compile(${T}, @tool:abc1234)`, `--> note\nml.view.compile(${literalOf(T)}, @tool:abc1234)`);
    assertHandQuotedParity(`<!-- @tool:abc1234\nml.view.compile(${T}, t)`, `<!-- @tool:abc1234\nml.view.compile(${literalOf(T)}, t)`);
    assertHandQuotedParity(`const a = 1; <!-- @tool:abc1234\nml.view.compile(${T}, t)`, `const a = 1; <!-- @tool:abc1234\nml.view.compile(${literalOf(T)}, t)`);
    // a whole line the parser reads as one comment: no rewrite; the pointer is the macro's expansion inside that comment, and the line runs nothing
    const same = `<!-- ml.view.compile(${T}, t); const y = @tool:abc1234;`;
    const s = execSource(same, true);
    assert.deepEqual(s.templates, []);
    assert.equal(s.code, expandPointers(same).code, "the whole line is a comment to acorn: the pointer is expanded where the macro sees it");
    assert.equal(s.expansions.length, 1);
    assert.doesNotThrow(() => vm.runInNewContext(s.code, { ml: { dereference() { throw new Error("the comment line ran"); } } }), "V8 runs no statement of the comment line");
    // a close marker at the start of a line is a comment to the parser: unchanged, and the macro expands nothing
    unchanged(`--> ml.view.compile(${T}, t)`);
    assert.doesNotThrow(() => vm.runInNewContext(`--> ml.view.compile(${T}, t)`, {}));
});

// --- row 15: a pointer where only a name may stand: the parse gate keeps the script's own error, or the expansion is the hand-quoted one ---

test("RED TEAM: a pointer where only a name may stand keeps the script's own error; where the expansion still parses, it is the hand-quoted script", () => {
    // guards: src/sw/exec-source.ts execSource (`parses(last.code)` gate), parseWithJsx (a pointer token is an Identifier)
    const refused = [
        "@tool:abc1234: for (;;) {}",
        "let @tool:abc1234 = 1;",
        "const o = { @tool:abc1234: 1 };",
        "const o = { @tool:abc1234 };",
        "(@tool:abc1234) => 1;",
        "@tool:abc1234 = 1;",
    ].map((x) => `${x} ml.view.compile(() => <Text>a</Text>, t)`);
    for (const js of refused) {
        const { code, expansions } = expandPointers(js);
        assert.ok(expansions.length >= 1, `${js}: the pointer is expanded in the text the script is judged by`);
        assert.deepEqual(execSource(js, true), { code, expansions, templates: [] }, `${js}: no rewrite of the script, its own error kept`);
        syntaxError(code);
    }
    const accepted = {
        "a property after a dot": "const a = { ml: ml }; a.@tool:abc1234;",
        "new": "new @tool:abc1234;",
        "a tagged template": "@tool:abc1234`t`;",
    };
    for (const [name, pre] of Object.entries(accepted)) {
        const js = `${pre} ml.view.compile(${T}, t)`, hand = `${pre} ml.view.compile(${literalOf(T)}, t)`;
        const s = assertHandQuotedParity(js, hand, name);
        assert.equal(s.templates.length, 1, name);
        for (const x of s.expansions) assert.equal(s.code.slice(x.start, x.end), `ml.dereference(${JSON.stringify(x.from)})`, name);
    }
});

// --- row 16: a bare handle beside an unquoted template: the run, the card, the note and the route hold the string form ---

test("HOST: a handle before, after or beside an unquoted template: the run and the card are the string form's, and the route is view", HT, async () => {
    // guards: src/sw/exec-source.ts execSource, execIn; src/sw/sw-isolated-exec.ts; src/sw/exec-routing.ts
    const cards = [];
    const r = await over([
        (id) => `const r = await ml.view.compile(${T}, "@tool:${id}"); return [!!r.view, r.errors ?? null];`,
        (id) => `const r = await ml.view.compile(${Q}, "@tool:${id}"); return [!!r.view, r.errors ?? null];`,
        (id) => `const r = await ml.view.compile(${T}, @tool:${id}); return [!!r.view, r.errors ?? null];`,
        (id) => `const r = await ml.view.compile(${Q}, @tool:${id}); return [!!r.view, r.errors ?? null];`,
        (id) => `const a = @tool:${id}; const r = await ml.view.compile(${T}, "@tool:${id}"); return [!!r.view, r.errors ?? null];`,
        (id) => `const a = @tool:${id}; const r = await ml.view.compile(${Q}, "@tool:${id}"); return [!!r.view, r.errors ?? null];`,
    ], { onApproval: (ev) => { cards.push(ev); return true; } });
    const results = r.results.map(String);
    const strip = (s) => s.replace(`${TEMPLATE_AS_STRING_NOTE}\n`, "");
    assert.match(results[0], /^\[true,null\]/, results[0]);
    assert.equal(count(results[0], TEMPLATE_AS_STRING_NOTE), 1);
    assert.equal(strip(results[0]), results[1], "a bare quoted handle: the unquoted run is the string form's");
    // a bare pointer as the handle dereferences the value, which compile refuses as a handle (not this rewrite's doing): both forms answer it alike
    assert.match(results[3], /^Error: The exec threw: Error: ml\.view\.compile takes a handle, never the data itself/, results[3]);
    assert.equal(count(results[2], TEMPLATE_AS_STRING_NOTE), 1);
    assert.equal(strip(results[2]), results[3], "a bare handle after the template: the unquoted run is the string form's");
    assert.match(results[4], /^\[true,null\]/, results[4]);
    assert.equal(count(results[4], TEMPLATE_AS_STRING_NOTE), 1);
    assert.equal(strip(results[4]), results[5], "a bare pointer before the template: the unquoted run is the string form's");
    const execCards = cards.filter((c) => c.tool === "exec");
    assert.equal(execCards.length, 6);
    for (const i of [0, 2, 4]) {
        const card = execCards[i];
        const s = execSource(card.arguments.js, true);
        assert.equal(s.templates.length, 1);
        assert.equal(s.templates[0].from, T);
        assert.equal(card.renderIn.text, s.code, `script ${i}: the card's code is the code that runs`);
        assert.deepEqual(plain(card.renderIn.templates), s.templates, `script ${i}: the card carries the model's own template`);
        assert.ok(sameUnits(valueOf(card.renderIn.text.slice(s.templates[0].start, s.templates[0].end)), T), `script ${i}: the literal slice reads back as the template`);
        assert.ok(card.renderIn.note.includes(NOTE_IN), `script ${i}: the card notes the rewrite: ${card.renderIn.note}`);
        assert.deepEqual(plain(card.grants ?? []), [], `script ${i}: no grant`);
    }
    assert.ok(execCards[2].renderIn.note.includes("1 pointer macro expanded"), execCards[2].renderIn.note);
    assert.ok(execCards[4].renderIn.note.includes("1 pointer macro expanded"), execCards[4].renderIn.note);
    const s4 = execSource(execCards[4].arguments.js, true);
    assert.ok(s4.expansions[0].start < s4.templates[0].start, "the pointer before the template sits before the literal");
    const s2 = execSource(execCards[2].arguments.js, true);
    assert.ok(s2.expansions[0].start > s2.templates[0].end, "the pointer after the template sits after the literal");
    assert.deepEqual(r.log.filter((l) => l.kind === "exec-isolated").map((l) => l.reason), Array(6).fill("view"));
});

// --- the list of readers: every worker reader goes through exec-source.ts ---

// guards: src/sw/*.ts: exec-source.ts is the only worker file that expands pointers or draws exec code itself
test("RED TEAM: in the worker every reader of an exec's script goes through execSource/execIn, with a floor on the count", () => {
    const dir = path.join(SRC, "sw");
    const files = fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith(".ts"));
    const body = (f) => fs.readFileSync(path.join(dir, f), "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
    const rawReaders = files.filter((f) => /\b(expandPointers|execCodeIn)\s*\(/.test(body(f))).map((f) => path.basename(f)).sort();
    assert.deepEqual(rawReaders, ["exec-source.ts"], `raw readers in the worker: ${rawReaders}`);
    const through = files.filter((f) => /\b(execSource|execIn)\s*\(/.test(body(f))).map((f) => path.basename(f));
    for (const f of ["exec-routing.ts", "grant-extract.ts", "sw-isolated-exec.ts", "sw-readonly.ts", "sw-run-host.ts"]) assert.ok(through.includes(f), `${f} reads through execSource/execIn`);
    assert.ok(through.length >= 5, `at least five worker modules read through exec-source.ts, found ${through.length}: ${through}`);
});
