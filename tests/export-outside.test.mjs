"use strict";
// What an export writes that came from outside (a page, a tool, a server, a file name) is text: it makes no markup in the
// Markdown file, read by a CommonMark parser, nor in the print document. docs/dev/export.md, "Text from outside".
import { test } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";
import { Marked } from "marked";
import { sameNode } from "./same-node.mjs";
import { NO_GFM, readAsGitHub } from "./gfm-reader.mjs";
import "./stub-css.mjs";   // export.ts imports a bundled .css: stub it before the import below
const { serializeSession, sessionToHtml } = await import("../src/sidebar/export/export.ts");
const { serializeSessionJson } = await import("../src/sidebar/export/export-json.ts");
const { markdown } = await import("../src/sidebar/format.ts");
const { codeSpan, standsInSentence, withoutTags } = await import("../src/sidebar/export/export-text.ts");
const ts = (await import("@ts-morph/common")).ts;
import { readFileSync, readdirSync } from "node:fs";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
/** One text holding every kind of markup, each piece reading exactly "evil" where a parser took it as markup. */
const T = "OUTSIDE <b data-evil>x</b> [evil](/evil) ![evil](/evil.png) **evil** _evil_ `evil` ~~evil~~\n\n# evil\n\n- evil\n\n<!-- evil";

const parse = (md) => new JSDOM(new Marked().parse(md)).window.document;
/** Every piece of markup in `doc` that the outside text made, as `tag`. */
function madeBy(doc) {
    const out = [...doc.querySelectorAll("[data-evil], a[href*='/evil'], img[src*='/evil']")].map((e) => e.localName);
    for (const e of doc.querySelectorAll("strong, em, code, del, li, h1, h2, h3, h4, h5, h6")) if (e.textContent.trim() === "evil") out.push(e.localName);
    const walk = doc.createTreeWalker(doc, 128 /* comments */);
    while (walk.nextNode()) out.push("comment");
    return [...new Set(out)].sort();
}

const run = (over = {}) => ({ hash: "abc", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 9, status: "ok", turns: [], task: "t", steps: [], answers: [], summary: "done", ...over });
const step = (over, more = {}) => run({ steps: [{ step: 1, seq: 1, ts: 1, tool: "exec", arguments: { n: 1 }, result: "0", ...over }], ...more });
const chat = (turn = {}, over = {}) => ({ hash: "chat1", model: "m", tag: "session", createdTs: 1, lastTs: 9, status: "ok", config: {}, turns: [{ id: "c-1", ts: 2, user: "Q", assistant: "A", status: "ok", model: "m", ...turn }], ...over });
const ask = (over) => ({ id: "a1", kind: "sh", facts: { argv: ["ls"] }, state: "allowed", raisedAt: 1000, answeredAt: 2000, ...over });
const element = { context: [{ kind: "element", element: { role: "button", selector: T, text: "x" } }] };
const locate = (over = {}, sub = {}) => step({ renderOut: { type: "locate", mode: "grid", model: "v", picked: "p", pickedBy: "model", substeps: [{ label: "l", ...sub }], ...over } });
const pin = (table) => step({ tool: "python_exec", renderIn: { type: "python-in", code: "1", mode: "script", tables: [table] } });
const cite = (label, renderOut) => run({ summary: `see ![${label}](@tool:abc1234:out)`, steps: [{ step: 1, seq: 1, tool: "exec", token: "abc1234", arguments: {}, result: "r", renderOut }] });

/** Each place an export writes text from outside, as a session holding that text there and nowhere else. */
const PLACES = {
    "the run's model, in the title": run({ model: T }),
    "an attached element's selector": run({ taskDisplay: { typed: "t", ...element } }),
    "an attached element's text": run({ taskDisplay: { typed: "t", context: [{ kind: "element", element: { role: "button", selector: "#a", text: T.replace(/\n+/g, " ") } }] } }),
    "an attachment on a follow-up": run({ says: [{ text: "x", ts: 3, atStep: 0, display: { typed: "x", ...element } }] }),
    "the origin that offered tools": run({ pageTools: { origin: T, tools: [] } }),
    "a tool's name, in the step's heading": step({ tool: T }),
    "a call's title": step({ arguments: { title: T } }),
    "an ask's command": step({ asks: [ask({ facts: { argv: ["echo", T] } })] }),
    "an ask's note": step({ asks: [ask({ state: "denied", note: T })] }),
    "an ask's kind": step({ asks: [ask({ kind: T })] }),
    "a server ask's error": step({ asks: [ask({ kind: "server", facts: { bundle: "s", fn: "f", args: {}, card: { type: "action", verb: "Send", input: "q", target: "to s" } }, outcome: { server: { ms: 1, error: T } } })] }),
    "a put's path": step({ asks: [ask({ kind: "put", facts: { path: T }, outcome: { put: { path: T, size: 1 } } })] }),
    "a task ask": run({ taskAsks: [{ ...ask({ state: "denied", note: T, facts: { argv: [T] } }), task: { id: "t1", step: 1 } }] }),
    "a call that ran without asking": step({ shCalls: [{ program: "rg", durationMs: 1, unasked: { by: "policy", policy: T, argv: ["rg", T], hiddenSecrets: [T], outcome: { ran: "host-sandbox", envelope: null, protectedChanged: [] } } }] }),
    "a call a policy refused": step({ shRefused: [{ call: "ml.sh", argv: ["rm", T], policy: T, at: 1 }] }),
    "a call allowed, then refused by a policy": step({ asks: [ask({ id: "zz", state: "allowed" })], shRefused: [{ call: "ml.sh", argv: ["rm"], policy: T, at: 1, ask: "zz" }] }),
    "a cell's facts": step({ cell: { lang: "js", ran: "inside", realm: "worker", why: { kind: "name", name: T } } }),
    "an input table's name": pin({ name: T, source: { kind: "page", label: "p" }, columns: ["a"], rows: [[1]] }),
    "an input table's source, unread": pin({ name: "df", source: { kind: "fetch", label: T } }),
    "a loaded package": step({ renderIn: { type: "packages", request: { name: "p" }, verdict: { ok: true, files: [], totalBytes: 1, loaded: [T] } } }),
    "a refused package": step({ renderIn: { type: "packages", request: { name: T }, verdict: { ok: false, reason: "no", at: T } } }),
    "an argument issue": step({ argIssues: [T] }),
    "a returned image's label": step({ renderOut: { type: "image", src: PNG, label: T } }),
    "an image that does not decode": step({ renderOut: { type: "image", src: "nope", label: T } }),
    "a locate's model": locate({ model: T }),
    "a locate's pick": locate({ picked: T }),
    "a locate substep's label": locate({}, { label: T }),
    "a locate substep's note": locate({}, { note: T }),
    "a locate substep's short output": locate({}, { output: "OUTSIDE <b data-evil>x</b> **evil**" }),
    "a look's prompt": step({ renderOut: { type: "look", image: PNG, prompt: T } }),
    "a look's output": step({ renderOut: { type: "look", image: PNG, output: T } }),
    "a look's model": step({ renderOut: { type: "look", image: PNG, model: T } }),
    "a returned table's column": step({ renderOut: { type: "python-out", df: { columns: [T], rows: [[1]] } } }),
    "a returned table's cell": step({ renderOut: { type: "python-out", df: { columns: ["a"], rows: [[T]] } } }),
    "a feedback's reason": step({ feedback: { via: "text", reason: T } }),
    "a feedback's prompt": step({ feedback: { via: "text", reason: "r", prompt: T } }),
    "the address a navigate reached": step({ tool: "navigate", arguments: { url: T } }),
    "the address a resume left": run({ resumes: [{ id: "r1", ts: 5, url: T, fromUrl: T, afterMs: 1, dropped: ["d"] }] }),
    "what a resume lost and kept": run({ resumes: [{ id: "r1", ts: 5, url: "u", afterMs: 1, dropped: [T], kept: [T] }] }),
    "a note on a run": run({ notes: [{ text: T, ts: 5, atStep: 0 }] }),
    "a note on a chat": chat({}, { notes: [{ text: T, ts: 5, atStep: 0, atTurn: 1 }] }),
    "a run's error": run({ answers: [{ text: "", error: T, ts: 5, atStep: 0, status: "err" }] }),
    "a citation's caption": cite("OUTSIDE <b data-evil>x</b> **evil**", { type: "code", text: "1" }),
    "a cited cell's error": cite("n", { type: "exec-out", error: T }),
    "a chat's title": chat({}, { title: T }),
    "a chat's model": chat({ model: T }),
    "a chat turn's error": chat({ status: "err", error: T }),
    "a chat step's tool name": chat({}, { steps: [{ step: 1, seq: 1, turn: "c-1", tool: T, arguments: {}, result: "r" }] }),
    "a file attached to a chat turn with nothing typed": chat({ display: { context: [{ kind: "file", file: { name: T, bytes: 1, lines: 1, type: "text/plain" } }] } }),
    "an attached element's role, with nothing typed": chat({ display: { context: [{ kind: "element", element: { role: T, selector: "#a", text: "x" } }] } }),
    "an attachment on a chat turn": chat({ display: { typed: "x", ...element } }),
};

// --- each place an export writes text from outside ---

for (const [place, s] of Object.entries(PLACES)) {
    test(`text from outside makes no markup in the Markdown export: ${place}`, () => {
        const { md } = serializeSession(s);
        assert.match(md, /OUTSIDE/, "control: the text is in the export");
        assert.deepEqual(madeBy(parse(md)), []);
    });
    test(`text from outside makes no markup in the print document: ${place}`, () => {
        const doc = new JSDOM(sessionToHtml(s, "run")).window.document;
        assert.match(doc.body.textContent + [...doc.images].map((i) => i.alt).join(), /OUTSIDE/, "control: the text is in the document");
        assert.deepEqual(madeBy(doc), []);
    });
}

test("control: the same text in an answer is Markdown, so the check sees markup where there is some", () => {
    const made = madeBy(parse(serializeSession(run({ summary: T })).md));
    for (const tag of ["a", "strong", "em", "h1"]) assert.ok(made.includes(tag), `${tag} in ${made}`);
});

// --- a line reads as the text it was given ---

test("a line of an export reads, once parsed, as the text it was given, and a file name is written as it is", () => {
    for (const said of ["a_b_c.py", "_private_ and __init__", "2 * 3 * 4", "C:\\dir\\*.txt", "a\\", "[x] done ![y]", "AT&T &amp; &lt;b&gt;", "~~gone~~ ~30", "a | b", "use `x`", "C# and F#", "<b>"]) {
        const { md } = serializeSession(step({ argIssues: [said] }));
        const note = [...parse(md).querySelectorAll("blockquote")].at(-1);
        assert.equal(note.textContent.trim(), `⚠ arg issues: ${said}`);
    }
    const { md } = serializeSession(step({ feedback: { via: "text", reason: "a_b_c.py" } }));
    assert.ok(md.includes("(a_b_c.py)"), "no backslash inside a word");
    sameNode(parse(serializeSession(step({ argIssues: ["a_b_c.py"] })).md).querySelector("blockquote em"), null);
});

test("a line break in a line of an export is shown as its code point, and a task of several lines is there whole", () => {
    const { md } = serializeSession(run({ task: "one\ntwo" }));
    assert.match(md, /- \*\*Task:\*\* one⟨U\+000A⟩two\n/);
    assert.match(md, /Task · raw \(as the model got it\)<\/summary>\n\n```\none\ntwo\n```/);
});

test("a table cell holding a backslash before a pipe stays one cell", () => {
    const { md } = serializeSession(step({ renderOut: { type: "python-out", df: { columns: ["a", "b"], rows: [["x\\|y", "z"]] } } }));
    assert.deepEqual([...parse(md).querySelectorAll("td")].map((c) => c.textContent), ["x\\|y", "z"]);
});

test("a code block's language is one word: nothing in it ends the fence's line", () => {
    const { md } = serializeSession(step({ renderIn: { type: "code", text: "CODE", lang: "js\n```\n\n# evil\n\n" } }));
    assert.deepEqual(madeBy(parse(md)), []);
    assert.match(md, /```js#evil\nCODE\n```/);
});

// --- what is Markdown: the model's answer, its thought and its reasoning, the person's own words ---

test("an answer's raw view is a code block, byte for byte, whatever fences it holds", () => {
    const said = "see ![x](@tool:abc1234:out)\n\n`````\na\n`````\n\n~~~~~\nb\n~~~~~\n\n</details> <b data-evil>x</b>";
    const doc = parse(serializeSession(run({ summary: said, steps: [{ step: 1, seq: 1, tool: "exec", token: "abc1234", arguments: {}, result: "1" }] })).md);
    assert.ok([...doc.querySelectorAll("pre code")].some((c) => c.textContent === `${said}\n`));
    sameNode(doc.querySelector("[data-evil]"), null);
});

test("an answer keeps its Markdown and its code, and its HTML tags are text; its headings are its own, a stated limit", () => {
    const said = "## Step 9\n\n**bold** <b data-evil>x</b> and `<i>` <https://a.example/>\n\n```html\n<p data-x>\n```\n\n<!-- c -->";
    const { md } = serializeSession(run({ summary: said })), doc = parse(md);
    sameNode(doc.querySelector("[data-evil]"), null);
    assert.ok(md.includes("```html\n<p data-x>\n```") && md.includes("`<i>`"), "code is byte for byte");
    assert.ok([...doc.querySelectorAll("strong")].some((e) => e.textContent === "bold"));
    assert.equal(doc.querySelector("a").getAttribute("href"), "https://a.example/");
    assert.ok([...doc.querySelectorAll("h2")].some((h) => h.textContent === "Step 9"), "the limit: an answer's heading is a heading of the file");
    assert.match(doc.body.textContent, /<!-- c -->/);
});

/** A result that would be markup, and the citation that puts it in an answer. */
const V = "**evil** <b data-evil>", CITED = "![](@tool:abc1234:out)";
/** Pieces of Markdown that readers put together in different ways. */
const PIECES = ["`", "``", "```", "~~~", "~~~~", "\n", "\n\n", "\n   ", "\n    ", "\n- ", "\n> ", "\n# ", "|", "\n|---|---|\n", "\n:-:\n", "\\", "x", " ", "\t", "\r", "\r\n", "\n1. ",
    "[a](", ")", "](", " \"", "https://x.example/", "www.x.example/", "<https://a.example/", ">", "[a](https://x.example/b)", "\\[a](/b)", "- ```", "1. ```js\n   ", "\n    ~~~\n    ", "\n```\n", "\n  ```\n", "\n```js\n",
    "|a|b|\n|---|---|\n|", "[r]:", "][", "$", "$$", "\\(", "\\[", "\u00a0", "\u2003", "\f", "é", "𝑥", "e\u0301", "＿"];
const SEED = 7;   // the same arrangements every run; change it to try others
/** Arrangements of the pieces: `make(least, most)` joins that many. */
function arranger(pieces) {
    let seed = SEED;
    const next = (n) => (seed = (seed * 48271) % 2147483647) % n;
    return { next, make: (least, most) => Array.from({ length: least + next(most - least + 1) }, () => pieces[next(pieces.length)]).join("") };
}

const TAIL = `\n\nEND\n\n\`\`\`\n${V}\n\`\`\`\n`;
/** Arrangements of the model's words, each as the Markdown file writes it, with a code block after it. */
function wordsArranged(count) {
    const { make, next } = arranger([...PIECES, "<b data-evil>"]);
    return Array.from({ length: count }, () => { const said = make(2, 13) + (next(2) ? "<b data-evil>" : "`<b data-evil>`"); return { said, md: withoutTags(said) + TAIL }; });
}
/** Whether a reader made a tag of the words, or took the code block after them for something else. */
const letThrough = (html) => /<b data-evil>/.test(html) || !html.includes("<pre><code>**evil** &lt;b data-evil&gt;\n</code>");

test("no arrangement of fences, code spans, links, addresses, lists, quotes and tables lets a tag of the model's words through, or a code block of theirs run on", () => {
    const bad = wordsArranged(20000).filter(({ md }) => letThrough(new Marked().parse(md)));
    assert.deepEqual(bad.slice(0, 5).map((x) => x.said), [], `seed ${SEED}`);
});

test("the same arrangements, read by GitHub's reader", { skip: NO_GFM }, () => {
    const all = wordsArranged(20000), html = readAsGitHub(all.map((x) => x.md));
    assert.ok(readAsGitHub(["<b data-evil>" + TAIL]).every(letThrough), "control: a tag as it is gets through");
    assert.deepEqual(all.filter((_, i) => letThrough(html[i])).slice(0, 5).map((x) => x.said), [], `seed ${SEED}`);
});

/** Values that stand in the sentence, by what a reader could take each for. */
const PLAIN = ["42", "-5", "+3.14", "1,234.5", "50%", "12:30:45", "2026-12-26", "a_b_c.py", "read-only", "done. ok", "Total: 5, of 7", "ok", "1.5 kg", "naïve", "é", "𝑥 1", "x_1"];
/** Values that do not, each with something a reader could act on. */
const NOT_PLAIN = [V, "**x**", "a|b", "a`b", "a$b", "$x$", "\\(x\\)", "a\\", "<b>", "[x]", "a[0]", "{\"a\":1}", "(x)", "a/b", "https://x.example", "www.x.example", "see www.x.example", "WWW.x.example", "a--b", "a__b", "é_a", "a_é", "𝑥_a", "x_𝑥b", "²_a", "nullwww.x", "done.", "-x", "a@b.example", "#1", "> x", "- x", "+ x", "* x", "1. x", "1.", "---", ":-:", "_x_", "__x__", "~x~", "&lt;", "x!", "a=b", "a  b", " a", "a ", "a\nb", "a\tb", "a\rb", "http:x", "@@IS0@@", ":smile:", ""];

/** Whether a page has a value as a code span in a line of words. */
const inSentence = (doc, value) => [...doc.querySelectorAll("code")].some((c) => !c.closest("pre") && c.textContent === value);

test("a plain value stands in the sentence, and any other is a code block of its own, in both exports", () => {
    for (const value of PLAIN) {
        assert.ok(standsInSentence(value), value);
        assert.ok(serializeSession(citing(`it is ${CITED} now`, value)).md.includes(`\nit is \`${value}\` now\n`), value);
    }
    for (const value of NOT_PLAIN) {
        assert.ok(!standsInSentence(value), JSON.stringify(value));
        const s = citing(`it is ${CITED} now`, value), { md } = serializeSession(s);
        assert.ok(md.includes(`\nit is \n\n${"`".repeat(3)}\n${value}\n${"`".repeat(3)}\n\n now\n`), JSON.stringify(value));
        const doc = new JSDOM(sessionToHtml(s, "run")).window.document;
        assert.ok([...doc.querySelectorAll("pre.code")].some((c) => c.textContent === value.replace(/\r/g, "\n")), `print: ${JSON.stringify(value)}`);
        assert.ok(!inSentence(doc, value), `print: ${JSON.stringify(value)}`);
    }
});

/** The code a formula's source stands in where it is not typeset: with text alone in it, it is the formula, as KaTeX's spans are. */
const SOURCE = /<pre class="code tex-source"><code class="hljs">[^<]*<\/code><\/pre>|<code class="tex-source">[^<]*<\/code>/g;
/** The markup of a page, as the names of its tags in order. */
const markupOf = (html) => (html.replace(SOURCE, "").match(/<\/?(?:a|strong|em|del|h\d|li|ul|ol|table|t[hdr]|thead|tbody|blockquote|hr|img|code|pre|p|input|sup|section)\b/g) || []).join("");
/** Arrangements around a plain value, with its code span whole, broken (its backticks are text), and gone. */
function citesArranged(count) {
    const { make, next } = arranger(PIECES);
    return Array.from({ length: count }, () => {
        const before = make(1, 12), after = make(1, 8), value = PLAIN[next(PLAIN.length)];
        return { parts: [before, value, after], value, forms: (v) => [before + codeSpan(v) + after, `${before}\\\`${v}\\\`${after}`, `${before} ${v} ${after}`] };
    });
}
/** A value's words, each as a plain word of its length that no reader acts on (`marked` ends a list by a line's length too). */
const neutral = (value) => value.replace(/\S/g, "z");
/** A formula of the model's own around the value that does not parse, with it or with the plain word: shown as it is written. */
const UNDRAWN = /class="(?:code )?tex-source"/;
/** The arrangements where the value makes markup that neutral words in its place do not, as `read` reads them. */
function valueMakes(all, read) {
    const docs = all.flatMap((x) => [...x.forms(x.value), ...x.forms(neutral(x.value))]), html = read(docs), bad = [];
    all.forEach((x, i) => { for (let f = 0; f < 3; f++) if (!UNDRAWN.test(html[i * 6 + f] + html[i * 6 + 3 + f]) && markupOf(html[i * 6 + f]) !== markupOf(html[i * 6 + 3 + f])) bad.push([["whole", "broken", "gone"][f], ...x.parts]); });
    return bad.slice(0, 5);
}

/** Words as the print document draws them; KaTeX's warnings about a formula made of scraps are not this test's. */
function printed(words) {
    const { warn } = console;
    console.warn = () => {};
    try { return markdown(words, { math: true }); } finally { console.warn = warn; }
}

test("no arrangement around a plain value makes markup of it, with its code span whole, broken or gone", () => {
    const all = citesArranged(6000);
    assert.deepEqual(valueMakes(all, (docs) => docs.map((d) => new Marked().parse(withoutTags(d)))), [], `the Markdown file, seed ${SEED}`);
    assert.deepEqual(valueMakes(all, (docs) => docs.map(printed)), [], `the print document, seed ${SEED}`);
    assert.ok(valueMakes([{ value: "**x**", parts: [], forms: (v) => [v, v, v] }], (docs) => docs.map((d) => new Marked().parse(d))).length, "control: a value that is markup is found");
});

test("the same arrangements around a plain value, read by GitHub's reader", { skip: NO_GFM }, () => {
    assert.deepEqual(valueMakes(citesArranged(6000), (docs) => readAsGitHub(docs.map((d) => withoutTags(d)))), [], `seed ${SEED}`);
});

/** Letters and marks outside ASCII: with an accent, of two code units, as a combining mark, and an underscore of full width. */
const WIDE = ["é", "𝑥", "𠮷", "e\u0301", "＿", "²"];
/** Arrangements with marks of emphasis around a value that stands in the sentence and holds an underscore: the words with it,
 *  and with a letter in each underscore's place. */
function underscoresArranged(count) {
    const { make } = arranger([...PIECES, "_", "_", "__", "*", "**", "~~", "ok"]), inner = arranger(["a", "x", "B", "1", "2.5", "_", "_", "-", " ", ...WIDE]), out = [];
    for (let i = 0; i < count * 200 && out.length < count; i++) {
        const value = inner.make(3, 6);
        if (!value.includes("_") || !standsInSentence(value)) continue;
        const before = make(1, 8), after = make(1, 6), forms = (v) => [before + codeSpan(v) + after, `${before}\\\`${v}\\\`${after}`, before + v + after];
        out.push({ value, parts: [before, value, after], docs: [...forms(value), ...forms(value.replace(/_/g, "z"))] });
    }
    assert.equal(out.length, count, "control: values with an underscore stand in the sentence");
    return out;
}
/** The words of a page, with no tags. */
const wordsOf = (html) => html.replace(/<[^>]*>/g, "");
/** The arrangements where a reader takes the value's underscore for a mark: the page has the words with a letter there, and not the value. */
function underscoreTaken(all, read) {
    const pages = read(all.flatMap((x) => x.docs)), html = pages.map(wordsOf);
    // In a formula of the model's own the value is part of the formula, which is a stated limit.
    return all.filter((x, i) => [0, 1, 2].some((f) => !/class="katex/.test(pages[i * 6 + f]) && html[i * 6 + 3 + f].includes(x.value.replace(/_/g, "z")) && !html[i * 6 + f].includes(x.value))).slice(0, 5).map((x) => x.parts);
}

// guards: src/sidebar/export/export-text.ts standsInSentence
test("an underscore in a plain value stays an underscore, whatever marks stand around it", () => {
    const all = underscoresArranged(6000);
    assert.deepEqual(underscoreTaken(all, (docs) => docs.map((d) => new Marked().parse(withoutTags(d)))), [], `the Markdown file, seed ${SEED}`);
    assert.deepEqual(underscoreTaken(all, (docs) => docs.map(printed)), [], `the print document, seed ${SEED}`);
    assert.equal(underscoreTaken([{ value: "é_a", parts: ["x"], docs: ["é_a_ ok", "", "", "éza_ ok", "", ""] }], (docs) => docs.map(printed)).length, 1, "control: an underscore taken for a mark is found");
});

// guards: src/sidebar/export/export-text.ts standsInSentence
test("the same underscores, read by GitHub's reader", { skip: NO_GFM }, () => {
    assert.deepEqual(underscoreTaken(underscoresArranged(6000), (docs) => readAsGitHub(docs.map((d) => withoutTags(d)))), [], `seed ${SEED}`);
});

// guards: src/sidebar/export/export-text.ts standsInSentence
test("a value with an underscore beside a letter outside ASCII is a code block, in both exports", () => {
    for (const v of ["é_a", "a_é", "𝑥_a", "x_𝑥b", "²_a", "a＿b", "e\u0301_a"]) {
        const s = citing(`so ${CITED} ok`, v);
        assert.ok(serializeSession(s).md.includes(`\nso \n\n\`\`\`\n${v}\n\`\`\`\n\n ok\n`), v);
        assert.ok(!inSentence(new JSDOM(sessionToHtml(s, "run")).window.document, v), `print: ${v}`);
    }
    for (const v of ["a_b", "é", "𝑥 1"]) {
        const s = citing(`so ${CITED} ok`, v);
        assert.ok(serializeSession(s).md.includes(`\nso \`${v}\` ok\n`), `control: ${v} stands`);
        assert.ok(inSentence(new JSDOM(sessionToHtml(s, "run")).window.document, v), `control: ${v} stands in print`);
    }
});

/** Every string of a session's JSON export. */
function jsonStrings(s) {
    const out = [], walk = (v) => { if (typeof v === "string") out.push(v); else if (v && typeof v === "object") Object.values(v).forEach(walk); };
    walk(JSON.parse(serializeSessionJson(s)));
    return out;
}

/** Words where readers part on what is code, or where a character before a tag belongs to something else; `T` is the tag. */
const EDGES = (T) => ({
    "a fence on a list item's own line": "- ```js\n  a()\n  ```\n  Then " + T + " here:\n  ```js\n  b()\n  ```",
    "a fence on a numbered item's own line": "1. ```js\n   a()\n   ```\n   Then " + T + " here:\n   ```js\n   b()\n   ```",
    "a deep fence inside a paragraph": "para\n    ~~~\n    " + T + "\n    ~~~",
    "a deep fence after an open code span": "x ``` y\n    ```\n    " + T + "\n    ```",
    "a backtick in a link's address": "[a](x`) " + T + " `",
    "a backtick in a link's title": "[a](b \"`\") " + T + " `",
    "a backtick in an image's address": "![a](x`) " + T + " `",
    "a backtick in an address on the next line": "[a](\nx`) " + T + " `",
    "a backtick in a bare address": "https://x.example/`" + T + "`",
    "a backtick in a www address": "www.x.example/`" + T + "`",
    "a backtick in an address in angle brackets": "<https://a.example/`>" + T + "`",
    "a backtick in a mail address": "<a`b@c.example>" + T + "`",
    "a no-break space after a bare address": "https://x.example/\u00a0`" + T + "`",
    "an em space after a www address": "www.x.example/a\u2003`" + T + "`",
    "a form feed after a bare address": "https://x.example/\f`" + T + "`",
    "a tag right after a bare address": "https://x.example/" + T,
    "a tag right after a www address": "www.x.example/" + T,
    "a backslash and a tag after a bare address": "https://x.example/\\" + T,
    "a fence line that is a reference's address": "[a]:\n```js\n" + T + "\n```",
    "a fence line that is the address of a reference with a bracket in its name": "[a\\]b]:\n```js\n" + T + "\n```",
    "a backtick after an address behind an escaped bracket": "\\<https://x.example/>`" + T + "`",
    "a backtick in a reference's name": "[x][r`f] " + T + " `\n\n[r`f]: /u",
    "a backslash before a backtick": "a \\` " + T + " `",
    "a backtick in a mail address with a dot": "<a.b`c@d.example> " + T + " `",
    "a pipe after two backslashes, in a table": "| a | b |\n|---|---|\n| `x \\\\| " + T + " ` |",
    "a closing fence with a tab after it": "```js\n```\t\n```\n" + T,
    "a fence closed outside its list item": "- a\n  ```\n  x\n```\n```\n" + T,
    "a closing fence with other fence characters after it": "~~~\n~~~``\n" + T + "\n~~~",
    "a line that only looks blank": "a ` b\n\u00a0\nx ` " + T + " `",
    "a line with a pipe before a table": "a | ` y\nx ` " + T + " `\n\n|---|",
});
for (const [edge, said] of Object.entries(EDGES("<b data-evil>"))) test(`a tag of the model's words is text, and the words are there raw: ${edge}`, () => {
    const { md } = serializeSession(run({ summary: said }));
    assert.deepEqual(madeBy(parse(md)), []);
    assert.deepEqual(rawBlocks(md), { "Answer · raw (as the model wrote it)": said });
    assert.ok(jsonStrings(run({ summary: said })).includes(said), "the JSON export holds the words as they were");
});

test("each of those shapes, read by GitHub's reader, holds no tag", { skip: NO_GFM }, () => {
    const all = Object.entries(EDGES("<b data-evil>")), html = readAsGitHub(all.map(([, said]) => serializeSession(run({ summary: said })).md));
    assert.deepEqual(all.filter((_, i) => /<b data-evil>/.test(html[i])).map(([edge]) => edge), []);
});

test("a reference in one place's words and its definition in another's: the tag between them is text", () => {
    const { md } = serializeSession(step({ thought: "[x][r`f] <b data-evil> `" }, { summary: "[r`f]: /u" }));
    assert.deepEqual(madeBy(parse(md)), []);
});

test("a tag in code on a line with a dollar sign is text, since a reader that typesets could take the backticks", () => {
    assert.doesNotMatch(withoutTags("$`<b data-evil>`$"), /<b/);
    assert.match(withoutTags("`<b data-evil>`"), /<b/, "control: code on a line with none stays as it is");
});

test("a stated limit: text between two dollar signs of a line is written as it is, so a reader that typesets it does", () => {
    assert.ok(serializeSession(step({ argIssues: ["$x$ and $y$"] })).md.includes("arg issues: $x$ and $y$"));
});

// --- a cited value in a sentence of the answer ---

const citing = (summary, result = V, renderOut) => run({ summary, steps: [{ step: 1, seq: 1, tool: "exec", token: "abc1234", arguments: {}, result, renderOut }] });
const GLUED = {
    "after an unmatched backtick": `it\`s ${CITED}`,
    "after an unmatched backtick on the line before": `it\`s\nso ${CITED}`,
    "at the start of a line, after an unmatched backtick on the one before": `it\`s\n${CITED}`,
    "after an unmatched backtick and carriage returns": `it\`s\r\r${CITED}`,
    "after a backtick, carriage returns and a quote": `\`\`\r\r"'${CITED}`,
    "after a backtick and a formula over a blank line": `\`\\(\n    \n# \n-|-\n\\)${CITED}`,
    "after a backtick, an address and a formula over a blank line": `\`https://x.example/\\(a\n\n\n> \\)[${CITED}'`,
    "after a backtick, a mail address and a carriage return": `\tmailto:a@b.example\`\r\`[${CITED}\n[^a]: x`,
    "after a backslash": `a \\${CITED} ok`,
    "after a backtick": `\`${CITED}`,
    "before a backtick": `${CITED}\` x`,
    "right after another value": `${CITED}${CITED}`,
    "in a link's address": `[a](${CITED})`,
    "right after a bare address": `https://x.example/${CITED}`,
    "after an address behind an escaped bracket": `\\<https://a.example/>${CITED}`,
    "after an address in what is no link": `a](https://a.example/)${CITED}`,
    "after a span of two backticks": `\`\`x\`\` is ${CITED}`,
    "after a price": `costs $5 ${CITED} ok`,
    "after two dollar signs": `$$ ${CITED} y`,
    "after an opened inline formula": `\\( ${CITED}`,
    "after an opened block formula": `\\[ ${CITED}`,
    "after an open fence": `\`\`\`\n${CITED}\n\`\`\`\n${CITED}`,
    "after typeset text holding a backtick": `$\`$ \` ${CITED}`,
    "in a table's cell": `| a | b |\n|---|---|\n| ${CITED} | c |`,
    "in a table whose lines end with a carriage return": `| a | b |\r|---|---|\r| ${CITED} | c |`,
    "in a table's cell after an open code span": `| a | b |\n|---|---|\n| \`x | y\` ${CITED} |`,
};
for (const [where, said] of Object.entries(GLUED)) for (const [kind, value, out] of [["a value", V], ["a value with a pipe", `p | ${V} | q`], ["a value with a backtick", `x \` ${V}`], ["a value with a dollar sign", `a$ ${V}`], ["a value with two dollar signs", `a$$ ${V}`], ["a value that closes an inline formula", `a\\) ${V}`], ["a value that closes a block formula", `a\\] ${V}`], ["a formula", `x ${V}`, { type: "python-out", latex: true, value: `x ${V}` }]]) test(`a cited result is text: ${kind} ${where}`, () => {
    const s = citing(said, value, out), { md } = serializeSession(s);
    assert.ok(md.split("**evil**").length > 1, "control: the value is in the export");
    assert.deepEqual(rawBlocks(md)["Answer · raw (as the model wrote it)"], said, "the answer as it was, beside it");
    assert.ok(jsonStrings(s).includes(said) && jsonStrings(s).includes(value), "the JSON export holds the answer and the value as they were");
    assert.deepEqual(madeBy(parse(md)), [], "the Markdown file");
    assert.deepEqual(madeBy(new JSDOM(sessionToHtml(s, "run")).window.document), [], "the print document");
});

test("a cited value's own block is fenced by one backtick more than the longest run in the value", () => {
    const value = "a ```` b **evil**", { md } = serializeSession(citing(`it\`s ${CITED}`, value));
    assert.ok(md.includes(`\n\`\`\`\`\`\n${value}\n\`\`\`\`\`\n`), md);
    assert.deepEqual(madeBy(parse(md)), []);
});

test("a cited value that reads as a formula is the text the tool returned, in the print document too", () => {
    for (const value of ["$\\text{evil}$", "\\(\\text{evil}\\)", "$x^2$", "a$b and c$d"]) {
        const doc = new JSDOM(sessionToHtml(citing(`see ${CITED} ok`, value), "run")).window.document;
        assert.equal(doc.querySelectorAll(".katex").length, 0, value);
        assert.ok([...doc.querySelectorAll("code")].some((c) => c.textContent === value), value);
    }
});

test("a cited formula is typeset: a plain one in the sentence, any other in a block of its own whatever stands before it", () => {
    const formula = (said, value) => citing(said, value, { type: "python-out", latex: true, value });
    assert.ok(serializeSession(formula(`so ${CITED} ok`, "x")).md.includes("so  $x$  ok"));
    for (const said of [`so ${CITED} ok`, `it\`s $5 ${CITED} ok`]) {
        const s = formula(said, "\\frac{x^{2}}{2}");
        assert.ok(serializeSession(s).md.includes("\n\n```math\n\\frac{x^{2}}{2}\n```\n\n"));
        assert.equal(new JSDOM(sessionToHtml(s, "run")).window.document.querySelectorAll(".katex-display .mfrac").length, 1);
    }
});

/** Pieces of a formula: TeX's own, what readers put together in different ways, and every line end. */
const FORMULA_PIECES = ["evil", "x", "2", "10", "_", "__", "{", "}", "(", ")", "[", "]", "\\", "\\\\", "^", "|", "!", ":", "]:", "&", "#", "%", "-", "=", ",", "'", "\"", " ", "    ", "\t", "\n", "\r", "\r\r", "\r\n", "\f", "\v", "\u0085", "\u00a0", "\u2003", "\u2028", "\u2029",
    "# ", "- ", "1. ", ">", "\r---\r", "\r|-|\r", "\\(", "\\)", "\\text", "\\text{x}", "\\frac{1}{2}", "\\alpha", "\\hat{x}", "_{i}", "^{2}", "é", "𝑥", "𠮷", "e\u0301", "＿"];
const formulaCited = (said, value) => citing(said, value, { type: "python-out", latex: true, value });
/** What the export writes from the first mark to the last. */
const between = (file) => file.slice(file.indexOf("ZZTOP"), file.lastIndexOf("ZZEND", file.indexOf("raw (as the model")));
/** A formula's block as the Markdown file writes it: `math`, and a fence no run of backticks in it closes. */
const mathBlock = (value) => { const f = "`".repeat(Math.max(3, ...[...value.matchAll(/`+/g)].map((m) => m[0].length + 1))); return `\n\n${f}math\n${value}\n${f}\n\n`; };
/** Whether a formula stands in the sentence: a plain value, in ASCII. */
const inLine = (value) => standsInSentence(value) && /^[ -~]+$/.test(value);
/** Whether a formula, cited between words, is written as one: in the sentence, or in a block of its own that holds it byte for byte. */
const typeset = (value) => { const md = between(serializeSession(formulaCited(`ZZTOP ${CITED} ZZEND`, value)).md); return inLine(value) ? md.includes(`$${value}$`) : md.includes(mathBlock(value)); };
/** A formula in the same place, a sentence or a block, that no reader acts on. */
const plainFormula = (value) => (inLine(value) ? neutral(value) : "=".repeat(value.length));
/** Arrangements around a cited formula that is written as one: the answer with it, and with a plain one in its place. */
function formulasArranged(count, write) {
    const { make } = arranger(FORMULA_PIECES), around = arranger(PIECES), out = [];
    for (let i = 0; i < count; i++) {
        const value = make(1, 7);
        if (!typeset(value)) continue;
        const said = `ZZTOP ${around.make(0, 8)}${CITED}${around.make(0, 5)} ZZEND`;
        out.push({ value, said, docs: [value, plainFormula(value)].map((v) => between(write(formulaCited(said, v)))) });
    }
    assert.ok(out.length > count / 20, `control: ${out.length} were written as formulas`);
    return out;
}
/** Those where the formula makes markup that the plain one does not, as `read` reads them. */
function formulaMakes(all, read) {
    const html = read(all.flatMap((x) => x.docs));
    return all.filter((x, i) => !(inLine(x.value) && UNDRAWN.test(html[2 * i] + html[2 * i + 1])) && markupOf(html[2 * i]) !== markupOf(html[2 * i + 1])).slice(0, 5).map((x) => [x.value, x.said]);
}
const inFile = (s) => serializeSession(s).md, inPrint = (s) => { const { warn } = console; console.warn = () => {}; try { return sessionToHtml(s, "run"); } finally { console.warn = warn; } };

/** Formulas by what Markdown would read in them: those that are drawn, and those the typesetter refuses. */
const SHAPED = {
    "a carriage return": { drawn: ["x\r- evil", "x\r\r    evil", "a|b\r-|-\rc|d"], refused: ["x\r# evil"] },
    "underscores beside braces": { drawn: ["{}_{6}^{14}C + X_{b}", "\\hat{x}_{1} + \\hat{y}_{2}"], refused: ["{_evil_}", "\\text{_evil_}", "{__evil__}", "{_a\u2028b_}"] },
    "a space at an end": { drawn: [" x", "x "], refused: [" _evil_ ", "^'_^)__ ", "\t_x_"] },
    "an address or a link's shape": { drawn: ["https://x.example", "www.x.example", "[x](y)", "[x][y]", "[x] [y]"], refused: [] },
    "a character outside ASCII": { drawn: ["é", "x\u0301", "a＿b", "x − y"], refused: ["𝑥_evil_", "𠮷_evil_"] },
    "a character Markdown acts on": { drawn: ["a`b", "a<b", "a*b", "a~b", "a@b"], refused: ["a$b"] },
};
// guards: src/sidebar/export/export.ts writeAnswer
for (const [shape, { drawn, refused }] of Object.entries(SHAPED)) test(`a cited formula with ${shape} is one block in both exports, byte for byte in the file: a formula where it is drawn, and code where it is refused`, () => {
    for (const [values, is] of [[drawn, true], [refused, false]]) for (const v of values) {
        const s = formulaCited(`so ${CITED} ok`, v), { md } = serializeSession(s), doc = new JSDOM(inPrint(s)).window.document;
        assert.equal(typeset(v), is, JSON.stringify(v));
        assert.equal(doc.querySelectorAll(".katex-display").length, is ? 1 : 0, JSON.stringify(v));
        assert.equal(doc.querySelectorAll(is ? ".katex-error" : ".katex, .katex-error").length, 0, JSON.stringify(v));
        assert.equal(doc.querySelectorAll(".md a, .md em, .md strong, .md h1").length, 0, JSON.stringify(v));
        // As GitHub's rule for a fence reads it: every line end is one, and the block holds nothing but the value.
        const code = [...new JSDOM(new Marked().parse(md)).window.document.querySelectorAll(is ? "code.language-math" : "pre code:not(.language-math)")].map((c) => c.textContent);
        assert.ok(code.includes(`${v.replace(/\r\n?/g, "\n")}\n`), `${JSON.stringify(v)} is one block: ${JSON.stringify(code)}`);
    }
});

test("a cited formula KaTeX refuses is the value as text in both exports: a code block, or code in the sentence when it is plain", () => {
    for (const v of ["\\frac{1}", "x}", "\\nosuch{x}", "\\href{https:x.example}{x}", "\\htmlId{evil}{x}", "\\gdef\\x{y}\\x", "x$y", "\n", "a_b_c"]) {
        const s = formulaCited(`so ${CITED} ok`, v), { md } = serializeSession(s), doc = new JSDOM(inPrint(s)).window.document;
        assert.ok(md.includes(standsInSentence(v) ? `so \`${v}\` ok` : `\n\n\`\`\`\n${v}\n\`\`\`\n\n`), JSON.stringify(md.slice(0, 900)));
        assert.equal(doc.querySelectorAll(".katex, .katex-error").length, 0, v);
        assert.ok([...doc.querySelectorAll("code")].some((c) => c.textContent === v), v);
    }
});

test("no run of backticks in a formula ends its block, wherever the run stands", () => {
    for (let n = 1; n <= 12; n++) for (const at of ["^", "\n", "\r", "\r\n", "\n   ", "x"]) for (const after of ["", "\n- evil", "\n---", " x"]) {
        const v = `\\text{${at === "^" ? "" : at}${"`".repeat(n)}${after}}`, { md } = serializeSession(formulaCited(`so ${CITED} ok`, v));
        assert.ok(md.includes(mathBlock(v)), JSON.stringify(v));
        const doc = new JSDOM(new Marked().parse(md)).window.document;
        assert.equal(doc.querySelector("code.language-math").textContent, `${v.replace(/\r\n?/g, "\n")}\n`);
        assert.ok(![...doc.querySelectorAll("li")].some((e) => e.textContent === "evil"), JSON.stringify(v));
    }
});

test("the marker of a masked value stands in a cited formula as it was stored, in both exports", () => {
    for (const [name, is] of [["PW", true], ["API_KEY", true], ["PLUG_API_KEY", false]]) {
        const v = `\\frac{[REDACTED:${name}]}{2}`, s = formulaCited(`so ${CITED} ok`, v), doc = new JSDOM(inPrint(s)).window.document;
        const block = is ? mathBlock(v) : mathBlock(v).replace("math", "");
        assert.ok(serializeSession(s).md.includes(block), name);
        // Drawn, an underscore is a subscript; refused, the block holds the value as it is.
        if (is) assert.ok(doc.querySelector(".katex-display").textContent.replace(/[\s\u200b]/g, "").includes(`[REDACTED:${name.replace("_", "")[0]}`), name);
        else assert.ok([...doc.querySelectorAll("pre code")].some((c) => c.textContent === v), name);
    }
});

test("the formulas one answer cites share a text's limits, and no command of one holds in another", () => {
    const cites = (values) => run({ summary: values.map((_, i) => `![a](@tool:abc123${i + 1}:out)`).join(" and "), steps: values.map((value, i) => ({ step: i + 1, seq: i + 1, tool: "python_exec", token: `abc123${i + 1}`, arguments: {}, result: value, renderOut: { type: "python-out", latex: true, value } })) });
    const long = `x${" ".repeat(8000)}+1`, md = serializeSession(cites([long, long, long])).md;
    assert.equal(md.split("```math").length - 1, 2, "the third is past the limit of 20,000 characters");
    const doc = new JSDOM(inPrint(cites(["\\newcommand{\\alpha}{evil}\\alpha", "\\alpha^{2}"]))).window.document, drawn = [...doc.querySelectorAll(".katex-display")].map((e) => e.textContent.trim());
    assert.deepEqual([drawn.length, drawn[0], /evil/.test(drawn[1])], [2, "evil", false]);
});

/** What the print document shows between the words around a cited formula: its text, and whether that is code or typeset. */
function printedFormula(value) {
    const { body } = new JSDOM(between(inPrint(formulaCited(`so ZZTOP ${CITED} ZZEND ok`, value)))).window.document;
    return { text: body.textContent.replace("ZZTOP", "").trim(), code: [...body.querySelectorAll("code")].some((c) => c.textContent === value.replace(/\r\n?/g, "\n")), drawn: !!body.querySelector(".katex") };
}
const isCode = (v) => {
    const { md } = serializeSession(formulaCited(`so ${CITED} ok`, v)), p = printedFormula(v);
    assert.ok(md.includes(standsInSentence(v) ? `so \`${v}\` ok` : `\n\n\`\`\`\n${v}\n\`\`\`\n\n`), `${JSON.stringify(v)} is code in the file`);
    assert.ok(p.code && !p.drawn, `${JSON.stringify(v)} is code in print: ${JSON.stringify(p)}`);
};
const isFormula = (v) => {
    assert.ok(typeset(v), `${JSON.stringify(v)} is a formula in the file`);
    assert.ok(!printedFormula(v).code, `${JSON.stringify(v)} is a formula in print`);
};

// guards: src/sidebar/typeset.ts drawsWhole
test("ENUMERATED: a cited formula with a % that no backslash escapes is code whole, in both exports; an escaped one is a formula", () => {
    for (const [slashes, escaped] of [["", false], ["\\", true], ["\\\\", false], ["\\\\\\", true]]) {
        const pct = `${slashes}%`;
        for (const v of [pct, `${pct}5`, `5${pct}`, `5${pct}0`, `a${pct}b`, `a\n${pct}b`, `a${pct}\nb`, `\\%${pct}`]) (escaped ? isFormula : isCode)(v);
    }
});

// guards: src/sidebar/typeset.ts drawsWhole
test("a cited formula with white space between two digits is code whole, in both exports; white space elsewhere leaves it a formula", () => {
    for (const v of ["3 4", "1 000", "1 000 000", "3  4", "3\t4", "3\n4", "3\r\n4", "x + 3 4", "\u0663 \u0664"]) isCode(v);
    for (const v of ["3 x", "x 3", "2 x + 3", "3 + 4", "2 \\cdot 3", "\\frac{1}{2} 3", "1000"]) isFormula(v);
    isFormula("\\begin{matrix}1 & 2\\\\ 3 & 4\\end{matrix}");
});

/** The characters TeX gives a meaning of their own, which a cited formula keeps: each with what is drawn where it stands. */
const TEX_MEANS = { "_": "", "^": "", "~": "", " ": "", "`": "\u2018", "'": "\u2032", "-": "\u2212", "*": "\u2217", "|": "\u2223" };
test("ENUMERATED: every printable ASCII symbol in a cited formula, in four places, is drawn or the value is code", () => {
    const symbols = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).filter((c) => !/[a-zA-Z0-9]/.test(c));
    assert.equal(symbols.length, 33);
    let drawn = 0, code = 0;
    for (const c of symbols) for (const v of [c, `5${c}`, `5${c}0`, `a${c}b`]) {
        if (!v.trim()) continue;
        const p = printedFormula(v), tight = (t) => t.replace(/[\s\u200b]/g, "");
        if (p.code) { code++; continue; }
        drawn++;
        const want = tight([...v].map((x) => (x in TEX_MEANS ? TEX_MEANS[x] : x)).join(""));
        assert.ok(tight(p.text) === want || tight(p.text) === tight(v), `${JSON.stringify(v)} is drawn as ${JSON.stringify(p.text)}`);
    }
    assert.ok(drawn > 0 && code > 0, `control: ${drawn} drawn, ${code} code`);
});

test("a session an older build stored is written with its formula in both files", () => {
    const s = JSON.parse(JSON.stringify(formulaCited(`so ${CITED} ok`, "\\hat{x}_{1} + \\hat{y}_{2}")));
    assert.ok(serializeSession(s).md.includes(mathBlock("\\hat{x}_{1} + \\hat{y}_{2}")));
    assert.equal(new JSDOM(inPrint(s)).window.document.querySelectorAll(".katex-display").length, 1);
});

// guards: src/sidebar/export/export.ts writeAnswer
test("no arrangement around a cited formula makes markup of it", () => {
    assert.deepEqual(formulaMakes(formulasArranged(6000, inFile), (docs) => docs.map((d) => new Marked().parse(d))), [], `the Markdown file, seed ${SEED}`);
    assert.deepEqual(formulaMakes(formulasArranged(3000, inPrint), (docs) => docs), [], `the print document, seed ${SEED}`);
    assert.ok(formulaMakes([{ value: "a=b", said: "", docs: ["{_x_}", "====="] }], (docs) => docs.map((d) => new Marked().parse(d))).length, "control: a formula that is markup is found");
});

// guards: src/sidebar/export/export.ts writeAnswer
test("the same arrangements around a cited formula, read by GitHub's reader", { skip: NO_GFM }, () => {
    assert.deepEqual(formulaMakes(formulasArranged(6000, inFile), readAsGitHub), [], `seed ${SEED}`);
});

// guards: src/sidebar/format.ts, the typesetter's options
test("a formula's own commands make no link, picture or style in the print document", () => {
    for (const v of ["\\href{https:x.example}{x}", "\\href{javascript:alert(1)}{x}", "\\href{x.example}{x}", "\\url{x.example}", "\\includegraphics{x.png}", "\\htmlStyle{color:red}{x}"]) {
        const doc = new JSDOM(printed(`$${v}$`)).window.document;
        assert.ok(!doc.querySelector(".katex") && doc.body.textContent.includes(`$${v}$`), `${v} shows its source`);
        assert.deepEqual([...doc.querySelectorAll("a, img, [href], [src], [style*='color:red']")].map((e) => e.outerHTML), [], v);
    }
});

test("a cited value stays in its sentence, and in its table's cell, where nothing before it is open", () => {
    const prose = (said, value = "42") => serializeSession(citing(said, value)).md;
    assert.ok(prose(`It is ${CITED}, as \`x\` said.`).includes("It is `42`, as `x` said."));
    assert.ok(prose(`See [d](https://a.example/b) and https://a.example/c : ${CITED}.`).includes(": `42`."));
    assert.ok(prose(`From https://a.example/c\nit is ${CITED}.`).includes("\nit is `42`."));
    assert.ok(prose(`Costs $${CITED}.`).includes("Costs $`42`."));
    const table = prose(`| a | b |\n|---|---|\n| ${CITED} | \`c\` |\n| d | ${CITED} |`);
    assert.ok(table.includes("| `42` | `c` |\n| d | `42` |"), table);
});

// --- what an answer opens ends with it ---

test("a code block the model's words leave open ends with them: what follows in the file reads as it would alone", () => {
    for (const said of ["```\nx", "```js\nx", "  ```\nx", "~~~~\nx", "- ```\n  x", "1. a\n\n    ```\n    x", "- a\n```\nx\n  ```\n    ```", "a\r```\rx"]) for (const place of ["thought", "reasoning"]) {
        const s = step({ [place]: said, arguments: undefined, result: V }), { md } = serializeSession(s), doc = parse(md);
        assert.deepEqual(rawBlocks(md), { [`${place === "thought" ? "Thought" : "Thinking"} · raw (as the model wrote it)`]: said });
        assert.ok(jsonStrings(s).includes(said), "the JSON export holds the words as they were");
        assert.deepEqual(madeBy(doc), [], JSON.stringify(said));
        assert.ok([...doc.querySelectorAll("pre code")].some((c) => c.textContent.trim() === V), `the result is a code block of its own: ${JSON.stringify(said)}`);
    }
});

/** The code blocks under each "raw" heading of a Markdown export, by the heading. */
const rawBlocks = (md) => Object.fromEntries([...md.matchAll(/<summary>([^<]*raw \(as (?:the model wrote it|typed)\))<\/summary>\n\n(`{3,})\n([\s\S]*?)\n\2\n/g)].map((m) => [m[1], m[3]]));

test("words the Markdown file changes a byte of have a raw block holding them as they were, and words it does not have none", () => {
    const TAG = "a <b data-evil>x</b>", CODE = "- a\n  ```\n  <i>\nb", PLAIN = "## Step 9\n\n**bold** and `<i>`\n\n```html\n<p>\n```";
    for (const said of [TAG, CODE]) {
        assert.deepEqual(rawBlocks(serializeSession(run({ summary: said })).md), { "Answer · raw (as the model wrote it)": said });
        assert.deepEqual(rawBlocks(serializeSession(step({ thought: said, reasoning: said })).md), { "Thinking · raw (as the model wrote it)": said, "Thought · raw (as the model wrote it)": said });
        assert.deepEqual(rawBlocks(serializeSession(run({ says: [{ text: said, ts: 3, atStep: 0 }] })).md), { "raw (as typed)": said });
        assert.deepEqual(rawBlocks(serializeSession(chat({ user: said, assistant: said, reasoning: said })).md), { "raw (as typed)": said, "Thinking · raw (as the model wrote it)": said, "Answer · raw (as the model wrote it)": said });
    }
    for (const s of [run({ summary: PLAIN }), step({ thought: PLAIN, reasoning: PLAIN }), run({ says: [{ text: PLAIN, ts: 3, atStep: 0 }] }), chat({ user: PLAIN, assistant: PLAIN, reasoning: PLAIN })]) {
        const { md } = serializeSession(s);
        assert.ok(md.includes(PLAIN), "byte for byte");
        assert.deepEqual(rawBlocks(md), {});
    }
});

test("the print document changes no byte of an answer's tag, so it has no raw block for one", () => {
    const text = new JSDOM(sessionToHtml(run({ summary: "a <b data-evil>x</b>" }), "run")).window.document.querySelector(".doc").textContent;
    assert.ok(text.includes("a <b data-evil>x</b>"));
    assert.ok(!text.includes("raw (as the model wrote it)"));
});

test("text becomes Markdown in four places only: the answer, the thought, the reasoning and the person's words", () => {
    const dir = new URL("../src/sidebar/export/", import.meta.url), callers = [];
    for (const f of readdirSync(dir)) {
        const src = ts.createSourceFile(f, readFileSync(new URL(f, dir), "utf8"), ts.ScriptTarget.Latest, true);
        const visit = (n) => {
            if (ts.isIdentifier(n) && n.text === "asMarkdown" && !ts.isImportSpecifier(n.parent) && !(ts.isVariableDeclaration(n.parent) && n.parent.name === n)) {
                let p = n; while (p && !(ts.isVariableDeclaration(p) && ts.isVariableStatement(p.parent.parent) && p.parent.parent.parent === src)) p = p.parent;
                callers.push(p?.name.text ?? `${f}:${n.pos}`);
            }
            if (ts.isAsExpression(n) && n.type.getText() === "Markdown" && f !== "export-text.ts") callers.push(`a cast in ${f}`);
            ts.forEachChild(n, visit);
        };
        visit(src);
    }
    assert.deepEqual(callers.sort(), ["answerWords", "personWords", "reasoningWords", "thoughtWords"]);
});
