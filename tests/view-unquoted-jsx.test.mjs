// view-unquoted-jsx.test.mjs — an unquoted JSX template in an exec's ml.view.compile is read as a string (sw/exec-source.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { runOn } from "./isolated-harness.mjs";
import { execSource, execIn, TEMPLATE_AS_STRING_NOTE, MAX_UNQUOTED_TEMPLATES } from "../src/sw/exec-source.ts";
import { extractGrants, tabGrantsForCall } from "../src/sw/grant-extract.ts";
import { execNames } from "../src/sw/exec-routing.ts";
import { expandPointers } from "../src/pointers/pointer-macro.ts";
import { VIEW_MAX_CHARS } from "../src/view/view-node.ts";

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const TPL = "({ data }) => (<Stack>{data.rows.map((r) => <Row key={r.a}><Text>{r.a}</Text></Row>)}</Stack>)";
/** The value of a string literal, read by the JavaScript engine itself. */
const valueOf = (literal) => (0, eval)(literal);
/** Line and column of a marker in a script. */
const placeOf = (code, marker) => { const b = code.slice(0, code.indexOf(marker)).split("\n"); return [b.length, b.at(-1).length]; };

// --- the accepted form, in its two places ---

const ACCEPTED = {
    "the first argument": [`const n = 1;\nreturn await ml.view.compile(${TPL}, "@tool:abc1234", { name: "x" });`, [TPL]],
    "the template property": [`return await ml.view.compile({ template: ${TPL}, tokens: ["@tool:abc1234"] });`, [TPL]],
    "no parentheses around the element": ["ml.view.compile(({ data }) => <Text>a</Text>, t)", ["({ data }) => <Text>a</Text>"]],
    "a self-closing element": ["ml.view.compile(() => <Text/>, t)", ["() => <Text/>"]],
    "two calls": [`const a = await ml.view.compile(${TPL}, t);\nconst b = await ml.view.compile(() => <Text>b</Text>, t);`, [TPL, "() => <Text>b</Text>"]],
};

for (const [name, [js, templates]] of Object.entries(ACCEPTED)) test(`read as a string: ${name}`, () => {
    const s = execSource(js, true);
    assert.deepEqual(s.templates.map((t) => t.from), templates, "each template is the source of its whole arrow");
    assert.deepEqual(s.templates.map((t) => valueOf(s.code.slice(t.start, t.end))), templates, "each literal evaluates to exactly that source");
    assert.equal(templates.reduce((c, t) => c.replace(t, () => JSON.stringify(t)), js).replace(/\s+/g, ""), s.code.replace(/\s+/g, ""), "nothing else in the script changed");
});

test("a script that parses is never touched, whatever its strings hold", () => {
    for (const js of [`return ml.view.compile(${JSON.stringify(TPL)}, t)`, "return ml.view.compile(`({ data }) => <Text>a</Text>`, t)", "// ml.view.compile(() => <Text/>, t)\nreturn 1 < 2"]) {
        assert.deepEqual(execSource(js, true), { code: js, expansions: [], templates: [] });
    }
});

// Each script also holds a plain call, so the syntax tree is what refuses the other one.
const LEFT_ALONE = {
    "an optional member on ml": 'ml.view.compile("x", t); ml?.view.compile(() => <Text>a</Text>, t)',
    "an optional member on view": 'ml.view.compile("x", t); ml.view?.compile(() => <Text>a</Text>, t)',
    "a member named by a variable": 'ml.view.compile("x", t); ml[view].compile(() => <Text>a</Text>, t)',
    "two template keys, the arrow first": "ml.view.compile({ template: () => <Text>a</Text>, template: b }, t)",
};

for (const [name, js] of Object.entries(LEFT_ALONE)) test(`left as written: ${name}`, () => {
    assert.deepEqual(execSource(js, true), { code: js, expansions: [], templates: [] });
});

test("a run a page built gets no rewrite: it has no ml.view", () => {
    const js = `return ml.view.compile(${TPL}, t)`;
    assert.deepEqual(execSource(js, false), { code: js, expansions: [], templates: [] });
    assert.deepEqual(execIn(js, false), { type: "code", text: js, lang: "javascript", format: true });
});

test("past the caps nothing is rewritten: elements in one script, and characters in one element", () => {
    const calls = (n) => "ml.view.compile(() => <Text/>, t);".repeat(n);
    assert.equal(execSource(calls(MAX_UNQUOTED_TEMPLATES), true).templates.length, MAX_UNQUOTED_TEMPLATES);
    assert.equal(execSource(calls(MAX_UNQUOTED_TEMPLATES + 1), true).templates.length, 0);
    const long = (n) => `ml.view.compile(() => <Text>${"a".repeat(n - 13)}</Text>, t)`;
    assert.equal(execSource(long(VIEW_MAX_CHARS), true).templates.length, 1);
    assert.equal(execSource(long(VIEW_MAX_CHARS + 1), true).templates.length, 0);
});

// --- what follows a template keeps its place, so an error's line is the line the model wrote ---

test("code before and after a multi-line template stands on the line and column it was written on", () => {
    for (const nl of ["\n", "\r\n"]) {
        const js = ["BEFORE();", "await ml.view.compile(({ data }) => (", "  <Stack>", "    <Text>a</Text>", "  </Stack>", "), t); AFTER();", "LAST();"].join(nl);
        const s = execSource(js, true);
        assert.equal(s.templates.length, 1);
        for (const m of ["BEFORE", "AFTER", "LAST"]) assert.deepEqual(placeOf(s.code, m), placeOf(js, m), m);
        assert.equal(placeOf(s.code, "\"({ data })")[0], 2, "the string starts on the template's first line");
    }
});

test("a statement that throws after a multi-line template reports the line and column the model wrote", () => {
    const js = ["ml.view.compile(({ data }) => (", "  <Stack>", "    <Text>a</Text>", "  </Stack>", ")); missing.one;", "missing.two;"].join("\n");
    const thrownAt = (code) => {
        try { vm.runInNewContext(code, { ml: { view: { compile() {} } } }, { filename: "script.js" }); } catch (e) { return /script\.js:(\d+):(\d+)/.exec(e.stack).slice(1).map(Number); }
        return null;
    };
    assert.deepEqual(thrownAt(execSource(js, true).code), [5, 5]);
    assert.deepEqual(thrownAt(execSource(js.replace("missing.one;", ""), true).code), [6, 1]);
});

test("pointers around a template are still marked where they stand", () => {
    const s = execSource(`const a = @tool:abc1234; await ml.view.compile(${TPL}, "x"); return @tool:def5678;`, true);
    assert.equal(s.templates.length, 1);
    assert.deepEqual(s.expansions.map((x) => s.code.slice(x.start, x.end)), ['ml.dereference("@tool:abc1234")', 'ml.dereference("@tool:def5678")']);
});

test("several pointers close before a template leave its marked place on the template's own string", () => {
    const s = execSource("f(@tool:a, @tool:b, @tool:c); ml.view.compile(() => <b/>)", true);
    assert.deepEqual(s.templates.map((t) => valueOf(s.code.slice(t.start, t.end))), ["() => <b/>"]);
});

test("a handle in a string after a template stays that string, and a bare pointer beside it is expanded", () => {
    const Q = JSON.stringify("({ data }) => <Text>{data.b}</Text>"), T1 = "({ data }) => <Text>{data.a}</Text>";
    for (const js of [
        `const m = await ml.view.compile(${T1}, "@tool:abc1234"); await ml.view.compile(${Q}, "@tool:abc1234"); return m;`,
        `const p = @tool:def5678; await ml.view.compile(${T1}, '@tool:abc1234'); const q = @tool:"my label"; await ml.view.compile(() => <Text>b</Text>, "@tool:abc1234"); return [p, q, "@tool:abc1234"];`,
        `await ml.view.compile(${T1}, @tool:abc1234); await ml.view.compile(${Q}, "@tool:abc1234"); // @tool:abc1234`,
    ]) {
        const s = execSource(js, true);
        const wrote = s.templates.reduce((c, t) => c.replace(t.from, () => JSON.stringify(t.from)), js);
        assert.ok(s.templates.length, js);
        assert.equal(s.code.replace(/ +/g, " "), expandPointers(wrote).code.replace(/ +/g, " "), "the script with its templates quoted by hand");
        assert.deepEqual(s.templates.map((t) => valueOf(s.code.slice(t.start, t.end))), s.templates.map((t) => t.from));
        for (const x of s.expansions) assert.equal(s.code.slice(x.start, x.end), `ml.dereference(${JSON.stringify(x.from)})`);
    }
});

test("a pointer written anywhere in a template means no rewrite, a comment or a string there included", () => {
    for (const body of ["<Text>@tool:abc1234</Text>", "<Text>{/* @tool:abc1234 */}a</Text>", "<Text>// @tool:abc1234</Text>", '<Link href="@tool:abc1234">a</Link>', '<Text>{"@tool:abc1234"}</Text>', "<Text>it's @tool:abc1234</Text>"]) {
        const js = `return ml.view.compile(({ data }) => ${body}, t)`, { code, expansions } = expandPointers(js);
        assert.deepEqual(execSource(js, true), { code, expansions, templates: [] }, body);
    }
});

test("a pointer never stands where a name may: the script keeps its own error", () => {
    for (const js of ["let @tool:abc1234 = 1; ml.view.compile(() => <Text>a</Text>, t)", "ml.view.compile(() => <Text>a</Text>, { @tool:abc1234 })", "(@tool:abc1234) => 1; ml.view.compile(() => <Text>a</Text>, t)", "@tool:abc1234 = 1; ml.view.compile(() => <Text>a</Text>, t)"]) {
        const { code, expansions } = expandPointers(js);
        assert.deepEqual(execSource(js, true), { code, expansions, templates: [] }, js);
    }
});

// --- every reader holds the same text ---

test("the step's In is the code that runs, says so, and marks each template with what the model wrote", () => {
    const js = `const p = @tool:abc1234; return ml.view.compile(${TPL}, p)`;
    const s = execSource(js, true), d = execIn(js, true);
    assert.equal(d.text, s.code);
    assert.equal(d.note, "1 pointer macro expanded. 1 unquoted JSX template turned into text");
    assert.deepEqual(d.templates, s.templates);
    assert.deepEqual(d.marks, s.expansions);
});

test("the grants and the route of a script beside its template are those of the string form, and a page's run has none", () => {
    const js = `await ml.fetch("https://x.test/d.json"); return ml.view.compile(${TPL}, t)`;
    const quoted = js.replace(TPL, () => JSON.stringify(TPL));
    assert.deepEqual(extractGrants("exec", { js }, true), [{ kind: "fetch-url", urls: ["https://x.test/d.json"] }]);
    assert.deepEqual(extractGrants("exec", { js }, true), extractGrants("exec", { js: quoted }, true));
    assert.deepEqual(execNames(js), execNames(quoted));
    assert.deepEqual(extractGrants("exec", { js }), [], "a page's run: the script does not parse");
    const minted = (builtByWorker) => tabGrantsForCall({ name: "exec", args: { js }, builtByWorker, pyInWorker: true }).fetchUrls;
    assert.deepEqual([minted(true), minted(false)], [["https://x.test/d.json"], []]);
});

test("a script with no rewritten template keeps its grants as written: one naming a bare pointer has none, whoever built the run", () => {
    const js = `const p = @tool:abc1234; await ml.fetch("https://x.test/d.json"); return p;`;
    for (const byWorker of [true, false]) assert.deepEqual(extractGrants("exec", { js }, byWorker), []);
});

test("in the worker only exec-source.ts expands a script: every other reader goes through it", () => {
    const files = fs.readdirSync(path.join(SRC, "sw"), { recursive: true }).filter((f) => f.endsWith(".ts"));
    const using = (re) => files.filter((f) => re.test(fs.readFileSync(path.join(SRC, "sw", f), "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, ""))).map((f) => path.basename(f)).sort();
    assert.deepEqual(using(/\b(expandPointers|execCodeIn)\b/), ["exec-source.ts"]);
    const readers = using(/\b(execSource|execIn)\(/);
    for (const f of ["exec-routing.ts", "grant-extract.ts", "sw-isolated-exec.ts", "sw-readonly.ts", "sw-run-host.ts"]) assert.ok(readers.includes(f), `${f} reads through execSource`);
});

// --- a whole run ---

const HT = { timeout: 60000 };
const DATA = "https://data.example/d.json";
const over = (steps) => runOn("userScripts", steps.map((s) => (id) => s({ id })), {
    fetches: [{ url: DATA, token: "d" }], bodies: { [DATA]: JSON.stringify({ a: "x" }) }, types: { [DATA]: "application/json" },
});
const VIEW = "({ data }) => (\n  <Text>{data.a}</Text>\n)";
const count = (s, part) => String(s).split(part).length - 1;

test("HOST: the unquoted form compiles the view the string form compiles, and the model is told once", HT, async () => {
    const r = await over([
        (at) => `const r = await ml.view.compile(${VIEW}, "@tool:${at.id}");\nreturn [!!r.view, r.errors ?? null];`,
        (at) => `const r = await ml.view.compile(${JSON.stringify(VIEW)}, "@tool:${at.id}");\nreturn [!!r.view, r.errors ?? null];`,
    ]);
    const [jsx, quoted] = r.results.map(String);
    assert.match(jsx, /^\[true,\s*null\]/, jsx);
    assert.equal(count(jsx, TEMPLATE_AS_STRING_NOTE), 1);
    assert.equal(jsx.replace(`${TEMPLATE_AS_STRING_NOTE}\n`, ""), quoted, "apart from the note the two results are the same");
});

test("HOST: a name of the script's in a template is refused by the view compiler, never evaluated", HT, async () => {
    const r = await over([(at) => `globalThis.hits = 0; const bump = () => ++globalThis.hits;\nconst r = await ml.view.compile(({ data }) => <Text>{bump()}</Text>, "@tool:${at.id}");\nreturn [globalThis.hits, !!r.view, (r.errors ?? []).length > 0];`]);
    assert.match(String(r.results[0]), /^\[0,\s*false,\s*true\]/, String(r.results[0]));
});

test("HOST: JSX elsewhere in the script keeps the original syntax error, with no note and nothing run", HT, async () => {
    const r = await over([(at) => `const view = ({ data }) => <Text>{data.a}</Text>;\nreturn await ml.view.compile(view, "@tool:${at.id}");`]);
    assert.match(String(r.results[0]), /^Error: .*(SyntaxError|Unexpected)/, String(r.results[0]));
    assert.equal(count(r.results[0], TEMPLATE_AS_STRING_NOTE), 0);
});
