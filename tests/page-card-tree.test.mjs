// page-card-tree.test.mjs — the page tool's ask card offers its arguments as a collapsible JSON tree (src/sidebar/transcript/page-ask-card.tsx, json-tree.tsx): behind a toggle only a click opens, offered only for a value whose exact text it re-draws, and INERT, so nothing a page wrote becomes a control in it. The panel's own value tree (ValueOut) stays the ordinary one: a hover card, no hidden count.
import { test, before, after } from "node:test";
import assert from "node:assert";
import { sameNodeLoose, sameNodes } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
const require_ = createRequire(import.meta.url);

let h, render, AskList, ValueOut, S, doc, win;

before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.Node = dom.window.Node;
    globalThis.NodeFilter = dom.window.NodeFilter;
    globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    doc = dom.window.document;
    win = dom.window;
    ({ h, render } = require_("preact"));
    ({ AskList } = await import("../src/sidebar/transcript/ask-card.tsx"));
    ({ ValueOut } = await import("../src/sidebar/transcript/render-panel.tsx"));
    S = await import("../src/page-ask.ts");
});
after(() => { render(null, doc.getElementById("root")); });

const ev = (type, init) => new win.MouseEvent(type, { bubbles: true, cancelable: true, ...init });
const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));
/** Polls a visible state (never a fixed time) until `fn` is truthy. */
async function until(fn, what) {
    for (let i = 0; i < 200; i++) { const v = fn(); if (v) return v; await wait(); }
    assert.fail(`never saw: ${what}`);
}
const click = (el) => el.dispatchEvent(ev("click", { detail: 1 }));
let runs = 0;
const askOf = (args) => ({ id: `a${String(++runs).padStart(24, "0")}`, kind: "page", state: "pending", raisedAt: 1000, facts: { origin: "https://shop.example", tool: "add_item", builtinName: false, args, secrets: [] } });

/** Draws a card whose arguments are `args`, and calls `body(card, shownText)`. */
async function withCard(args, body) {
    const root = doc.getElementById("root");
    const ask = askOf(args);
    try {
        render(null, root);
        render(h(AskList, { st: { step: 1, seq: 1, tool: "add_item", pending: true, asks: [ask] }, hash: `laptop:dddd${String(runs).padStart(4, "0")}`, live: true }), root);
        const card = await until(() => root.querySelector(".astep-approve.ask"), "the card");
        await body(card, S.pageCardLines(ask.facts).find((l) => l.key === "args"));
    } finally { render(null, root); }
}
const toggle = (card) => card.querySelector(".page-ask-view");
const treeOf = (card) => card.querySelector(".page-ask-args .jt-node");
const codeOf = (card) => card.querySelector(".page-ask-args pre.code code");

// --- the toggle: text is the default, a click opens the tree ---

test("the exact code text is the default; the toggle opens a tree on a click, and back to the same text", async () => {
    const args = { sku: "A-100", nested: { a: 1, b: [1, 2] }, other: { x: 1 } };
    await withCard(args, async (card, line) => {
        assert.equal(codeOf(card).textContent, line.shown);
        sameNodeLoose(treeOf(card), null, "no tree until a click");
        assert.equal(toggle(card).getAttribute("aria-label"), S.PAGE_ARGS_VIEW.toTree);
        click(toggle(card));
        await until(() => treeOf(card), "the tree");
        sameNodeLoose(codeOf(card), null, "the tree replaces the text");
        assert.equal(toggle(card).getAttribute("aria-label"), S.PAGE_ARGS_VIEW.toText);
        assert.equal(toggle(card).getAttribute("aria-pressed"), "true");
        // Nothing the data holds opens a node: the root is open, every member that is a container is closed.
        assert.equal(card.querySelectorAll(".page-ask-args .jt-branch > .tri.open").length, 1, "only the root is open");
        click(toggle(card));
        await until(() => codeOf(card), "the text again");
        assert.equal(codeOf(card).textContent, line.shown);
        sameNodeLoose(treeOf(card), null);
    });
});

test("no toggle for string arguments, a cut view, or a text that does not re-draw as it was", async () => {
    await withCard("just a string", async (card) => { sameNodeLoose(toggle(card), null); });
    await withCard({ blob: "y".repeat(S.PAGE_ARGS_SHOWN + 500) }, async (card, line) => {
        assert.ok(line.fullLabel, "the fixture is cut");
        sameNodeLoose(toggle(card), null);
    });
    // The pure rule: the compact text of a stored ask is JSON, but not the text the card would draw from it.
    assert.equal(S.argsTreeValue({ a: 1 }, '{"a":1}', false), undefined, "compact JSON does not round-trip to the shown text");
    assert.equal(S.argsTreeValue({ a: 1 }, "[object Object]", false), undefined, "not JSON");
    assert.equal(S.argsTreeValue("s", JSON.stringify("s", null, 2), false), undefined, "string args");
    assert.equal(S.argsTreeValue({ a: 1 }, JSON.stringify({ a: 1 }, null, 2), true), undefined, "cut");
    assert.deepEqual(S.argsTreeValue({ a: 1 }, JSON.stringify({ a: 1 }, null, 2), false), { value: { a: 1 } });
});

// --- inert ---

test("the tree is inert: an address, a link, a pointer and markup in a value draw as text, with no hover card, link or button but the toggles", async () => {
    const args = { a: "window-ml:settings/extension/permissions/policies", b: "https://evil.example/x?y=1", c: "@tool:add_item", d: "see @tool:add_item:out <b>x</b><img src=x onerror=alert(1)>", e: "multi\nline", f: { g: 1 } };
    await withCard(args, async (card) => {
        click(toggle(card));
        await until(() => treeOf(card), "the tree");
        const box = card.querySelector(".page-ask-args");
        for (const sel of ["a", "[href]", "img", "b", ".hc", ".hc-card", "[data-ptr]", "[data-raw]", ".out-link", "[role=link]", ".hljs-link"]) assert.equal(box.querySelectorAll(sel).length, 0, `no ${sel}`);
        const controls = [...box.querySelectorAll("button,[tabindex]")].filter((el) => !el.matches(".page-ask-view"));
        assert.deepEqual(controls.map((el) => el.className), [], "nothing but the toggles is a control");
        assert.ok(box.textContent.includes("window-ml:settings/extension/permissions/policies") && box.textContent.includes("https://evil.example/x?y=1") && box.textContent.includes("@tool:add_item"), "the text is there");
        assert.ok(box.textContent.includes("<b>x</b>"), "markup is text");
        for (const el of box.querySelectorAll("*")) for (const at of el.attributes) assert.ok(!/^on/i.test(at.name), `${el.tagName} has ${at.name}`);
        // The only roles are the collapse rows (and the toggle).
        assert.deepEqual([...box.querySelectorAll("[role]")].map((el) => el.getAttribute("role")).filter((r) => r !== "button"), []);
    });
});

test("control and format characters stay visible, as escapes, in a value and in a key", async () => {
    const bad = "\u202e\u200b\u0007\u2028\u0085\ufeff";
    await withCard({ [`k${bad}`]: `v${bad}` }, async (card) => {
        click(toggle(card));
        await until(() => treeOf(card), "the tree");
        const text = card.querySelector(".page-ask-args").textContent;
        assert.ok(!/[\u202e\u200b\u0007\u2028\u0085\ufeff]/.test(text), "no raw control or format character reaches the tree");
        for (const code of ["202e", "200b", "0007", "2028", "0085", "feff"]) assert.ok(text.includes(`\\u${code}`), `\\u${code} is shown`);
        assert.equal(card.querySelectorAll(".page-ask-args .hc").length, 0, "no hover card, though the string holds escapes");
    });
});

test("a long string in the tree is cut with the card's own marker, and its show all opens it", async () => {
    const s = "q".repeat(1000);
    await withCard({ s }, async (card) => {
        click(toggle(card));
        const more = await until(() => card.querySelector(".page-ask-args .jt-more"), "show all");
        const leaf = card.querySelector(".page-ask-args .jt-val");
        assert.ok(/… \(\d+ more chars\)/.test(leaf.textContent), "the card's marker");
        assert.ok(leaf.textContent.length < 400);
        click(more);
        await until(() => card.querySelector(".page-ask-args .jt-val").textContent.includes(s), "the whole string");
        assert.ok(!/more chars\)/.test(card.querySelector(".page-ask-args .jt-val").textContent));
        assert.equal(card.querySelectorAll(".page-ask-args .hc").length, 0);
    });
});

// --- a collapsed node says what it hides ---

test("a collapsed node shows how many entries it hides, and drops the count when open", async () => {
    await withCard({ one: { a: 1 }, two: [1, 2], three: { a: 1, b: 2, c: 3 } }, async (card) => {
        click(toggle(card));
        await until(() => treeOf(card), "the tree");
        const counts = () => [...card.querySelectorAll(".page-ask-args .jt-hidden")].map((el) => el.textContent);
        // A list's preview already says its size, so the count is said once: by the preview for a list, after it for an object.
        const previews = [...card.querySelectorAll(".page-ask-args .jt-preview")].map((el) => el.textContent);
        assert.deepEqual(previews, ["{ a }", "[ 2 items ]", "{ a, b, c }"]);
        assert.deepEqual(counts(), [S.entriesHidden(1), S.entriesHidden(3)]);
        click(card.querySelector(".page-ask-args .jt-branch.jt-clickable ~ .jt-node .jt-branch.jt-clickable") ?? card.querySelectorAll(".page-ask-args .jt-branch.jt-clickable")[1]);
        await until(() => counts().length === 1, "one node opened");
        assert.deepEqual(counts(), [S.entriesHidden(3)]);
    });
});

// Every place the tree draws a key's name, each with a key that holds the characters.
const HIDDEN_KEY = "a\u202Eb\u200Bc\u0007d\u2028e";
const branches = (card) => [...card.querySelectorAll(".page-ask-args .jt-branch")];
const branchOf = (card, name) => branches(card).find((b) => b.querySelector(".jt-key")?.textContent.includes(name));
const lastKey = (card) => [...card.querySelectorAll(".page-ask-args .jt-key")].at(-1);
const openOf = async (row) => { click(row); await until(() => row.querySelector(".tri.open"), "the open node"); };
const KEY_PLACES = [
    ["a top-level key", { [HIDDEN_KEY]: 1 }, async (card) => lastKey(card)],
    ["the preview of a collapsed object, naming a nested key", { outer: { [HIDDEN_KEY]: 1 } }, async (card) => branchOf(card, "outer").querySelector(".jt-preview")],
    ["the preview of the collapsed root", { [HIDDEN_KEY]: 1 }, async (card) => {
        click(branches(card)[0]);
        return until(() => branches(card)[0].querySelector(".jt-preview"), "the root's preview");
    }],
    ["a nested key of an open object", { outer: { [HIDDEN_KEY]: 1 } }, async (card) => { await openOf(branchOf(card, "outer")); return lastKey(card); }],
    ["the preview of a collapsed object in a list", { list: [{ [HIDDEN_KEY]: 1 }] }, async (card) => {
        await openOf(branchOf(card, "list"));
        return branches(card).at(-1).querySelector(".jt-preview");
    }],
    ["a key of an open object in a list", { list: [{ [HIDDEN_KEY]: 1 }] }, async (card) => {
        await openOf(branchOf(card, "list"));
        await openOf(branches(card).at(-1));
        return lastKey(card);
    }],
];
const RAW = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
for (const [place, args, find] of KEY_PLACES) {
    test(`${place} writes out the control and format characters the key holds`, async () => {
        await withCard(args, async (card) => {
            click(toggle(card));
            await until(() => treeOf(card), "the tree");
            const text = (await find(card)).textContent;
            for (const esc of ["\\u202E", "\\u200B", "\\u0007", "\\u2028"]) assert.ok(text.toUpperCase().includes(esc.toUpperCase()), `${esc} in ${JSON.stringify(text)}`);
            assert.ok(!RAW.test(treeOf(card).textContent), "none of them raw anywhere in the tree");
        });
    });
}

test("the preview of a collapsed list says its size and names no key of its elements", async () => {
    await withCard({ list: [{ [HIDDEN_KEY]: 1 }] }, async (card) => {
        click(toggle(card));
        await until(() => treeOf(card), "the tree");
        assert.equal(branchOf(card, "list").querySelector(".jt-preview").textContent, "[ 1 item ]");
        assert.ok(!RAW.test(treeOf(card).textContent), "none of them raw anywhere in the tree");
    });
});

test("the tree sits in the frame the text view's code block has", async () => {
    await withCard({ one: 1 }, async (card) => {
        assert.ok(card.querySelector(".page-ask-args > .page-ask-json .code .hljs"), "the text's frame");
        click(toggle(card));
        await until(() => treeOf(card), "the tree");
        assert.ok(card.querySelector(".page-ask-args > .page-ask-json .code .hljs .jt-node"), "the tree's frame");
    });
});

// --- the panel's own value tree is not inert ---

test("the hidden count reads 1 entry, and n entries past one", () => {
    assert.equal(S.entriesHidden(1), "1 entry hidden");
    assert.equal(S.entriesHidden(2), "2 entries hidden");
    assert.equal(S.entriesHidden(40), "40 entries hidden");
});

test("ValueOut's tree is not inert: a hover card for a string with escapes, its characters marked, no hidden count", async () => {
    const host = doc.createElement("div");
    doc.body.appendChild(host);
    const text = JSON.stringify({ a: "window-ml:settings/x https://e.example/x @tool:t", b: "x\u202ey\nz", c: { d: 1, e: 2 } });
    render(h(ValueOut, { text }), host);
    // The tree asked for over the text starts folded; one drawn first opens a value this short in full.
    (await until(() => [...host.querySelectorAll("button.code-tool")].find((b) => b.textContent === "tree"), "the toggle")).click();
    const node = await until(() => host.querySelector(".jt-node"), "the tree");
    assert.equal(host.querySelectorAll("a,[href]").length, 0, "an address is no link there either");
    const esc = host.querySelectorAll(".hc");
    assert.equal(esc.length, 1, "only the string with an escape in it carries a hover card");
    assert.ok(esc[0].querySelector(".ctl-mark"), "the character is drawn as a marker");
    assert.ok(!host.textContent.includes("\u202e"), "and raw nowhere");
    sameNodes([...new Set([...host.querySelectorAll(".ctl-mark")].map((m) => m.closest(".jt-row")))], [esc[0].closest(".jt-row")], "an ordinary value beside it draws no marker");
    assert.equal(host.querySelectorAll(".jt-hidden").length, 0, "no hidden count");
    assert.ok(node.textContent.includes("{ d, e }"), "the closed node keeps its preview");
    render(null, host);
});
