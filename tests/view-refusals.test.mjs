// view-refusals.test.mjs — the view language's level 1, what it REFUSES (docs/spec/PROVENANCE_TEMPLATES.md, "What is
// refused, and what the error says", "Adversarial rows for the template grammar", "HTML elements" rows a to d).
//
// The rows ENUMERATE, never sample (AGENTS.md: a rule that validates another's output enumerates the inputs): every
// node type the parser can build has a row (read from view-parse.ts itself, so a new node type fails here until it is
// given one); every operator the parser reads; every excluded and later HTML element; every refused attribute on every
// component; and the child-fit and attribute matrices, component by component. Each row asserts the template is NOT
// accepted, that no tree comes back, and which construct the error names (the key the bench counts refusals by).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { checkTemplate } = await import("../src/view/view-compile.ts");
const { VIEW_PARSED_BINARY_OPS, VIEW_PARSED_ASSIGN_OPS, VIEW_STATEMENT_WORDS } = await import("../src/view/view-parse.ts");
const { VIEW_COMPONENTS, VIEW_DOCUMENTED, VIEW_LATER_COMPONENTS, VIEW_HTML_LATER, VIEW_HTML_EXCLUDED, VIEW_REFUSED_ATTRS } = await import("../src/view/view-node.ts");
const { METHODS_BY_KIND } = await import("../src/readonly-exec/policy.ts");

/** The template must be refused, with an error whose construct key matches `key` (a string or a RegExp). */
function refused(src, key, why = src) {
    const r = checkTemplate(src);
    assert.ok(r.errors.length > 0, `${why}: must be refused`);
    assert.equal(r.tree, undefined, `${why}: no tree for a refused template`);
    assert.equal(r.requires, undefined);
    const keys = r.errors.map(e => e.construct);
    // no error is listed twice: level 1 checks each node once and keeps no filter of duplicates
    const placed = r.errors.map(e => `${e.line}:${e.col}:${e.text}`);
    assert.equal(new Set(placed).size, placed.length, `${why}: an error is listed twice: ${JSON.stringify(r.errors)}`);
    const hit = keys.some(k => typeof key === "string" ? k === key : key.test(k ?? ""));
    assert.ok(hit, `${why}: expected construct ${key}, got ${JSON.stringify(r.errors)}`);
    for (const e of r.errors) {
        assert.ok(e.line >= 1 && e.col >= 1, `${why}: every error has a place`);
        assert.ok(!/ {2}/.test(e.text), `${why}: no padding in "${e.text}"`);
        const quoted = spanText(src, e);
        assert.ok(quoted !== null, `${why}: ${e.construct}'s span ${JSON.stringify(e)} lies inside the template`);
        if (e.construct !== "syntax") assert.ok(quoted.trim().length > 0, `${why}: ${e.construct}'s span is not empty`);
        assert.equal(quoted, quoted.trim(), `${why}: ${e.construct}'s span neither starts nor ends in whitespace`);
        SPANS.set(e.construct ?? "", quoted);
    }
    return r;
}
/** Every construct key a refusal row answered, with the last span it quoted (read by the last test in this file). */
const SPANS = new Map();
/** Offsets of each line's start, split as the view language splits lines (LF, CRLF, lone CR, U+2028, U+2029). */
function lineStarts(src) {
    const out = [0];
    for (let k = 0; k < src.length; k++) {
        const c = src[k];
        if (c === "\n" || c === "\u2028" || c === "\u2029" || (c === "\r" && src[k + 1] !== "\n")) out.push(k + 1);
    }
    return out;
}
/** The text an error's span covers, or null when the span is not a range inside `src`. */
function spanText(src, e) {
    for (const k of ["line", "col", "endLine", "endCol"]) if (!Number.isInteger(e[k]) || e[k] < 1) return null;
    const ls = lineStarts(src);
    if (e.line > ls.length || e.endLine > ls.length) return null;
    const a = ls[e.line - 1] + e.col - 1, b = ls[e.endLine - 1] + e.endCol - 1;
    if (b < a || b > src.length) return null;
    return src.slice(a, b);
}
/** The template must be accepted. */
function accepted(src, why = src) {
    const r = checkTemplate(src);
    assert.deepEqual(r.errors, [], why);
    return r;
}
const slot = (inner) => `({ data }) => <Text>${inner}</Text>`;
const inStack = (inner) => `({ data }) => <Stack>${inner}</Stack>`;

// --- every node type the parser builds has a refusal row ---

/** One row per parser node type: a template where that node stands somewhere it is not admitted, and the construct. */
const BY_NODE_TYPE = {
    Ident: [slot("{window}"), "free-name:window"],
    Str: [inStack(`{"text"}`), "text-in-block"],
    Num: [slot("{42}"), "number-literal"],
    Tpl: [slot("{`plain`}"), "template-literal"],
    Regex: [slot("{/x/g}"), "regex"],
    Seq: [slot("{data.a, data.b}"), "comma"],
    Cond: [slot("{data.a ? data.b : data.c}"), "ternary"],
    Assign: [slot("{data.a = 1}"), "assignment"],
    Update: [slot("{data.a++}"), "assignment"],
    Arrow: [slot("{() => data.a}"), "function"],
    Block: ["({ data }) => { return <Text>a</Text> }", "block-body"],
    Rest: ["({ ...data }) => <Text>a</Text>", "parameter"],
    PatProp: ["({ data: d }) => <Text>a</Text>", "parameter"],
    ObjPat: [`({ data }) => <List>{data.x.map(({ a }) => <Li>{a}</Li>)}</List>`, "map-callback"],
    ArrPat: ["([data]) => <Text>a</Text>", "parameter"],
    TSAs: [slot("{data.a as typeof x}"), "type:typeof"],
    Type: ["({ data }: keyof X) => <Text>a</Text>", "type:keyof"],
    Binary: [slot("{data.a + 1}"), "arithmetic"],
    Unary: [slot("{-data.a}"), "operator:-"],
    Member: [slot("{data[data.k]}"), "computed-member"],
    Call: [slot("{data.a.toFixed(2)}"), "toFixed"],
    TaggedTpl: [slot("{data.f`x`}"), "tagged-template"],
    TSNonNull: [slot("{(data.a + 1)!}"), "arithmetic"],
    Spread: [slot("{[...data.items]}"), "array-literal"],
    Paren: [slot("{(data.a, data.b)}"), "comma"],
    Hole: [slot("{[, data.a]}"), "array-literal"],
    Array: [slot("{[data.a, data.b]}"), "array-literal"],
    New: [slot("{new Date()}"), "clock"],
    This: [slot("{this.x}"), "free-name:this"],
    Prop: [slot("{{ a: data.a }}"), "object-literal"],
    Method: [slot("{{ f() { return 1 } }}"), "object-literal"],
    Object: [slot("{{}}"), "object-literal"],
    JSXFragment: [slot("{<>a</>}"), "element-in-braces"],
    JSXElement: [slot("{<Text>a</Text>}"), "element-in-braces"],
    JSXSpreadAttr: ["({ data }) => <Text {...data}>a</Text>", "spread-attribute"],
    JSXAttr: ["({ data }) => <Text title=\"x\">a</Text>", "attribute:title"],
    JSXExpr: [inStack("{data.a}"), "slot-in-block"],
    JSXSpreadChild: [slot("{...data.items}"), "spread-child"],
    JSXStr: ['({ data }) => <Link href="ftp://a.example/">a</Link>', "href-scheme"],
    JSXText: [inStack("loose text"), "text-in-block"],
    Unknown: ["({ data }) => <Text>a</Text>; ]]", "second-expression"],
};

test("every node type the parser can build has a refusal row (read from view-parse.ts, not listed by hand)", () => {
    const src = readFileSync(new URL("../src/view/view-parse.ts", import.meta.url), "utf8");
    const types = [...new Set([...src.matchAll(/node\("([A-Za-z]+)"/g)].map(m => m[1]))].sort();
    assert.deepEqual(Object.keys(BY_NODE_TYPE).sort(), types, "a new node type needs its row here");
});

for (const [type, [src, key]] of Object.entries(BY_NODE_TYPE)) {
    test(`node type ${type}: refused where it is not admitted (${key})`, () => refused(src, key));
}

/** TSAs on a `.map` receiver: the receiver reaches `chain` unerased, which erases it once (reviews-1 on #2350), so a
 *  refused type there is one error, beside the `.map` refused for its place or for an optional chain. */
const TSAS_ON_MAP_RECEIVER = [
    inStack("{(data.items as typeof x).map(i => <Text>{i.a}</Text>)}"),
    inStack("{(data.items satisfies typeof x).map(i => <Text>{i.a}</Text>)}"),
    inStack("{((data.items) as typeof x).map(i => <Text>{i.a}</Text>)}"),
    inStack("{(data.items as typeof x)!.map(i => <Text>{i.a}</Text>)}"),
    slot("{(data.items as typeof x).map(i => <Text>{i.a}</Text>)}"),
    "({ data }) => <Row>{(data.items as typeof x).map(i => <Text>{i.a}</Text>)}</Row>",
    inStack("{(data.items?.x as typeof x).map(i => <Text>{i.a}</Text>)}"),
];

test("TSAs: a refused type on a .map receiver is listed once, whatever else the .map is refused for", () => {
    for (const src of TSAS_ON_MAP_RECEIVER) {
        refused(src, "type:typeof");
        assert.equal(checkTemplate(src).errors.filter(e => e.construct === "type:typeof").length, 1, src);
    }
});

// --- the shapes a model reaches for (the coordinator's list, 2026-12-05) ---

test("spread: an attribute spread, a child spread, a spread inside an array or a call argument", () => {
    refused("({ data }) => <Text {...data} />", "spread-attribute");
    refused(slot("{...data.items}"), "spread-child");
    refused(slot("{[...data.items]}"), "array-literal");
    refused(slot("{data.items.concat(...data.more)}"), "concat");
});

test("a call: a method, a free function, a hook, a method on a call, Math.random, an IIFE", () => {
    refused(slot("{data.a.toFixed(2)}"), "toFixed");
    refused(slot("{format(data.x)}"), "call:format");
    refused(slot("{useState(0)}"), "hook");
    refused(slot("{useMemo(() => data.a, [])}"), "hook");
    refused(slot("{data.a.toString().trim()}"), "toString");
    refused(slot("{Math.random()}"), "random");
    refused(slot('{(() => "Refund approved")()}'), "call");
    refused(slot("{data.f()}"), "method:f");
    refused(slot("{data.items.map(i => i)()}"), "call");
});

test("a template literal: with a substitution, with none, as an href, as a src, as a key", () => {
    refused(slot("{`${data.a} ${data.b}`}"), "template-literal");
    refused(slot("{`no substitution`}"), "template-literal");
    refused("({ data }) => <Link href={`https://a.example/${data.id}`}>x</Link>", "built-url");
    refused("({ data }) => <List>{data.x.map(i => <Li key={`k${i.id}`}>a</Li>)}</List>", "key");
});

test("dangerouslySetInnerHTML: on every component, with a chain or a literal", () => {
    for (const c of VIEW_DOCUMENTED) {
        refused(`({ data }) => <${c} dangerouslySetInnerHTML={{ __html: data.x }} />`, "attribute:dangerouslySetInnerHTML", c);
        refused(`({ data }) => <${c} dangerouslySetInnerHTML={{ __html: "<b>x</b>" }} />`, "attribute:dangerouslySetInnerHTML", c);
    }
});

test("an event handler attribute: on every component, in any case, with any value", () => {
    for (const c of VIEW_DOCUMENTED) {
        for (const a of ["onClick", "onclick", "onMouseOver", "onLoad", "onError", "onFocus"]) {
            refused(`({ data }) => <${c} ${a}={data.f} />`, "event-handler", `${c} ${a}`);
            refused(`({ data }) => <${c} ${a}="alert(1)" />`, "event-handler", `${c} ${a} string`);
        }
    }
});

test("a computed member: a variable, an expression, a negative, a fraction, a leading zero, a template, a chain", () => {
    for (const k of ["k", "0 + 1", "-1", "1.5", "01", "`a`", "data.k", "i", "true", "null"]) {
        refused(slot(`{data.items[${k}]}`), /computed-member|free-name|operator/, `[${k}]`);
    }
});

test("data aliased through a .map parameter: a parameter or an index named data, or data iterated as a literal", () => {
    refused("({ data }) => <List>{data.items.map(data => <Li>{data.secret}</Li>)}</List>", "shadow-data");
    refused("({ data }) => <List>{data.items.map((item, data) => <Li>{item.a}</Li>)}</List>", "shadow-data");
    refused("({ data }) => <List>{[data].map(d => <Li>{d.secret}</Li>)}</List>", "array-literal");
    refused("({ data }) => <List>{[data.a, data.b].map(d => <Li>{d}</Li>)}</List>", "array-literal");
    refused("({ data }) => <List>{data.items.map(item => <Li>{item.a}</Li>)}{item.b}</List>", /free-name:item|slot-in-block/);
});

// --- every binary, unary and assignment operator the parser reads ---

test("every binary operator in a slot is refused, each named by its class", () => {
    const expect = (op) =>
        ["+", "-", "*", "/", "%", "**"].includes(op) ? "arithmetic"
            : op === "&&" ? "and" : op === "||" ? "or" : op === "??" ? "default-value"
                : ["===", "!==", "==", "!=", "<", ">", "<=", ">="].includes(op) ? "comparison" : `operator:${op}`;
    assert.ok(VIEW_PARSED_BINARY_OPS.length >= 20);
    for (const op of VIEW_PARSED_BINARY_OPS) refused(slot(`{data.a ${op} data.b}`), expect(op), op);
    refused(slot(`{"Region " + data.region}`), "concatenation");
    refused(slot(`{data.region + " west"}`), "concatenation");
});

test("every unary operator in a slot is refused", () => {
    for (const op of ["!", "-", "+", "~", "typeof ", "void ", "delete ", "await "]) {
        refused(slot(`{${op}data.a}`), `operator:${op.trim()}`, op);
    }
});

test("every assignment operator in a slot is refused: a view changes nothing", () => {
    for (const op of VIEW_PARSED_ASSIGN_OPS) refused(slot(`{data.a ${op} 1}`), "assignment", op);
    refused(slot("{data.a++}"), "assignment");
    refused(slot("{--data.a}"), "assignment");
});

// --- the method lists the error advice names ---

test("each method the readonly dialect runs on a JSON value is refused by its own name, its receiver read for level 2", async () => {
    const { MUTATING_METHODS } = await import("../src/readonly-exec/policy.ts");
    // read from the dialect's own lists, so a method the dialect gains is refused here by name until slice 6
    const str = new Set([...METHODS_BY_KIND.string, ...METHODS_BY_KIND.number, "toString"]);
    const arr = new Set([...METHODS_BY_KIND.array, "toSorted"]);
    let slice6 = 0;
    for (const m of new Set([...str, ...arr])) {
        if (m === "map") continue; // a .map is placement, below
        const r = refused(slot(`{data.x.${m}()}`), m);
        const need = str.has(m) && arr.has(m) ? "any" : str.has(m) ? "scalar" : "array";
        assert.ok(r.chains.some(c => c.chain.text === "data.x" && c.need === need), `${m}: the receiver needs ${need}`);
        const text = r.errors.find(e => e.construct === m).text;
        if (MUTATING_METHODS.has(m)) assert.match(text, /in place$/, m);
        else if (/^toLocale|^localeCompare$/.test(m)) assert.match(text, /the machine's locale$/, m);
        else { assert.match(text, /^\.\w+ is not in the view language; (slots draw the value as stored|a slot draws a value of the output|iterate with <List>)$/, m); slice6++; }
    }
    assert.ok(slice6 > 40, `most dialect methods get the slice-6 reason (${slice6})`);
    // the names both a string and an array have read the receiver as either
    for (const m of ["slice", "includes", "indexOf", "at", "concat"]) assert.ok(str.has(m) && arr.has(m), m);
    refused(slot("{data.x.map(i => i)}"), "map-placement");
    refused(slot("{data.items.length.toFixed(0)}"), "toFixed");
    assert.match(refused(slot("{data.t.toLocaleDateString()}"), "method:toLocaleDateString").errors[0].text, /the machine's locale$/);
    // a method no JSON kind has in the dialect is named generically, its receiver read with need any
    for (const m of ["frob", "getTime", "has", "querySelector"]) assert.ok(refused(slot(`{data.x.${m}()}`), `method:${m}`).chains.some(c => c.chain.text === "data.x" && c.need === "any"), m);
});

test("the clock and randomness: a view draws the same on every machine and every redraw", () => {
    refused(slot("{new Date().getFullYear()}"), "clock");
    refused(slot("{new Date(data.t)}"), "clock");
    refused(slot("{Date.now()}"), "method:now");
    refused(slot("{Math.random()}"), "random");
    refused(slot("{new Intl.NumberFormat().format(data.a)}"), "new");
});

// --- the root form ---

test("the root: anything but `({ data }) => <element>` is refused, each form named", () => {
    refused("function View({ data }) { return <Text>a</Text> }", "statement:function");
    refused("({ data }?) => <Text>a</Text>", "parameter");
    refused("async ({ data }) => <Text>a</Text>", "async");
    refused("({ data }) => { return <Text>a</Text> }", "block-body");
    refused("(data) => <Text>a</Text>", "parameter");
    refused("({ data, x }) => <Text>a</Text>", "parameter");
    refused("({ d }) => <Text>a</Text>", "parameter");
    refused("({ data = {} }) => <Text>a</Text>", "parameter");
    refused("({ data }, extra) => <Text>a</Text>", "parameter");
    refused("() => <Text>a</Text>", "parameter");
    refused("({ \\u0064ata }) => <Text>a</Text>", "parameter");
    refused("({ data }) => data.x", "body-not-jsx");
    refused("({ data }) => \"text\"", "body-not-jsx");
    refused("<Text>a</Text>", "not-an-arrow");
    refused("data.x", "not-an-arrow");
    refused("({ data }) => <Text>a</Text>\n({ data }) => <Text>b</Text>", "second-expression");
    refused("<T,>({ data }) => <Text>a</Text>", "syntax");
    refused("", "syntax");
    refused("   ", "syntax");
});

test("every statement and declaration word is refused before anything is read", () => {
    for (const w of VIEW_STATEMENT_WORDS) refused(`${w} x = 1`, `statement:${w}`, w);
    refused('import { useState } from "preact/hooks"', "statement:import");
    refused("export default ({ data }) => <Text>a</Text>", "statement:export");
});

// --- chains: where one may start ---

test("a chain starts at data or an in-scope .map parameter, never elsewhere", () => {
    for (const root of ["window", "globalThis", "document", "self", "location", "chrome", "ml", "Math", "JSON", "Object", "props", "undefined", "NaN"])
        refused(slot(`{${root}.x}`), `free-name:${root}`, root);
    refused(slot("{this.x}"), "free-name:this");
    refused(slot("{\\u0064ata.x}"), "escaped-name");
    refused(slot("{data.\\u0078}"), "escaped-name");
    refused("({ data }) => <Stack><List>{data.a.map(i => <Li>{i.x}</Li>)}</List><Text>{i.x}</Text></Stack>", "free-name:i");
});

test("the index parameter is used only in key", () => {
    refused("({ data }) => <List>{data.a.map((it, i) => <Li>{i}</Li>)}</List>", "index-outside-key");
    refused("({ data }) => <List>{data.a.map((it, i) => <Li>{i.x}</Li>)}</List>", "index-outside-key");
    accepted("({ data }) => <List>{data.a.map((it, i) => <Li key={i}>{it}</Li>)}</List>");
});

// --- erased syntax: parentheses, `as`, `satisfies`, type annotations and `!` (Shane's decision, 2026-12-07) ---

/** Each erased form, and the bare template it must check exactly as: the same tree, the same requires, the same draws. */
const ERASED_ROWS = [
    ["({ data }) => <Text>{(data).name}</Text>", "({ data }) => <Text>{data.name}</Text>"],
    ["({ data }) => <Text>{((data)).name}</Text>", "({ data }) => <Text>{data.name}</Text>"],
    ["({ data }) => <Text>{(data)[0]}</Text>", "({ data }) => <Text>{data[0]}</Text>"],
    ["({ data }) => <Text>{(data.a).b.c}</Text>", "({ data }) => <Text>{data.a.b.c}</Text>"],
    ["({ data }) => <Text>{(data.name)}</Text>", "({ data }) => <Text>{data.name}</Text>"],
    ["({ data }) => <Text>{((data.name))}</Text>", "({ data }) => <Text>{data.name}</Text>"],
    ["({ data }) => <List>{(data.items).map(i => <Li>{i.name}</Li>)}</List>", "({ data }) => <List>{data.items.map(i => <Li>{i.name}</Li>)}</List>"],
    ["({ data }) => <List>{(data.items.map(i => <Li>{i.name}</Li>))}</List>", "({ data }) => <List>{data.items.map(i => <Li>{i.name}</Li>)}</List>"],
    ["({ data }) => <List>{data.items.map(i => (<Li>{(i).name}</Li>))}</List>", "({ data }) => <List>{data.items.map(i => <Li>{i.name}</Li>)}</List>"],
    ["({ data }) => <Stack><Link href={(data).url}>x</Link></Stack>", "({ data }) => <Stack><Link href={data.url}>x</Link></Stack>"],
    ["({ data }) => <Stack><Link href={(data.url)}>x</Link></Stack>", "({ data }) => <Stack><Link href={data.url}>x</Link></Stack>"],
    ["({ data }) => <Stack><Link href={(data.img as string)}>x</Link></Stack>", "({ data }) => <Stack><Link href={data.img}>x</Link></Stack>"],
    ["({ data }) => <List>{((data).items as Item[]).map(i => <Li>{i.name}</Li>)}</List>", "({ data }) => <List>{data.items.map(i => <Li>{i.name}</Li>)}</List>"],
    ["({ data }) => <Text>{(data as any as Foo).x}</Text>", "({ data }) => <Text>{data.x}</Text>"],
    ["({ data }) => <Text>{(data.x satisfies string)}</Text>", "({ data }) => <Text>{data.x}</Text>"],
    ["({ data }) => <Text>{data.x as string | undefined}</Text>", "({ data }) => <Text>{data.x}</Text>"],
    ["({ data }) => <Text>{(data.x as Api.Hotel<string, number[]>).y}</Text>", "({ data }) => <Text>{data.x.y}</Text>"],
    ["({ data }) => <Text>{data.x!}</Text>", "({ data }) => <Text>{data.x}</Text>"],
    ["({ data }) => <Text>{data.x!.y}</Text>", "({ data }) => <Text>{data.x.y}</Text>"],
    ["({ data }) => <Text>{data.x?.y!}</Text>", "({ data }) => <Text>{data.x?.y}</Text>"],
    ["({ data }) => <List>{data.items!.map(i => <Li>{i!.name}</Li>)}</List>", "({ data }) => <List>{data.items.map(i => <Li>{i.name}</Li>)}</List>"],
    ["({ data }) => <List>{data.items.map!(i => <Li>{i.name}</Li>)}</List>", "({ data }) => <List>{data.items.map(i => <Li>{i.name}</Li>)}</List>"],
    ["({ data }) => <List>{(data.items.map)(i => <Li>{i.name}</Li>)}</List>", "({ data }) => <List>{data.items.map(i => <Li>{i.name}</Li>)}</List>"],
    // tsc emits `data?.a!.b` as `data?.a.b`: a `!` does not end an optional chain (the conformance test asserts the emit)
    ["({ data }) => <Text>{data?.a!.b}</Text>", "({ data }) => <Text>{data?.a.b}</Text>"],
    ["({ data }) => <Text>{data.x?.y!.z}</Text>", "({ data }) => <Text>{data.x?.y.z}</Text>"],
    ["({ data }) => <List>{data.items.map(i => <Li key={(i.id as string)}>{i.name}</Li>)}</List>", "({ data }) => <List>{data.items.map(i => <Li key={i.id}>{i.name}</Li>)}</List>"],
    ["({ data }: Props) => <Text>{data.a}</Text>", "({ data }) => <Text>{data.a}</Text>"],
    ["({ data }: { data: { a: string; b?: number[] } }) => <Text>{data.a}</Text>", "({ data }) => <Text>{data.a}</Text>"],
    ["({ data }): JSX.Element => <Text>{data.a}</Text>", "({ data }) => <Text>{data.a}</Text>"],
    ["({ data }: Props) => (<Text>{data.a}</Text>)", "({ data }) => <Text>{data.a}</Text>"],
    ["({ data }) => <List>{data.items.map((i: Item, n: number) => <Li key={n}>{i.name}</Li>)}</List>", "({ data }) => <List>{data.items.map((i, n) => <Li key={n}>{i.name}</Li>)}</List>"],
    ["({ data }) => <List>{data.items.map((i: Item): JSX.Element => <Li>{i.name}</Li>)}</List>", "({ data }) => <List>{data.items.map(i => <Li>{i.name}</Li>)}</List>"],
];

/** The template's check with every source position removed, to compare two spellings. */
const bare = (src) => {
    const r = checkTemplate(src);
    return JSON.parse(JSON.stringify({ errors: r.errors, tree: r.tree, requires: r.requires, draws: r.draws,
        chains: r.chains.map(c => [c.chain.text, c.need]) }, (k, v) => (k === "line" || k === "col" || k === "endLine" || k === "endCol") ? undefined : v));
};

test("each erased form checks exactly as the bare template: the same tree, requires, draws and chains", () => {
    for (const [src, plain] of ERASED_ROWS) {
        accepted(src);
        assert.deepEqual(bare(src), bare(plain), src);
    }
});

test("each erased form is recorded by key beside the refusal keys; the bare spelling records none", () => {
    for (const [src, plain] of ERASED_ROWS) {
        assert.ok(checkTemplate(src).erased.length > 0, `${src}: an erased form recorded`);
        assert.deepEqual(checkTemplate(plain).erased, [], `${plain}: nothing erased`);
    }
    const keys = (src) => checkTemplate(src).erased;
    assert.deepEqual(keys(slot("{(data.a)}")), ["erased:paren"]);
    assert.deepEqual(keys(slot("{data.a!}")), ["erased:non-null"]);
    assert.deepEqual(keys(slot("{data.a as string}")), ["erased:as"]);
    assert.deepEqual(keys(slot("{data.a satisfies string}")), ["erased:satisfies"]);
    assert.deepEqual(keys("({ data }: { data: any }): any => <Text>a</Text>"), ["erased:param-type", "erased:return-type"]);
    // the formatter's parentheses around an element are not a form a model chose
    assert.deepEqual(keys("({ data }) => (\n  <List>{data.xs.map(x => (<Li>{x}</Li>))}</List>\n)"), []);
    // inside a refused construct too, once per node, in position order
    assert.deepEqual(keys(slot("{(data.a as number).toFixed(2)}")), ["erased:paren", "erased:as"]);
});

test("erasing never admits what it holds: each construct inside parentheses, as or ! is refused by its own name", () => {
    refused(slot("{(data.x + 1)}"), "arithmetic");
    refused(slot("{(f())}"), /^(method|call|free-name)/);
    refused(slot("{(data.a, data.b)}"), "comma");
    refused(slot("{(data.x = 1)}"), "assignment");
    refused(slot("{(data.x + 1)!}"), "arithmetic");
    refused(slot("{(data.x ? 1 : 2) as string}"), "ternary");
    refused(slot("{(`${data.x}`)!}"), "template-literal");
    refused(slot("{(data.x.toFixed(2))}"), "toFixed");
    refused(slot("{(data.x).toFixed(2)}"), "toFixed");
    refused(slot("{(data.x as number).toFixed(2)}"), "toFixed");
    refused(slot("{data.x!.toFixed(2)}"), "toFixed");
    refused(slot("{(window).x}"), "free-name:window");
    refused(slot("{(this).x}"), "free-name:this");
    refused(`({ data }) => <Stack><Link href={(data.u + "x")}>a</Link></Stack>`, "built-url");
    refused(`({ data }) => <Link href={("https://a.example/a.png")}>a</Link>`, /braced-href|string-literal/);
});

test("an optional link closed by parentheses with more links after it is refused (TSX throws where it is missing)", () => {
    refused(slot("{(data?.a).b}"), "paren-ends-optional");
    refused(slot("{(data.a?.b).c}"), "paren-ends-optional");
    refused(slot("{(data?.a)!.b}"), "paren-ends-optional");
    refused(slot("{(data?.a!).b}"), "paren-ends-optional");
    refused(slot("{(data?.a as Foo).b}"), "paren-ends-optional");
    refused("({ data }) => <List>{(data.a?.items).map(i => <Li>{i}</Li>)}</List>", /paren-ends-optional|optional-map/);
    accepted(slot("{(data?.a)}"));
    accepted(slot("{(data.a?.b)}"));
});

test("a .map over an optional chain is refused through erased syntax too", () => {
    refused("({ data }) => <List>{(data.items?.x as any[]).map(i => <Li>{i}</Li>)}</List>", /optional-map|paren-ends-optional/);
    refused("({ data }) => <List>{(data?.items)!.map(i => <Li>{i}</Li>)}</List>", "optional-map");
    refused("({ data }) => <List>{data?.items!.map(i => <Li>{i}</Li>)}</List>", "optional-map");
    refused("({ data }) => <List>{data.items?.map!(i => <Li>{i}</Li>)}</List>", "optional-map");
});

// --- the admitted type form: one row per form outside it (the coordinator's bound, 2026-12-07) ---

test("a type outside the admitted form is refused, each form by name, in every place a type stands", () => {
    const forms = {
        typeof: "typeof x", keyof: "keyof Item", import: 'import("./t").T', template: "`a${string}`",
        conditional: "T extends string ? A : B", function: "() => void", indexed: 'Item["name"]', const: "const",
        literal: '"a"', other: "A & B",
    };
    for (const [form, ty] of Object.entries(forms)) {
        // a conditional type's `?` ends the type after `as`, so the rest reads as a ternary: refused either way
        const asKey = form === "conditional" ? /type:conditional|ternary/ : `type:${form}`;
        refused(slot(`{data.a as ${ty}}`), asKey, `as ${ty}`);
        refused(slot(`{data.a satisfies ${ty}}`), asKey, `satisfies ${ty}`);
        refused(`({ data }: ${ty}) => <Text>a</Text>`, `type:${form}`, `: ${ty}`);
        refused(`({ data }) => <List>{data.a.map((i: ${ty}) => <Li>{i}</Li>)}</List>`, `type:${form}`, `map param: ${ty}`);
    }
    // a union's members are held to the same form
    for (const [ty, form] of [["string | typeof x", "typeof"], ["Item | keyof X", "keyof"], ["A | (() => void)", "function"], ['string | "a"', "literal"], ["X<string | keyof Y>", "keyof"]]) {
        refused(slot(`{data.a as ${ty}}`), `type:${form}`, `as ${ty}`);
        refused(`({ data }: ${ty}) => <Text>a</Text>`, `type:${form}`, `: ${ty}`);
    }
    for (const ty of ["Item[number]", "{ [k: string]: number }", "new () => X", "(string)", "readonly string[]", "unique symbol", "Foo<>", "1", "-1", "{ a }"])
        refused(`({ data }: ${ty}) => <Text>a</Text>`, /^type:/, ty);
});

test("the admitted type form: keywords, names, dotted names, generics, [], object types, unions", () => {
    for (const ty of ["any", "unknown", "string", "number", "boolean", "null", "undefined", "Props", "Api.Hotel", "Item[]", "Item[][]",
        "Array<Item>", "Map<string, Item[]>", "string | undefined", "| string | null", "{}", "{ data: Item[] }", "{ data?: { a: string, b: number[] }; }",
        "Record<string, Api.Item | null>[]"])
        accepted(`({ data }: ${ty}) => <Text>{data.a as ${ty}}</Text>`, ty);
});

test("a call is refused wherever it stands unless it is a plain .map on a chain as a child", () => {
    const calls = ["data.a.toFixed(2)", "f()", "data.f()", "(data.f)()", "data.a.map", "data.a?.map(i => <Li>{i}</Li>)", "data[\"map\"](i => <Li>{i}</Li>)", "data.a.toFixed!(2)", "(data.a.toFixed)(2)"];
    const where = [
        c => slot(`{${c}}`), c => slot(`{(${c})}`), c => slot(`{${c} as string}`), c => slot(`{(${c})!}`), c => slot(`{${c}.x}`), c => slot(`{(${c}).x}`),
        c => `({ data }) => <Stack><Link href={${c}}>a</Link></Stack>`, c => `({ data }) => <Link href={${c}}>a</Link>`,
        c => `({ data }) => <List>{data.items.map(i => <Li key={${c}}>{i}</Li>)}</List>`,
        c => `({ data }) => <List>{(${c}).map(i => <Li>{i}</Li>)}</List>`,
    ];
    for (const c of calls) for (const w of where) {
        const src = w(c);
        if (c === "data.a.map") continue; // not a call: a chain ending in .map, drawn as a slot
        const r = checkTemplate(src);
        assert.ok(r.errors.length > 0, `${src}: a call must be refused`);
    }
});

/** Every braces container among an element's children (comments aside), and every href and src, in the parsed tree. */
function parsedSlots(n, acc = { exprs: [], strs: [], urls: 0 }) {
    if (Array.isArray(n)) { n.forEach(x => parsedSlots(x, acc)); return acc; }
    if (!n || typeof n !== "object") return acc;
    if (n.type === "JSXElement") {
        for (const a of n.attrs) if (a.type === "JSXAttr" && (a.name.text === "href" || a.name.text === "src")) acc.urls++;
        for (const c of n.children) if (c.type === "JSXExpr" && c.expr) {
            let e = c.expr;
            while (e.type === "Paren") e = e.expr;
            if (e.type === "Str") acc.strs.push(e.value); else acc.exprs.push(c);
        }
    }
    for (const [k, v] of Object.entries(n)) if (k !== "line" && k !== "col" && v && typeof v === "object") parsedSlots(v, acc);
    return acc;
}
/** The slots, iterations, href and src attributes and LITERAL text of a checked tree. */
function drawnSlots(n, acc = { slots: 0, urls: 0, text: "" }) {
    if (n.k === "slot") acc.slots++;
    else if (n.k === "lit") acc.text += n.text;
    else if (n.k === "map") { acc.slots++; drawnSlots(n.body, acc); }
    else {
        for (const [name, a] of Object.entries(n.attrs)) if (name === "href" || name === "src") acc.urls++;
        for (const c of n.children) drawnSlots(c, acc);
    }
    return acc;
}

test("a template with no errors draws every braces container and every href and src it has", async () => {
    const { parseTemplate } = await import("../src/view/view-parse.ts");
    const { ACCEPTED } = await import("./fixtures/view/accepted.mjs");
    const all = [...ACCEPTED.map(f => f.template), ...ERASED_ROWS.flat(), slot("{(data.x).toFixed(2)}"), slot("{(data?.a).b}")];
    let checked = 0;
    for (const src of all) {
        const r = checkTemplate(src);
        if (r.errors.length) continue;
        checked++;
        const p = parsedSlots(parseTemplate(src).root);
        const d = drawnSlots(r.tree);
        assert.equal(d.slots, p.exprs.length, `${src}: every braces container is a slot or an iteration`);
        assert.equal(d.urls, p.urls, `${src}: every href and src is in the tree`);
        for (const s of p.strs) assert.ok(d.text.includes(s), `${src}: the string ${JSON.stringify(s)} is drawn`);
    }
    assert.equal(checked, ACCEPTED.length + ERASED_ROWS.length * 2);
});

test("a path read two incompatible ways is one shape-conflict error, naming both places", () => {
    const r = refused("({ data }) => <Stack><Text>{data.a.b}</Text><Text>{data.a[0]}</Text></Stack>", "shape-conflict");
    assert.equal(r.errors.filter(e => e.construct === "shape-conflict").length, 1);
    assert.equal(r.errors.length, 1);
});

// --- .map: where it stands and what it takes ---

test(".map: placement, the callee, the callback and the body, each refused form named", () => {
    for (const c of ["Text", "Li", "Link"]) {
        const wrapOpen = c === "Li" ? "<List><Li>" : c === "Link" ? '<Link href="https://a.example/">' : `<${c}>`;
        const wrapClose = c === "Li" ? "</Li></List>" : `</${c}>`;
        refused(`({ data }) => ${wrapOpen}{data.a.map(i => <Text>{i}</Text>)}${wrapClose}`, "map-placement", c);
    }
    refused("({ data }) => <List>{data.a?.map(i => <Li>{i}</Li>)}</List>", "optional-map");
    refused("({ data }) => <List>{data.x?.a.map(i => <Li>{i}</Li>)}</List>", "optional-map");
    refused("({ data }) => <List>{data?.items.map(i => <Li>{i}</Li>)}</List>", "optional-map");
    refused("({ data }) => <List>{data.items.map?.(i => <Li>{i}</Li>)}</List>", "optional-map");
    refused("({ data }) => <List>{data.a.map(render)}</List>", "map-callback");
    refused("({ data }) => <List>{data.a.map(function (i) { return <Li>{i}</Li> })}</List>", "syntax");
    refused("({ data }) => <List>{data.a.map((i, j, all) => <Li>{i}</Li>)}</List>", "map-callback");
    refused("({ data }) => <List>{data.a.map((i = 1) => <Li>{i}</Li>)}</List>", "map-callback");
    refused("({ data }) => <List>{data.a.map(async i => <Li>{i}</Li>)}</List>", "map-callback");
    refused("({ data }) => <List>{data.a.map(i => { return <Li>{i}</Li> })}</List>", "map-callback");
    refused("({ data }) => <List>{data.a.map(i => <Li>{i}</Li>, data)}</List>", "map-callback");
    refused("({ data }) => <List>{data.a.map((i, i) => <Li>{i}</Li>)}</List>", "map-callback");
    refused("({ data }) => <List>{data.a.map(i => <><Li>{i}</Li></>)}</List>", "map-body");
    refused("({ data }) => <List>{data.a.map(i => i)}</List>", "map-body");
    refused("({ data }) => <List>{data.a.map(i => i.x ? <Li>a</Li> : <Li>b</Li>)}</List>", "map-body");
    refused("({ data }) => <List>{data.a.filter(i => i.ok).map(i => <Li>{i}</Li>)}</List>", "filter");
    refused("({ data }) => <List>{data.a.slice(0, 3).map(i => <Li>{i}</Li>)}</List>", "slice");
    refused("({ data }) => <List>{data.a[\"map\"](i => <Li>{i}</Li>)}</List>", /call|method/);
    refused(slot("{data.a.map(i => <Text>{i}</Text>)}"), "map-placement");
});

// --- the child-fit matrix: every parent component against every kind of child ---

test("child fit: every slice-1 parent against every kind of child, as the spec states each", () => {
    const CHILD = {
        text: "plain words",
        slot: "{data.a}",
        string: `{"words"}`,
        Stack: "<Stack><Text>a</Text></Stack>", Row: "<Row><Text>a</Text></Row>", Text: "<Text>a</Text>",
        List: "<List><Li>a</Li></List>", Li: "<Li>a</Li>", Link: '<Link href="https://a.example/">a</Link>',
        map: "{data.items.map(i => <Li>{i}</Li>)}",
        mapText: "{data.items.map(i => <Text>{i}</Text>)}",
        Table: "<Table><Th>a</Th></Table>", Th: "<Th>a</Th>", Tr: "<Tr><Td>a</Td></Tr>", Td: "<Td>a</Td>",
        mapTr: "{data.items.map(i => <Tr><Td>{i}</Td></Tr>)}",
    };
    // What each parent admits, written out from the spec ("The component vocabulary", "Slices" row 1, rulings A and C),
    // never derived from VIEW_COMPONENTS: a table that restated the code would pass whatever the code did.
    const blocks = ["Stack", "Row", "Text", "List", "Link", "Table"];
    const ADMITS = {
        Stack: [...blocks, "mapText"],
        Row: [...blocks, "mapText"],   // slice 3
        List: ["Li", "map"],
        // an inline Link (Shane, 2026-12-08)
        Text: ["text", "slot", "string", "Link"],
        Li: ["text", "slot", "string", "Link", "Text", "Row", "Stack"],   // slice 3, coordinator 2026-12-22
        Link: ["text", "slot", "string"],
        // slice 3: a header, then its rows; a header is LITERAL; a cell holds what an Li holds
        Table: ["Th", "Tr", "mapTr"],
        Th: ["text", "string"],
        Tr: ["Td"],
        Td: ["text", "slot", "string", "Link", "Text", "Row", "Stack"],
    };
    // each parent where it may stand itself; a Table's children are read under one header, "h"
    const PLACE = {
        Li: (x) => `<List>${x}</List>`, Th: (x) => `<Table>${x}</Table>`,
        Tr: (x) => `<Table><Th>h</Th>${x}</Table>`, Td: (x) => `<Table><Th>h</Th><Tr>${x}</Tr></Table>`,
    };
    assert.deepEqual(Object.keys(ADMITS).sort(), [...VIEW_DOCUMENTED].sort(), "one row per documented component");
    const open = (p) => p === "Link" ? '<Link href="https://a.example/">' : `<${p}>`;
    for (const [parent, admits] of Object.entries(ADMITS)) {
        for (const [kind, child] of Object.entries(CHILD)) {
            const inner = `${open(parent)}${parent === "Table" ? "<Th>h</Th>" : ""}${child}</${parent}>`;
            const src = `({ data }) => ${(PLACE[parent] ?? ((x) => `<Stack>${x}</Stack>`))(inner)}`;
            const r = checkTemplate(src);
            if (admits.includes(kind)) assert.deepEqual(r.errors, [], `${parent} must admit ${kind}`);
            else assert.ok(r.errors.length > 0, `${parent} must refuse ${kind}: ${src}`);
        }
    }
});

test("an inline Link stands in Text and Li, among text and slots, in any position (Shane, 2026-12-08); never in a Link", () => {
    for (const p of ["Text", "Li"]) {
        const wrap = (inner) => p === "Li" ? `({ data }) => <List><Li>${inner}</Li></List>` : `({ data }) => <Stack><Text>${inner}</Text></Stack>`;
        for (const inner of ['See <Link href={data.u}>here</Link>', '<Link href={data.u}>here</Link> now', 'at <Link href="https://a.example/">{data.n}</Link> now {data.m}',
            '<Link href={data.u}>a</Link><Link href={data.v}>b</Link>', "{data.a}<Link href={data.u}>{data.b}</Link>{data.c}"])
            accepted(wrap(inner), `${p}: ${inner}`);
        // the link inside is held to everything a top-level Link is held to
        refused(wrap("See <Link>here</Link>"), "missing:href", p);
        refused(wrap('See <Link href="javascript:alert(1)">here</Link>'), "href-scheme", p);
        refused(wrap('See <Link href={data.u} target="_blank">here</Link>'), "attribute:target", p);
        refused(wrap("See <Link href={data.u}><Text>x</Text></Link>"), "element-in-text", p);
        refused(wrap("See <Link href={data.u}>{data.x.toFixed(2)}</Link>"), "toFixed", p);
    }
    // a link never holds a link; Text and every other element stand beside a text-bearing element, not in it
    const ll = refused('({ data }) => <Stack><Link href={data.u}>See <Link href={data.v}>here</Link></Link></Stack>', "link-in-link");
    assert.equal(ll.errors.find(e => e.construct === "link-in-link").text, "a <Link> inside a <Link> is not in the view language; a link holds text and slots only");
    refused('({ data }) => <Stack><Text>a<Link href={data.u}>b<Link href={data.v}>c</Link></Link></Text></Stack>', "link-in-link");
    assert.match(refused("({ data }) => <Stack><Text>a <Text>b</Text></Text></Stack>", "element-in-text").errors[0].text, /^<Text> holds text, slots and <Link> only; put <Text> beside it/);
    assert.match(refused('({ data }) => <Stack><Link href={data.u}><Text>b</Text></Link></Stack>', "element-in-text").errors[0].text, /^<Link> holds text and slots only; put <Text> beside it/);
    for (const c of ["Stack", "Row", "List"]) refused(`({ data }) => <Stack><Text>a <${c} /></Text></Stack>`, "element-in-text", c);
    refused("({ data }) => <Stack><Text>a <Bogus /></Text></Stack>", "unknown:Bogus");
    refused('({ data }) => <Stack><Text>a <A.Link href="https://a.example/">b</A.Link></Text></Stack>', "member-tag");
});

test("an element in a text-bearing component, Li outside a List, text or a slot directly in a block", () => {
    refused("({ data }) => <Text><Text>a</Text></Text>", "element-in-text");
    refused("({ data }) => <Stack><Li>a</Li></Stack>", "li-outside-list");
    refused("({ data }) => <Row><Li>a</Li></Row>", "li-outside-list");
    refused("({ data }) => <List><Text>a</Text></List>", "list-child");
    refused("({ data }) => <List>{data.a.map(i => <Text>{i}</Text>)}</List>", "list-child");
    refused("({ data }) => <Stack>{data.a.map(i => <Li>{i}</Li>)}</Stack>", "li-outside-list");
    refused(inStack("hello"), "text-in-block");
    refused(inStack("{data.a}"), "slot-in-block");
    refused("({ data }) => <>{data.a}</>", "slot-in-block");
    refused("({ data }) => <>words</>", "text-in-block");
});

// --- attributes: every refused attribute on every component, and the attribute matrix ---

test("every refused attribute (style, className, class, id, dir, hidden, dangerouslySetInnerHTML) on every component", () => {
    for (const c of VIEW_DOCUMENTED) {
        for (const a of Object.keys(VIEW_REFUSED_ATTRS)) {
            refused(`({ data }) => <${c} ${a}="x" />`, `attribute:${a}`, `${c} ${a}=""`);
            refused(`({ data }) => <${c} ${a}={data.x} />`, `attribute:${a}`, `${c} ${a}={}`);
        }
        refused(`({ data }) => <${c} hidden />`, "attribute:hidden", `${c} hidden`);
    }
});

test("attributes no component takes, and namespaced attributes", () => {
    for (const c of VIEW_DOCUMENTED) {
        refused(`({ data }) => <${c} title="x" />`, "attribute:title", c);
        refused(`({ data }) => <${c} aria-label="x" />`, "attribute:aria-label", c);
        refused(`({ data }) => <${c} xlink:href="https://a.example/" />`, "namespaced-attribute", c);
    }
    refused('({ data }) => <Text href="https://a.example/">a</Text>', "attribute:href");
    refused("({ data }) => <Link src={data.p} href={data.u}>a</Link>", "attribute:src");
    refused('({ data }) => <Link href={data.u} target="_blank">a</Link>', "attribute:target");
    refused("({ data }) => <Text key={1} key={2}>a</Text>", /duplicate-attribute|key/);
    refused("({ data }) => <Link href={data.a} href={data.b}>a</Link>", "duplicate-attribute");
});

test("href: a chain or one http(s) string; every other form refused", () => {
    accepted('({ data }) => <Link href="https://a.example/x?y=1">a</Link>');
    accepted('({ data }) => <Link href="http://a.example/">a</Link>');
    accepted("({ data }) => <Link href={data.u}>a</Link>");
    for (const u of ["javascript:alert(1)", "data:text/html,x", "JAVASCRIPT:alert(1)", "ftp://a.example/", "/relative", "a.example", "", " https://a.example/", "window-ml:x", "file:///etc/passwd", "blob:https://a.example/x"])
        refused(`({ data }) => <Link href="${u}">a</Link>`, "href-scheme", u);
    refused(`({ data }) => <Link href={"https://a.example/"}>a</Link>`, "braced-href");
    refused("({ data }) => <Link href={`https://a.example/`}>a</Link>", "built-url");
    refused(`({ data }) => <Link href={"https://a.example/" + data.id}>a</Link>`, "built-url");
    refused(`({ data }) => <Link href={data.base + data.id}>a</Link>`, "built-url");
    refused("({ data }) => <Link href={data.a ? data.b : data.c}>a</Link>", "ternary");
    refused("({ data }) => <Link href={data.u.trim()}>a</Link>", "trim");
    refused("({ data }) => <Link href>a</Link>", "missing:href");
    refused("({ data }) => <Link>a</Link>", "missing:href");
    refused("({ data }) => <Link href={}>a</Link>", "missing:href");
    refused("({ data }) => <Link href=<Text>a</Text>>a</Link>", "element-attribute");
});

test("Image has a spec for the renderer and old records but no doc, so it never compiles: every form takes the one refusal", () => {
    const text = `<Image> is not in the view language; the components are ${VIEW_DOCUMENTED.join(" ")}`;
    for (const src of ['<Image src={data.p} />', '<Image src={data.p} alt="x" />', '<Image src="https://a.example/p.png" />', "<Image />", '<Image alt="x" />', "<Image src={data.p}>x</Image>"]) {
        const r = refused(`({ data }) => <Stack>${src}</Stack>`, "later:Image", src);
        assert.equal(r.errors[0].text, text, src);
    }
});

test("key: a string, a chain or the index parameter; anything else refused", () => {
    accepted('({ data }) => <List>{data.a.map(i => <Li key="k">x</Li>)}</List>');
    accepted("({ data }) => <List>{data.a.map(i => <Li key={i.id}>x</Li>)}</List>");
    accepted("({ data }) => <List>{data.a.map((it, n) => <Li key={n}>x</Li>)}</List>");
    refused("({ data }) => <List>{data.a.map(i => <Li key={i.id + 1}>x</Li>)}</List>", "key");
    refused("({ data }) => <List>{data.a.map(i => <Li key={Math.random()}>x</Li>)}</List>", "key");
    refused("({ data }) => <List>{data.a.map(i => <Li key>x</Li>)}</List>", "key");
});

// --- tags: every excluded and later element, by class, and the tag forms ---

test("every excluded HTML element is refused in every slice, with its class's reason (rows a to d)", () => {
    const REASON = { a: /runs and loads nothing/, b: /cannot draw shapes/, c: /only where text is drawn/, d: /reorder or hide/ };
    assert.ok(Object.keys(VIEW_HTML_EXCLUDED).length >= 24);
    for (const [tag, cls] of Object.entries(VIEW_HTML_EXCLUDED)) {
        const r = refused(`({ data }) => <Stack><${tag}>x</${tag}></Stack>`, `html-${cls}:${tag}`, tag);
        assert.match(r.errors.find(e => e.construct === `html-${cls}:${tag}`).text, REASON[cls], tag);
        refused(`({ data }) => <Stack><${tag} /></Stack>`, `html-${cls}:${tag}`, `<${tag} />`);
    }
    for (const t of ["script", "iframe", "object", "embed", "form", "input", "button", "link", "meta", "base", "style", "audio", "video", "source"]) assert.equal(VIEW_HTML_EXCLUDED[t], "a", t);
    for (const t of ["svg", "canvas", "math", "mark"]) assert.equal(VIEW_HTML_EXCLUDED[t], "b", t);
    for (const t of ["title", "template", "option", "textarea", "noscript"]) assert.equal(VIEW_HTML_EXCLUDED[t], "c", t);
    assert.equal(VIEW_HTML_EXCLUDED.bdo, "d");
});

test("every HTML element of slice 2a is refused in slice 1, naming the slice-1 component where there is one", () => {
    const ALIAS = { p: "Text", ul: "List", li: "Li", a: "Link", table: "Table", th: "Th", tr: "Tr", td: "Td" }; // img's alias Image is not documented: form 3
    for (const tag of Object.keys(VIEW_HTML_LATER)) {
        const r = refused(`({ data }) => <Stack><${tag}>x</${tag}></Stack>`, `html-later:${tag}`, tag);
        if (ALIAS[tag]) assert.equal(r.errors[0].text, `<${tag}> is not in the view language; write <${ALIAS[tag]}>`, tag);
        else if (tag === "thead" || tag === "tbody") assert.equal(r.errors[0].text, `<${tag}> stands in a <Table>`, tag); // a wrapper there, slice 3
        else assert.equal(r.errors[0].text, `<${tag}> is not in the view language; the components are ${VIEW_DOCUMENTED.join(" ")}`, tag);
    }
    const SPEC_LIST = "div span p h1 h2 h3 h4 h5 h6 ul ol li dl dt dd table thead tbody tfoot tr th td caption blockquote pre code strong em b i u s small sub sup br hr a img details summary";
    assert.deepEqual(Object.keys(VIEW_HTML_LATER).sort(), SPEC_LIST.split(" ").sort(), "the spec's admitted list, word for word");
});

test("every component not in the language is refused with the documented list", () => {
    for (const c of Object.keys(VIEW_LATER_COMPONENTS)) {
        const r = refused(`({ data }) => <Stack><${c}>x</${c}></Stack>`, `later:${c}`, c);
        assert.equal(r.errors[0].text, `<${c}> is not in the view language; the components are ${VIEW_DOCUMENTED.join(" ")}`);
    }
});

test("unknown tags: a near miss in case names what was meant; a member or namespaced tag is refused", () => {
    refused("({ data }) => <Stack><TABLE /></Stack>", "unknown:TABLE");
    assert.match(checkTemplate("({ data }) => <Stack><TABLE /></Stack>").errors[0].text, /<Table>/);
    assert.match(checkTemplate("({ data }) => <Stack><text>a</text></Stack>").errors[0].text, /<Text>/);
    refused("({ data }) => <Stack><Card>a</Card></Stack>", "unknown:Card");
    refused("({ data }) => <Stack><UI.Table /></Stack>", "member-tag");
    refused("({ data }) => <Stack><svg:a /></Stack>", "namespaced-tag");
    refused("({ data }) => <Stack><my-element /></Stack>", "unknown:my-element");
});

// --- the coordinator's ruling A (2026-12-05): exactly where a string literal is admitted ---

test("ruling A's bound: a plain string literal is admitted only as a text-bearing child; every neighbour is refused", () => {
    accepted(slot(`{" "}`));
    accepted(slot(`{'x'}`));
    // erasable syntax around it is erased (Shane, 2026-12-07); `as const` is outside the admitted type form
    accepted(slot(`{("x")}`));
    accepted(slot(`{(("x") as string)}`));
    refused(slot(`{"x" as const}`), "type:const");
    refused(slot("{`x`}"), "template-literal");
    refused(slot(`{"a" + "b"}`), "concatenation");
    refused(slot(`{data.a ? "x" : "y"}`), "ternary");
    refused(slot(`{data.a && "x"}`), "and");
    refused(slot(`{data.a || "x"}`), "or");
    refused(slot(`{data.a ?? "x"}`), "default-value");
    refused(inStack(`{" "}`), "text-in-block");
    refused(`({ data }) => <Link href={"https://a.example/"}>a</Link>`, "braced-href");
    refused(slot(`{"a", "b"}`), "comma");
});

// --- text that would reorder or hide: bidi controls, unknown entities, JSX text TSX rejects ---

test("a bidi control character is refused in JSX text, a string literal, an entity and an attribute string", () => {
    for (const ch of ["\u202E", "\u202D", "\u2066", "\u2067", "\u2068", "\u2069", "\u200E", "\u200F", "\u061C", "\u202A", "\u202B", "\u202C"]) {
        const hex = ch.codePointAt(0).toString(16);
        refused(slot(`a${ch}b`), "bidi", `text U+${hex}`);
        refused(slot(`{"a${ch}b"}`), "bidi", `string U+${hex}`);
        refused(slot(`a&#x${hex};b`), "bidi", `entity U+${hex}`);
        refused(`({ data }) => <Link href="a${ch}b">a</Link>`, "bidi", `alt U+${hex}`);
    }
});

test("an unknown named entity is refused (TSX would decode it; we would not), and > or } in JSX text", () => {
    refused(slot("&notanentity;"), "syntax");
    refused(slot("a > b"), "syntax");
    refused(slot("a } b"), "syntax");
    refused('({ data }) => <Link href="&bogus;">a</Link>', "syntax");
});

test("an entity named like an Object.prototype member is an unknown entity, not a crash or the depth cap", () => {
    for (const name of ["constructor", "toString", "valueOf", "hasOwnProperty", "__proto__", "isPrototypeOf", "propertyIsEnumerable", "toLocaleString"]) {
        const r = refused(slot(`&${name};`), "syntax", name);
        assert.match(r.errors[0].text, /unknown character reference/, name);
    }    refused(slot("&a_b;"), "syntax", "a name with an underscore is read as TypeScript reads it");
    // TSX decodes only a lowercase x (`&#x41;` is A, `&#X41;` stays as written): the uppercase form is refused
    assert.match(refused(slot("&#X41;"), "syntax").errors[0].text, /unknown character reference/);
});

test("a character reference to a lone surrogate is refused, at both ends of the range and in an attribute", () => {
    for (const ref of ["&#xD800;", "&#xDBFF;", "&#xDC00;", "&#xDFFF;", "&#55296;", "&#57343;", "&#xdc00;"]) {
        const r = refused(slot(`a${ref}b`), "syntax", ref);
        assert.match(r.errors[0].text, /lone surrogate/, ref);
    }
    refused('({ data }) => <Link href="a&#xD800;b">a</Link>', "syntax");
    accepted(slot("&#xD7FF;&#xE000;&#x1F600;"));
    for (const ref of ["&#1114112;", "&#x110000;", "&#xFFFFFFFF;"]) assert.match(refused(slot(`a${ref}b`), "syntax", ref).errors[0].text, /past U\+10FFFF/, ref);
});

// --- syntax that does not parse is one error at its place ---

test("text that does not parse is one error at its place, never a crash", () => {
    for (const src of [
        "({ data }) => <Text>a", "({ data }) => <Text>a</Li>", "({ data }) => <Text", "({ data }) => <Text>{data.a</Text>",
        "({ data }) => <Text>{data.}</Text>", "({ data }) => <Text>{\"open}</Text>", "({ data }) => <>a", "({ data }) => <Text>{/* open </Text>",
        "({ data }) => <Text>{data.#x}</Text>", "({ data }) => <Text>{class X {}}</Text>", "({ data }) => <Text>{import(\"x\")}</Text>",
        "({ data }) => <Text>{1.5.5}</Text>", "({ data }) => <Text>{\"\\8\"}</Text>",
    ]) {
        const r = checkTemplate(src);
        assert.ok(r.errors.length >= 1, src);
        assert.equal(r.tree, undefined, src);
    }
});

// --- spans: where each error starts and ends ---

test("spans: every construct a refusal row answered spans text of the template (checked in refused(), listed here)", () => {
    // the rows above reach this many construct keys; a key that never appears is not checked, so the count is held
    assert.ok(SPANS.size >= 120, `construct keys seen: ${SPANS.size}`);
});

test("spans: a line ends at LF, CRLF, a lone CR, U+2028 and U+2029, each one break, and a column counts from the break", () => {
    for (const [name, br] of [["LF", "\n"], ["CRLF", "\r\n"], ["CR", "\r"], ["U+2028", "\u2028"], ["U+2029", "\u2029"]]) {
        const src = `({ data }) =>${br}<Stack>${br}<Text>{data.x.toFixed(2)}</Text></Stack>`;
        const e = refused(src, "toFixed", name).errors.find(x => x.construct === "toFixed");
        assert.deepEqual([e.line, e.col, e.endLine, e.endCol], [3, 15, 3, 22], name);
    }
    // a CR and an LF apart are two breaks; CRLF is one
    const e = refused("({ data }) =>\r\r\n<Text>{data.x.toFixed(2)}</Text>", "toFixed").errors.find(x => x.construct === "toFixed");
    assert.deepEqual([e.line, e.col], [3, 15]);
});

test("spans: each kind of node an error names spans exactly that node", () => {
    const at = (src, key) => { const r = checkTemplate(src); const e = r.errors.find(x => x.construct === key); assert.ok(e, `${src}: ${key} in ${JSON.stringify(r.errors)}`); return spanText(src, e); };
    assert.equal(at(slot("{data.a ? data.b : data.c}"), "ternary"), "data.a ? data.b : data.c");
    assert.equal(at(slot("{data.p.toFixed(2)}"), "toFixed"), "toFixed");
    assert.equal(at(slot("{(data.x + 1)}"), "arithmetic"), "data.x + 1");
    assert.equal(at(slot("{data[k]}"), "computed-member"), "k");
    assert.equal(at(slot("{window}"), "free-name:window"), "window");
    assert.equal(at(`({ data }) => <Stack style={{ a: 1 }}><Text>a</Text></Stack>`, "attribute:style"), "style");
    assert.equal(at(`({ data }) => <Stack><Text>{data.a}</Text></Stack>; <Text>b</Text>`, "second-expression"), "<Text>b</Text>");
    assert.equal(at("const x = 1", "statement:const"), "const");
    assert.equal(at(`({ data }) => <Stack>\n  <Text>{data.a &&\n data.b}</Text>\n</Stack>`, "and"), "data.a &&\n data.b");
    // a span past the BMP counts two units for the astral character, as ViewError states
    assert.equal(at(slot("😀 {data.a + 1}"), "arithmetic"), "data.a + 1");
    // a syntax stop is a place: an empty span at the point the parser stopped
    const r = checkTemplate("({ data }) => <Text>a</Text");
    assert.equal(r.errors[0].construct, "syntax");
    assert.equal(spanText("({ data }) => <Text>a</Text", r.errors[0]), "");
    // the caps span the whole template
    const big = `({ data }) => <Text>${"a".repeat(9000)}</Text>`;
    assert.equal(spanText(big, checkTemplate(big).errors[0]), big);
});

// --- one pass: an error behind a refusal is reported in the same compile ---

const W = "<Bogus />"; // the second error: an unknown tag, nested behind each refused construct
const T = (inner) => slot(inner);
/** Each construct key family that can hold a node, with a template holding W behind it. */
const CARRIERS = {
    "and": T(`{data.a && ${W}}`), "or": T(`{data.a || ${W}}`), "ternary": T(`{data.a ? ${W} : data.b}`),
    "default-value": T(`{data.a ?? ${W}}`), "comparison": T(`{data.a === ${W}}`), "arithmetic": T(`{data.a - ${W}}`),
    "concatenation": T(`{"x" + ${W}}`), "operator": T(`{data.a & ${W}}`), "comma": T(`{data.a, ${W}}`),
    "template-literal": T(`{\`\${${W}}\`}`), "tagged-template": T(`{f\`\${${W}}\`}`),
    "array-literal": T(`{[${W}]}`), "object-literal": T(`{{ a: ${W} }}`), "function": T(`{() => ${W}}`),
    "assignment": T(`{data.a = ${W}}`), "new": T(`{new Thing(${W})}`), "clock": T(`{new Date(${W})}`),
    "call": T(`{f(${W})}`), "hook": T(`{useMemo(${W})}`), "random": T(`{Math.random(${W})}`),
    "method": T(`{data.a.frob(${W})}`), "map-placement": T(`{data.xs.map(x => ${W})}`),
    "computed-member": T(`{data[${W}]}`), "element-in-braces": inStack(`{<Text>${W}</Text>}`),
    "spread-child": inStack(`{...[${W}]}`), "spread-attribute": `({ data }) => <Stack {...{ a: ${W} }}><Text>a</Text></Stack>`,
    "event-handler": `({ data }) => <Stack onClick={() => ${W}}><Text>a</Text></Stack>`,
    "attribute": `({ data }) => <Stack style={{ a: ${W} }}><Text>a</Text></Stack>`,
    "namespaced-attribute": `({ data }) => <Stack a:b={${W}}><Text>a</Text></Stack>`,
    "duplicate-attribute": `({ data }) => <Link href="https://a.example" href={${W}}>a</Link>`,
    "element-attribute": `({ data }) => <Link href=${W}>a</Link>`,
    "key": `({ data }) => <List>{data.xs.map(x => <Li key={${W}}>{x.a}</Li>)}</List>`,
    "built-url": `({ data }) => <Link href={"https://a.example/" + ${W}}>a</Link>`,
    "map-callback": inStack(`{data.xs.map(${W})}`), "map-body": inStack(`{data.xs.map(x => [${W}])}`),
    "optional-map": inStack(`{data?.xs.map(x => ${W})}`), "shadow-data": inStack(`{data.xs.map(data => ${W})}`),
    "list-child": `({ data }) => <List><Stack>${W}</Stack></List>`, "li-outside-list": `({ data }) => <Stack><Li>${W}</Li></Stack>`,
    "link-in-link": `({ data }) => <Link href="https://a.example"><Link href="https://b.example">${W}</Link></Link>`, "element-in-text": T(`<Stack>${W}</Stack>`),
    "html-a": `({ data }) => <script>${W}</script>`, "html-b": `({ data }) => <svg>${W}</svg>`,
    "html-c": `({ data }) => <template>${W}</template>`, "html-d": `({ data }) => <bdo>${W}</bdo>`,
    "html-later": `({ data }) => <div>${W}</div>`, "later": `({ data }) => <Stat>${W}</Stat>`,
    "unknown": `({ data }) => <Foo>${W}</Foo>`, "member-tag": `({ data }) => <A.B>${W}</A.B>`,
    "namespaced-tag": `({ data }) => <a:b>${W}</a:b>`, "not-an-arrow": `<Stack>${W}</Stack>`,
    "async": `async ({ data }) => <Stack>${W}</Stack>`, "parameter": `({ d }) => <Stack>${W}</Stack>`,
    "body-not-jsx": `({ data }) => [${W}]`, "second-expression": `({ data }) => <Stack><Text>a</Text></Stack>; ${W}`,
    "text-in-block": `({ data }) => <Stack>words<Text>${W}</Text></Stack>`,
    "slot-in-block": `({ data }) => <Stack>{data.a}<Text>${W}</Text></Stack>`,
    "table-without-header": inStack(`<Table><Tr><Td>${W}</Td></Tr></Table>`),
    "header-after-rows": inStack(`<Table><Th>a</Th><Tr><Td>${W}</Td></Tr><Tr><Th>b</Th></Tr></Table>`),
    "row-shape": inStack(`<Table><Th>a</Th><Tr><Td>${W}</Td><Td>b</Td></Tr></Table>`),
    "slot-in-header": inStack(`<Table><Th>{data.a}</Th><Tr><Td>${W}</Td></Tr></Table>`),
    "element-in-header": inStack(`<Table><Th><Text>${W}</Text></Th></Table>`),
    "table-child": inStack(`<Table><Th>a</Th><Stack>${W}</Stack></Table>`), "row-child": inStack(`<Table><Th>a</Th><Tr><Stack>${W}</Stack></Tr></Table>`),
    "th-outside-table": inStack(`<Th>${W}</Th>`), "tr-outside-table": inStack(`<Tr><Td>${W}</Td></Tr>`), "td-outside-row": inStack(`<Td>${W}</Td>`),
    "section-outside-table": inStack(`<Tbody>${W}</Tbody>`),
};
// every method the error advice names carries its arguments the same way
// (each method the readonly dialect runs on a JSON value, read from its own lists, as the refusal is)
for (const m of new Set([...METHODS_BY_KIND.string, ...METHODS_BY_KIND.number, ...METHODS_BY_KIND.array, "toString", "toSorted"]))
    if (m !== "map") CARRIERS[m] = T(`{data.a.${m}(${W})}`);
/** The families that cannot hold a node, each with why. */
const LEAVES = {
    "syntax": "nothing past the stop is read", "statement": "nothing after the word is read",
    "block-body": "a block body is skipped unread", "size-cap": "nothing is parsed", "depth-cap": "the parse stops at the cap",
    "type": "a type holds no expression", "number-literal": "a leaf", "string-literal": "a leaf", "regex": "a leaf",
    "bidi": "a leaf", "escaped-name": "a leaf", "free-name": "a leaf", "index-outside-key": "a leaf",
    "paren-ends-optional": "a chain of names", "missing": "an absent value", "braced-href": "a string",
    "href-scheme": "a string", "shape-conflict": "between two chains",
};

test("one pass: an unknown tag behind every refused construct is reported in the same compile, in source order", () => {
    for (const [key, src] of Object.entries(CARRIERS)) {
        const r = checkTemplate(src);
        const keys = r.errors.map(e => e.construct ?? "");
        assert.ok(keys.some(k => k === key || k.startsWith(key + ":")), `${src}: ${key} in ${JSON.stringify(keys)}`);
        assert.ok(keys.includes("unknown:Bogus"), `${src}: the nested error is reported too, got ${JSON.stringify(keys)}`);
        const pos = r.errors.map(e => [e.line, e.col]);
        assert.deepEqual(pos, [...pos].sort((a, b) => a[0] - b[0] || a[1] - b[1]), `${src}: errors in source order`);
        // each node is checked once: no two errors at the same place with the same key
        assert.equal(new Set(r.errors.map(e => `${e.line}:${e.col}:${e.construct}`)).size, r.errors.length, `${src}: one error per node and key`);
    }
});

test("one pass: every construct family a refusal row answered is a carrier with a row above, or a leaf with a reason", () => {
    for (const k of SPANS.keys()) {
        const fam = k.split(":")[0];
        assert.ok(Object.hasOwn(CARRIERS, fam) || Object.hasOwn(LEAVES, fam), `the family ${fam} (from ${k}) has no one-pass row and no leaf reason`);
    }
});

test("one pass: a .map over a refused receiver still checks its body, and records none of its chains", () => {
    const r = checkTemplate(inStack(`{data.xs.slice(0, 3).map(x => <Li><Bogus /></Li>)}`));
    assert.deepEqual(r.errors.map(e => e.construct), ["slice", "li-outside-list", "unknown:Bogus"]);
    const q = checkTemplate(`({ data }) => <List>{data.xs.filter(x => x.ok).map(x => <Li>{x.name.toFixed(1)}</Li>)}</List>`);
    assert.deepEqual(q.errors.map(e => e.construct), ["filter", "toFixed"]);
    assert.deepEqual(q.chains.map(c => c.chain.text), ["data.xs"], "only the receiver's chain reaches level 2");
});

test("one pass: a refused .map callback's parameters stay bound, destructured names too: no free-name error for them", () => {
    const keys = (src) => checkTemplate(src).errors.map(e => e.construct);
    assert.deepEqual(keys("({ data }) => <List>{data.x.map(({ a }) => <Li>{a}</Li>)}</List>"), ["map-callback"]);
    assert.deepEqual(keys("({ data }) => <List>{data.x.map(({ a: { b }, ...r }) => <Li>{b}{r.c}</Li>)}</List>"), ["map-callback"]);
    assert.deepEqual(keys("({ data }) => <List>{data.x.map(([a, b]) => <Li>{a}{b}</Li>)}</List>"), ["map-callback"]);
    assert.deepEqual(keys("({ data }) => <List>{data.a.map(i => <><Li>{i}</Li></>)}</List>"), ["map-body"]);
    // a default is an expression inside the refused callback: collected for level 2 like any other, not bound
    assert.deepEqual(keys("({ data }) => <List>{data.x.map((a = window) => <Li>{a}</Li>)}</List>"), ["map-callback"]);
    // and a name the callback does not bind is still refused behind the refusal
    assert.deepEqual(keys("({ data }) => <List>{data.x.map(({ a }) => <Li>{zz}</Li>)}</List>"), ["map-callback", "free-name:zz"]);
});

test("one pass: the error bound holds, the rest counted as more (a row at the bound and one past it)", async () => {
    const { formatErrors } = await import("../src/view/view-outline.ts");
    const { VIEW_MAX_ERRORS } = await import("../src/view/view-node.ts");
    const n = (k) => inStack(Array.from({ length: k }, (_, i) => `<Text>{data.a${i} && ${W}}</Text>`).join(""));
    const at = checkTemplate(n(VIEW_MAX_ERRORS / 2));
    assert.equal(at.errors.length, VIEW_MAX_ERRORS);
    assert.ok(!/more/.test(formatErrors(at.errors)), "at the bound: nothing counted");
    const past = checkTemplate(n(VIEW_MAX_ERRORS / 2 + 1));
    assert.equal(past.errors.length, VIEW_MAX_ERRORS + 2);
    assert.match(formatErrors(past.errors), /\+2 more$/);
});

// --- defaults, type words, type arguments on a call, and names Object.prototype also has ---

test("a default on the root parameter is refused in every place one can stand, as parameter and nothing else", () => {
    for (const p of ["({ data } = x)", "({ data }: P = x)", "({ data = x })", "({ data = x }: P)", "({ data } = alert(1))", "({ data }: P = alert(1))"]) {
        const r = refused(`${p} => <Text>{data.x}</Text>`, "parameter", p);
        assert.deepEqual([...new Set(r.errors.map(e => e.construct))], ["parameter"], `${p}: the type ends at the default, so it is not refused too`);
    }
    // a function type's `=>` does not end the parameter type; its default still does
    assert.deepEqual(refused("({ data }: () => P = x) => <Text>a</Text>", "parameter").errors.map(e => e.construct).sort(), ["parameter", "type:function"]);
    refused("({ data }) => <List>{data.a.map((i: T = x) => <Li>{i}</Li>)}</List>", "map-callback");
});

test("type words outside the form: true and false are literal types; never, void, symbol and bigint name no JSON value; this", () => {
    for (const [w, form] of [["true", "literal"], ["false", "literal"], ["never", "non-json"], ["void", "non-json"], ["symbol", "non-json"], ["bigint", "non-json"], ["this", "this"]]) {
        refused(slot(`{data.a as ${w}}`), `type:${form}`, `as ${w}`);
        refused(slot(`{data.a satisfies ${w}}`), `type:${form}`, `satisfies ${w}`);
        refused(`({ data }: ${w}) => <Text>a</Text>`, `type:${form}`, `: ${w}`);
        refused(slot(`{data.a as string | ${w}}`), `type:${form}`, `| ${w}`);
        refused(slot(`{data.a as Array<${w}>}`), `type:${form}`, `<${w}>`);
    }
    // a keyword takes no generic arguments and no dotted tail (a name does): the keyword list is what tells them apart
    refused(slot("{data.a as string<number>}"), "type:other");
    refused(slot("{data.a as any.x}"), "type:other");
    // an absent type is a syntax error, as tsc reads it ("Type expected"), at the place the type was expected
    for (const src of [slot("{data.a as }"), slot("{data.a satisfies }"), "({ data }: ) => <Text>a</Text>", "({ data }) => <List>{data.a.map((i: ) => <Li>{i}</Li>)}</List>"]) {
        const r = refused(src, "syntax");
        assert.deepEqual(r.errors.map(e => e.text), ["expected a type"], src);
    }
});

test("type arguments on a call are refused by name, and the call is checked as written without them in the same pass", () => {
    // [template, the chains read, every construct refused]: the method or function name is never read as a data key
    const rows = [
        // a .map where iteration stands is checked as the iteration it is: its body's chains are read
        ["({ data }) => <List>{data.items.map<Item>(i => <Li>{i}</Li>)}</List>", ["data.items", "i"], ["generic-call"]],
        ["({ data }) => <List>{data.items.map<Array<Item>>(i => <Li>{i}</Li>)}</List>", ["data.items", "i"], ["generic-call"]],
        ["({ data }) => <List>{data.items.map<Item>(i => i.x)}</List>", ["data.items"], ["generic-call", "map-body"]],
        [slot("{data.items.map<Item>(i => <Li>{i}</Li>)}"), ["data.items", "i"], ["generic-call", "map-placement"]],
        [slot("{data.a.map<Item>(data.e)}"), ["data.a", "data.e"], ["generic-call", "map-callback", "map-placement"]],
        // a refused method or function is named beside the type arguments
        [slot("{data.x.toFixed<number>(2)}"), ["data.x"], ["generic-call", "toFixed"]],
        [slot("{data.x?.toFixed<number>(2)}"), ["data.x"], ["generic-call", "toFixed"]],
        [slot("{data.a.filter<T>(f)}"), ["data.a"], ["filter", "generic-call"]],
        [slot("{Math.random<T>()}"), [], ["generic-call", "random"]],
        [slot("{f<T>(data.x)}"), ["data.x"], ["call:f", "generic-call"]],
        // a type kind 13 refuses is still a type: tsc reads the run as type arguments, and `data.a(...)` is a method call
        [slot("{data.a<() => never>(data.e)}"), ["data", "data.e"], ["generic-call", "method:a"]],
    ];
    for (const [src, chains, keys] of rows) {
        const r = refused(src, "generic-call");
        assert.match(r.errors.find(e => e.construct === "generic-call").text, /^a type argument on a call is not in the view language; write the call without <\.\.\.>$/);
        assert.deepEqual(r.chains.map(c => c.chain.text).sort(), [...chains].sort(), `${src}: the chains`);
        assert.deepEqual([...new Set(r.errors.map(e => e.construct))].sort(), keys, `${src}: the constructs`);
    }
});

test("a <...> run before ( is type arguments only when it reads as a type list, as tsc reads it; otherwise two comparisons", () => {
    // each inner run tsc's emit keeps as comparisons (checked one file per case): the chains on both sides are read
    const runs = [
        ["data.b - 1", "comparison"], ["(data.b - 1)", "comparison"], ["data.b - data.c", "comparison"], ["data.b - (data.c)", "comparison"],
        ["~data.b", "comparison"], ["data.b ^ 1", "operator:^"], ["data.b ? data.c : data.d", "ternary"], ["data.b?.c", "comparison"],
        ["data.b.c()", "comparison"], ["data.b instanceof C", "comparison"], ["data.b in data", "comparison"], ["data.b ?? data.c", "default-value"],
        ["void 0", "comparison"], ["data.b.c<d>(e)", "comparison"],
        ["data.b == 1", "comparison"], ["data.b + 1", "comparison"], ["data.b * 2", "comparison"], ["data.b / 2", "comparison"],
        ["this.x", "comparison"],
    ];
    for (const [inner, key] of runs) {
        const src = slot(`{data.a < ${inner} > (data.e)}`);
        const r = refused(src, key, inner);
        assert.ok(!r.errors.some(e => e.construct === "generic-call"), `${inner}: not a generic call`);
        const texts = r.chains.map(c => c.chain.text);
        for (const c of ["data.a", "data.e", ...(/data\.b/.test(inner) && inner !== "data.b.c()" && inner !== "data.b.c<d>(e)" && inner !== "data.b?.c" ? ["data.b"] : [])])
            assert.ok(texts.includes(c), `${inner}: chain ${c} in ${JSON.stringify(texts)}`);
    }
    // no ( after the >: comparisons, whatever the run
    assert.deepEqual(refused(slot("{data.a < data.b > data.c}"), "comparison").chains.map(c => c.chain.text).sort(), ["data.a", "data.b", "data.c"]);
    refused(slot("{data.a < data.b}"), "comparison");
    refused(slot("{data.a < 1 && data.b > (2)}"), "and");
});

test("the type-list reader takes every type form, admitted or not, and no expression", async () => {
    const { readsAsTypeList } = await import("../src/view/view-type.ts");
    for (const t of ["Item", "Array<Item>", "() => void", "never", "typeof x", "keyof T", "A | B", "A & B", "[string, number]", "{ a: string; b?: number }",
        '"a"', "1", "-1", "T[]", "T['k']", "A extends B ? C : D", "import('x').T", "`a${string}`", "new () => X", "(string)", "Map<string, Item[]>",
        "unique symbol", "readonly string[]", "A, B", "{ [k: string]: number }", "(a: T, b?: U) => a is T", "data.b"])
        assert.ok(readsAsTypeList(t), t);
    for (const t of ["", "A,", "data.b - 1", "~x", "a ? b : c", "a?.b", "a()", "a instanceof B", "a in b", "a ?? b", "void 0", "a<b>(c)", "a == 1", "a + 1", "a * 2", "a / 2", "a && b", "(a - 1)"])
        assert.ok(!readsAsTypeList(t), t);
});

test("the type-list reader follows tsc on valid type syntax and JSDoc's forms with an operand", async () => {
    const { readsAsTypeList } = await import("../src/view/view-type.ts");
    // each run's reading taken from tsc's emit of `data.a < RUN > (data.e)`, one file per case (tsc 7.0.2)
    const typeLists = [
        "this", "typeof this.x", "this is X", "data.b!", "!data.b", ".5", "data /* c */ .b", "data\n.b", "(a = 1) => X", "{ get a(): X }",
        "{ set a(v: X) }", "{ get(): X }", "{ get: X }", "{ -readonly [k in X]-?: Y }", "{ +readonly [k in X]+?: Y }", "{ [k in X]-?: Y }",
        "{ readonly [k in X]?: Y }", "T?", "?T", "T!", "!T", "T![]", "`a${`b`}`", "{ m(): void; n<T>(x: T): T }", "{ new (): X }",
        "{ [k in K]: T }", "{ \"s\": T; 1: U }", "<T>(x: T) => T", "(...a: T[]) => void", "({ a }: T) => void",
        "(x: unknown) => asserts x is T", "[a: string, ...rest: number[]]", "typeof a.b", "T extends (infer U)[] ? U : never", "| A | B",
        "& A & B", "A /* c */", "A // c\n", "\"a\\\"b\"", "newItem", "typeofx", "this[]", "this is X[]", "typeof this", "-.5", ".5e3",
        "-.5e-3", ".5n", "0.5", "1_000", "data . b", "data./**/b", "data /* c */ . /* d */ b", "(a = 1, b) => X", "(a: T = 1) => X",
        "(a = f(1, 2)) => X", "(a = \")\") => X", "(a = 'x,') => X", "(a = `x`) => X", "(a = (1, 2)) => X",
        "(a = [1, 2], b = { c: 1 }) => X", "(a = 1 > 2) => X", "{ set a(v: X): void }", "{ get a(): X; set a(v: X) }", "{ get [k](): X }",
        "{ get 1(): X }", "{ get \"s\"(): X }", "{ get?: X }", "{ readonly get: X }", "{ +readonly [k in X]: Y }", "{ -readonly a: X }",
        "!T[]", "?T | U", "readonly T!", "keyof !T", "T!!", "!?T", "?T?", "(T?)", "[T?]", "A extends B ? C! : D?", "A extends B? C : D",
        "T /* c */ !", "!data.b.c", "(a = b < c) => X", "1.", "0.", "data.\nb", "{ get a }", "{ [k in X]-: Y }", "{ [k in X]+: Y }",
        "(a?) => X", "Item", "Array<Item>", "() => void", "never", "typeof x", "keyof T", "A | B", "A & B", "[string, number]",
        "{ a: string; b?: number }", "\"a\"", "1", "-1", "T[]", "T['k']", "A extends B ? C : D", "import('x').T", "`a${string}`",
        "new () => X", "(string)", "Map<string, Item[]>", "unique symbol", "readonly string[]", "A, B", "{ [k: string]: number }",
        "(a: T, b?: U) => a is T", "data.b", "typeof import('x').a.b<T>", "import('x')", "abstract new () => X", "infer U extends string",
        "[...T]", "[a?: T]", "[T?, U]", "{ readonly [k: string]: X }", "{ [k in K as L]: T }", "{ (): void }", "{ <T>(x: T): T }",
        "{ new <T>(): X }", "{ 'a'?(): X }", "{ 0x1: T }", "{ a, b }", "(a: T) => asserts this is T", "(a: T) => asserts this",
        "() => asserts a", "<T,>() => T", "A\n| B", "T[\n]", "'a\\'b'", "`a\\`b`", "`${A}${B}`", "{ a: T, }", "[]", "{}", "(a: T, ) => X",
        "(a = ) => X", "{ [k]: T }", "{ [k in K] }", "1n", "0b101", "-0x1F", "1e5", "1.5e-3", "<T extends U>() => X", "<T = U>() => X",
        "<T extends U = V>() => X", "<const T>() => X", "<in T>() => X", "<out T>() => X", "<in out T>() => X",
        "<T, U extends T[]>(a: T) => U", "{ m<T extends U>(): X }", "{ <T = U>(): X }", "{ new <T extends U>(): X }",
        "new <T extends U>() => X", "(a, ) => X", "{ m(a,): X }", "[A, B,]", "<T>() => X", "<T, U>(a: T) => U", "this []",
        "{ new <T>(a: T): X }", "{ new: X }", "{ new?(): X }", "A extends B ? .5 : C",
        // a conditional's true branch opening with each character startsType names, so none of them is unpinned
        "A extends B ? $C : D", "A extends B ? { a: C } : D", "A extends B ? (C) : D", "A extends B ? <T>() => C : D",
        "A extends B ? & C : D", "A extends B ? \"c\" : D", "A extends B ? 'c' : D", "A extends B ? `c` : D", "A extends B ? -1 : D",
        "A extends B ? !C : D", "!keyof T", "?keyof T", "!readonly T[]",
        "!unique symbol", "?infer U",
    ];
    const comparisons = [
        "this.x", "this.x.y", "(a == 1) => X", "(a === 1) => X", "(a == b) => X", "(a: T == 1) => X", "T?[]", "\"a\nb\"", "this .x", "this<T>", "(a => X)", "{ -a: X }", "T!.x", "T? | U", "T?|U", "T?.x",
        "T ? U : V", "T\n!", "T\n?", "T\n[]", "T /* \n */ !", "T // c\n[]", "??T", "?? T", "T??", "data.b != 1", "data.b !== 1",
        "function(a): b", "function(string)", "...T", "T=", "A B", "A;B", "?=", "*.b", "**", "this is X is Y", "x is T", "T.5", "..5",
        "{ [k in X]?-: Y }", "(a!) => X", "data.b - 1", "(data.b - 1)", "data.b - data.c", "data.b - (data.c)", "~data.b", "data.b ^ 1",
        "data.b ? data.c : data.d", "data.b?.c", "data.b.c()", "data.b instanceof C", "data.b in data", "data.b ?? data.c", "void 0",
        "data.b.c<d>(e)", "data.b == 1", "data.b + 1", "data.b * 2", "data.b / 2", "~x", "a ? b : c", "a?.b", "a()", "a instanceof B",
        "a in b", "a ?? b", "a<b>(c)", "a && b", "(a - 1)", "(a = 1", "A /* x", "(a => X) => Y", "(a =>) => X", "(a=>X)", "this\n[]",
        "this\n!", "this /* \n */ []",
    ];
    for (const t of typeLists) assert.equal(readsAsTypeList(t), true, JSON.stringify(t));
    for (const t of comparisons) assert.equal(readsAsTypeList(t), false, JSON.stringify(t));
});

test("a parameter's default is skipped to the ) closing its list, strings and brackets balanced: a regular expression holding ) ends it early, and a default that is no expression is taken whole", async () => {
    const { readsAsTypeList } = await import("../src/view/view-type.ts");
    // tsc reads `(a = /)/) => X` as a type (a regular expression literal); the reader has no regular expressions
    assert.equal(readsAsTypeList("(a = /)/) => X"), false);
    assert.equal(readsAsTypeList("(a = \")\") => X"), true);
    assert.equal(readsAsTypeList("(a = (1, 2), b) => X"), true);
    assert.equal(readsAsTypeList("(a = ) => X"), true);
    assert.equal(readsAsTypeList("(a = 1"), false);
    // an `=>` straight after a parameter's name is no default (tsc reads two comparisons here)
    assert.equal(readsAsTypeList("(a => X) => Y"), false);
    // nor is an `=` straight after one (`==`, `===`: tsc reads two comparisons here)
    assert.equal(readsAsTypeList("(a == 1) => X"), false);
    // the other direction, stated: a default that is not an expression is taken whole, where tsc reads two comparisons
    for (const t of ["(a = ;) => X", "(a = :) => X", "(a = if) => X", "(a = 1;) => X", "(a = 1 => X) => Y"]) assert.equal(readsAsTypeList(t), true, t);
    refused(slot("{data.a < (a = /)/) => X > (data.e)}"), /./);
    refused(slot("{data.a < (a = ;) => X > (data.e)}"), /./);
});

test("tsc's error recovery is left out: such a run reads as written, and the view is refused either way", async () => {
    const { readsAsTypeList } = await import("../src/view/view-type.ts");
    // every run tsc reads through its recovery that the probe found, read as written; each one refused as a view
    const recovery = [
        "*", "A,", "A, B,", "new X", "?", "A,,B", ",A", "!", "*[]", "new X[]", "new (a) X", "new <T> X", "this is", "asserts x", "a.#b",
        "A | ?", "A & *", "", "()", "A extends B ? C", "{ [a: string] }", "Map<A, B,>", "<T extends>() => X", "<>() => X",
        "<const>() => X", "<in>() => X", "<T extends U V>() => X",
    ];
    for (const t of recovery) {
        assert.equal(readsAsTypeList(t), false, t);
        for (const src of [`{data.a<${t}>(data.e)}`, `{data.a < ${t} > (data.e)}`, `{f<${t}>(data.x)}`]) {
            const r = checkTemplate(slot(src));
            assert.ok(r.errors.length && !r.tree, `${src} refused`);
        }
    }
});

test("the type-list reader lets an error that is not its own through: a run nested past the stack throws RangeError", async () => {
    const { readsAsTypeList } = await import("../src/view/view-type.ts");
    assert.throws(() => readsAsTypeList("(".repeat(20000)), RangeError);
    assert.throws(() => readsAsTypeList("(a: ".repeat(20000)), RangeError);
});

test("an attribute named like an Object.prototype member is one no component takes, on every component", () => {
    const open = { Link: ' href="https://a.example/"' };
    const wrap = (c, attr) => c === "Li" ? `({ data }) => <List><Li${attr}>a</Li></List>`
        : `({ data }) => <${c}${open[c] ?? ""}${attr}>${c === "Text" || c === "Link" ? "a" : "<Text>a</Text>"}</${c}>`;
    for (const name of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf", "isPrototypeOf"])
        for (const c of VIEW_DOCUMENTED)
            for (const v of ["={data.x}", '="a"']) {
                const r = refused(wrap(c, ` ${name}${v}`), `attribute:${name}`, `<${c} ${name}${v}>`);
                assert.match(r.errors.find(e => e.construct === `attribute:${name}`).text, new RegExp(`^<${c}> takes no attribute ${name}( \\(it takes [a-z, ]+\\))?$`));
            }
});

test("names Object.prototype also has: a tag is an unknown component, a method is refused by its name", () => {
    for (const n of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"])
        assert.match(refused(`({ data }) => <${n} />`, `unknown:${n}`).errors[0].text, new RegExp(`^unknown component ${n} `));
    for (const [s, m, recv] of [["data.x.constructor()", "constructor", "data.x"], ["data.x.valueOf()", "valueOf", "data.x"], ['data.items.hasOwnProperty("a")', "hasOwnProperty", "data.items"], ["data.x.__proto__()", "__proto__", "data.x"]]) {
        const r = refused(slot(`{${s}}`), `method:${m}`);
        assert.ok(r.chains.some(c => c.chain.text === recv && c.need === "any"), `${s}: the receiver is read with need any`);
    }
});

test("each place the check erases is checked through it: return types, a type's tail, an optional map parameter, a callee", () => {
    refused("({ data }) => <List>{data.a.map((i): typeof i => <Li>{i}</Li>)}</List>", "type:typeof");
    refused('({ data }): "a" => <Text>a</Text>', "type:literal");
    assert.deepEqual(refused(slot("{data.a as T => U}"), "type:function").errors.map(e => e.construct), ["type:function"]);
    refused("({ data }) => <List>{data.a.map((i?) => <Li>{i}</Li>)}</List>", "map-callback");
    for (const s of ["(data.x.toFixed)(2)", "data.x.toFixed!(2)"]) {
        const r = refused(slot(`{${s}}`), "toFixed");
        assert.ok(!r.chains.some(c => c.chain.text === "data.x.toFixed") && r.chains.some(c => c.chain.text === "data.x" && c.need === "scalar"), s);
    }
    refused(slot("{(Math.random)()}"), "random");
    // the receiver of a .map is checked through parentheses and as, by its own construct
    assert.deepEqual(refused("({ data }) => <List>{(data.a + 1).map(i => <Li>{i}</Li>)}</List>", "arithmetic").errors.map(e => e.construct), ["arithmetic"]);
    assert.deepEqual(refused("({ data }) => <List>{((data.a + 1) as 5).map(i => <Li>{i}</Li>)}</List>", "type:literal").errors.map(e => e.construct).sort(), ["arithmetic", "type:literal"]);
    // a chain inside a refused construct is read through erased syntax between its links
    for (const s of ["(data.a)!.b + 1", "(data.a as any).b + 1"])
        assert.ok(refused(slot(`{${s}}`), "arithmetic").chains.some(c => c.chain.text === "data.a.b"), s);
});

// --- the errors a model reads: the documented components, no slice numbers ---

/** One template for each construct that produces an error text a model reads, sorted by what it exercises. */
const MODEL_READ = [
    "({ data }) => <Stack><Marquee /></Stack>",
    "({ data }) => <Stack><text>a</text></Stack>",
    "({ data }) => <Stack><TABLE /></Stack>",
    "({ data }) => <Stack><Stat /></Stack>",
    "({ data }) => <Stack><Table /></Stack>",
    "({ data }) => <Stack><table><tr><td>a</td></tr></table></Stack>",
    "({ data }) => <Stack><Image src={data.u} alt=\"x\" /></Stack>",
    "({ data }) => <Stack><img src={data.u} /></Stack>",
    "({ data }) => <Stack><p>a</p></Stack>",
    "({ data }) => <Stack><ul><li>a</li></ul></Stack>",
    "({ data }) => <Stack><a href=\"https://a.example/\">a</a></Stack>",
    "({ data }) => <Stack><div>a</div></Stack>",
    "({ data }) => <List><Li>{data.a.map(i => <Text>{i}</Text>)}</Li></List>",
    "({ data }) => <List><Li><List><Li>a</Li></List></Li></List>",
    "({ data }) => <Text>{data.a.map(i => <Text>{i}</Text>)}</Text>",
    "({ data }) => <Text>{f(data.a)}</Text>",
    "({ data }) => <Text>{data.f()(1)}</Text>",
    "({ data }) => <Text>{data.a.toFixed(2)}</Text>",
    "({ data }) => <Text>{data.a.join(\", \")}</Text>",
    "({ data }) => <Text>{data.a.trim()}</Text>",
    "({ data }) => <Text>{data.a + data.b}</Text>",
    "({ data }) => <Text>{data.a && data.b}</Text>",
    "({ data }) => <Text>{data.a ? 1 : 2}</Text>",
    "({ data }) => <Text>{data.a === 1}</Text>",
    "({ data }) => <Text>{`a${data.a}`}</Text>",
    "({ data }) => <Text>{useState(1)}</Text>",
    "({ data }) => <Text>{data.a.sort()}</Text>",
    "({ data }) => <Text>{data.a.slice(1)}</Text>",
];

test("no error text a model reads names a slice", () => {
    for (const src of MODEL_READ) {
        const r = checkTemplate(src);
        assert.ok(r.errors.length > 0, src);
        // a method named `.slice` is the method, not a slice number
        for (const e of r.errors) assert.ok(!/slice/i.test(e.text.replace(/\.slice\b/g, "")), `${src}: ${e.text}`);
    }
    for (const m of new Set([...METHODS_BY_KIND.string, ...METHODS_BY_KIND.number, ...METHODS_BY_KIND.array, "toString", "toSorted"])) {
        if (m === "map") continue;
        for (const e of checkTemplate(slot(`{data.x.${m}()}`)).errors) assert.ok(!/slice/i.test(e.text.replace(/\.slice\b/g, "")), `${m}: ${e.text}`);
    }
});

test("the components an error lists are generated from VIEW_DOCUMENTED, and each has a docs section", async () => {
    const { viewComponentSections } = await import("../src/tools/api-docs-tool.ts");
    const sections = viewComponentSections(n => n === "compile_view").map(s => s.name);
    const list = VIEW_DOCUMENTED.join(" ");
    let listed = 0;
    for (const src of MODEL_READ) for (const e of checkTemplate(src).errors) {
        const m = /the components are ([A-Za-z ]+?)\)?$/.exec(e.text);
        if (!m) continue;
        listed++;
        assert.equal(m[1], list, `${src}: ${e.text}`);
        for (const name of m[1].split(" ")) {
            assert.ok(VIEW_DOCUMENTED.includes(name), name);
            assert.ok(sections.includes(`View component ${name}`), `${name} has a docs section`);
        }
    }
    assert.ok(listed >= 6, `list-bearing errors seen: ${listed}`);
    assert.equal(list, "Stack Row Text List Li Link Table Th Tr Td");
});

test("the refusal texts, one form each", () => {
    const list = VIEW_DOCUMENTED.join(" ");
    const text = (src) => checkTemplate(src).errors[0].text;
    assert.equal(text("({ data }) => <Stack><Marquee /></Stack>"), `unknown component Marquee (the components are ${list})`);
    assert.equal(text("({ data }) => <Stack><text>a</text></Stack>"), `unknown tag <text>; did you mean <Text>? (the components are ${list})`);
    assert.equal(text("({ data }) => <Stack><Stat /></Stack>"), `<Stat> is not in the view language; the components are ${list}`);
    assert.equal(text("({ data }) => <Stack><p>a</p></Stack>"), "<p> is not in the view language; write <Text>");
    assert.equal(text("({ data }) => <Text>{data.a.map(i => <Link href={i.u}>x</Link>)}</Text>"), "iteration stands in a <Stack>, <Row>, <List> or <Table>, not in <Text>");
    assert.equal(text("({ data }) => <Text>{f(data.a)}</Text>"), "the function f is not in the view language; a view calls no functions");
    assert.equal(text("({ data }) => <Text>{data.f()(1)}</Text>"), "a call is not in the view language; a view calls no functions");
});

test("Image is refused with the one form, as <Image> and as <img>", () => {
    const form = `is not in the view language; the components are ${VIEW_DOCUMENTED.join(" ")}`;
    assert.equal(checkTemplate('({ data }) => <Image src={data.u} alt="x" />').errors[0].text, `<Image> ${form}`);
    assert.equal(checkTemplate("({ data }) => <img src={data.u} />").errors[0].text, `<img> ${form}`);
});

test("a near-miss suggests only a documented component: <IMAGE /> and <image /> are unknown, with no suggestion of Image", () => {
    const list = `(the components are ${VIEW_DOCUMENTED.join(" ")})`;
    for (const t of ["IMAGE", "image"]) {
        const [e] = checkTemplate(`({ data }) => <Stack><${t} /></Stack>`).errors;
        assert.equal(e.text, `unknown component ${t} ${list}`, t);
        assert.ok(!e.text.includes("did you mean"), `${t} is pointed at a component the next compile refuses`);
    }
});

// --- what a bullet holds, and iteration in a Row (slice 3) ---

const li = (inner) => checkTemplate(`({ data }) => <List>{data.a.map(x => <Li>${inner}</Li>)}</List>`).errors;

test("an <Li> holds text, slots, <Link>, <Text>, <Row> and <Stack> in any mix", () => {
    for (const ok of ["<Text>{x.n}</Text>", "<Text>{x.n}</Text> from {x.p}", "{x.p}<Text>a</Text><Text>b</Text>", "<Row><Text>{x.n}</Text><Text>{x.p}</Text></Row>",
        "<Stack><Text>{x.n}</Text><List><Li>{x.p}</Li></List></Stack>", "<><Text>a</Text></>", "a <Link href={x.u}>b</Link><Row><Link href={x.u}>c</Link></Row>"]) assert.deepEqual(li(ok), [], ok);
});

test("what an <Li> refuses it refuses as elsewhere, with advice that compiles inside it", () => {
    assert.deepEqual(li("<List><Li>a</Li></List>").map((e) => e.text), ["<Li> holds text, slots, <Link>, <Text>, <Row> and <Stack>; put <List> inside a <Stack> in the <Li>"]);
    assert.deepEqual(li("<Li>a</Li>").map((e) => e.text), ["<Li> holds text, slots, <Link>, <Text>, <Row> and <Stack>; an <Li> stands in a <List>"]);
    const outside = (inner) => checkTemplate(`({ data }) => <Stack>${inner}</Stack>`).errors.map((e) => [e.construct, e.text]);
    for (const bad of ["<Text><Text>a</Text></Text>", "<Text bold>a</Text>", "<Row>a</Row>", "<Row>{data.c}</Row>", "<Row><Li>a</Li></Row>", "<Card>a</Card>", "<Link>a</Link>",
        '<Link href="https://a.example"><Text>a</Text></Link>', "<Text>\u202Ea</Text>", '<Stack style="x"></Stack>', "<Marquee />"]) {
        assert.ok(outside(bad).length, bad);
        assert.deepEqual(li(bad).map((e) => [e.construct, e.text]), outside(bad), bad);
    }
    assert.equal(li("{x.b.map(y => <Text>{y}</Text>)}")[0].text, "iteration stands in a <Stack>, <Row>, <List> or <Table>, not in <Li>");
    assert.deepEqual(li("<Stack>{x.b.map(y => <Text>{y}</Text>)}</Stack>"), []);
});

test("the depth cap counts blocks inside an <Li>", () => {
    const nest = (n) => "<Stack>".repeat(n) + "<Text>a</Text>" + "</Stack>".repeat(n);
    let most = 0;
    while (!li(nest(most + 1)).length) most++;
    assert.ok(most > 0 && most < 24, `${most}`);
    assert.deepEqual(li(nest(most + 1)).map((e) => e.construct), ["depth-cap"]);
});

test("a .map stands in a <Row>, under the same rule for what it returns as a <Stack>", () => {
    assert.deepEqual(checkTemplate("({ data }) => <Row>{data.a.map(i => <Text>{i}</Text>)}</Row>").errors, []);
    assert.equal(checkTemplate("({ data }) => <Row>{data.a.map(i => <Li>{i}</Li>)}</Row>").errors[0].construct, "li-outside-list");
});
