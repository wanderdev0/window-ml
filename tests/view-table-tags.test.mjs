// view-table-tags.test.mjs — Table, Th, Tr and Td in a view: the header however it is written, the rows held to its
// columns, what each cell takes, and the outline and drawn tree (docs/spec/PROVENANCE_TEMPLATES.md, "The component vocabulary").
import { test } from "node:test";
import assert from "node:assert/strict";

const { checkTemplate } = await import("../src/view/view-compile.ts");
const { checkAgainst } = await import("../src/view/view-value.ts");
const { outlineOf } = await import("../src/view/view-outline.ts");
const { renderView } = await import("../src/view/view-render.ts");

const view = (inner) => `({ data }) => <Table>${inner}</Table>`;
const HEAD = "<Th>SKU</Th><Th>Units</Th>";
const ROWS = "{data.items.map(x => <Tr key={x.sku}><Td>{x.sku}</Td><Td>{x.units}</Td></Tr>)}";
const DATA = { items: [{ sku: "A1", units: 3, url: "https://a.example/1" }, { sku: "B2", units: null, url: "https://a.example/2" }] };
const ok = (src) => { const r = checkTemplate(src); assert.deepEqual(r.errors, [], src); return r; };
const errs = (src) => checkTemplate(src).errors.map((e) => [e.construct, e.text]);
const drawn = (src, data = DATA) => renderView(ok(src).tree, data, { cls: "verbatim" });

// --- the header ---

test("a header written bare, in a first Tr, in thead or in a fragment is one checked tree", () => {
    const want = ok(view(HEAD + ROWS));
    const plain = (n) => JSON.parse(JSON.stringify(n, (k, v) => ["line", "col", "endLine", "endCol"].includes(k) ? undefined : v));
    for (const src of [
        view(`<Tr>${HEAD}</Tr>${ROWS}`),
        view(`<thead><Tr>${HEAD}</Tr></thead><tbody>${ROWS}</tbody>`),
        view(`<Thead>${HEAD}</Thead><Tbody>${ROWS}</Tbody>`),
        view(`<>${HEAD}</>\n  {/* rows */}\n  ${ROWS}`),
    ]) {
        const r = ok(src);
        assert.deepEqual(plain(r.tree), plain(want.tree), src);
        assert.equal(r.draws, want.draws, src);
    }
});

test("a header is one, first, and holds the model's own words only", () => {
    const words = "<Th> holds your words only, the column's name; a value or a link stands in a <Td>";
    const late = "a <Th> stands before the rows, in one header", one = "a <Table> has one header, before its rows; a row under it holds <Td>";
    assert.deepEqual(errs(view(ROWS)), [["table-without-header", "<Table> starts with its headers, one <Th> per column: <Th>Name</Th>"]]);
    assert.deepEqual(errs(view("")), [["table-without-header", "<Table> starts with its headers, one <Th> per column: <Th>Name</Th>"]]);
    assert.deepEqual(errs(view(`<Th>{data.items[0].sku}</Th><Th>Units</Th>${ROWS}`)), [["slot-in-header", words]]);
    assert.deepEqual(errs(view(`<Th><Link href="https://a.example/">SKU</Link></Th><Th>Units</Th>${ROWS}`)), [["element-in-header", words]]);
    assert.deepEqual(errs(view(`<Th>SKU</Th>{data.items.map(x => <Tr><Td>{x.sku}</Td></Tr>)}<Th>Units</Th>`)), [["header-after-rows", late]], "one error: no row count against a header that is not whole");
    assert.deepEqual(errs(view(`${HEAD}<Tr>${HEAD}</Tr>${ROWS}`)), [["header-after-rows", one]]);
    assert.deepEqual(errs(view(`<Th>{"SKU"}</Th><Th></Th>${ROWS}`)), [], "a string in braces and an empty header are words");
});

// --- the rows ---

test("a row holds as many Td as the Table has Th, checked once for a .map", () => {
    assert.deepEqual(errs(view(`${HEAD}{data.items.map(x => <Tr><Td>{x.sku}</Td></Tr>)}`)), [["row-shape", "<Tr> holds 1 <Td>; the <Table> has 2 <Th>"]]);
    assert.deepEqual(errs(view(`${HEAD}<Tr><Td>a</Td><Td>b</Td><Td>c</Td></Tr>`)), [["row-shape", "<Tr> holds 3 <Td>; the <Table> has 2 <Th>"]]);
    ok(view(`${HEAD}<Tr><><Td>a</Td></><Td>b</Td></Tr>${ROWS}`));
});

test("each tag stands in its own parent, and the error names it", () => {
    const at = (src) => { const e = errs(src); assert.equal(e.length, 1, `${src}: ${JSON.stringify(e)}`); return e[0]; };
    for (const p of ["Stack", "Row"]) {
        assert.deepEqual(at(`({ data }) => <${p}><Tr><Td>a</Td></Tr></${p}>`), ["tr-outside-table", "<Tr> stands in a <Table>"]);
        assert.deepEqual(at(`({ data }) => <${p}><Td>a</Td></${p}>`), ["td-outside-row", "<Td> stands in a <Tr>"]);
        assert.deepEqual(at(`({ data }) => <${p}><Th>a</Th></${p}>`), ["th-outside-table", "<Th> stands in a <Table>, before its rows"]);
        assert.deepEqual(at(`({ data }) => <${p}><tbody><Text>a</Text></tbody></${p}>`), ["html-later:tbody", "<tbody> stands in a <Table>"]);
        assert.deepEqual(at(`({ data }) => <${p}><Thead><Text>a</Text></Thead></${p}>`), ["section-outside-table:Thead", "<Thead> stands in a <Table>"]);
    }
    assert.equal(at("({ data }) => <Tr><Td>a</Td></Tr>")[0], "tr-outside-table");
    assert.equal(at("({ data }) => <Td>a</Td>")[0], "td-outside-row");
    assert.equal(at("({ data }) => <Th>a</Th>")[0], "th-outside-table");
    assert.deepEqual(at(view(`${HEAD}<Td>a</Td>`)), ["table-child", "<Table> holds <Th>, then <Tr> or a .map to <Tr>, not <Td>"]);
    assert.deepEqual(at(view(`${HEAD}{data.items.map(x => <Li>{x.sku}</Li>)}`)), ["table-child", "a .map in a <Table> returns <Tr>, not <Li>"]);
    assert.deepEqual(at(view(`${HEAD}<Tr><Th>a</Th><Td>b</Td></Tr>`)), ["row-child", "a <Th> stands before the rows; a row under the header holds <Td> only"]);
    assert.deepEqual(at(view(`${HEAD}<Tr><Text>a</Text><Td>b</Td></Tr>`)), ["row-child", "<Tr> holds <Td> only; put <Text> inside a <Td>"]);
    assert.deepEqual(at(view(`${HEAD}<Tr>words<Td>a</Td><Td>b</Td></Tr>`)), ["text-in-block", "text stands in a <Td>, not directly in <Tr>"]);
    assert.deepEqual(at(view(`words${HEAD}${ROWS}`)), ["text-in-block", "text stands in a <Th> or a <Td>, not directly in <Table>"]);
    assert.deepEqual(at(view(`${HEAD}{data.items[0].sku}${ROWS}`)), ["slot-in-block", "a slot stands in a <Td>, not directly in <Table>"]);
    assert.deepEqual(at(view(`${HEAD}<Tr>{data.items.map(x => <Td>{x.sku}</Td>)}</Tr>`)), ["map-placement", "iteration stands in a <Stack>, <Row>, <List> or <Table>, not in <Tr>"]);
});

test("a section tag takes no attribute, and nesting it is bounded by the depth cap", () => {
    assert.deepEqual(errs(view(`<thead class="x">${HEAD}</thead>${ROWS}`)).map((e) => e[0]), ["attribute:class"]);
    assert.deepEqual(errs(view(`<thead onClick={data.f}>${HEAD}</thead>${ROWS}`)).map((e) => e[0]), ["event-handler"]);
    assert.deepEqual(errs(view(`<tbody align="left">${HEAD}${ROWS}</tbody>`)), [["attribute:align", "<tbody> takes no attribute align"]]);
    assert.ok(errs(view("<tbody>".repeat(40) + HEAD + "</tbody>".repeat(40))).some((e) => e[0] === "depth-cap"));
});

// --- a cell ---

test("a Td holds text, slots, links and blocks in any mix, as an Li does", () => {
    ok(view(`${HEAD}{data.items.map(x => <Tr><Td><Link href={x.url}>{x.sku}</Link> (new)</Td><Td><Stack><Text>{x.units}</Text><List><Li>a</Li></List></Stack></Td></Tr>)}`));
    assert.deepEqual(errs(view(`${HEAD}<Tr><Td><List><Li>a</Li></List></Td><Td>b</Td></Tr>`)),
        [["element-in-text", "<Td> holds text, slots, <Link>, <Text>, <Row> and <Stack>; put <List> inside a <Stack> in the <Td>"]]);
    assert.deepEqual(errs(view(`${HEAD}<Tr><Td><Td>a</Td></Td><Td>b</Td></Tr>`)).map((e) => e[1]),
        ["<Td> holds text, slots, <Link>, <Text>, <Row> and <Stack>; <Td> stands in a <Tr>"]);
});

// --- what is drawn ---

test("the outline counts the headers and reads a row as its columns", () => {
    const r = ok(view(`${HEAD}<Tr><Td>Total</Td><Td></Td></Tr>{data.items.map(x => <Tr><Td><Link href={x.url}>{x.sku}</Link> new</Td><Td>{x.units}</Td></Tr>)}`));
    const v = checkAgainst(r, DATA);
    assert.deepEqual(v.errors, []);
    assert.equal(outlineOf(r.tree), "Table[Th 2; Tr[lit, empty]; Tr per data.items: Link(x.url)[x.sku] + lit, x.units]");
});

test("a drawn table keeps each class: headers LITERAL, copied cells VERBATIM, the renderer's own count CAPPED", () => {
    const t = drawn(view(HEAD + ROWS));
    assert.deepEqual(t.children.map((c) => c.name), ["Th", "Th", "Tr", "Tr"]);
    assert.deepEqual(t.children[0].children, [{ cls: "literal", text: "SKU" }]);
    assert.deepEqual(t.children[3].children.map((td) => td.children[0]), [
        { cls: "verbatim", text: "B2", chain: "x.sku", scalar: "string" },
        { cls: "verbatim", text: "null", chain: "x.units", scalar: "null" },
    ]);
    const many = { items: Array.from({ length: 201 }, (_, i) => ({ sku: `S${i}`, units: i })) };
    const last = drawn(view(HEAD + ROWS), many).children.at(-1);
    assert.deepEqual(last, { cls: "capped", chain: "data.items", drawn: 200, of: 201 });
});
