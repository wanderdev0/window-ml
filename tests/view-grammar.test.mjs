// view-grammar.test.mjs — the view language's level 1, what it ADMITS (docs/spec/PROVENANCE_TEMPLATES.md, "The admitted
// node kinds", "The interpreter's proof obligation", "What the model gets back"): each admitted node kind and what it
// produces, JSX's whitespace and entity rules, the `requires` and `draws` answers, and the caps at the bound and one
// past. What it REFUSES is tests/view-refusals.test.mjs; that accepted templates are valid TSX is
// tests/view-conformance.test.mjs. Nothing here touches a value: level 1 sees the template alone.
import { test } from "node:test";
import assert from "node:assert/strict";

const { checkTemplate } = await import("../src/view/view-compile.ts");
const { formatErrors, formatKeyList, formatKeyName } = await import("../src/view/view-outline.ts");
const { VIEW_MAX_CHARS, VIEW_MAX_DEPTH, VIEW_MAX_ERRORS, VIEW_MAX_KEYS, VIEW_MAX_KEY_CHARS, VIEW_COMPONENTS, VIEW_DOCUMENTED } = await import("../src/view/view-node.ts");
const { ACCEPTED } = await import("./fixtures/view/accepted.mjs");

/** The checked tree of a template that must be accepted. */
function tree(src) {
    const r = checkTemplate(src);
    assert.deepEqual(r.errors, [], `must be accepted: ${src}`);
    return r.tree;
}
/** The children of the root element of an accepted template. */
const kids = (src) => tree(src).children;
/** A node with every source position removed, to compare two spellings of the same tree. */
const bare = (n) => JSON.parse(JSON.stringify(n, (k, v) => (k === "line" || k === "col" || k === "endLine" || k === "endCol") ? undefined : v));
const wrap = (inner) => `({ data }) => <Text>${inner}</Text>`;

// --- the accepted fixtures: requires and draws ---

for (const f of ACCEPTED) {
    test(`accepted: ${f.name} — no errors, the requires line and the outline`, () => {
        const r = checkTemplate(f.template);
        assert.deepEqual(r.errors, []);
        assert.equal(r.requires, f.requires);
        assert.equal(r.draws, f.draws);
    });
}

test("requires and draws carry no value: they are the same for any data, since level 1 never sees one", () => {
    const r = checkTemplate(ACCEPTED[0].template);
    assert.ok(!/west|A-100|412|19\.5/.test(r.requires + r.draws));
});

// --- the admitted node kinds, one assertion each (the proof obligation's enumeration) ---

test("kind 1: the root arrow `({ data }) => …`, with or without parentheses around the body, is structure only", () => {
    assert.deepEqual(bare(tree("({ data }) => <Text>a</Text>")), bare(tree("({ data }) => (<Text>a</Text>)")));
    assert.equal(tree("(({ data }) => <Text>a</Text>)").name, "Text");
});

test("kind 2: an element of the vocabulary is an element node, for every slice-1 component", () => {
    const ok = {
        Stack: "<Stack><Text>a</Text></Stack>", Row: "<Row><Text>a</Text></Row>", Text: "<Text>a</Text>",
        List: "<List><Li>a</Li></List>", Li: "<List><Li>a</Li></List>", Link: '<Link href="https://a.example/">a</Link>',
        Table: "<Table><Th>a</Th></Table>", Th: "<Table><Th>a</Th></Table>",
        Tr: "<Table><Th>a</Th><Tr><Td>b</Td></Tr></Table>", Td: "<Table><Th>a</Th><Tr><Td>b</Td></Tr></Table>",
    };
    assert.deepEqual(Object.keys(ok).sort(), [...VIEW_DOCUMENTED].sort(), "one row per documented component");
    for (const [name, src] of Object.entries(ok)) {
        const t = tree(`({ data }) => <Stack>${src}</Stack>`);
        const found = JSON.stringify(t).includes(`"name":"${name}"`);
        assert.ok(found, name);
    }
});

test("kind 3: a fragment is structure: its children stand where it stands", () => {
    assert.deepEqual(kids("({ data }) => <Stack><><Text>a</Text><Text>b</Text></></Stack>").map(n => n.name), ["Text", "Text"]);
    assert.deepEqual(bare(kids(wrap("<>x {data.a}</>"))), bare([{ k: "lit", text: "x " }, kids(wrap("{data.a}"))[0]]));
});

test("kind 4: JSX text is LITERAL", () => {
    assert.deepEqual(kids(wrap("Region")), [{ k: "lit", text: "Region" }]);
});

test("kind 5: a string attribute is LITERAL (a literal http(s) href)", () => {
    const link = kids('({ data }) => <Stack><Link href="https://a.example/x">x</Link></Stack>')[0];
    assert.deepEqual(link.attrs.href, { k: "lit", text: "https://a.example/x" });
});

test("kind 6: href holding a chain is a chain (VERBATIM rules 3 and 4); key draws nothing", () => {
    const [link] = kids("({ data }) => <Stack><Link href={data.u} key={data.k}>x</Link></Stack>");
    assert.equal(link.attrs.href.chain.text, "data.u");
    assert.equal("key" in link.attrs, false, "key is not part of what is drawn");
});

test("kind 7: a JSX comment draws nothing, and its content is never read (a chain inside is not a chain)", () => {
    const r = checkTemplate(wrap("a{/* {data.secret} */}"));
    assert.deepEqual(r.tree.children, [{ k: "lit", text: "a" }]);
    assert.ok(!r.chains.some(c => c.chain.text.includes("secret")));
});

test("kind 8: a chain in a text-bearing element is a slot (VERBATIM rules 1 and 2)", () => {
    for (const t of ["Text", "Li", "Link"]) {
        const src = t === "Li" ? "({ data }) => <List><Li>{data.a}</Li></List>"
            : t === "Link" ? '({ data }) => <Link href="https://a.example/">{data.a}</Link>' : `({ data }) => <Text>{data.a}</Text>`;
        const root = tree(src);
        const el = t === "Li" ? root.children[0] : root;
        assert.deepEqual(el.children.map(n => n.k), ["slot"], t);
    }
});

test("kind 9: `.map` in a Stack or a List is an iteration with its parameter, and an index used only in key", () => {
    const [m] = kids("({ data }) => <List>{data.items.map((it, i) => <Li key={i}>{it.a}</Li>)}</List>");
    assert.equal(m.k, "map");
    assert.equal(m.over.text, "data.items");
    assert.equal(m.param, "it");
    assert.equal(m.index, "i");
    assert.equal(m.body.children[0].chain.text, "it.a");
});

test("kind 10: a member chain — dots, a non-negative integer index, a string key, optional parts", () => {
    const [s] = kids(wrap(`{data.a?.b[0]["c d"].e}`));
    assert.equal(s.chain.text, `data.a?.b[0]["c d"].e`);
    assert.deepEqual(s.chain.parts, [
        { key: "a", optional: false }, { key: "b", optional: true }, { key: 0, optional: false },
        { key: "c d", optional: false }, { key: "e", optional: false },
    ]);
    assert.equal(kids(wrap("{data[\"ok\"]}"))[0].chain.text, "data.ok", "a string key that is a name prints as one");
});

test("kind 11: parentheses around the body, the .map body, or a chain are structure only", () => {
    assert.deepEqual(bare(kids(wrap("{(data.a)}"))), bare(kids(wrap("{data.a}"))));
    const a = kids("({ data }) => <List>{data.x.map(i => (<Li>{i.a}</Li>))}</List>");
    const b = kids("({ data }) => <List>{data.x.map(i => <Li>{i.a}</Li>)}</List>");
    assert.deepEqual(bare(a.map(n => n.body.children)), bare(b.map(n => n.body.children)));
});

// --- the coordinator's ruling A (2026-12-05): a string literal in braces is LITERAL text ---

test("ruling A: a plain string literal in braces is LITERAL, the same node as JSX text, escapes decoded", () => {
    assert.deepEqual(kids(wrap(`{" "}`)), [{ k: "lit", text: " " }]);
    assert.deepEqual(kids(wrap(`{'x'}`)), [{ k: "lit", text: "x" }]);
    assert.deepEqual(kids(wrap(`{"\\u00e9\\n"}`)), [{ k: "lit", text: "é\n" }]);
    assert.deepEqual(kids(wrap(`a{"b"}c`)), [{ k: "lit", text: "abc" }], "adjacent LITERAL text is one node");
});

// --- JSX text: whitespace and entities, as TSX applies them ---

test("JSX text: lines trimmed and joined by one space, blank lines dropped, a line's inner spaces kept", () => {
    assert.deepEqual(kids("({ data }) => <Text>\n   a   b  \n\n   c\n</Text>"), [{ k: "lit", text: "a   b c" }]);
    assert.deepEqual(kids("({ data }) => <Text>  a  </Text>"), [{ k: "lit", text: "  a  " }], "one line keeps its ends");
    assert.deepEqual(kids("({ data }) => <Text>\n  {data.a} {data.b}\n</Text>").map(n => n.k), ["slot", "lit", "slot"]);
    assert.deepEqual(kids("({ data }) => <Text>\n  {data.a}\n  {data.b}\n</Text>").map(n => n.k), ["slot", "slot"], "a break between slots is no space");
});

test("JSX text: named and numeric entities decode to text, and stay text", () => {
    assert.deepEqual(kids(wrap("&lt;script&gt; &amp; &#65;&#x42; &nbsp;")), [{ k: "lit", text: "<script> & AB  " }]);
});

test("an entity in a string attribute is decoded, as TSX does (a literal href; Image's alt returns with the photo rule)", () => {
    const link = kids('({ data }) => <Stack><Link href="https://a.example/?a=1&amp;b=2">x</Link></Stack>')[0];
    assert.equal(link.attrs.href.text, "https://a.example/?a=1&b=2");
});

test("braces inside a string attribute are LITERAL text, as TSX draws them (a literal href; Image's alt returns with the photo rule)", () => {
    const link = kids('({ data }) => <Stack><Link href="https://a.example/{data.x}">x</Link></Stack>')[0];
    assert.equal(link.attrs.href.k, "lit");
    assert.equal(link.attrs.href.text, "https://a.example/{data.x}");
});

test("whitespace-only text between blocks draws nothing; a block's own children are kept in order", () => {
    assert.deepEqual(kids("({ data }) => <Stack> <Text>a</Text>  <Text>b</Text> </Stack>").map(n => n.name), ["Text", "Text"]);
});

// --- the caps (PROVISIONAL figures), at the bound and one past ---

test(`size cap: ${VIEW_MAX_CHARS} characters compile; one more is one error naming the cap`, () => {
    const base = "({ data }) => <Text>";
    const end = "</Text>";
    const at = base + "x".repeat(VIEW_MAX_CHARS - base.length - end.length) + end;
    assert.equal(at.length, VIEW_MAX_CHARS);
    assert.deepEqual(checkTemplate(at).errors, []);
    const past = base + "x".repeat(VIEW_MAX_CHARS - base.length - end.length + 1) + end;
    const r = checkTemplate(past);
    assert.equal(r.errors.length, 1);
    assert.match(r.errors[0].text, new RegExp(`the cap is ${VIEW_MAX_CHARS}`));
});

test(`depth cap: ${VIEW_MAX_DEPTH} levels of elements compile; one more is an error naming the cap`, () => {
    const nest = (n) => `({ data }) => ${"<Stack>".repeat(n - 1)}<Text>a</Text>${"</Stack>".repeat(n - 1)}`;
    assert.deepEqual(checkTemplate(nest(VIEW_MAX_DEPTH)).errors, []);
    const r = checkTemplate(nest(VIEW_MAX_DEPTH + 1));
    assert.equal(r.errors.length, 1);
    assert.match(r.errors[0].text, new RegExp(`deeper than ${VIEW_MAX_DEPTH} levels`));
});

test("depth cap: a .map body is one level below its Stack, and a fragment counts a level", () => {
    const viaMap = (n) => `({ data }) => ${"<Stack>".repeat(n)}{data.x.map(i => <Text>a</Text>)}${"</Stack>".repeat(n)}`;
    assert.deepEqual(checkTemplate(viaMap(VIEW_MAX_DEPTH - 1)).errors, []);
    assert.match(checkTemplate(viaMap(VIEW_MAX_DEPTH)).errors[0]?.text ?? "", /deeper than/);
    const viaFrag = `({ data }) => ${"<Stack>".repeat(VIEW_MAX_DEPTH - 1)}<><Text>a</Text></>${"</Stack>".repeat(VIEW_MAX_DEPTH - 1)}`;
    assert.match(checkTemplate(viaFrag).errors[0]?.text ?? "", /deeper than/);
});

test("depth cap: a fragment at the last level compiles; one level deeper is one depth-cap", () => {
    const frag = (stacks) => `({ data }) => ${"<Stack>".repeat(stacks)}<Text><>a</></Text>${"</Stack>".repeat(stacks)}`;
    assert.deepEqual(checkTemplate(frag(VIEW_MAX_DEPTH - 2)).errors, [], "the fragment at the cap");
    const r = checkTemplate(frag(VIEW_MAX_DEPTH - 1));
    assert.equal(r.errors.length, 1, "the fragment one past the cap");
    assert.equal(r.errors[0].construct, "depth-cap");
});

test("depth: nesting deep enough to exhaust the parser's stack is one error, never a crash", () => {
    const r = checkTemplate(`({ data }) => ${"<Stack>".repeat(3000)}${"</Stack>".repeat(3000)}`);
    assert.ok(r.errors.length >= 1);
    const deep = checkTemplate(`({ data }) => <Text>{${"(".repeat(5000)}data.a${")".repeat(5000)}}</Text>`);
    assert.ok(deep.errors.length >= 1);
});

test(`error cap: ${VIEW_MAX_ERRORS} errors are listed; past that the rest are counted`, () => {
    const errs = (n) => Array.from({ length: n }, (_, i) => ({ line: 1, col: i + 1, text: `e${i}` }));
    const at = formatErrors(errs(VIEW_MAX_ERRORS)).split("\n");
    assert.equal(at[0], `not compiled, ${VIEW_MAX_ERRORS} errors`);
    assert.equal(at.length, 1 + VIEW_MAX_ERRORS);
    const past = formatErrors(errs(VIEW_MAX_ERRORS + 1)).split("\n");
    assert.equal(past.length, 1 + VIEW_MAX_ERRORS + 1);
    assert.equal(past.at(-1), "+1 more");
    assert.equal(formatErrors(errs(1)), "not compiled, 1 error\nL1:1 e0");
});

test(`key-list cap: ${VIEW_MAX_KEYS} keys are named; past that the rest are counted`, () => {
    const keys = (n) => Array.from({ length: n }, (_, i) => `k${i}`);
    assert.equal(formatKeyList(keys(VIEW_MAX_KEYS)).split(", ").length, VIEW_MAX_KEYS);
    const past = formatKeyList(keys(VIEW_MAX_KEYS + 1));
    assert.ok(past.endsWith(", +1 more"));
    assert.ok(!past.includes(`k${VIEW_MAX_KEYS}`), "the key past the cap is not named");
    assert.equal(formatKeyList(["a", "b c"]), 'keys: a, "b c"');
    assert.equal(formatKeyList([]), "no keys");
});

test(`key-name cap: a name of ${VIEW_MAX_KEY_CHARS} units is listed whole; one past it is quoted and cut, with the rest counted`, () => {
    const at = "k".repeat(VIEW_MAX_KEY_CHARS);
    assert.equal(formatKeyName(at), at);
    assert.equal(formatKeyName(`${at}x`), `${JSON.stringify(at)}…(+1 chars)`);
    assert.equal(formatKeyList([`${at}x`, "b"]), `keys: ${JSON.stringify(at)}…(+1 chars), b`);
});

test(`key-name cut: a surrogate pair ENDING at unit ${VIEW_MAX_KEY_CHARS} is kept whole and cut after; one STARTING there is left out whole`, () => {
    const PAIR = "\u{1F600}";   // two code units: high 0xD83D, low 0xDE00
    // Units 63-64 are the pair: unit 64 is its LOW half, so the pair is complete within the cap.
    const ends = `${"a".repeat(VIEW_MAX_KEY_CHARS - 2)}${PAIR}bbb`;
    assert.equal(ends.charCodeAt(VIEW_MAX_KEY_CHARS - 1), 0xde00, "control: unit 64 is the low half");
    assert.equal(formatKeyName(ends), `${JSON.stringify(ends.slice(0, VIEW_MAX_KEY_CHARS))}…(+3 chars)`);
    assert.ok(formatKeyName(ends).includes(PAIR), "the pair is listed whole");
    // Units 64-65 are the pair: unit 64 is its HIGH half, so the cut backs off by one and the pair is left out whole.
    const starts = `${"a".repeat(VIEW_MAX_KEY_CHARS - 1)}${PAIR}bbb`;
    assert.equal(formatKeyName(starts), `${JSON.stringify(starts.slice(0, VIEW_MAX_KEY_CHARS - 1))}…(+5 chars)`);
    assert.ok(!/[\ud800-\udfff]/.test(formatKeyName(starts).replace(/\\u[0-9a-f]{4}/gi, "")), "no half of the pair is listed");
});

test("model-facing text is never padded: no run of two spaces in any error or outline", () => {
    const r = checkTemplate("({ data }) => <Card><Text>{data.a.toFixed(2)}{data.b ? 1 : 2}</Text></Card>");
    for (const e of r.errors) assert.ok(!/ {2}/.test(e.text), e.text);
    for (const f of ACCEPTED) {
        const a = checkTemplate(f.template);
        assert.ok(!/ {2}/.test(a.requires + a.draws), f.name);
    }
});

test("errors come back in position order, every one with a line and a column", () => {
    const r = checkTemplate("({ data }) => <Stack>\n<Text>{data.a * 2}</Text>\n<Card />\n<Text>{data.b.toFixed(1)}</Text>\n</Stack>");
    const pos = r.errors.map(e => [e.line, e.col]);
    assert.deepEqual(pos, [...pos].sort((a, b) => a[0] - b[0] || a[1] - b[1]));
    assert.deepEqual(r.errors.map(e => e.line), [2, 3, 4]);
});
