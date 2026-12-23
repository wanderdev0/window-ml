// view-docs.test.mjs — the `View component <Name>` sections of agent_api_docs (api-docs-tool.ts `viewComponentSections`,
// view-node.ts `doc`/`example`): their exact text, that every example compiles as served, that every claim a section makes
// about children, `.map`, slot kinds and href is what the compile answers (by enumeration, admitted and refused both), that
// they are served only to a run that has compile_view, that a second search stubs them, and that no model-read view text
// names Image while it is not in the language (docs/spec/PROVENANCE_TEMPLATES.md, slice 1; #2521, part C).
import { test } from "node:test";
import assert from "node:assert/strict";

const { VIEW_COMPONENTS, VIEW_DOCUMENTED, VIEW_EMBEDS_PER_ANSWER } = await import("../src/view/view-node.ts");
const { viewComponentSections, viewsSection, VIEWS_GLOSS, VIEW_COMPONENT_GLOSS, apiDocsTool } = await import("../src/tools/api-docs-tool.ts");
const { TOOL_DETAILS, toolDetailsSection } = await import("../src/tools/tool-details.ts");
const { compileViewTool } = await import("../src/tools/compile-view-tool.ts");
const { defineTool } = await import("../src/ml/ml-tool-factories.ts");
const { checkTemplate } = await import("../src/view/view-compile.ts");
const { checkAgainst } = await import("../src/view/view-value.ts");

const WITH = (n) => n === "compile_view" || n === "agent_api_docs";
const WITHOUT = (n) => n === "agent_api_docs";
const sections = () => viewComponentSections(WITH);
const docs = () => apiDocsTool((d) => d, { invocation: async () => null, config: async () => null });
const ctx = (hasTool) => ({ hasTool, docsMemory: { sinceDocs: 0, shown: new Set() } });
const ok = (t) => checkTemplate(t).errors.length === 0;

// --- the text, exactly as ruled ---

const RULED = {
    Stack: "## View component Stack\nStack: blocks one under another. Children: Stack, Row, Text, List, Table, Link, or a .map that returns them.\nExample: <Stack><Text>{data.name}</Text><List>{data.items.map(x => <Li key={x.id}>{x.name}</Li>)}</List></Stack>",
    Row: "## View component Row\nRow: blocks side by side. Children: Stack, Row, Text, List, Table, Link, or a .map that returns them.\nExample: <Row><Text>{h.name}</Text><Text>{h.price}</Text></Row>",
    Text: "## View component Text\nText: one paragraph of your words, {chain} slots and <Link>; each slot draws a string, a number, a boolean or null.\nExample: <Text>Price: {h.price}</Text>",
    List: "## View component List\nList: a bulleted list. Children: Li, or a .map that returns Li; a long list draws its first part and says \"n of N\".\nExample: <List>{data.items.map(x => <Li key={x.id}>{x.name}</Li>)}</List>",
    Li: "## View component Li\nLi: one item of a List: your words, {chain} slots, <Link>, <Text>, <Row> and <Stack>, in any mix.\nExample: <Li key={x.id}>{x.name}</Li>",
    Link: "## View component Link\nLink href={chain}: a link; href is one chain or one http(s) string, required; its text is your words and {chain} slots.\nExample: <Link href={h.url}>{h.name}</Link>",
    Table: "## View component Table\nTable: columns and rows. Children: one Th per column (bare, or in a first Tr), then Tr, or a .map that returns Tr; a long table draws its first part and says \"n of N\".\nExample: <Table><Th>Name</Th><Th>Price</Th>{data.items.map(x => <Tr key={x.id}><Td>{x.name}</Td><Td>{x.price}</Td></Tr>)}</Table>",
    Th: "## View component Th\nTh: one column's name in a Table, in your words only, no {chain}.\nExample: <Th>Price</Th>",
    Tr: "## View component Tr\nTr: one row of a Table. Children: Td, one per column.\nExample: <Tr key={x.id}><Td>{x.name}</Td><Td>{x.price}</Td></Tr>",
    Td: "## View component Td\nTd: one cell of a Tr: your words, {chain} slots, <Link>, <Text>, <Row> and <Stack>, in any mix.\nExample: <Td>{x.price}</Td>",
};

test("ten sections, one per documented component, titled `View component <Name>`, in vocabulary order, each exactly as ruled", () => {
    assert.deepEqual([...VIEW_DOCUMENTED], ["Stack", "Row", "Text", "List", "Li", "Link", "Table", "Th", "Tr", "Td"]);
    const s = sections();
    assert.deepEqual(s.map((e) => e.name), VIEW_DOCUMENTED.map((n) => `View component ${n}`), "the titles stay stable: a rename needs a ruling");
    for (const e of s) {
        const n = e.name.slice("View component ".length);
        assert.equal(e.body, RULED[n], n);
        assert.equal(e.gloss, VIEW_COMPONENT_GLOSS);
        assert.equal(e.unlisted, true, "searchable, not listed in the default view");
        assert.ok(!/ {2}/.test(e.body), `${n}: a run of two spaces`);
    }
});

// --- every example compiles as served ---

/** The wrapper this row supplies for an example's free names (h, x); the bodies name none (the ruling, 2026-12-20). */
const WRAP = {
    Stack: (ex) => `({ data }) => ${ex}`,
    List: (ex) => `({ data }) => ${ex}`,
    Row: (ex) => `({ data }) => <Stack>{data.hotels.map(h => ${ex})}</Stack>`,
    Link: (ex) => `({ data }) => <Stack>{data.hotels.map(h => ${ex})}</Stack>`,
    Text: (ex) => `({ data }) => <Stack>{data.hotels.map(h => ${ex})}</Stack>`,
    Li: (ex) => `({ data }) => <List>{data.items.map(x => ${ex})}</List>`,
    Table: (ex) => `({ data }) => ${ex}`,
    Th: (ex) => `({ data }) => <Table>${ex}</Table>`,
    Tr: (ex) => `({ data }) => <Table><Th>Name</Th><Th>Price</Th>{data.items.map(x => ${ex})}</Table>`,
    Td: (ex) => `({ data }) => <Table><Th>Price</Th>{data.items.map(x => <Tr>${ex}</Tr>)}</Table>`,
};
const VALUE = { name: "Ambra", items: [{ id: 1, name: "a", price: 5 }, { id: 2, name: "b", price: null }], hotels: [{ name: "Ambra", price: 89, url: "https://example.com/a" }] };

test("every example compiles byte for byte as served, at level 1 and against a value of its shape", () => {
    for (const e of sections()) {
        const n = e.name.slice("View component ".length);
        const ex = e.body.split("\nExample: ")[1];
        assert.equal(ex, VIEW_COMPONENTS[n].example, "the example is served as written");
        const t = WRAP[n](ex);
        const l1 = checkTemplate(t);
        assert.deepEqual(l1.errors, [], `${n}: ${t}`);
        assert.deepEqual(checkAgainst(l1, VALUE).errors, [], `${n} against a value`);
    }
});

// --- every claim is what the compile answers, by enumeration ---

/** Which components a section says may stand inside its component: those its "Children:" list names, or the tags it
 *  names as `<X>`. Read from the served text, so a string and the compile cannot drift apart silently. */
function claimedChildren(n) {
    const doc = VIEW_COMPONENTS[n].doc;
    const list = doc.match(/Children: ([^;.]*)/)?.[1] ?? "";
    return VIEW_DOCUMENTED.filter((c) => new RegExp(`\\b${c}\\b`).test(list.replace(/, or a \.map.*$/, "")) || doc.includes(`<${c}>`));
}
/** A minimal well-formed element of each component, as a child. */
const CHILD = {
    Stack: "<Stack><Text>w</Text></Stack>", Row: "<Row><Text>w</Text></Row>", Text: "<Text>w</Text>",
    List: "<List><Li>w</Li></List>", Li: "<Li>w</Li>", Link: "<Link href={data.u}>w</Link>",
    Table: "<Table><Th>w</Th></Table>", Th: "<Th>w</Th>", Tr: "<Tr><Td>w</Td></Tr>", Td: "<Td>w</Td>",
};
const open = (p) => (p === "Link" ? "<Link href={data.u}>" : `<${p}>`);
/** The parent placed where it may stand itself (Li in a List, a table's parts under one header, every other in a Stack), holding `inner`. */
const PLACE = {
    Li: (x) => `<List><Li>${x}</Li></List>`,
    Table: (x) => `<Table><Th>h</Th>${x}</Table>`, Th: (x) => `<Table><Th>${x}</Th></Table>`,
    Tr: (x) => `<Table><Th>h</Th><Tr>${x}</Tr></Table>`, Td: (x) => `<Table><Th>h</Th><Tr><Td>${x}</Td></Tr></Table>`,
};
const place = (p, inner) => `({ data }) => ${PLACE[p] ? PLACE[p](inner) : `<Stack>${open(p)}${inner}</${p}></Stack>`}`;

test("for every (parent, child) pair of the ten components, the compile admits exactly the children its section names", () => {
    const wrong = [];
    for (const p of VIEW_DOCUMENTED) {
        const claimed = claimedChildren(p);
        for (const c of VIEW_DOCUMENTED) {
            const t = place(p, CHILD[c]);
            if (ok(t) !== claimed.includes(c)) wrong.push(`${c} in ${p}: section says ${claimed.includes(c) ? "admitted" : "refused"}, compile ${ok(t) ? "admits" : "refuses"}`);
        }
    }
    assert.deepEqual(wrong, []);
    assert.deepEqual(claimedChildren("Stack"), ["Stack", "Row", "Text", "List", "Link", "Table"]);
    assert.deepEqual(claimedChildren("Row"), ["Stack", "Row", "Text", "List", "Link", "Table"]);
    assert.deepEqual(claimedChildren("List"), ["Li"]);
    assert.deepEqual(claimedChildren("Text"), ["Link"]);
    assert.deepEqual(claimedChildren("Li"), ["Stack", "Row", "Text", "Link"]);
    assert.deepEqual(claimedChildren("Link"), []);
    assert.deepEqual(claimedChildren("Table"), ["Th", "Tr"]);
    assert.deepEqual(claimedChildren("Th"), []);
    assert.deepEqual(claimedChildren("Tr"), ["Td"]);
    assert.deepEqual(claimedChildren("Td"), ["Stack", "Row", "Text", "Link"]);
});

test("for every parent, a .map is admitted exactly where its section says `or a .map`, and refused where it does not", () => {
    for (const p of VIEW_DOCUMENTED) {
        const doc = VIEW_COMPONENTS[p].doc;
        const says = /or a \.map/.test(doc);
        const child = p === "List" ? "<Li key={x.id}>{x.name}</Li>" : p === "Table" ? "<Tr><Td>{x.name}</Td></Tr>" : "<Text>{x.name}</Text>";
        const t = place(p, `{data.items.map(x => ${child})}`);
        assert.equal(ok(t), says, `${p}: section says .map ${says ? "admitted" : "refused"}`);
    }
});

test("a Text slot draws a string, a number, a boolean or null; an object or an array is refused", () => {
    assert.match(VIEW_COMPONENTS.Text.doc, /each slot draws a string, a number, a boolean or null/);
    const l1 = checkTemplate("({ data }) => <Text>{data.v}</Text>");
    assert.deepEqual(l1.errors, []);
    for (const v of ["s", 0, 1.5, true, false, null]) assert.deepEqual(checkAgainst(l1, { v }).errors, [], JSON.stringify(v));
    for (const v of [{ a: 1 }, [1]]) assert.equal(checkAgainst(l1, { v }).errors.length, 1, JSON.stringify(v));
});

test("Link: href is one chain or one http(s) string, and required", () => {
    assert.match(VIEW_COMPONENTS.Link.doc, /href is one chain or one http\(s\) string, required/);
    const t = (a) => `({ data }) => <Stack><Link${a}>w</Link></Stack>`;
    assert.ok(ok(t(" href={data.u}")), "a chain");
    assert.ok(ok(t(' href="https://example.com/a"')), "an https string");
    assert.ok(ok(t(' href="http://example.com/a"')), "an http string");
    assert.ok(!ok(t("")), "required");
    for (const a of [' href="javascript:alert(1)"', ' href="/a"', " href={`https://x/${data.u}`}", ' href={"https://x/" + data.u}']) assert.ok(!ok(t(a)), a);
    const l1 = checkTemplate(t(" href={data.u}"));
    assert.deepEqual(checkAgainst(l1, { u: "https://example.com/a" }).errors, []);
    assert.equal(checkAgainst(l1, { u: "javascript:alert(1)" }).errors.length, 1, "a chain must hold an http(s) URL");
});

// --- served only to a run that has compile_view ---

test("without compile_view: no section, a search finds none, and the default view names none; with it, a search returns all ten", async () => {
    assert.deepEqual(viewComponentSections(WITHOUT), []);
    const t = docs();
    const none = await t.run({ search: "View component" }, ctx(WITHOUT));
    for (const n of VIEW_DOCUMENTED) assert.ok(!none.includes(`## View component ${n}`), n);
    const all = await t.run({ search: "View component" }, ctx(WITH));
    for (const n of VIEW_DOCUMENTED) assert.ok(all.includes(RULED[n]), n);
    for (const h of [WITH, WITHOUT]) assert.ok(!(await t.run({}, ctx(h))).includes("View component"), "never in the default view's list");
});

test("a search by one title returns that section; piped, it reads the section itself", async () => {
    const t = docs();
    const one = await t.run({ search: "View component Li" }, ctx(WITH));
    assert.ok(one.includes(RULED.Li), "the title finds its section (a search matches words as substrings, so others may come too)");
    const piped = await t.run({ search: "View component", pipe: "grep -n Example" }, ctx(WITH));
    for (const n of VIEW_DOCUMENTED) assert.ok(piped.includes(`Example: ${VIEW_COMPONENTS[n].example}`), n);
});

test("dedup: a second search in the same dig names the sections already sent; `fresh` sends them again", async () => {
    const t = docs(), c = ctx(WITH);
    await t.run({ search: "View component" }, c);
    const again = await t.run({ search: "View component" }, c);
    for (const n of VIEW_DOCUMENTED) {
        assert.ok(again.includes(`[View component ${n} already seen]`), n);
        assert.ok(!again.includes(RULED[n]), `${n} sent twice`);
    }
    const fresh = await t.run({ search: "View component", fresh: true }, c);
    for (const n of VIEW_DOCUMENTED) assert.ok(fresh.includes(RULED[n]), `${n} again by the same title`);
});

// --- compile_view's reference (B1, B2) ---

test("the reference points at the sections by the search they answer, and the cap it states is the constant's", async () => {
    const served = toolDetailsSection("compile_view", WITH);
    assert.ok(served.includes('each is described in agent_api_docs({ search: "View component" })'));
    assert.ok(served.includes(`At most ${VIEW_EMBEDS_PER_ANSWER} views draw in one answer.`));
    assert.ok(served.includes("href takes one chain or one http(s) string."));
    const all = await docs().run({ search: "View component" }, ctx(WITH));
    assert.equal(VIEW_DOCUMENTED.filter((n) => all.includes(`## View component ${n}`)).length, 10, "the search it names finds all ten");
});

// --- a tool asked for as a member: pointed at its own reference ---

test("MEMBERS REDIRECT: `members: [\"compile_view\"]` in a run that has it names the tool's reference; a tool the run lacks is still Not found", async () => {
    const t = docs();
    const held = await t.run({ members: ["compile_view"] }, ctx(WITH));
    assert.ok(held.includes('> compile_view is a tool, not an ml member: agent_api_docs({ tool: "compile_view" })'), held);
    assert.ok(!held.includes("Not found"), held);
    const lacking = await t.run({ members: ["compile_view"] }, ctx(WITHOUT));
    assert.match(lacking, /> Not found: compile_view\./);
    assert.ok(!lacking.includes("is a tool, not an ml member"));
    // Any tool of the run, by its name, with the name in both places; a real member beside it is still expanded.
    const both = await t.run({ members: ["agent_api_docs", "fetch"] }, ctx(WITH));
    assert.ok(both.includes('> agent_api_docs is a tool, not an ml member: agent_api_docs({ tool: "agent_api_docs" })'));
    assert.ok(both.includes("## `ml.fetch`"), "the member is expanded as before");
});

// --- Image: not in the language at this head ---

test("no model-read view text names Image or src: the reference, the Views section, its gloss, the ten sections, the tool's own texts", () => {
    const d = compileViewTool(defineTool);
    const texts = {
        reference: toolDetailsSection("compile_view", WITH), details: TOOL_DETAILS.compile_view, views: viewsSection(WITH), gloss: VIEWS_GLOSS,
        description: d.description, params: JSON.stringify(d.parameters), ...Object.fromEntries(sections().map((e) => [e.name, e.body])),
    };
    for (const [name, t] of Object.entries(texts)) {
        assert.ok(!/Image|<img|\bsrc\b/.test(t), `${name} names Image: ${JSON.stringify(t.match(/.{0,30}(Image|<img|\bsrc\b).{0,30}/)?.[0])}`);
    }
    assert.ok(!VIEW_DOCUMENTED.includes("Image"));
});
