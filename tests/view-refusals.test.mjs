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
const { VIEW_COMPONENTS, VIEW_LATER_COMPONENTS, VIEW_HTML_LATER, VIEW_HTML_EXCLUDED, VIEW_REFUSED_ATTRS } = await import("../src/view/view-node.ts");

/** The template must be refused, with an error whose construct key matches `key` (a string or a RegExp). */
function refused(src, key, why = src) {
    const r = checkTemplate(src);
    assert.ok(r.errors.length > 0, `${why}: must be refused`);
    assert.equal(r.tree, undefined, `${why}: no tree for a refused template`);
    assert.equal(r.requires, undefined);
    const keys = r.errors.map(e => e.construct);
    const hit = keys.some(k => typeof key === "string" ? k === key : key.test(k ?? ""));
    assert.ok(hit, `${why}: expected construct ${key}, got ${JSON.stringify(r.errors)}`);
    for (const e of r.errors) {
        assert.ok(e.line >= 1 && e.col >= 1, `${why}: every error has a place`);
        assert.ok(!/ {2}/.test(e.text), `${why}: no padding in "${e.text}"`);
    }
    return r;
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
    TSAs: [slot("{data.a as string}"), "type-annotation"],
    Binary: [slot("{data.a + 1}"), "arithmetic"],
    Unary: [slot("{-data.a}"), "operator:-"],
    Member: [slot("{data[data.k]}"), "computed-member"],
    Call: [slot("{data.a.toFixed(2)}"), "toFixed"],
    TaggedTpl: [slot("{data.f`x`}"), "tagged-template"],
    TSNonNull: [slot("{data.a!}"), "non-null"],
    Spread: [slot("{[...data.items]}"), "array-literal"],
    Paren: [slot(`{("text")}`), "string-literal"],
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
    JSXStr: ['({ data }) => <Image src="https://a.example/p.png" />', "literal-src"],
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
    refused("({ data }) => <Image src={`https://a.example/${data.id}.png`} />", "built-url");
    refused("({ data }) => <List>{data.x.map(i => <Li key={`k${i.id}`}>a</Li>)}</List>", "key");
});

test("dangerouslySetInnerHTML: on every component, with a chain or a literal", () => {
    for (const c of Object.keys(VIEW_COMPONENTS)) {
        refused(`({ data }) => <${c} dangerouslySetInnerHTML={{ __html: data.x }} />`, "attribute:dangerouslySetInnerHTML", c);
        refused(`({ data }) => <${c} dangerouslySetInnerHTML={{ __html: "<b>x</b>" }} />`, "attribute:dangerouslySetInnerHTML", c);
    }
});

test("an event handler attribute: on every component, in any case, with any value", () => {
    for (const c of Object.keys(VIEW_COMPONENTS)) {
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

test("each method a model reaches for is refused by name, its receiver still read for level 2", () => {
    const scalar = ["toFixed", "toPrecision", "toLocaleString", "toLocaleDateString", "toString", "toUpperCase", "toLowerCase", "trim"];
    const array = ["join", "sort", "reverse", "filter", "slice", "reduce", "find", "some", "every", "includes", "indexOf", "at", "concat", "flat", "flatMap", "toSorted"];
    for (const m of scalar) {
        const r = refused(slot(`{data.x.${m}()}`), m);
        assert.ok(r.chains.some(c => c.chain.text === "data.x" && c.need === "scalar"), `${m}: the receiver needs a scalar`);
    }
    for (const m of array) {
        const r = refused(slot(`{data.x.${m}()}`), m);
        assert.ok(r.chains.some(c => c.chain.text === "data.x" && c.need === "array"), `${m}: the receiver needs an array`);
    }
    refused(slot("{data.items.length.toFixed(0)}"), "toFixed");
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
    refused("({ data }: Props) => <Text>a</Text>", "type-annotation");
    refused("({ data }): JSX.Element => <Text>a</Text>", "type-annotation");
    refused("({ data }?) => <Text>a</Text>", "type-annotation");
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

// --- .map: where it stands and what it takes ---

test(".map: placement, the callee, the callback and the body, each refused form named", () => {
    for (const c of ["Row", "Text", "Li", "Link"]) {
        const wrapOpen = c === "Li" ? "<List><Li>" : c === "Link" ? '<Link href="https://a.example/">' : `<${c}>`;
        const wrapClose = c === "Li" ? "</Li></List>" : `</${c}>`;
        refused(`({ data }) => ${wrapOpen}{data.a.map(i => <Text>{i}</Text>)}${wrapClose}`, "map-placement", c);
    }
    refused("({ data }) => <Stack><Image src={data.p}>{data.a.map(i => <Text>{i}</Text>)}</Image></Stack>", /map-placement|image-children/);
    refused("({ data }) => <List>{data.a?.map(i => <Li>{i}</Li>)}</List>", "optional-map");
    refused("({ data }) => <List>{data.x?.a.map(i => <Li>{i}</Li>)}</List>", "optional-map");
    refused("({ data }) => <List>{data?.items.map(i => <Li>{i}</Li>)}</List>", "optional-map");
    refused("({ data }) => <List>{data.items.map?.(i => <Li>{i}</Li>)}</List>", "optional-map");
    refused("({ data }) => <List>{data.a.map(render)}</List>", "map-callback");
    refused("({ data }) => <List>{data.a.map(function (i) { return <Li>{i}</Li> })}</List>", "syntax");
    refused("({ data }) => <List>{data.a.map((i, j, all) => <Li>{i}</Li>)}</List>", "map-callback");
    refused("({ data }) => <List>{data.a.map((i = 1) => <Li>{i}</Li>)}</List>", "map-callback");
    refused("({ data }) => <List>{data.a.map(async i => <Li>{i}</Li>)}</List>", "map-callback");
    refused("({ data }) => <List>{data.a.map((i: any) => <Li>{i}</Li>)}</List>", "map-callback");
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
        Image: "<Image src={data.p} />",
        map: "{data.items.map(i => <Li>{i}</Li>)}",
        mapText: "{data.items.map(i => <Text>{i}</Text>)}",
    };
    // What each parent admits, written out from the spec ("The component vocabulary", "Slices" row 1, rulings A and C),
    // never derived from VIEW_COMPONENTS: a table that restated the code would pass whatever the code did.
    const blocks = ["Stack", "Row", "Text", "List", "Link", "Image"];
    const ADMITS = {
        Stack: [...blocks, "mapText"],
        Row: [...blocks],
        List: ["Li", "map"],
        Text: ["text", "slot", "string"],
        Li: ["text", "slot", "string"],
        Link: ["text", "slot", "string"],
        Image: [],
    };
    assert.deepEqual(Object.keys(ADMITS).sort(), Object.keys(VIEW_COMPONENTS).sort(), "one row per component");
    const open = (p) => p === "Link" ? '<Link href="https://a.example/">' : p === "Image" ? "<Image src={data.p}>" : `<${p}>`;
    for (const [parent, admits] of Object.entries(ADMITS)) {
        for (const [kind, child] of Object.entries(CHILD)) {
            const inner = `${open(parent)}${child}</${parent}>`;
            const src = parent === "Li" ? `({ data }) => <List>${inner}</List>` : `({ data }) => <Stack>${inner}</Stack>`;
            const r = checkTemplate(src);
            if (admits.includes(kind)) assert.deepEqual(r.errors, [], `${parent} must admit ${kind}`);
            else assert.ok(r.errors.length > 0, `${parent} must refuse ${kind}: ${src}`);
        }
    }
});

test("a Link inside Text or Li is refused with advice naming what to write (ruling C), counted as link-in-text", () => {
    for (const p of ["Text", "Li", "Link"]) {
        const inner = `<${p}${p === "Link" ? ' href="https://a.example/"' : ""}>See <Link href={data.u}>here</Link></${p}>`;
        const r = refused(p === "Li" ? `({ data }) => <List>${inner}</List>` : `({ data }) => <Stack>${inner}</Stack>`, "link-in-text", p);
        assert.match(r.errors.find(e => e.construct === "link-in-text").text, /beside the <\w+> in a <Row> or <Stack>/);
    }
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
    for (const c of Object.keys(VIEW_COMPONENTS)) {
        for (const a of Object.keys(VIEW_REFUSED_ATTRS)) {
            refused(`({ data }) => <${c} ${a}="x" />`, `attribute:${a}`, `${c} ${a}=""`);
            refused(`({ data }) => <${c} ${a}={data.x} />`, `attribute:${a}`, `${c} ${a}={}`);
        }
        refused(`({ data }) => <${c} hidden />`, "attribute:hidden", `${c} hidden`);
    }
});

test("attributes no component takes, and namespaced attributes", () => {
    for (const c of Object.keys(VIEW_COMPONENTS)) {
        refused(`({ data }) => <${c} title="x" />`, "attribute:title", c);
        refused(`({ data }) => <${c} aria-label="x" />`, "attribute:aria-label", c);
        refused(`({ data }) => <${c} xlink:href="https://a.example/" />`, "namespaced-attribute", c);
    }
    refused('({ data }) => <Text href="https://a.example/">a</Text>', "attribute:href");
    refused("({ data }) => <Link src={data.p} href={data.u}>a</Link>", "attribute:src");
    refused('({ data }) => <Link href={data.u} target="_blank">a</Link>', "attribute:target");
    refused('({ data }) => <Image src={data.p} width="10" />', "attribute:width");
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

test("src: a chain only; a literal src is a URL the model wrote, so it is refused (the coordinator's ruling, 2026-12-05)", () => {
    accepted("({ data }) => <Image src={data.p} />");
    for (const u of ["https://a.example/p.png", "data:image/png;base64,AAAA", "x.png", ""])
        refused(`({ data }) => <Image src="${u}" />`, "literal-src", u);
    refused(`({ data }) => <Image src={"https://a.example/p.png"} />`, "literal-src");
    refused("({ data }) => <Image src={`https://a.example/${data.id}`} />", "built-url");
    refused(`({ data }) => <Image src={data.host + data.path} />`, "built-url");
    refused("({ data }) => <Image />", "missing:src");
    refused("({ data }) => <Image alt=\"x\" />", "missing:src");
});

test("alt: a LITERAL string only; a slot stands only where text is drawn", () => {
    accepted('({ data }) => <Image src={data.p} alt="x" />');
    refused("({ data }) => <Image src={data.p} alt={data.x} />", "slot-in-alt");
    refused(`({ data }) => <Image src={data.p} alt={"x"} />`, "slot-in-alt");
    refused("({ data }) => <Image src={data.p} alt={`x`} />", "slot-in-alt");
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
    const ALIAS = { p: "Text", ul: "List", li: "Li", a: "Link", img: "Image" };
    for (const tag of Object.keys(VIEW_HTML_LATER)) {
        const r = refused(`({ data }) => <Stack><${tag}>x</${tag}></Stack>`, `html-later:${tag}`, tag);
        if (ALIAS[tag]) assert.match(r.errors[0].text, new RegExp(`write <${ALIAS[tag]}>`), tag);
    }
    const SPEC_LIST = "div span p h1 h2 h3 h4 h5 h6 ul ol li dl dt dd table thead tbody tfoot tr th td caption blockquote pre code strong em b i u s small sub sup br hr a img details summary";
    assert.deepEqual(Object.keys(VIEW_HTML_LATER).sort(), SPEC_LIST.split(" ").sort(), "the spec's admitted list, word for word");
});

test("every component of a later slice is refused, naming its slice", () => {
    for (const [c, sl] of Object.entries(VIEW_LATER_COMPONENTS)) {
        const r = refused(`({ data }) => <Stack><${c}>x</${c}></Stack>`, `later:${c}`, c);
        assert.match(r.errors[0].text, new RegExp(`slice ${sl}`));
    }
});

test("unknown tags: a near miss in case names what was meant; a member or namespaced tag is refused", () => {
    refused("({ data }) => <Stack><TABLE /></Stack>", "unknown:TABLE");
    assert.match(checkTemplate("({ data }) => <Stack><TABLE /></Stack>").errors[0].text, /<table>/);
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
    refused(slot("{`x`}"), "template-literal");
    refused(slot(`{"a" + "b"}`), "concatenation");
    refused(slot(`{("x")}`), "string-literal");
    refused(slot(`{(("x"))}`), "string-literal");
    refused(slot(`{data.a ? "x" : "y"}`), "ternary");
    refused(slot(`{data.a && "x"}`), "and");
    refused(slot(`{data.a || "x"}`), "or");
    refused(slot(`{data.a ?? "x"}`), "default-value");
    refused(inStack(`{" "}`), "text-in-block");
    refused(`({ data }) => <Link href={"https://a.example/"}>a</Link>`, "braced-href");
    refused(`({ data }) => <Image src={"https://a.example/a.png"} />`, "literal-src");
    refused(slot(`{"a", "b"}`), "comma");
});

// --- text that would reorder or hide: bidi controls, unknown entities, JSX text TSX rejects ---

test("a bidi control character is refused in JSX text, a string literal, an entity and an attribute string", () => {
    for (const ch of ["\u202E", "\u202D", "\u2066", "\u2067", "\u2068", "\u2069", "\u200E", "\u200F", "\u061C", "\u202A", "\u202B", "\u202C"]) {
        const hex = ch.codePointAt(0).toString(16);
        refused(slot(`a${ch}b`), "bidi", `text U+${hex}`);
        refused(slot(`{"a${ch}b"}`), "bidi", `string U+${hex}`);
        refused(slot(`a&#x${hex};b`), "bidi", `entity U+${hex}`);
        refused(`({ data }) => <Image src={data.p} alt="a${ch}b" />`, "bidi", `alt U+${hex}`);
    }
});

test("an unknown named entity is refused (TSX would decode it; we would not), and > or } in JSX text", () => {
    refused(slot("&notanentity;"), "syntax");
    refused(slot("a > b"), "syntax");
    refused(slot("a } b"), "syntax");
    refused('({ data }) => <Image src={data.p} alt="&bogus;" />', "syntax");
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
