// Which names of a paused call may show the value the code reported for them (src/ask-values.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { askValuesIn, askValuesOf, valueNamesIn, ASK_VALUES_MAX, ASK_VALUE_SENT_MAX } from "../src/ask-values.ts";

/** The names a one-line cell's asking call may show, the call being the `ml.…(…)` in it. */
const names = (code, call = "ml.fetch") => valueNamesIn(code, siteOf(code, call));
const siteOf = (code, call = "ml.fetch") => {
    const from = code.indexOf(call), line = code.slice(0, from).split("\n").length, col = from - (code.lastIndexOf("\n", from - 1) + 1);
    const lines = code.split("\n");
    return { line, col, endLine: lines.length, endCol: lines.at(-1).length };
};

// --- which names ---

test("the names the call uses, in the order it uses them, each once", () => {
    assert.deepEqual(names("ml.fetch(base + urls[i] + base)"), ["base", "urls", "i"]);
    assert.deepEqual(names("x = 1\nr = ml.fetch(\n    urls[i],\n    format=kinds[k])"), ["urls", "i", "kinds", "k"]);
});

test("only the root of a dotted name, never an attribute", () => {
    assert.deepEqual(names("ml.fetch(row.url + rows[i].href)"), ["row", "rows", "i"]);
});

test("the names inside an f-string's braces, and none of its text", () => {
    assert.deepEqual(names('ml.fetch(f"https://x.example/{i}/{{no}}/{rows[k].u!r:>{w}}")'), ["i", "rows", "k", "w"]);
    assert.deepEqual(names('ml.fetch("https://x.example/{i}" + s)'), ["s"]);
});

test("a name that is a whole argument is not one: the card shows that argument as a fact", () => {
    assert.deepEqual(names("ml.fetch(url)"), []);
    assert.deepEqual(names("ml.fetch( url , format=kind)"), []);
    assert.deepEqual(names("ml.fetch(url, format=kinds[url])"), ["kinds"]);
    assert.deepEqual(names("ml.sh.run(cmd, cwd=dirs[i])", "ml.sh.run"), ["dirs", "i"]);
});

test("keywords, constants, numbers, keyword arguments' names and ml itself are not names", () => {
    assert.deepEqual(names("ml.fetch(a if b else None, format=pick(x=c, y=True) or 0x1F or 1e5 or ml.current)"), ["a", "b", "pick", "c"]);
});

test("a span that is not a call the code tokenizes gives none", () => {
    assert.deepEqual(valueNamesIn("ml.fetch(urls[i]", { line: 1, col: 0, endLine: 1, endCol: 16 }), []);
    assert.deepEqual(valueNamesIn("ml.fetch('", { line: 1, col: 0, endLine: 1, endCol: 10 }), []);
});

test("a quoted key inside an f-string's braces is not a name", () => {
    for (const code of [`ml.fetch(f"https://x/{d['k']}/{i}")`, `ml.fetch(f'https://x/{d["k"]}/{i}')`]) assert.deepEqual(valueNamesIn(code, siteOf(code)), ["d", "i"]);
});

// --- what the sandbox sent ---

test("what arrives is a list of plain name and text pairs, or nothing", () => {
    assert.deepEqual(askValuesOf([{ name: "i", text: "3", more: 1 }]), [{ name: "i", text: "3" }]);
    for (const bad of [undefined, null, 5, "i", {}, [5], [{ name: 5, text: "3" }], [{ name: "i", text: 3 }], [{ name: "i" }], [{ name: "a.b", text: "3" }], [{ name: "", text: "3" }], [{ name: "i ", text: "3" }],
        [{ name: "a".repeat(65), text: "3" }], [{ name: "i", text: "x".repeat(ASK_VALUE_SENT_MAX + 1) }], Array.from({ length: 65 }, (_, k) => ({ name: `n${k}`, text: "1" }))]) assert.equal(askValuesOf(bad), undefined, JSON.stringify(bad)?.slice(0, 60));
    assert.equal(askValuesOf([{ name: "i", text: "x".repeat(ASK_VALUE_SENT_MAX) }])[0].text.length, ASK_VALUE_SENT_MAX);
});

test("a value is kept only for a name the call uses, in the call's order, the first one sent", () => {
    const code = "ml.fetch(urls[i])";
    assert.deepEqual(askValuesIn(code, siteOf(code), [{ name: "i", text: "3" }, { name: "host", text: "'x'" }, { name: "urls", text: "[…]" }, { name: "i", text: "4" }]), [{ name: "urls", text: "[…]" }, { name: "i", text: "3" }]);
});

test("at most six values, and none without a place, a code or a value", () => {
    const all = "abcdefgh".split(""), code = `ml.fetch(${all.join(" + ")})`, sent = all.map((name) => ({ name, text: "1" }));
    assert.equal(ASK_VALUES_MAX, 6);
    assert.deepEqual(askValuesIn(code, siteOf(code), sent).map((v) => v.name), all.slice(0, 6));
    assert.equal(askValuesIn(code, undefined, sent), undefined);
    assert.equal(askValuesIn(undefined, siteOf(code), sent), undefined);
    assert.equal(askValuesIn(code, siteOf(code), undefined), undefined);
    assert.equal(askValuesIn(code, siteOf(code), []), undefined);
});

// --- a simple subscript of a name ---

/** What the ask keeps when the sandbox sent a value for each of these names. */
const kept = (code, ...sent) => (askValuesIn(code, siteOf(code), sent.map((name) => ({ name, text: "1" }))) ?? []).map((v) => v.name);

test("a subscript comes before the names and its container is left out; with no value for it the names stand as before", () => {
    const code = `ml.fetch(f"x/{urls[i]}", host)`, plain = "ml.fetch(urls[i] + j)";
    assert.deepEqual(kept(code, "i", "urls", "urls[i]"), ["urls[i]", "i"]);
    assert.deepEqual(kept(plain, "j", "i", "urls", "urls[i]"), ["urls[i]", "i", "j"]);
    assert.deepEqual(kept(plain, "j", "i", "urls"), ["urls", "i", "j"]);
    assert.deepEqual(kept("ml.fetch(len(a), a[0])", "a", "a[0]"), ["a[0]"], "wherever the container stands");
    assert.deepEqual(kept("ml.fetch(a, a[0])", "a", "a[0]"), ["a[0]"], "also where the container is a whole argument itself");
});

test("an index is a bare name, a whole number or a plain quoted key, three steps at the most, in the code and in an f-string", () => {
    for (const ref of ["a[i]", "a[-1]", `a["k"]`, "a['k v']", "a[0][i]['k']"]) {
        assert.deepEqual(kept(`ml.fetch(${ref})`, ref), [ref]);
        assert.deepEqual(kept(`ml.fetch(x, ${ref}.y)`, ref), [ref], "an attribute of the element");
        assert.deepEqual(kept(ref.includes('"') ? `ml.fetch(f'{${ref}}/x')` : `ml.fetch(f"{${ref}!r}/x")`, ref), [ref], "in an f-string");
    }
    for (const [code, ref] of [["ml.fetch(a[0][0][0][0])", "a[0][0][0]"], ["ml.fetch(f'{a[0][0][0][0]}')", "a[0][0][0]"], ["ml.fetch(a[i + 1])", "a[i]"], ["ml.fetch(a[1:2])", "a[1]"], ["ml.fetch(a[0][i + 1])", "a[0]"],
        ["ml.fetch(o.a[0])", "a[0]"], ["ml.fetch(o.a[0])", "o[0]"], ["ml.fetch(a[True])", "a[True]"], ["ml.fetch('a[0]')", "a[0]"], ["ml.fetch(f'a[0]{x}')", "a[0]"], ["ml.fetch(a, [0])", "a[0]"]]) assert.deepEqual(kept(code, ref), [], code);
});

test("a value's name is a name with simple subscripts, and nothing else", () => {
    for (const good of ["a[0]", "a[i][-2]", `a["k"]`, "a['é']"]) assert.equal(askValuesOf([{ name: good, text: "1" }])?.length, 1, good);
    for (const bad of ["a[]", "a[0", "a[0]]", "a[0].b", "a[i+1]", "a[0][0][0][0]", `a["k']`, `a["\\n"]`, `a["<b>"]`, "a[ 0]", `a["${"k".repeat(41)}"]`]) assert.equal(askValuesOf([{ name: bad, text: "1" }]), undefined, bad);
});
