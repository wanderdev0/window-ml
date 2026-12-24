// What a link's LABEL is, for every form markdown() draws as a link: `[…](https://…)`, `[…](msg:-N)`, `[…](window-ml:…)`, `[…](/files/…)`.
import { test } from "node:test";
import assert from "node:assert/strict";
const { markdown } = await import("../src/sidebar/format.ts");
const { parseFileLink } = await import("../src/sidebar/transcript/file-links.ts");

const OPTS = { math: true, addr: () => "tip", msg: () => true, file: parseFileLink };
/** Every form the renderer draws as a link: its target. A form added to markdown() is added here. */
const FORMS = { web: "https://example.com/a", msg: "msg:-1", address: "window-ml:settings", file: "/files/agent/a.csv" };
const each = Object.entries(FORMS);
/** The inner HTML of each link drawn (a web link is an `<a>`, ours are spans with the button role). */
const labels = (html) => [...html.matchAll(/<(a|span)\b[^>]*>([\s\S]*?)<\/\1>/g)].map((m) => m[2]);
const draw = (md, opts = OPTS) => markdown(md, opts);

// --- where a label starts ---

for (const [form, to] of each) {
    test(`${form}: text before an unclosed bracket never ends inside the link`, () => {
        for (const before of ["on [0, 1) TOK and ", "[note: TOK and ", "a [b [c TOK ", "on [0, 1) TOK, [1] and ", "`x` [0, 1) TOK "]) {
            assert.deepEqual(labels(draw(`${before}[docs](${to})`)), ["docs"], before);
            assert.deepEqual(labels(draw(`${before}[a [b] c](${to})`)), ["a [b] c"], `${before}, a label with brackets`);
            assert.ok(draw(`${before}[docs](${to})`).includes("TOK"), "the text before it is still drawn");
        }
    });
    test(`${form}: an unclosed bracket paragraphs back leaves the link alone`, () =>
        assert.deepEqual(labels(draw(`the set [0, 1) is open.\n\nMore.\n\nsee [docs](${to})`)), ["docs"]));
    test(`${form}: a label may hold one level of closed brackets`, () => {
        assert.deepEqual(labels(draw(`[a [b] c](${to})`)), ["a [b] c"]);
        assert.deepEqual(labels(draw(`[[1]](${to})`)), ["[1]"]);
        assert.deepEqual(labels(draw(`[a](${to}) and [b](${to})`)), ["a", "b"], "two links stay two");
    });
}

// --- what a label holds ---

test("a code span in a label is put back, never drawn as its placeholder", () => {
    assert.deepEqual(labels(draw("[see `foo` now](https://example.com/a)")), ["see <code>foo</code> now"]);
    assert.deepEqual(labels(draw("[see `foo` now](window-ml:settings)")), ["see <code>foo</code> now"]);
    assert.deepEqual(labels(draw("[see `foo` now](msg:-1)")), ["see foo now"], "a msg: label is plain text");
    assert.deepEqual(labels(draw("[see `a]` and `[b`](https://example.com/a)")), ["see <code>a]</code> and <code>[b</code>"], "its brackets do not count");
    assert.deepEqual(labels(draw("[`<img src=x>`](https://example.com/a)")), ["<code>&lt;img src=x&gt;</code>"], "still escaped");
    assert.ok(!draw("[see `foo`](https://example.com/a)", { links: false }).includes("@@IS"), "with links off");
    assert.ok(draw("[see `foo`](https://example.com/a)", { links: false }).includes("[see <code>foo</code>](https://example.com/a)"));
});

test("a code span in a label is not read as emphasis; the words around it are", () => {
    for (const to of [FORMS.web, FORMS.address])
        assert.deepEqual(labels(draw(`[\`*a*\` *b*](${to})`)), ["<code>*a*</code> <em>b</em>"], to);
});

test("text that looks like a placeholder and names none is drawn as written", () => {
    for (const [form, to] of each) assert.deepEqual(labels(draw(`[x @@IS9@@](${to})`)), ["x @@IS9@@"], form);
    assert.equal(draw("[x @@IS9@@](https://example.com/a)", { links: false }), "<p>[x @@IS9@@](https://example.com/a)</p>");
    assert.equal(draw("x @@IS9@@ y"), "<p>x @@IS9@@ y</p>");
});

test("a link written inside a label is that label's text, never an element inside the link", () => {
    for (const [, outer] of each) for (const [, inner] of each) {
        const html = draw(`[see [up](${inner}) now](${outer})`);
        assert.ok(!html.includes("@@IS"), html);
        for (const l of labels(html)) assert.ok(!/<(a|button|span)\b/.test(l), html);
    }
});

test("a line of brackets that close nothing is read in bounded time", () => {
    const t = performance.now();
    for (const md of ["[".repeat(4000), "[a".repeat(4000), "[a]".repeat(4000), "[" + "[a]".repeat(4000)]) draw(md);
    assert.ok(performance.now() - t < 4000);
});
