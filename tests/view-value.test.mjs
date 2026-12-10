// view-value.test.mjs — the view language's level 2: a template checked against the value it would draw
// (docs/spec/PROVENANCE_TEMPLATES.md, "Two levels", "Compile versus fallback", the red-team rows on own keys and the
// compile answer as an oracle). Each row states what resolves, what is ABSENT and what is an error, and that no error
// carries a value of the output.
import { test } from "node:test";
import assert from "node:assert/strict";

const { checkTemplate } = await import("../src/view/view-compile.ts");
const { checkAgainst } = await import("../src/view/view-value.ts");
const { VIEW_MAX_KEYS } = await import("../src/view/view-node.ts");

/** Level 1 then level 2. */
const check = (src, value) => checkAgainst(checkTemplate(src), value);
const T = (inner) => `({ data }) => <Text>${inner}</Text>`;
const ok = (src, value, why = src) => { const r = check(src, value); assert.deepEqual(r.errors, [], why); return r; };
const bad = (src, value, re, why = src) => {
    const r = check(src, value);
    const l2 = r.errors.filter(e => e.construct === "level-2");
    assert.ok(l2.some(e => re.test(e.text)), `${why}: expected ${re}, got ${JSON.stringify(r.errors)}`);
    assert.equal(r.requires, undefined);
    return r;
};

// --- chains resolve over own keys only ---

test("a required chain resolves; a missing key is an error listing the keys at that level", () => {
    ok(T("{data.a.b}"), { a: { b: "x" } });
    ok(T("{data.items[1]}"), { items: ["x", "y"] });
    ok(T(`{data["unit price"]}`), { "unit price": 3 });
    bad(T("{data.a.c}"), { a: { b: 1, d: 2 } }, /^data\.a has no key "c"; keys: b, d$/);
    bad(T("{data.items[2]}"), { items: [1, 2] }, /^data\.items has 2 items; data\.items\[2\] is past the end$/);
    bad(T("{data.a.b}"), { a: "x" }, /^data\.a is a string; it has no key "b"$/);
    bad(T("{data.a.b}"), { a: null }, /^data\.a is null; it has no key "b"$/);
    ok(T("{data.a[0]}"), { a: { 0: 1 } }, "an index on an object reads its own key \"0\", as TSX does");
    bad(T("{data.a[0]}"), { a: {} }, /^data\.a has no key "0"; no keys$/);
});

test("own keys only: __proto__, constructor and prototype are keys only where the JSON wrote them", () => {
    for (const k of ["__proto__", "constructor", "prototype", "toString", "hasOwnProperty"]) {
        bad(T(`{data["${k}"]}`), { a: 1 }, new RegExp(`^data has no key "${k}"; keys: a$`), k);
        bad(T(`{data.a["${k}"]}`), { a: {} }, /has no key/, `${k} under a nested object`);
    }
    bad(T("{data.__proto__}"), {}, /^data has no key "__proto__"; no keys$/);
    // JSON.parse makes "__proto__" an own key: then it is data like any other
    ok(T("{data.__proto__}"), JSON.parse('{"__proto__": "x"}'));
    ok(T("{data.constructor}"), JSON.parse('{"constructor": 1}'));
    // a value that is not JSON (a class instance) has no keys a view may read
    class Box { constructor() { this.a = 1; } }
    bad(T("{data.a}"), new Box(), /^data is a value that is not JSON/);
});

test("an array takes an index below its length and nothing else: .length is computation (slice 6)", () => {
    bad(T("{data.items.length}"), { items: [1, 2] }, /^data\.items\.length is not in the view language; it counts the items \(slice 6 draws it as COMPUTED\)$/);
    bad(T("{data.items.size}"), { items: [] }, /^data\.items is an array; it has no key "size"$/);
    bad(T("{data.s.length}"), { s: "abc" }, /^data\.s is a string; it has no key "length"$/);
});

// --- ABSENT: only through a link the template marks optional ---

test("ABSENT: a missing or null link before ?. resolves to ABSENT, never an error; a missing link elsewhere is one", () => {
    ok(T("{data.discount?.amount}"), {});
    ok(T("{data.discount?.amount}"), { discount: null });
    ok(T("{data.discount?.amount}"), { discount: { amount: 3 } });
    bad(T("{data.discount?.amount}"), { discount: {} }, /^data\.discount has no key "amount"/, "the link after ?. is required");
    ok(T("{data.items[3]?.name}"), { items: [] });
    bad(T("{data.a.b?.c}"), {}, /^data has no key "a"/, "only the link right before ?. may be missing");
});

// --- kinds: what each place needs ---

test("a slot draws a string, a number, a boolean or null; an object or an array is an error", () => {
    for (const v of ["s", 0, -1.5, true, false, null]) ok(T("{data.x}"), { x: v }, JSON.stringify(v));
    bad(T("{data.x}"), { x: { a: 1 } }, /^data\.x is an object; a slot draws a string, a number, a boolean or null$/);
    bad(T("{data.x}"), { x: [1] }, /^data\.x is an array; a slot draws/);
});

test(".map needs an array, and every item is checked; the error names the first item that fails", () => {
    const L = "({ data }) => <List>{data.items.map(item => <Li>{item.name}</Li>)}</List>";
    ok(L, { items: [{ name: "a" }, { name: "b" }] });
    ok(L, { items: [] });
    bad(L, { items: { name: "a" } }, /^data\.items is an object; \.map needs an array$/);
    bad(L, { items: [{ name: "a" }, { title: "b" }] }, /^item has no key "name"; keys: title \(in item 1 of data\.items\)$/);
    bad(L, { items: [{ name: "a" }, { name: { x: 1 } }] }, /^item\.name is an object; a slot draws .* \(in item 1 of data\.items\)$/);
    const N = "({ data }) => <Stack>{data.groups.map(g => <List>{g.xs.map(x => <Li>{x.v}</Li>)}</List>)}</Stack>";
    bad(N, { groups: [{ xs: [{ v: 1 }] }, { xs: [{ v: 2 }, {}] }] }, /^x has no key "v"; no keys \(in item 1 of g\.xs in item 1 of data\.groups\)$/);
});

test("href needs an http(s) URL string; src an http(s) URL or a data:image URL", () => {
    const L = '({ data }) => <Link href={data.u}>go</Link>';
    ok(L, { u: "https://a.example/x" });
    for (const u of ["javascript:alert(1)", "ftp://a.example", "/rel", "data:text/html,x"]) bad(L, { u }, /^data\.u is a string that is not an http\(s\) URL; href needs one$/, u);
    bad(L, { u: 3 }, /^data\.u is a number; href needs an http\(s\) URL$/);
    const I = '({ data }) => <Image src={data.p} alt="a" />';
    for (const p of ["https://a.example/p.png", "data:image/png;base64,AAAA", "data:image/svg+xml,<svg/>"]) ok(I, { p }, p);
    for (const p of ["javascript:x", "data:text/html,x", "file:///etc/passwd"]) bad(I, { p }, /neither an http\(s\) URL nor a data:image URL/, p);
});

test("an inline link's href is held to the same rule as a top-level Link's, and the outline names it inside its Text", () => {
    const L = "({ data }) => <Text>See <Link href={data.u}>{data.n}</Link> now</Text>";
    const r = ok(L, { u: "https://a.example/x", n: 2 });
    assert.equal(r.draws, "Text[lit, Link(data.u)[data.n], lit]");
    assert.equal(r.requires, "{ u: string, n: number }");
    for (const u of ["javascript:alert(1)", "data:text/html,x", "/rel"]) bad(L, { u, n: 1 }, /^data\.u is a string that is not an http\(s\) URL; href needs one$/, u);
});

// --- one round trip: level 1 and level 2 together ---

test("level 2 runs over the chains a refused template could read; both kinds of error come back in position order", () => {
    const r = check(`({ data }) => <Stack>\n<Text>{data.a.toFixed(2)}</Text>\n<Text>{data.zz}</Text>\n</Stack>`, { a: 1 });
    assert.deepEqual(r.errors.map(e => [e.line, e.construct]), [[2, "toFixed"], [3, "level-2"]]);
    // a receiver of a refused method still resolves: a missing one is reported too
    const q = check(T("{data.nope.toFixed(2)}"), {});
    assert.deepEqual(q.errors.map(e => e.construct).sort(), ["level-2", "toFixed"]);
    for (const e of [...r.errors, ...q.errors]) assert.ok(e.endLine >= e.line, "every error has a span");
});

test("the errors of both levels are sorted by position, not listed level by level", () => {
    // the level-2 error (line 2) stands before the level-1 error (line 3): concatenation order would list them reversed
    const r = check(`({ data }) => <Stack>\n<Text>{data.zz}</Text>\n<Text>{data.a.toFixed(2)}</Text>\n</Stack>`, { a: 1 });
    assert.deepEqual(r.errors.map(e => [e.line, e.construct]), [[2, "level-2"], [3, "toFixed"]]);
    // and within a line, by column
    const q = check(T("{data.zz}{data.a.toFixed(2)}{data.yy}"), { a: 1 });
    assert.deepEqual(q.errors.map(e => e.construct), ["level-2", "toFixed", "level-2"]);
});

test("no error is listed twice: each node a template names is checked once at each level", async () => {
    // every template the level-1 rows build, against values that fail many of their chains
    const { ACCEPTED } = await import("./fixtures/view/accepted.mjs");
    const templates = [
        ...ACCEPTED.map(a => a.template),
        T("{data.zz}{data.zz}"), T("{data.zz.toFixed(2)}"), T("{(data.zz).toFixed<number>(2)}"),
        "({ data }) => <Stack>{data.zz.map(i => <Text>{i.q}</Text>)}</Stack>",
        "({ data }) => <Stack>{data.zz?.map(i => <Text>{i}</Text>)}</Stack>",
        "({ data }) => <Text>a</Text>\n({ data }) => <Text>{data.zz}</Text>",
        "({ data }) => <Link href={data.zz}>{data.zz}</Link>",
        "({ data }) => <Text>{data.a < data.zz > (data.e)}</Text>",
    ];
    for (const src of templates) for (const v of [{}, { a: 1, zz: [{}] }, null, [1], "x"]) {
        const keys = check(src, v).errors.map(e => `${e.line}:${e.col}:${e.text}`);
        assert.equal(new Set(keys).size, keys.length, `${JSON.stringify(src)} against ${JSON.stringify(v)}`);
    }
});

// --- the success answer: the value's kinds and the counts ---

test("on success, requires prints the value's own kind at each leaf and draws the count of each iteration", () => {
    const src = "({ data }) => <Stack><Text>{data.region}</Text><List>{data.items.map(item => <Li>{item.sku} {item.price}</Li>)}</List></Stack>";
    const r = ok(src, { region: "EU", items: [{ sku: "a", price: 1 }, { sku: "b", price: "2" }, { sku: "c", price: 3 }] });
    assert.equal(r.requires, "{ region: string, items: { sku: string, price: number | string }[] }");
    assert.equal(r.draws, "Stack[Text[data.region]; List[Li per data.items (3): item.sku, lit, item.price]]");
    const n = ok("({ data }) => <Stack>{data.g.map(g => <List>{g.xs.map(x => <Li>{x}</Li>)}</List>)}</Stack>", { g: [{ xs: [1, 2] }, { xs: [3] }] });
    assert.equal(n.draws, "Stack[List per data.g (2): [Li per g.xs (3): x]]", "a nested iteration counts its items over every place");
    const a = ok(T("{data.d?.x}"), {});
    assert.equal(a.requires, "{ d?: { x: scalar } }", "a leaf the value never reached keeps the template-only kind");
});

// --- the compile answer as an oracle: shape, never a value ---

test("no error carries a value of the output: only kinds, key names (capped), counts and item positions", () => {
    const V = "SECRET-VALUE-7f3a";
    const value = { s: V, n: 9876543, o: { k: V }, a: [V, V], u: `https://${V}.example`, deep: { list: [{ x: V }] } };
    const templates = [
        T("{data.o}"), T("{data.a}"), T("{data.s.x}"), T("{data.n.x}"), T("{data.a[5]}"), T("{data.a.length}"),
        '({ data }) => <Link href={data.s}>a</Link>', '({ data }) => <Image src={data.s} alt="a" />',
        "({ data }) => <List>{data.s.map(x => <Li>{x}</Li>)}</List>",
        "({ data }) => <List>{data.deep.list.map(x => <Li>{x.y}</Li>)}</List>",
        T("{data.o.missing}"), T("{data.missing}"),
    ];
    for (const src of templates) {
        const r = check(src, value);
        assert.ok(r.errors.length > 0, src);
        for (const e of r.errors) {
            assert.ok(!e.text.includes(V) && !e.text.includes("9876543"), `${src}: a value leaked in "${e.text}"`);
            assert.ok(!/ {2}/.test(e.text), `${src}: no padding`);
        }
    }
});

test("a key list names at most VIEW_MAX_KEYS keys and counts the rest (at the bound and one past it)", () => {
    const obj = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, i]));
    const at = check(T("{data.zz}"), obj(VIEW_MAX_KEYS)).errors[0].text;
    assert.ok(!/more/.test(at) && at.includes(`k${VIEW_MAX_KEYS - 1}`), at);
    const past = check(T("{data.zz}"), obj(VIEW_MAX_KEYS + 3)).errors[0].text;
    assert.match(past, /, \+3 more$/);
    assert.ok(!past.includes(`k${VIEW_MAX_KEYS}`), "the keys past the cap are counted, not named");
});
