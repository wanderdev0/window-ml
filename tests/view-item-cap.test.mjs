// view-item-cap.test.mjs — the iteration cap: a `.map` walks and draws at most VIEW_MAX_ITEMS items in total over every
// place it iterates, in document order; the outline says "n of N" past it, "n of N+" when N is a lower bound; the
// drawn view says so in each place it cut or skipped; and level 2 checks exactly the items drawn
// (docs/spec/PROVENANCE_TEMPLATES.md, "Caps" and the red-team row "A huge array").
import { test } from "node:test";
import assert from "node:assert/strict";

const { checkTemplate } = await import("../src/view/view-compile.ts");
const { checkAgainst } = await import("../src/view/view-value.ts");
const { renderView } = await import("../src/view/view-render.ts");
const { countText } = await import("../src/view/view-outline.ts");
const { VIEW_MAX_ITEMS } = await import("../src/view/view-node.ts");
const { RENDER_TABLE_ROWS } = await import("../src/table/table-data.ts");

const CAP = VIEW_MAX_ITEMS;
const FLAT = "({ data }) => <Stack>{data.items.map(item => <Text>{item.sku}</Text>)}</Stack>";
const NESTED = "({ data }) => <Stack>{data.groups.map(g => <Stack>{g.items.map(x => <Text>{x.sku}</Text>)}</Stack>)}</Stack>";
const DEEP = "({ data }) => <Stack>{data.a.map(p => <Stack>{p.b.map(q => <Stack>{q.c.map(r => <Text>{r.v}</Text>)}</Stack>)}</Stack>)}</Stack>";

/** Level 1 and level 2 of an accepted template, and the drawn view. */
function run(tpl, value) {
    const l1 = checkTemplate(tpl);
    assert.deepEqual(l1.errors, [], `level 1 accepts: ${tpl}`);
    const l2 = checkAgainst(l1, value);
    return { l2, drawn: l2.errors.length ? null : renderView(l1.tree, value) };
}
const items = (n, f = (i) => ({ sku: i })) => Array.from({ length: n }, (_, i) => f(i));
const capped = (c) => c.cls === "capped";
const texts = (el) => el.children.filter((c) => !capped(c));

// --- the figure ---

test("the cap is RENDER_TABLE_ROWS, the rows of a value the panel draws for a person: 200", () => {
    assert.equal(CAP, RENDER_TABLE_ROWS);
    assert.equal(CAP, 200);
});

test("countText: the whole count alone, n of N past the cap, a + where N is a lower bound", () => {
    assert.equal(countText({ n: 3, of: 3, atLeast: false }), "3");
    assert.equal(countText({ n: 200, of: 50000, atLeast: false }), "200 of 50000");
    assert.equal(countText({ n: 200, of: 4100, atLeast: true }), "200 of 4100+");
    assert.equal(countText({ n: 0, of: 0, atLeast: false }), "0");
});

// --- one level, at the bound and one past ---

test(`${CAP} items draw whole: the count alone and no capped cell`, () => {
    const { l2, drawn } = run(FLAT, { items: items(CAP) });
    assert.match(l2.draws, new RegExp(`Text per data\\.items \\(${CAP}\\)`));
    assert.equal(texts(drawn).length, CAP);
    assert.equal(drawn.children.filter(capped).length, 0);
});

test(`${CAP + 1} items draw ${CAP} and say "${CAP} of ${CAP + 1}" in the outline and in the drawn view`, () => {
    const { l2, drawn } = run(FLAT, { items: items(CAP + 1) });
    assert.match(l2.draws, new RegExp(`Text per data\\.items \\(${CAP} of ${CAP + 1}\\)`));
    assert.equal(texts(drawn).length, CAP);
    assert.deepEqual(drawn.children.at(-1), { cls: "capped", chain: "data.items", drawn: CAP, of: CAP + 1 });
});

/** An array that counts EVERY property get the walk makes on it (`length` and symbols included), not only index reads. */
const counted = (arr, bump) => new Proxy(arr, { get(t, k, r) { bump(); return Reflect.get(t, k, r); } });

test("a top-level N is the array's true length: 50000 walks 200 items and says 200 of 50000, with the gets of 201", () => {
    const gets = (n) => {
        let g = 0;
        const l2 = checkAgainst(checkTemplate(FLAT), { items: counted(items(n), () => g++) });
        return { g, l2 };
    };
    const small = gets(CAP + 1), big = gets(50000);
    assert.match(big.l2.draws, /Text per data\.items \(200 of 50000\)/);
    // the walk's work does not grow with N: every get counted, 50000 costs what 201 costs
    assert.equal(big.g, small.g, `the walk made ${big.g} gets at 50000 against ${small.g} at ${CAP + 1}`);
    assert.ok(big.g <= 3 * CAP, `the walk made ${big.g} gets, past 3 x the cap`);
});

// --- level 2 checks exactly the items drawn ---

test("level 2 checks the items it draws: a wrong kind at the last drawn index is an error", () => {
    const v = { items: items(CAP + 5) };
    v.items[CAP - 1] = { sku: { not: "a scalar" } };
    const { l2 } = run(FLAT, v);
    assert.equal(l2.errors.length, 1);
    assert.match(l2.errors[0].text, new RegExp(`item ${CAP - 1} of data\\.items`));
});

test("level 2 does not check past what it draws: a wrong kind at the first undrawn index compiles, and is not drawn", () => {
    const v = { items: items(CAP + 5) };
    v.items[CAP] = { sku: { not: "a scalar" } };
    const { l2, drawn } = run(FLAT, v);
    assert.deepEqual(l2.errors, []);
    assert.equal(texts(drawn).length, CAP);
    assert.equal(texts(drawn).some((t) => JSON.stringify(t).includes("not")), false);
});

// --- nested: the cap is per node, spent in document order, and each place says what it did not draw ---

test("(a) the cap spent inside the first parent: a later parent with children shows a capped cell, never an empty list", () => {
    const v = { groups: [{ items: items(250) }, { items: items(3) }] };
    const { l2, drawn } = run(NESTED, v);
    // every parent was walked, so N is the true total and carries no +
    assert.match(l2.draws, /Text per g\.items \(200 of 253\)/);
    const [g0, g1] = drawn.children;
    assert.equal(texts(g0).length, 200);
    assert.deepEqual(g0.children.at(-1), { cls: "capped", chain: "g.items", drawn: 200, of: 250 });
    assert.deepEqual(g1.children, [{ cls: "capped", chain: "g.items", drawn: 0, of: 3 }]);
});

test("(a) under a capped parent N is a lower bound and the outline says n of N+", () => {
    const v = { groups: items(300, () => ({ items: items(1) })) };
    const { l2, drawn } = run(NESTED, v);
    assert.match(l2.draws, /Stack per data\.groups \(200 of 300\)/);
    assert.match(l2.draws, /Text per g\.items \(200 of 200\+\)/);
    assert.equal(drawn.children.filter((c) => !capped(c)).length, 200);
    assert.deepEqual(drawn.children.at(-1), { cls: "capped", chain: "data.groups", drawn: 200, of: 300 });
});

test("(b) a later parent that truly has no children draws empty, with no capped cell", () => {
    const v = { groups: [{ items: items(250) }, { items: [] }] };
    const { l2, drawn } = run(NESTED, v);
    assert.match(l2.draws, /Text per g\.items \(200 of 250\)/);
    assert.deepEqual(drawn.children[1].children, []);
});

test("(c) depth 3 over wide arrays: the walk binds at most the cap per node, by count", () => {
    let reads = 0;
    const wide = (n, f) => counted(items(n, f), () => reads++);
    const v = { a: wide(60, () => ({ b: wide(60, () => ({ c: wide(60, (i) => ({ v: i })) })) })) };
    const l1 = checkTemplate(DEEP);
    const l2 = checkAgainst(l1, v);
    assert.deepEqual(l2.errors, []);
    for (const c of l2.counts.values()) assert.ok(c.n <= CAP, `a node bound ${c.n} items`);
    assert.deepEqual([...l2.counts.values()].map((c) => c.n), [60, 200, 200]);
    // every get counted: at most 4 x the cap per node (one length per place, the loop's lengths, the items bound)
    assert.ok(reads <= 3 * 4 * CAP, `the walk made ${reads} gets for three nodes`);
    assert.match(l2.draws, /Stack per data\.a \(60\)/);
    assert.match(l2.draws, /Stack per p\.b \(200 of 3600\)/);
    assert.match(l2.draws, /Text per q\.c \(200 of 12000\+\)/);
});

test("(c) depth 3 past the cap at every level: the walk's gets do not grow with the width", () => {
    // one array per level shared by every item, so a width of 5000 is three arrays, not 5000 cubed objects
    const gets = (n) => {
        let g = 0;
        const c = counted(items(n, (i) => ({ v: i })), () => g++);
        const b = counted(items(n, () => ({ c })), () => g++);
        const l2 = checkAgainst(checkTemplate(DEEP), { a: counted(items(n, () => ({ b })), () => g++) });
        assert.deepEqual(l2.errors, []);
        return { g, l2 };
    };
    const at250 = gets(250), at5000 = gets(5000);
    assert.equal(at5000.g, at250.g, `the walk made ${at5000.g} gets at width 5000 against ${at250.g} at 250`);
    assert.ok(at5000.g <= 3 * 4 * CAP, `the walk made ${at5000.g} gets for three nodes`);
    assert.match(at5000.l2.draws, /Text per q\.c \(200 of 1000000\+\)/);
});

test("an array named from data inside an iteration draws the same items in every place", () => {
    const tpl = "({ data }) => <Stack>{data.rows.map(r => <Stack>{data.tags.map(t => <Text>{t.n}</Text>)}</Stack>)}</Stack>";
    const v = { rows: items(3), tags: items(250, (i) => ({ n: i })) };
    const { l2, drawn } = run(tpl, v);
    assert.match(l2.draws, /Text per data\.tags \(200 of 250\)/);
    for (const row of drawn.children) {
        assert.equal(texts(row).length, 200);
        assert.deepEqual(row.children.at(-1), { cls: "capped", chain: "data.tags", drawn: 200, of: 250 });
    }
});

test("one array object at two places is two places: level 2 checks exactly what renderView draws, and a later parent past the cap is not drawn unchecked", () => {
    // JSON.parse never shares an object, but a value from code may: groups [A, A, B] holds A twice
    const A = { items: items(150) };
    const B = { items: items(100) };
    B.items[0] = { sku: { not: "a scalar" } };
    const v = { groups: [A, A, B] };
    const { l2, drawn } = run(NESTED, v);
    assert.deepEqual(l2.errors, [], "B's items are past the node's cap: neither checked nor drawn");
    assert.match(l2.draws, /Text per g\.items \(200 of 400\)/);
    const [g0, g1, g2] = drawn.children;
    assert.equal(texts(g0).length, 150);
    assert.equal(g0.children.filter(capped).length, 0);
    assert.equal(texts(g1).length, 50, "the second place of A takes what the cap has left");
    assert.deepEqual(g1.children.at(-1), { cls: "capped", chain: "g.items", drawn: 50, of: 150 });
    assert.deepEqual(g2.children, [{ cls: "capped", chain: "g.items", drawn: 0, of: 100 }], "B is skipped, and says so");
});

test("a place is the whole path of bindings: item 0 of p.b under p#0 and under p#1 are two places, so the second spends the cap's remainder", () => {
    // reviews-3's value (comment 7866202432): level 2 checks 150 + 50 of the two c's, so c[60] of the second is never
    // checked; a place key without its outer place would give both q's one place and draw the second c whole
    const bad = items(150, (i) => ({ v: i }));
    bad[60] = { v: { not: "a scalar" } };
    const v = { a: [{ b: [{ c: items(150, (i) => ({ v: i })) }] }, { b: [{ c: bad }] }] };
    const { l2, drawn } = run(DEEP, v);
    assert.deepEqual(l2.errors, []);
    assert.match(l2.draws, /Text per q\.c \(200 of 300\)/);
    const second = drawn.children[1].children[0];
    assert.equal(second.children.filter((c) => !capped(c)).length, 50);
    assert.deepEqual(second.children.at(-1), { cls: "capped", chain: "q.c", drawn: 50, of: 150 });
});

// --- the upgrade: a view compiled before the cap, drawn by this code ---

test("upgrade: a run's view compiled before the cap (its answer said 50000) draws 200 and says 200 of 50000", () => {
    // what the old code wrote for this call, in the run log and both exports; the text stays as it was written
    const old = { template: FLAT, handle: "@tool:3c9e41a", answer: "compiled @view:5d1e0a2 for @tool:3c9e41a\nrequires { items: { sku: number }[] }\ndraws Stack[Text per data.items (50000): item.sku]" };
    const value = { items: items(50000) };
    const l1 = checkTemplate(old.template);
    const drawn = renderView(l1.tree, value);
    assert.equal(texts(drawn).length, 200);
    assert.deepEqual(drawn.children.at(-1), { cls: "capped", chain: "data.items", drawn: 200, of: 50000 });
    assert.match(checkAgainst(l1, value).draws, /\(200 of 50000\)/, "a new compile of the same call says the cap");
});

// --- the "+": printed exactly when N is a lower bound ---

test("the outline prints + exactly when an enclosing place was not fully visited, and never when every one was", () => {
    const g = (n, k) => ({ groups: items(n, () => ({ items: items(k) })) });
    const inner = (v) => /Text per g\.items \(([^)]*)\)/.exec(run(NESTED, v).l2.draws)[1];
    assert.equal(inner(g(CAP, 1)), `${CAP}`, "every parent visited, the cap not reached: the count alone");
    assert.equal(inner(g(2, CAP)), `${CAP} of ${2 * CAP}`, "every parent visited, the cap reached: exact, no +");
    assert.equal(inner(g(CAP + 1, 1)), `${CAP} of ${CAP}+`, "a parent past the outer cap was not visited: +");
    // a lower bound passes down: under an exact middle level whose own parent was capped, the leaf count is marked
    const deep = { a: items(CAP + 1, () => ({ b: items(1, () => ({ c: items(1, (i) => ({ v: i })) })) })) };
    const d = run(DEEP, deep).l2.draws;
    assert.match(d, new RegExp(`Stack per p\\.b \\(${CAP} of ${CAP}\\+\\)`));
    assert.match(d, new RegExp(`Text per q\\.c \\(${CAP} of ${CAP}\\+\\)`));
    const flat = run(FLAT, { items: items(CAP + 1) }).l2.draws;
    assert.equal(flat.includes("+"), false, "a top-level count is never a lower bound");
});

test("no outline count has a run of two spaces", () => {
    for (const v of [{ items: items(3) }, { items: items(CAP + 1) }]) assert.equal(/ {2}/.test(run(FLAT, v).l2.draws), false);
    assert.equal(/ {2}/.test(run(NESTED, { groups: items(CAP + 1, () => ({ items: items(1) })) }).l2.draws), false);
    for (const c of [{ n: 1, of: 1, atLeast: false }, { n: 2, of: 9, atLeast: false }, { n: 2, of: 9, atLeast: true }]) assert.equal(/ {2}/.test(countText(c)), false);
});
