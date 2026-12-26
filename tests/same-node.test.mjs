// same-node.test.mjs — the helpers that compare page elements, and the check that sends a test to them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { JSDOM } from "jsdom";
import { nodeLine, sameNode, sameNodeLoose, notSameNode, notSameNodeLoose, sameNodes } from "./same-node.mjs";
import { judge, nodeCompares } from "../scripts/check-node-compare.mjs";

const doc = new JSDOM(`<p id="a" class="one two">x</p><p class="b">y</p>`).window.document;
const [a, b] = doc.querySelectorAll("p");
/** The error a call throws, or null when it passes. */
const thrown = (f) => { try { f(); return null; } catch (e) { return e; } };

// --- comparing: the same answers as the assert module a file uses ---

test("each form passes and fails where its assert module does", () => {
    const values = { a, b, null: null, undefined };
    const pairs = Object.entries(values).flatMap(([m, x]) => Object.entries(values).map(([n, y]) => [`${m}, ${n}`, x, y]));
    for (const [name, x, y] of pairs) {
        assert.equal(!thrown(() => sameNode(x, y)), x === y, `sameNode(${name})`);
        assert.equal(!thrown(() => notSameNode(x, y)), x !== y, `notSameNode(${name})`);
        assert.equal(!thrown(() => sameNodeLoose(x, y)), x == y, `sameNodeLoose(${name})`);
        assert.equal(!thrown(() => notSameNodeLoose(x, y)), x != y, `notSameNodeLoose(${name})`);
    }
});

test("the strict form tells undefined from null", () => {
    assert.ok(thrown(() => sameNode(undefined, null)));
    assert.equal(thrown(() => notSameNode(undefined, null)), null);
});

test("the loose form takes undefined for null", () => {
    assert.equal(thrown(() => sameNodeLoose(undefined, null)), null);
    assert.ok(thrown(() => notSameNodeLoose(undefined, null)));
});

test("two lists are the same when each entry is the same element, in order", () => {
    assert.equal(thrown(() => sameNodes([a, b], doc.querySelectorAll("p"))), null);
    assert.equal(thrown(() => sameNodes([], [])), null);
    assert.match(thrown(() => sameNodes([a, b], [b, a])).message, /^entry 0: <p#a\.one> is not <p\.b>$/);
    assert.match(thrown(() => sameNodes([a], [a, b], "both")).message, /^both\n1 in the list, not 2$/);
});

// --- what a failure says ---

test("a failure names each side in one short line and holds neither element", () => {
    const e = thrown(() => sameNode(a, b, "the first"));
    assert.equal(e.name, "AssertionError");
    assert.equal(e.message, "the first\n<p#a.one> is not <p.b>");
    assert.deepEqual([e.actual, e.expected], ["<p#a.one>", "<p.b>"], "what a reporter reads is text");
    assert.equal(thrown(() => sameNode(a, null)).message, "<p#a.one> is not null");
    assert.equal(thrown(() => notSameNode(a, a)).message, "<p#a.one> is <p#a.one>");
    assert.deepEqual(thrown(() => sameNodes([a], [b])).actual, ["<p#a.one>"]);
});

test("a value is named by its kind, never by what it holds", () => {
    const said = [[doc, "#document"], [a.firstChild, "#text"], [{ el: a }, "an object"], [[a, b], "an array of 2"], [() => a, "a function"], ["s".repeat(90), `"${"s".repeat(80)}…"`], [undefined, "undefined"], [7, "7"]];
    for (const [v, line] of said) assert.equal(nodeLine(v), line);
});

// --- the check: which assertions are refused ---

/** The assertions the check refuses in a test file with this text, by their line. */
const refused = (text) => nodeCompares("tests/example.test.mjs", text).map((h) => h.text);

test("an element is known through a lookup, a variable, a callback and a function that returns one", () => {
    const lines = [
        `assert.equal(root.querySelector(".x"), null);`,
        `assert.equal(doc.activeElement, field);`,
        `assert.strictEqual(null, root.querySelector(".x"));`,
        `assert.notEqual(root?.querySelector(".x") ?? null, null);`,
        `const el = root.querySelector(".x"); assert.equal(el, null);`,
        `const row = (n) => [...root.querySelectorAll(".row")].find((r) => r.title === n); assert.equal(row("a"), undefined);`,
        `const { box } = { box: root.querySelector(".x") }; assert.equal(box, null);`,
        `for (const li of root.querySelectorAll("li")) assert.equal(li, null);`,
        `root.querySelectorAll("li").forEach((li) => { assert.equal(li, null); });`,
        `async function open() { return root.querySelector(".x"); } assert.equal(await open(), null);`,
        `let el; el = root.querySelector(".x"); assert.equal(el, null);`,
        `assert.deepEqual([...root.children], [el]);`,
    ];
    for (const l of lines) assert.deepEqual(refused(l), [l]);
});

test("an element's text, count or attribute is not an element", () => {
    const lines = [
        `assert.equal(root.querySelector(".x").textContent, "x");`,
        `assert.equal(root.querySelectorAll("li").length, 2);`,
        `assert.equal(!!root.querySelector(".x"), false);`,
        `assert.deepEqual([...root.querySelectorAll("li")].map((li) => li.title), ["a"]);`,
        `assert.deepEqual(tree.children, [{ text: "a" }]);`,
        `assert.equal("root.querySelector('.x')", null);`,
        `const el = 1; assert.equal(el, 1); { const el = root.querySelector(".x"); }`,
        `sameNode(root.querySelector(".x"), null);`,
    ];
    for (const l of lines) assert.deepEqual(refused(l), []);
});

test("a hit's line is the editor's, whatever characters the file holds", () => {
    const [h] = nodeCompares("tests/example.test.mjs", `const s = "\u2028";\n\nassert.equal(root.querySelector("p"), null);\n`);
    assert.equal(h.line, 3);
    assert.equal(h.text, `assert.equal(root.querySelector("p"), null);`);
});

test("one exemption lets one line stay, and one that matches nothing is refused", () => {
    const line = { file: "tests/x.test.mjs", text: "assert.equal(a, b);" }, read = new Set([line.file]);
    assert.deepEqual(judge([line], [line], read), { bad: [], stale: [] });
    assert.deepEqual(judge([line, { ...line, line: 9 }], [line], read).bad.length, 1, "a second copy of the line");
    assert.deepEqual(judge([], [line], read), { bad: [], stale: [line] });
    assert.deepEqual(judge([], [line], new Set()).stale, [], "a file that was not read is not judged");
    assert.deepEqual(judge([], [line]).stale, [line], "a full run judges every entry, one for a deleted file included");
});

test("no test file on this tree hands a page element to assert.equal, the exempt lines aside", () => {
    const root = path.resolve(import.meta.dirname, "..");
    execFileSync(process.execPath, ["scripts/check-node-compare.mjs"], { cwd: root, stdio: ["ignore", "ignore", "inherit"] });
});
