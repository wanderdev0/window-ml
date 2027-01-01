// visible-text.test.mjs — argument keys and values on an approval surface show control and direction characters visibly (src/agent/security.ts, src/sidebar/visible-text.tsx): the args tree, the one-line previews, the page card's arguments, a site's quoted words, and the warning. Every row reads the drawn text.
import { test, before, after } from "node:test";
import assert from "node:assert";
import { sameNodeLoose } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
const require_ = createRequire(import.meta.url);

let h, render, sec, V, CodeBlock, services, doc, win, D, ApprovalBody, PageAskFacts, SiteQuote, SiteWaitPrompt, JsonNode, site;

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
    sec = await import("../src/agent/security.ts");
    site = await import("../src/site-requests.ts");
    V = await import("../src/sidebar/visible-text.tsx");
    ({ CodeBlock } = await import("../src/sidebar/code-block.tsx"));
    services = await import("../src/sidebar/services.ts");
    D = await import("../src/sidebar/transcript/agent-detail.tsx");
    ({ JsonNode } = await import("../src/sidebar/transcript/json-tree.tsx"));
    ({ ApprovalBody } = await import("../src/sidebar/card/card-approval.tsx"));
    ({ PageAskFacts } = await import("../src/sidebar/transcript/page-ask-card.tsx"));
    ({ SiteQuote, SiteWaitPrompt } = await import("../src/sidebar/card/card-start.tsx"));
});
after(() => { render(null, doc.getElementById("root")); doc.defaultView.close(); });

/** Draws one node and gives the root to `body`. */
function drawn(node, body) {
    const root = doc.getElementById("root");
    try { render(null, root); render(node, root); return body(root); } finally { render(null, root); }
}
const hex = (c) => c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0");
const mark = (c) => `⟨U+${hex(c)}⟩`;
/** The class by its range edges, then one of each kind the helper had before: format, zero-width, tag, default-ignorable, private use. */
const EDGES = ["\u0000", "\u0008", "\u000b", "\u000d", "\u001f", "\u007f", "\u0080", "\u009f", "\u2028", "\u2029"];
const KINDS = ["\u202e", "\u2066", "\u200b", "\ufeff", "\u00ad", "\ufe0f", "\u3164", "\ue000", "\u{e0041}"];
const CLASS = [...EDGES, ...KINDS];
/** Just outside each edge: drawn as they are. */
const OUTSIDE = [" ", "~", "\u00a0", "\u2027", "\u2030", "é", "文", "🙂"];
/** A character inside JSON text: what JSON.stringify writes for one it escapes, else `\\uXXXX` for each UTF-16 unit. */
const inJson = (c) => { const j = JSON.stringify(c).slice(1, -1); return j === c ? c.split("").map((u) => `\\u${u.charCodeAt(0).toString(16).padStart(4, "0")}`).join("") : j; };
const rawIn = (text) => CLASS.filter((c) => text.includes(c)).map(hex);

// --- the helper: the class, and its one-line form ---

test("visibleControls marks every character of the class, by its edges, and nothing beside them", () => {
    for (const c of CLASS) assert.equal(sec.visibleControls(`a${c}b`), `a${mark(c)}b`, hex(c));
    for (const c of OUTSIDE) assert.equal(sec.visibleControls(`a${c}b`), `a${c}b`, hex(c));
    assert.equal(sec.visibleControls("a\n\tb"), "a\n\tb", "a line feed and a tab stay on a surface of several lines");
});

test("visibleControlsLine marks the line feed and the tab too", () => {
    for (const c of ["\n", "\t", ...CLASS]) assert.equal(sec.visibleControlsLine(`a${c}b`), `a${mark(c)}b`, hex(c));
    for (const c of OUTSIDE) assert.equal(sec.visibleControlsLine(`a${c}b`), `a${c}b`, hex(c));
});

test("inside JSON the class is written as escapes, which parse to the same value; the two forms cover the same characters", () => {
    for (const c of CLASS) {
        const text = sec.visibleEscapes(JSON.stringify({ [`x${c}y`]: `p${c}q` }));
        assert.ok(text.includes(`x${inJson(c)}y`), hex(c));
        assert.deepEqual(JSON.parse(text), { [`x${c}y`]: `p${c}q` }, hex(c));
    }
    const differ = [];
    for (let n = 0; n <= 0x10ffff; n++) {
        const c = String.fromCodePoint(n);
        if ((sec.visibleControls(c) !== c) !== (sec.visibleEscapes(c) !== c)) differ.push(hex(c));
    }
    assert.deepEqual(differ, []);
});

test("a lone surrogate is shown in both forms, and half of a pair is never made by a cut", () => {
    for (const c of ["\ud83d", "\ude42"]) {
        const args = { [`x${c}y`]: `p${c}q` }, esc = `\\u${c.charCodeAt(0).toString(16)}`;
        assert.equal(sec.visibleControls(`a${c}b`), `a⟨U+${hex(c)}⟩b`);
        drawn(h(D.RawArgs, { args }), (root) => {
            const text = root.querySelector(".jt-args").textContent;
            assert.ok(text.includes(`"x${esc}y"`) && text.includes(`"p${esc}q"`), text);
            assert.deepEqual(JSON.parse(text), args);
        });
    }
    assert.equal(sec.visibleControls("🙂"), "🙂", "a whole pair is one character");
    for (let n = 40; n < 64; n++) drawn(h(ApprovalBody, { st: step({ k: "z".repeat(n) + "🙂🙂🙂" }), hash: "aaaa1111", goal: "" }), (root) => sameNodeLoose(root.querySelector(".action-body .ctl-mark"), null, `cut near ${n}`));
});

test("a character above U+FFFF is two escapes in the args tree, and the drawn text parses back", () => {
    const args = { "k\u{e0041}": "v\u{e0041}" };
    drawn(h(D.RawArgs, { args }), (root) => {
        const text = root.querySelector(".jt-args").textContent;
        assert.ok(text.includes('"k\\udb40\\udc41"'), text);
        assert.deepEqual(JSON.parse(text), args);
    });
});

// --- the args tree, at every depth ---

const TREE_PLACES = [
    ["a top-level key", (s) => ({ [s]: 1 })],
    ["a top-level string value", (s) => ({ k: s })],
    ["a nested key", (s) => ({ a: { b: { [s]: 1 } } })],
    ["a nested string value", (s) => ({ a: { b: { c: s } } })],
    ["a key in a list element", (s) => ({ list: [{ [s]: 1 }] })],
    ["a string in a list", (s) => ({ list: [[s]] })],
];
for (const [place, build] of TREE_PLACES) {
    test(`the args tree shows the class in ${place}`, () => {
        for (const c of ["\n", "\t", ...CLASS]) drawn(h(D.RawArgs, { args: build(`x${c}y`) }), (root) => {
            const tree = root.querySelector(".jt-args").textContent;
            assert.ok(tree.includes(`x${inJson(c)}y`), `${hex(c)} in ${JSON.stringify(tree)}`);
            assert.deepEqual(rawIn(tree), [], hex(c));
        });
    });
}

test("a key the schema describes, and one it does not name, show the class", () => {
    const schema = { properties: { "x\u202ey": { description: "a field" } } };
    drawn(h(D.RawArgs, { args: { "x\u202ey": 1, "p\u200bq": 2 }, schema }), (root) => {
        assert.match(root.querySelector(".jt-key-doc .jt-key-name").textContent, /^x\\u202ey$/);
        assert.match(root.querySelector(".jt-key-unknown .jt-key-text").textContent, /^"p\\u200bq"$/);
    });
});

test("a long string shows the class while it is cut", () => {
    drawn(h(JsonNode, { v: { k: `x\u202ey${"z".repeat(300)}` }, visible: true, defaultOpen: true }), (root) => {
        const text = root.querySelector(".jt-string").textContent;
        assert.ok(root.querySelector(".jt-more"), "the string is cut");
        assert.ok(text.includes("x\\u202ey"), text);
        assert.deepEqual(rawIn(text), []);
    });
});

test("two keys that differ only in a character of the class draw as two different keys", () => {
    drawn(h(D.RawArgs, { args: { ab: 1, "a\u200bb": 2, "a\u202eb": 3 } }), (root) => {
        const keys = [...root.querySelectorAll(".jt-key-text")].map((k) => k.textContent);
        assert.deepEqual(keys, ['"ab"', '"a\\u200bb"', '"a\\u202eb"']);
    });
});

test("a marker is its own element, and the same text typed in an argument is not", () => {
    drawn(h(D.RawArgs, { args: { real: "a\u202eb", typed: "a\\u202eb" } }), (root) => {
        const [real, typed] = root.querySelectorAll(".jt-val");
        assert.deepEqual([...real.querySelectorAll(".ctl-mark")].map((m) => m.textContent), ["\\u202e"]);
        assert.ok(typed.textContent.startsWith('"a\\\\u202eb"'), "a typed backslash is doubled");
        sameNodeLoose(typed.querySelector(".ctl-mark"), null);
    });
});

test("a collapsed object's preview shows the class in the keys it names", () => {
    drawn(h(JsonNode, { v: { "x\u202ey\nz\u2028": 1 }, defaultOpen: false, visible: true }), (root) => {
        const p = root.querySelector(".jt-preview").textContent;
        assert.equal(p, "{ x\\u202ey\\nz\\u2028 }");
    });
});

test("a tree marks the class with no prop asking for it", () => {
    drawn(h(JsonNode, { v: { k: "a\u200bb", plain: "a b" }, defaultOpen: true }), (root) => {
        assert.deepEqual([...root.querySelectorAll(".ctl-mark")].map((m) => m.textContent), ["\\u200b"]);
        assert.ok(!root.textContent.includes("\u200b"));
        const plain = [...root.querySelectorAll(".jt-row")].find((r) => r.textContent.startsWith('"plain"'));
        assert.equal(plain.textContent, '"plain":"a b"', "an ordinary value beside it is drawn as it is");
        sameNodeLoose(plain.querySelector(".ctl-mark"), null);
    });
});

test("arguments that are not an object show the class in the text view", () => {
    drawn(h(D.RawArgs, { args: "x\u202ey\u0085z\r\nnext" }), (root) => {
        const text = root.querySelector(".jt-args").textContent;
        assert.ok(text.includes("x⟨U+202E⟩y⟨U+0085⟩z⟨U+000D⟩\nnext"), JSON.stringify(text));
        assert.deepEqual(rawIn(text), []);
    });
});

// --- the one-line previews ---

const step = (args, over = {}) => ({ step: 1, seq: 1, tool: "send_note", pending: true, awaitingApproval: true, arguments: args, ...over });

test("the In cell's one-line preview shows the class, the characters a whitespace collapse would take included", () => {
    for (const c of ["\ufeff", "\u2028", "\u2029", ...CLASS]) for (const args of [{ [`x${c}y`]: 1 }, { k: `x${c}y` }, { l: [{ [`x${c}y`]: 1 }] }])
        drawn(h(D.ToolStep, { st: step(args), hash: "aaaa1111" }), (root) => {
            const text = root.querySelector(".io-preview").textContent;
            assert.ok(text.includes(`x${inJson(c)}y`), `${hex(c)} in ${JSON.stringify(text)}`);
            assert.deepEqual(rawIn(text), [], hex(c));
        });
});

test("the off-mode card's inline JSON shows the class in keys and values", () => {
    for (const c of CLASS) for (const args of [{ [`x${c}y`]: 1 }, { k: `x${c}y` }, { l: [{ [`x${c}y`]: 1 }] }])
        drawn(h(ApprovalBody, { st: step(args), hash: "aaaa1111", goal: "" }), (root) => {
            const text = root.querySelector(".disc-body code").textContent;
            assert.ok(text.includes(`x${inJson(c)}y`), `${hex(c)} in ${JSON.stringify(text)}`);
            assert.deepEqual(rawIn(text), [], hex(c));
        });
});

// --- a code block ---

test("a numbered code block shows the class on every line, as one without numbers does", () => {
    for (const lineNumbers of [false, true])
        drawn(h(CodeBlock, { text: "a\u202eb\nc\u200bd", lang: "text", visible: "prose", lineNumbers }), (root) => {
            const lines = lineNumbers ? [...root.querySelectorAll(".lcode")].map((l) => l.textContent) : root.querySelector("code").textContent.split("\n");
            assert.deepEqual(lines, ["a⟨U+202E⟩b", "c⟨U+200B⟩d"]);
            assert.equal(root.querySelectorAll(".ctl-mark").length, 2);
        });
});

test("a link in a code block stays a link right after a marked character, numbered or not; an address that holds one is no link", () => {
    const links = { step: () => ({ seq: 1, tip: "" }), open() {}, jump() {}, tip: () => ({}) };
    const text = '["\u200bhttps://a.example/x?q=1",\n"\u200b@tool:abc1234", "https://b.example/\u200bz"]';
    for (const lineNumbers of [false, true])
        drawn(h(CodeBlock, { text, lang: "json", links, visible: "json", lineNumbers }), (root) => {
            const anchors = [...root.querySelectorAll("a.out-link")];
            assert.deepEqual(anchors.map((a) => [a.getAttribute("href") ?? a.dataset.ptr, a.textContent]), [["https://a.example/x?q=1", "https://a.example/x?q=1"], ["abc1234", "@tool:abc1234"]]);
            assert.deepEqual([...root.querySelectorAll(".ctl-mark")].map((m) => m.textContent), ["\\u200b", "\\u200b", "\\u200b"]);
        });
});

test("visibleHtml marks the text between the tags and leaves every tag as it was", () => {
    assert.equal(V.visibleHtml('<a data-raw="x\u202ey">x\u202ey</a>'), '<a data-raw="x\u202ey">x<span class="ctl-mark">⟨U+202E⟩</span>y</a>');
});

// --- the sentence of an approval ---

test("a click on the sentence's link opens the exact address", () => {
    const was = services.services(), opened = [];
    services.installServices({ ...was, openLink: (u) => { opened.push(u); } });
    try {
        const url = "https://a.example/x\u200by";
        drawn(h(ApprovalBody, { st: step({ url }, { tool: "fetch_url" }), hash: "r1", goal: "" }), (root) =>
            root.querySelector("a.action-link").dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true })));
        assert.deepEqual(opened, [new URL(url).href], "the canonical address, which is the one requested");
    } finally { services.installServices(was); }
});

test("the approval sentence shows the class in every part of it, and its link keeps the exact address", () => {
    for (const c of CLASS) {
        const x = `x${c}y`, shown = `x${mark(c)}y`;
        const act = (over, args = {}, tool = "click") => step(args, { tool, renderIn: { type: "action", verb: "Click", kind: "button", target: "Buy", ...over } });
        const link = `https://a.example/${x}`;
        for (const [st, where] of [
            [act({ target: x }), "the page's name"], [act({ kind: x }), "the page's kind"], [act({}, { selector: x }), "selector"],
            [act({}, { text: x }, "type"), "input"], [step({ url: link }, { tool: "navigate" }), "link"], [step({}, { tool: x }), "tool name"],
        ]) drawn(h(ApprovalBody, { st, hash: "aaaa1111", goal: "" }), (root) => {
            const line = root.querySelector(".action-sentence");
            assert.ok(line.textContent.includes(shown), `${where}, ${hex(c)} in ${JSON.stringify(line.textContent)}`);
            assert.deepEqual(rawIn(line.textContent), [], `${where}, ${hex(c)}`);
            assert.ok(line.querySelector(".ctl-mark"), where);
            if (where === "link") assert.equal(line.querySelector("a").getAttribute("href"), link);
        });
        for (const [st, selector] of [[act({ crossOrigin: x }), ".action-page .xorigin-host"], [step({}, { tool: "send_report", renderIn: { type: "action", verb: "Run", offMachine: x } }), ".xorigin-host"]])
            drawn(h(ApprovalBody, { st, hash: "aaaa1111", goal: "" }), (root) => assert.equal(root.querySelector(selector).textContent, shown, hex(c)));
    }
});

test("typed text in the sentence shows its line feeds and tabs, and a typed marker is not an element", () => {
    drawn(h(ApprovalBody, { st: step({ text: "a\n\tb ⟨U+202E⟩" }, { tool: "type" }), hash: "aaaa1111", goal: "" }), (root) => {
        const b = root.querySelector(".action-target");
        assert.equal(b.textContent, "a⟨U+000A⟩⟨U+0009⟩b ⟨U+202E⟩");
        assert.equal(b.querySelectorAll(".ctl-mark").length, 2);
    });
});

// --- the page card's arguments ---

const pageAsk = (args) => ({ id: "a0123456789abcdef01234567", kind: "page", state: "pending", raisedAt: 0, facts: { origin: "https://shop.example", tool: "add_item", builtinName: false, args, secrets: [] } });

test("the page card's arguments show the class in keys and values, at every depth", () => {
    for (const [place, build] of TREE_PLACES) for (const c of CLASS)
        drawn(h(PageAskFacts, { a: pageAsk(build(`x${c}y`)) }), (root) => {
            const text = root.querySelector(".page-ask-args code").textContent;
            assert.ok(text.includes(`x${inJson(c)}y`), `${place}, ${hex(c)} in ${JSON.stringify(text)}`);
            assert.deepEqual(rawIn(text), [], `${place}, ${hex(c)}`);
        });
});

test("the page card's cut arguments show the class in the cut view and in the whole", () => {
    drawn(h(PageAskFacts, { a: pageAsk({ first: "x\u202ey", long: "z".repeat(7000), last: "p\u200bq" }) }), (root) => {
        const [cut, whole] = [...root.querySelectorAll(".page-ask-args code")].map((e) => e.textContent);
        assert.ok(cut.includes("x\\u202ey"));
        assert.ok(whole.includes("x\\u202ey") && whole.includes("p\\u200bq"));
        assert.deepEqual([rawIn(cut), rawIn(whole)], [[], []]);
    });
});

test("the page card's string arguments keep their lines, and a typed marker is not an element", () => {
    drawn(h(PageAskFacts, { a: pageAsk("one\u202e\r\n\ttwo ⟨U+202E⟩ <b>") }), (root) => {
        const code = root.querySelector(".page-ask-args code");
        assert.ok(code.textContent.includes("one⟨U+202E⟩⟨U+000D⟩") && code.textContent.includes("\ttwo ⟨U+202E⟩ <b>"), JSON.stringify(code.textContent));
        assert.deepEqual([...code.querySelectorAll(".ctl-mark")].map((m) => m.textContent), ["⟨U+202E⟩", "⟨U+000D⟩"]);
    });
});

// --- a site's quoted words ---

test("a site's quote and its waiting prompt show the class and keep their lines", () => {
    for (const c of CLASS) {
        drawn(h(SiteQuote, { label: "The task", text: `a${c}b\n\tc` }), (root) => assert.equal(root.querySelector(".start-quote").textContent, `a${mark(c)}b\n\tc`, hex(c)));
        drawn(h(SiteWaitPrompt, { s: { siteWait: { prompt: `a${c}b\n\tc`, site: "https://forum.example", ts: 0 } } }), (root) => assert.equal(root.querySelector(".start-quote").textContent, `a${mark(c)}b\n\tc`, hex(c)));
    }
});

test("a site's reason for asking is stored exactly as sent: the marker is made where it is drawn", () => {
    const reasonOf = (reason) => site.askAccess({ v: site.REQUESTS_SCHEMA, entries: [] }, { always: [], session: [], denied: [], agents: {}, selfApprove: [] }, { reason },
        { origin: "https://a.example", domain: "a.example", gesture: true, sitesMayAsk: true, openedByAgent: false, now: 1_000_000 }).created.reason;
    for (const c of CLASS) assert.equal(reasonOf(`a${c}b`), `a${c}b`, hex(c));
});

// --- the warning reads keys and nested values ---

test("the warning covers the class in keys and values at every depth, and counts each once", () => {
    for (const [place, build] of TREE_PLACES) for (const c of CLASS)
        assert.match(sec.suspiciousArgsWarning(build(`x${c}y`)), /^⚠ WARNING: 1 hidden\/suspicious character/, `${place}, ${hex(c)}`);
    assert.match(sec.suspiciousArgsWarning({ "a\u202e": { "b\u200b": ["\u0085"] } }), /WARNING: 3 .*RIGHT-TO-LEFT OVERRIDE, ZERO WIDTH SPACE, CONTROL CHARACTER/);
});

// --- a listed emoji sequence is drawn as it is ---

const HEART = "\u2764\ufe0f", FAMILY = "\u{1f468}\u200d\u{1f469}\u200d\u{1f467}";
const tags = (s) => [...s].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join("");
const ENGLAND = `\u{1f3f4}${tags("gbeng")}\u{e007f}`;
const LISTED = [HEART, FAMILY, ENGLAND, "1\ufe0f\u20e3"];
/** Text that holds the same characters outside a listed sequence, and the ones that are marked. */
const UNLISTED = [
    ["a\ufe0f", ["\ufe0f"]], [`${HEART}\ufe0f`, ["\ufe0f"]], ["\u2764\ufe0e", ["\ufe0e"]],
    ["\u{1f468}\u200d", ["\u200d"]], [`${FAMILY}\u200d`, ["\u200d"]], ["a\u200db", ["\u200d"]],
    ["a\u{e0041}", ["\u{e0041}"]], [`${ENGLAND}${tags("x")}`, [tags("x")]],
    [`\u{1f3f4}${tags("gbenh")}\u{e007f}`, [...tags("gbenh"), "\u{e007f}"]],
    [`${HEART}\u202e${FAMILY}`, ["\u202e"]], [`\u200b${HEART}`, ["\u200b"]],
];

test("a listed emoji sequence has no marker in the tree, the page card's JSON, the inline JSON or the sentence, and draws no warning", () => {
    for (const s of LISTED) {
        assert.deepEqual([sec.visibleControls(s), sec.visibleControlsLine(s), sec.visibleEscapes(s)], [s, s, s]);
        assert.equal(sec.suspiciousArgsWarning({ [s]: [`a ${s} b`] }), "");
        const args = { [`k${s}`]: `a ${s} b` };
        for (const [what, node] of [
            ["tree", h(JsonNode, { v: args, visible: true, allOpen: true, defaultOpen: true })],
            ["page card", h(PageAskFacts, { a: pageAsk(args) })],
            ["inline JSON", h(ApprovalBody, { st: step(args), hash: "r1", goal: "g" })],
            ["sentence", h(ApprovalBody, { st: step(args, { tool: "type", renderIn: { type: "action", verb: "Type", kind: "field", input: `a ${s} b`, target: `k${s}` } }), hash: "r1", goal: "" })],
        ]) drawn(node, (root) => {
            assert.ok(root.textContent.includes(`a ${s} b`) && root.textContent.includes(`k${s}`), `${what}: ${JSON.stringify(root.textContent)}`);
            sameNodeLoose(root.querySelector(".ctl-mark"), null, `${what}, ${JSON.stringify(s)}`);
        });
    }
});

test("the same characters outside a listed sequence are marked, and the warning counts exactly the marked ones", () => {
    for (const [text, marked] of UNLISTED) {
        const got = (form) => sec.markedParts(text, form).filter((p) => p.mark).map((p) => p.text);
        assert.deepEqual(got("prose"), marked.map(mark), JSON.stringify(text));
        assert.deepEqual(got("json"), marked.map(inJson), JSON.stringify(text));
        assert.match(sec.suspiciousArgsWarning({ k: text }), new RegExp(`WARNING: ${marked.length} hidden`), JSON.stringify(text));
    }
});

test("JSON text with emoji and a marked character parses back to the same value", () => {
    for (const s of [...LISTED, ...UNLISTED.map(([t]) => t)]) assert.deepEqual(JSON.parse(sec.visibleEscapes(JSON.stringify({ [s]: s }))), { [s]: s });
});

test("clean arguments, and arguments that hold themselves, draw no warning", () => {
    const loop = { a: 1 }; loop.self = loop;
    for (const args of [null, undefined, {}, { k: "plain\n\ttext é 文" , n: [1, true, null] }, loop]) assert.equal(sec.suspiciousArgsWarning(args), "");
});
