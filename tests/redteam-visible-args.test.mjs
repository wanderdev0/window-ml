// redteam-visible-args.test.mjs — argument keys and values on an approval surface show control and direction characters visibly.
// What a hostile page or model must not get: a key, a value, an element's own text or a typed string that draws a character
// which reorders or hides the rest, or typed words that pass for a marker.
// Markers, the class and the written forms are read from src/agent/security.ts; the element class from src/sidebar/visible-text.tsx.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
const require_ = createRequire(import.meta.url);

let h, render, sec, site, ui, D, JsonNode, ApprovalBody, PageAskFacts, SiteQuote, SiteWaitPrompt, StartAskBody, IntentSentence, buildClickTool, buildTypeTool, hostOf;
let doc, win;
const copied = [];

before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div><div id='page'></div></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
    win = dom.window;
    globalThis.window = win;
    globalThis.document = win.document;
    globalThis.Node = win.Node;
    globalThis.NodeFilter = win.NodeFilter;
    globalThis.HTMLElement = win.HTMLElement;
    globalThis.Element = win.Element;
    globalThis.getComputedStyle = win.getComputedStyle.bind(win);
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async (t) => { copied.push(t); } }, platform: "Test" } });
    doc = win.document;
    ({ h, render } = require_("preact"));
    sec = await import("../src/agent/security.ts");
    site = await import("../src/site-requests.ts");
    ui = await import("../src/sidebar/ui-kit.tsx");
    D = await import("../src/sidebar/transcript/agent-detail.tsx");
    ({ JsonNode } = await import("../src/sidebar/transcript/json-tree.tsx"));
    ({ ApprovalBody } = await import("../src/sidebar/card/card-approval.tsx"));
    ({ PageAskFacts } = await import("../src/sidebar/transcript/page-ask-card.tsx"));
    ({ SiteQuote, SiteWaitPrompt, StartAskBody } = await import("../src/sidebar/card/card-start.tsx"));
    ({ IntentSentence } = await import("../src/sidebar/transcript/summaries.tsx"));
    ({ buildClickTool, buildTypeTool } = await import("../src/tools/builtin-tools.ts"));
    ({ hostOf } = await import("../src/agent-start.ts"));
});
after(() => { render(null, doc.getElementById("root")); });
beforeEach(() => { copied.length = 0; ui.ctxMenu.value = null; });

// --- the ruled class, named by its range edges and its kinds; outside characters beside each edge ---

const EDGES = ["\u0000", "\u0001", "\u0008", "\u000b", "\u000c", "\u000d", "\u000e", "\u001f", "\u007f", "\u0080", "\u0085", "\u009f", "\u2028", "\u2029"];
const KINDS = ["\u00ad", "\u061c", "\u180e", "\u200b", "\u200c", "\u200d", "\u200e", "\u200f", "\u202a", "\u202e", "\u2060", "\u2066", "\u206f", "\ufeff", "\ufff9", "\ufffb",
    "\u{e0001}", "\u{e0020}", "\u{e007f}", "\u034f", "\u115f", "\u1160", "\u17b4", "\u17b5", "\u180b", "\u180d", "\u180f", "\u3164", "\ufe00", "\ufe0f", "\uffa0", "\u{e0100}",
    "\ue000", "\uf8ff", "\u{f0000}", "\u{ffffd}", "\u{100000}", "\u{10fffd}"];
const CLASS = [...EDGES, ...KINDS];
const OUTSIDE = [" ", "~", "\u00a0", "\u2027", "\u2030", "é", "文", "\u{1D11E}"];
const SURROGATES = ["\ud83d", "\ude42"];
const MARK_CLS = ".ctl-mark";

const hex = (c) => c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0");
const prose = (c) => sec.controlMark(c, "prose");
const json = (c) => sec.controlMark(c, "json");
/** Whether JSON.stringify writes the character as itself inside a string, so a JSON surface sees the raw character. */
const jsonRaw = (c) => JSON.stringify(c).slice(1, -1) === c;
/** A JSON surface shows a marker element for a character that arrives raw; one JSON.stringify already escaped is plain text. */
const expectMark = (scope, c, where) => {
    if (jsonRaw(c)) assert.ok(scope.querySelector(MARK_CLS), `${where}, ${hex(c)}: the marker is its own element`);
    else assert.equal(scope.querySelector(MARK_CLS), null, `${where}, ${hex(c)}: already escaped, stays plain text`);
};

/** Characters of the ruled class drawn raw in `text`; LF and TAB count on a surface of one line. */
function rawMarked(text, line = false) {
    const seen = line ? sec.visibleControlsLine : sec.visibleControls;
    const out = [];
    for (const ch of text) if (seen(ch) !== ch) out.push(hex(ch));
    return out;
}
const expectNoRaw = (text, where, line = false) => assert.deepEqual(rawMarked(text, line), [], `${where}: raw class characters in ${JSON.stringify(text)}`);
const drawn = (node, body) => { const root = doc.getElementById("root"); try { render(null, root); render(node, root); return body(root); } finally { render(null, root); } };
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const fire = (el, type) => el.dispatchEvent(new win.Event(type, { bubbles: false }));

const step = (args, over = {}) => ({ step: 1, seq: 1, tool: "send_note", pending: true, awaitingApproval: true, arguments: args, ...over });

// --- the class and the two written forms ---

test("argument keys and values on an approval surface show control and direction characters visibly: the two helpers agree on every code point", () => {
    for (const c of CLASS) {
        const p = prose(c), j = json(c);
        assert.match(p, /^⟨U\+[0-9A-F]{4,6}⟩$/, `prose form of ${hex(c)}: ${JSON.stringify(p)}`);
        assert.match(j, /^\\(?:u[0-9a-f]{4}(?:\\u[0-9a-f]{4})?|[bfrt])$/, `json form of ${hex(c)}: ${JSON.stringify(j)}`);
        assert.equal(sec.visibleControls(`a${c}b`), `a${p}b`, hex(c));
        assert.equal(sec.visibleEscapes(`a${c}b`), `a${j}b`, hex(c));
        assert.deepEqual(JSON.parse(`"${j}"`), c, `json form parses back to ${hex(c)}`);
        if (c.codePointAt(0) > 0xffff) assert.equal(j.length, 12, `two UTF-16 units for ${hex(c)}`);
    }
    for (const c of OUTSIDE) {
        assert.equal(sec.visibleControls(`a${c}b`), `a${c}b`, hex(c));
        assert.equal(sec.visibleEscapes(`a${c}b`), `a${c}b`, hex(c));
    }
    assert.equal(sec.visibleControls("a\n\tb"), "a\n\tb", "on several lines the line feed and the tab stay");
    assert.equal(sec.visibleControlsLine("a\n\tb"), `a${prose("\n")}${prose("\t")}b`, "on one line they are shown");
    const differ = [];
    for (let n = 0; n <= 0x10ffff; n++) {
        const c = String.fromCodePoint(n);
        if ((sec.visibleControls(c) !== c) !== (sec.visibleEscapes(c) !== c)) differ.push(hex(c));
    }
    assert.deepEqual(differ, []);
});

// --- the args tree ---

const TREE_PLACES = [
    ["a top-level key", (s) => ({ [s]: 1 })],
    ["a top-level string value", (s) => ({ k: s })],
    ["a nested key", (s) => ({ a: { b: { [s]: 1 } } })],
    ["a nested string value", (s) => ({ a: { b: { c: s } } })],
    ["a key in a list element", (s) => ({ list: [{ [s]: 1 }] })],
    ["a string in a list", (s) => ({ list: [[s]] })],
];

test("the args tree shows control and direction characters as escapes in every key and string, and the drawn text is the same arguments", () => {
    // This row gives RawArgs no schema, so no key is documented or flagged unknown and no `.tt-pop` tooltip is drawn.
    // A case that did draw one (a schema description or an unknown key) would add its text and skip the parse.
    for (const [place, build] of TREE_PLACES) {
        let parsed = 0, noPopup = 0;
        for (const c of CLASS) {
            const args = build(`x${c}y`);
            drawn(h(D.RawArgs, { args }), (root) => {
                const tree = root.querySelector(".jt-args");
                const text = tree.textContent;
                assert.ok(text.includes(`x${json(c)}y`), `${place}, ${hex(c)} in ${JSON.stringify(text)}`);
                expectNoRaw(text, `${place}, ${hex(c)}`);
                expectMark(tree, c, place);
                if (tree.querySelector(".tt-pop")) return;
                noPopup++;
                assert.deepEqual(JSON.parse(text), args, `${place}, ${hex(c)}: the drawn text parses back`);
                parsed++;
            });
        }
        assert.ok(parsed > 0, `${place}: at least one case parsed back`);
        assert.equal(parsed, noPopup, `${place}: every case with no popup parsed back`);
    }
});

test("keys that differ only in a control or direction character draw as different keys, and a typed marker is plain text", () => {
    drawn(h(D.RawArgs, { args: { ab: 1, "a\u200bb": 2, "a\u202eb": 3 } }), (root) => {
        const keys = [...root.querySelectorAll(".jt-key-text")].map((k) => k.textContent);
        assert.equal(new Set(keys).size, 3, JSON.stringify(keys));
        assert.deepEqual(JSON.parse(root.querySelector(".jt-args").textContent), { ab: 1, "a\u200bb": 2, "a\u202eb": 3 });
    });
    const typed = "a\\u202eb ⟨U+202E⟩";
    for (const args of [{ k: typed }, { [typed]: "v" }]) drawn(h(D.RawArgs, { args }), (root) => {
        const tree = root.querySelector(".jt-args");
        assert.equal(tree.querySelectorAll(MARK_CLS).length, 0, "typed marker-looking text is not a marker");
        assert.deepEqual(JSON.parse(tree.textContent), args);
    });
});

test("a lone surrogate and a character above U+FFFF draw as UTF-16 escapes, and the drawn text parses back", () => {
    for (const c of SURROGATES) {
        const args = { [`x${c}y`]: `p${c}q` };
        drawn(h(D.RawArgs, { args }), (root) => {
            const text = root.querySelector(".jt-args").textContent;
            assert.ok(text.includes(`x\\u${c.charCodeAt(0).toString(16)}y`) && text.includes(`p\\u${c.charCodeAt(0).toString(16)}q`), JSON.stringify(text));
            assert.deepEqual(JSON.parse(text), args);
        });
    }
    const astral = { "k\u{e0041}": "v\u{e0041}" };
    drawn(h(D.RawArgs, { args: astral }), (root) => {
        const text = root.querySelector(".jt-args").textContent;
        const j = json("\u{e0041}");
        assert.equal(j.length, 12, "two UTF-16 units");
        assert.ok(text.includes(`k${j}`) && text.includes(`v${j}`), JSON.stringify(text));
        assert.deepEqual(JSON.parse(text), astral);
    });
    drawn(h(D.RawArgs, { args: { k: "v\u{1D11E}" } }), (root) => {
        const text = root.querySelector(".jt-args").textContent;
        assert.ok(text.includes("\u{1D11E}"), "a character outside the class above U+FFFF stays whole");
        assert.equal(root.querySelector(MARK_CLS), null);
    });
});

test("a collapsed object's preview and a string's hover card show control and direction characters, each marker in its own element", async () => {
    drawn(h(JsonNode, { v: { "x\u202ey": { z: 1 }, "a\u200bb": { y: 2 } }, defaultOpen: false, visible: true }), (root) => {
        const p = root.querySelector(".jt-preview");
        assert.ok(p.textContent.includes(`x${json("\u202e")}y`) && p.textContent.includes(`a${json("\u200b")}b`), JSON.stringify(p.textContent));
        expectNoRaw(p.textContent, "collapsed preview");
        assert.deepEqual([...p.querySelectorAll(MARK_CLS)].map((m) => m.textContent), [json("\u202e"), json("\u200b")]);
    });
    const root = doc.getElementById("root");
    try {
        render(null, root);
        render(h(D.RawArgs, { args: { script: "a\u202eb\nc\u202ad\r" } }), root);
        const trig = root.querySelector(".hc");
        assert.ok(trig, "a string with escapes has a hover card");
        fire(trig, "pointerenter");
        await wait(450);
        const card = trig.querySelector(".hc-card");
        assert.ok(card, "the card opened");
        const text = card.querySelector(".hc-text").textContent;
        assert.equal(text, `a${prose("\u202e")}b\nc${prose("\u202a")}d${prose("\u000d")}`);
        expectNoRaw(text, "hover card");
        assert.equal(card.querySelectorAll(MARK_CLS).length, 3);
        fire(trig, "pointerleave");
        await wait(20);
    } finally { render(null, root); }
});

// --- the one-line previews ---

test("the In cell's one-line preview shows control and direction characters in keys and values, and short arguments parse back", () => {
    for (const [place, build] of TREE_PLACES) for (const c of CLASS) {
        const args = build(`x${c}y`);
        drawn(h(D.ToolStep, { st: step(args), hash: "aaaa1111" }), (root) => {
            const p = root.querySelector(".io-preview");
            assert.ok(p.textContent.includes(`x${json(c)}y`), `${place}, ${hex(c)} in ${JSON.stringify(p.textContent)}`);
            expectNoRaw(p.textContent, `${place}, ${hex(c)}`, true);
            expectMark(p, c, place);
            assert.deepEqual(JSON.parse(p.textContent), args, `${place}, ${hex(c)}`);
        });
    }
});

test("the card's inline JSON fallback shows control and direction characters in keys and values, and short arguments parse back", () => {
    for (const [place, build] of TREE_PLACES) for (const c of CLASS) {
        const args = build(`x${c}y`);
        drawn(h(ApprovalBody, { st: step(args), hash: "aaaa1111", goal: "" }), (root) => {
            // The arguments are the card's Arguments fold (`.action-codeblk`, open for a tool's sentence).
            const body = root.querySelector(".action-codeblk");
            assert.ok(body, `${place}, ${hex(c)}`);
            assert.ok(body.textContent.includes(`x${json(c)}y`), `${place}, ${hex(c)} in ${JSON.stringify(body.textContent)}`);
            // The JSON block is several lines: the line feeds between its rows stay; every ruled character is still marked.
            expectNoRaw(body.textContent, `${place}, ${hex(c)}`);
            expectMark(body, c, place);
            assert.deepEqual(JSON.parse(body.textContent.slice(body.textContent.indexOf("{"), body.textContent.lastIndexOf("}") + 1)), args, `${place}, ${hex(c)}`);
        });
    }
});

// --- the intent sentence ---

const act = (over, args = {}, tool = "click") => step(args, { tool, renderIn: { type: "action", verb: "Click", kind: "button", target: "Buy", ...over } });

test("every part of an approval sentence shows control and direction characters as markers, and its link keeps the raw address", () => {
    for (const c of CLASS) {
        const x = `x${c}y`, shown = `x${prose(c)}y`;
        for (const [where, st] of [
            // The reply's kind, target and crossOrigin are the page's words: drawn apart in `.action-page`.
            ["target", act({ target: x })], ["kind", act({ kind: x })], ["crossOrigin", act({ crossOrigin: x })],
            // The statement comes from the call's own arguments: its tool name, typed text, the server it goes to, a URL.
            ["tool name", act({}, {}, x)], ["typed input", act({}, { text: x }, "type")],
            ["offMachine", act({ offMachine: x }, {}, "my_tool")],
            ["link", act({}, { url: `https://a.example/${x}` }, "navigate")],
        ]) drawn(h(ApprovalBody, { st, hash: "aaaa1111", goal: "" }), (root) => {
            const line = root.querySelector(".action-sentence"), card = root.querySelector(".action-card");
            assert.ok(card.textContent.includes(shown), `${where}, ${hex(c)} in ${JSON.stringify(card.textContent)}`);
            // The card holds its Arguments JSON block (several lines, line feeds kept); every ruled character is still marked.
            expectNoRaw(card.textContent, `${where}, ${hex(c)}`);
            assert.ok(card.querySelector(MARK_CLS), `${where}, ${hex(c)}`);
            if (where === "link") {
                const a = line.querySelector("a");
                assert.equal(a.getAttribute("href"), `https://a.example/${x}`, "the address opened is the exact one");
                assert.equal(a.textContent, `https://a.example/${shown}`);
            }
        });
    }
    // The reply's own verb, note and asYou are not parts of the sentence (the verb is the call's, the note its own
    // few words, the as-you line the URL's host): a reply carrying them draws none of them.
    for (const c of ["\u202e", "\u0000"]) {
        const forged = `FORGED${c}WORD`;
        drawn(h(ApprovalBody, { st: act({ verb: forged, note: forged, asYou: forged }), hash: "aaaa1111", goal: "" }), (root) => {
            const card = root.querySelector(".action-card");
            assert.ok(!card.textContent.includes("FORGED"), `${hex(c)}: the reply's verb, note and asYou are not drawn: ${JSON.stringify(card.textContent)}`);
            expectNoRaw(card.textContent, `reply verb/note/asYou, ${hex(c)}`, true);
        });
    }
    // An element intent names its selector (ElementName).
    drawn(h(IntentSentence, { intent: { verb: "Type", kind: "field", selector: "s\u202e", input: "a\n\tb ⟨U+202E⟩", note: "n\u200b" } }), (root) => {
        const text = root.textContent;
        assert.ok(text.includes(`a${prose("\n")}${prose("\t")}b ⟨U+202E⟩`), "a one-line surface shows its line feed and tab");
        expectNoRaw(text, "intent sentence", true);
        assert.equal(root.querySelectorAll(MARK_CLS).length, 4, "selector, line feed, tab and note; the typed marker is not an element");
    });
    const loc = "127.0.0.1\u202e";
    drawn(h(IntentSentence, { intent: { verb: "fetch", target: "https://x.example", local: loc } }), (root) => {
        const host = root.querySelector(".xorigin-host");
        assert.equal(host.textContent, `127.0.0.1${prose("\u202e")}`, "a local address is shown with its marker");
        expectNoRaw(root.textContent, "local address", true);
    });
});

test("a click and a type on a real page element show control and direction characters from the element's own text", () => {
    const page = doc.getElementById("page");
    const ml = { defineTool: (t) => ({ ...t }) };
    const clickTool = buildClickTool(ml), typeTool = buildTypeTool(ml);
    const sentence = (tool, args) => {
        const renderIn = tool.render({}, args);
        assert.ok(renderIn && renderIn.type === "action", "the tool draws its intent");
        return drawn(h(ApprovalBody, { st: step(args, { tool: tool.name, renderIn }), hash: "aaaa1111", goal: "" }), (root) => root.querySelector(".action-sentence"));
    };
    try {
        page.innerHTML = `<button id="plain">Pay now</button><button id="buy">Pay\u202e now\u200b</button><button id="focus">Send\u202a it</button>`;
        const plain = sentence(clickTool, { selector: "#plain" });
        assert.ok(plain.textContent.includes("Pay now"));
        assert.equal(plain.querySelector(MARK_CLS), null, "a plain button draws no marker");
        const line = sentence(clickTool, { selector: "#buy" });
        // The element's accessible name is the page's word: drawn in `.action-page`, apart from the call's selector.
        const pageLine = line.querySelector(".action-page");
        assert.ok(pageLine, "the element's name has its own line");
        assert.ok(pageLine.textContent.includes(`Pay${prose("\u202e")} now${prose("\u200b")}`), JSON.stringify(pageLine.textContent));
        assert.ok(line.querySelector(".action-target").textContent.includes("#buy"), "the sentence's target is the call's selector");
        expectNoRaw(line.textContent, "click target", true);
        assert.deepEqual([...line.querySelectorAll(MARK_CLS)].map((m) => m.textContent), [prose("\u202e"), prose("\u200b")]);
        doc.getElementById("focus").focus();
        const focused = sentence(clickTool, { selector: "@focus" });
        assert.ok(focused.querySelector(".action-page").textContent.includes(`Send${prose("\u202a")} it`), JSON.stringify(focused.textContent));
        expectNoRaw(focused.textContent, "@focus", true);

        page.innerHTML = `<input id="field" aria-label="Search\u2066 query">`;
        const typed = sentence(typeTool, { selector: "#field", text: "a\u202eb\n\tc" });
        const [typedIn, typeTarget] = [...typed.querySelectorAll(".action-target")];
        const typePage = typed.querySelector(".action-page");
        assert.ok(typePage && typePage.textContent.includes(`Search${prose("\u2066")} query`), JSON.stringify(typed.textContent));
        assert.ok(typeTarget.textContent.includes("#field"), "the type's target is the call's selector");
        assert.equal(typedIn.textContent, `a${prose("\u202e")}b${prose("\n")}${prose("\t")}c`, "typed text is drawn on one line");
        expectNoRaw(typed.textContent, "type", true);
        assert.ok(typed.querySelectorAll(MARK_CLS).length >= 4);
    } finally { page.innerHTML = ""; }
});

test("an element's text holding a whitespace character that collapses to a space draws something visible between the letters; the control is a plain button", () => {
    const page = doc.getElementById("page");
    const ml = { defineTool: (t) => ({ ...t }) };
    const clickTool = buildClickTool(ml);
    try {
        // Recorded, not required: the character draws as a space today, and a later change that shows it as a marker stays green.
        for (const c of ["\u2028", "\u2029", "\ufeff", "\u000b", "\u000c", "\u000d"]) {
            page.innerHTML = `<button id="ws">a${c}b</button>`;
            const renderIn = clickTool.render({}, { selector: "#ws" });
            drawn(h(ApprovalBody, { st: step({ selector: "#ws" }, { tool: "click", renderIn }), hash: "aaaa1111", goal: "" }), (root) => {
                const target = root.querySelector(".action-page");
                assert.ok(target && !target.textContent.includes("ab"), `${hex(c)}: something visible stands between a and b: ${JSON.stringify(target && target.textContent)}`);
                expectNoRaw(root.querySelector(".action-sentence").textContent, `collapse, ${hex(c)}`, true);
            });
        }
        page.innerHTML = `<button id="plain">a b</button>`;
        drawn(h(ApprovalBody, { st: step({ selector: "#plain" }, { tool: "click", renderIn: clickTool.render({}, { selector: "#plain" }) }), hash: "aaaa1111", goal: "" }), (root) => {
            assert.equal(root.querySelector(".action-page").textContent.includes("a b"), true);
            assert.equal(root.querySelector(MARK_CLS), null);
        });
    } finally { page.innerHTML = ""; }
});

// --- the page card's arguments ---

const pageAsk = (args) => ({ id: "a0123456789abcdef01234567", kind: "page", state: "pending", raisedAt: 0, facts: { origin: "https://shop.example", tool: "add_item", builtinName: false, args, secrets: [] } });

test("the page card's arguments show control and direction characters at every depth, and JSON arguments parse back from the drawn text", () => {
    for (const [place, build] of TREE_PLACES) for (const c of CLASS) {
        const args = build(`x${c}y`);
        drawn(h(PageAskFacts, { a: pageAsk(args) }), (root) => {
            const code = root.querySelector(".page-ask-args code");
            const text = code.textContent;
            assert.ok(text.includes(`x${json(c)}y`), `${place}, ${hex(c)} in ${JSON.stringify(text)}`);
            expectNoRaw(text, `${place}, ${hex(c)}`);
            expectMark(code, c, place);
            assert.deepEqual(JSON.parse(text), args, `${place}, ${hex(c)}`);
        });
    }
});

test("the page card's string arguments keep their lines as prose, show the markers on one line, and a typed marker is plain text", async () => {
    for (const c of CLASS) {
        drawn(h(PageAskFacts, { a: pageAsk(`one${c}two\n\tthree`) }), (root) => {
            const code = root.querySelector(".page-ask-args code");
            assert.ok(code.textContent.includes(`one${prose(c)}two\n\tthree`), `${hex(c)} in ${JSON.stringify(code.textContent)}`);
            expectNoRaw(code.textContent, hex(c));
        });
    }
    drawn(h(PageAskFacts, { a: pageAsk("a\u202e\r\n\tb ⟨U+202E⟩") }), (root) => {
        const code = root.querySelector(".page-ask-args code");
        assert.ok(code.textContent.includes(`a${prose("\u202e")}${prose("\u000d")}\n\tb ⟨U+202E⟩`), JSON.stringify(code.textContent));
        assert.equal(code.querySelectorAll(MARK_CLS).length, 2, "only the two real characters are elements");
    });
    drawn(h(PageAskFacts, { a: pageAsk({ first: "x\u202ey", long: "z".repeat(7000), last: "p\u200bq" }) }), (root) => {
        const [cut, whole] = [...root.querySelectorAll(".page-ask-args code")].map((e) => e.textContent);
        assert.ok(cut.includes(`x${json("\u202e")}y`), JSON.stringify(cut.slice(0, 80)));
        assert.ok(whole.includes(`x${json("\u202e")}y`) && whole.includes(`p${json("\u200b")}q`));
        expectNoRaw(cut, "cut view");
        expectNoRaw(whole, "whole view");
    });
});

// --- a site's quoted words ---

test("a site's task, instructions and waiting prompt show control and direction characters and keep their lines", async () => {
    const ask = (task, instructions) => ({ requestId: "r", kind: "start", origin: "https://forum.example", task, instructions, lines: [], model: "m", budget: 10, pageTurns: 10, since: 0, expiresMs: 180000 });
    for (const c of CLASS) {
        drawn(h(StartAskBody, { ask: ask(`a${c}b\n\tc`, `d${c}e`) }), (root) => {
            const task = root.querySelector(".start-quote");
            assert.equal(task.textContent, `a${prose(c)}b\n\tc`, `task, ${hex(c)}`);
            expectNoRaw(task.textContent, `task, ${hex(c)}`);
            const goal = root.querySelector(".action-goal");
            assert.equal(goal.querySelector(MARK_CLS), null);
            assert.ok(goal.textContent.includes(hostOf("https://forum.example")));
        });
    }
    const root = doc.getElementById("root");
    try {
        render(null, root);
        const lines = Array.from({ length: 20 }, (_, i) => i === 0 ? "first\u202e line" : i === 13 ? "late\u200b line" : `line ${i}`);
        render(h(StartAskBody, { ask: ask(lines.join("\n"), "ins\u202a\truction") }), root);
        let quote = root.querySelector(".start-quote");
        assert.ok(quote.textContent.includes(`first${prose("\u202e")} line`));
        assert.ok(!quote.textContent.includes("late"), "folded at the first lines");
        root.querySelector(".start-fold").click();
        await wait(20);
        quote = root.querySelector(".start-quote");
        assert.ok(quote.textContent.includes(`late${prose("\u200b")} line`), "showing all reveals the rest, marked too");
        expectNoRaw(quote.textContent, "expanded task");
        root.querySelector(".start-show").click();
        await wait(20);
        const [task, ins] = [...root.querySelectorAll(".start-quote")];
        assert.ok(task && ins, "both quotes drawn");
        assert.equal(ins.textContent, `ins${prose("\u202a")}\truction`, "instructions keep their tab and show the direction character");
    } finally { render(null, root); }

    for (const c of ["\u202e", "\u000d", "\u2028", "\u{E0041}", "\ud83d"]) {
        drawn(h(SiteWaitPrompt, { s: { siteWait: { prompt: `a${c}b\r`, site: "https://forum.example", ts: 0 } } }), (root) => {
            const q = root.querySelector(".start-quote");
            assert.ok(q.textContent.includes(`a${prose(c)}b${prose("\u000d")}`), `${hex(c)} in ${JSON.stringify(q.textContent)}`);
            expectNoRaw(q.textContent, `wait prompt, ${hex(c)}`);
            assert.equal(q.querySelectorAll(MARK_CLS).length, 2);
        });
    }
});

// --- the site-requests reason ---

test("a site's reason for asking is stored as sent, and where it is drawn every control and direction character is its own marker", async () => {
    const { RequestRow } = await import("../src/sidebar/settings/requests-section.tsx");
    const created = (reason) => site.askAccess({ v: site.REQUESTS_SCHEMA, entries: [] }, { always: [], session: [], denied: [], agents: {}, selfApprove: [] }, { reason },
        { origin: "https://a.example", domain: "a.example", gesture: true, sitesMayAsk: true, openedByAgent: false, now: 1_000_000 }).created;
    const root = doc.getElementById("root");
    const drawn = (r) => {
        render(null, root);
        render(h(RequestRow, { r: { ...r, allowed: false } }), root);
        return root.querySelector(".req-says");
    };
    try {
        for (const c of CLASS) {
            const r = created(`a${c}b`);
            assert.equal(r.reason, `a${c}b`, `${hex(c)}: stored as sent`);
            const says = drawn(r);
            assert.equal(says.textContent, `The site says: “a${prose(c)}b”`, `${hex(c)}: drawn with the marker`);
            assert.deepEqual([...says.querySelectorAll(MARK_CLS)].map((m) => m.textContent), [prose(c)], `${hex(c)}: one marker element`);
            expectNoRaw(says.textContent, `drawn reason, ${hex(c)}`);
        }
        const r = created("a\u202eb ⟨U+202E⟩");
        assert.equal(r.reason, "a\u202eb ⟨U+202E⟩", "a reason with a typed marker is stored as sent");
        const says = drawn(r);
        assert.equal(says.textContent, `The site says: “a${prose("\u202e")}b ⟨U+202E⟩”`, "only the raw character is marked, the typed marker stays text");
        assert.deepEqual([...says.querySelectorAll(MARK_CLS)].map((m) => m.textContent), [prose("\u202e")]);
    } finally { render(null, root); }
});

// --- the warning ---

test("the warning covers control and direction characters in keys and values at every depth, and its text carries none of them", () => {
    for (const [place, build] of TREE_PLACES) for (const c of CLASS) {
        const w = sec.suspiciousArgsWarning(build(`x${c}y`));
        assert.ok(w.startsWith("⚠") && w.length > 0, `${place}, ${hex(c)}: no warning`);
        expectNoRaw(w, `warning, ${place}, ${hex(c)}`);
    }
    for (const args of [{ "a\u202e": { "b\u200b": ["\u0085", "\u{E0041}"] } }, [{ "\u{e0020}": ["\u2028"] }]]) {
        const w = sec.suspiciousArgsWarning(args);
        assert.ok(w.startsWith("⚠"), JSON.stringify(args));
        expectNoRaw(w, "nested warning");
    }
    for (const args of [null, undefined, {}, { k: "plain\n\ttext é 文\u{1D11E}", n: [1, true, null] }]) assert.equal(sec.suspiciousArgsWarning(args), "", JSON.stringify(args));
    const loop = { a: 1 }; loop.self = loop;
    assert.equal(sec.suspiciousArgsWarning(loop), "");
});

test("the warning reads these characters; the scan still flags U+202E", () => {
    for (const c of ["\u2028", "\u2029", "\u{E0041}", "\u{E000}", "\u034f"]) {
        assert.ok(sec.suspiciousArgsWarning({ k: `x${c}y` }).startsWith("⚠"), `${hex(c)} draws the warning`);
    }
    assert.ok(sec.suspiciousChars("x\u202ey").length > 0);
    assert.ok(sec.suspiciousArgsWarning({ k: "x\u200dy" }).startsWith("⚠"));
});

// --- a listed emoji sequence is drawn as it is; a class character inside or beside one is marked and counted ---

/** Old, common sequences Unicode lists as RGI_Emoji: a heart with its selector, a family joined by ZWJ, a thumb, the England flag. */
const HEART = "\u2764\ufe0f", FAMILY = "\u{1f468}\u200d\u{1f469}\u200d\u{1f467}", THUMB = "\u{1f44d}";
const tagRun = (s) => [...s].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join("");
const ENGLAND = `\u{1f3f4}${tagRun("gbeng")}\u{e007f}`;
/** The count the warning carries: the first number in its text. */
const warningCount = (w) => { const m = /(\d+)/.exec(w); return m ? Number(m[1]) : -1; };

test("a class character in a sequence shape Unicode does not list is marked and counted: FE0F after a letter, a trailing ZWJ after an emoji, a ZWJ between letters, a tag character outside a flag, and a flag with one tag changed", () => {
    const changedFlag = `\u{1f3f4}${tagRun("gbenh")}\u{e007f}`;
    const cases = [
        ["FE0F after a letter", "a\ufe0f", ["\ufe0f"]],
        ["a trailing ZWJ after an emoji", `${THUMB}\u200d`, ["\u200d"]],
        ["a ZWJ between letters", "a\u200db", ["\u200d"]],
        ["a tag character outside a flag", "a\u{e0041}b", ["\u{e0041}"]],
        ["a flag sequence with one tag changed", changedFlag, [...tagRun("gbenh"), "\u{e007f}"]],
    ];
    for (const [what, text, marked] of cases) {
        const got = (form) => sec.markedParts(text, form).filter((p) => p.mark).map((p) => p.text);
        assert.deepEqual(got("prose"), marked.map(prose), `${what}: prose markers`);
        assert.deepEqual(got("json"), marked.map(json), `${what}: json markers`);
        const shown = sec.visibleControls(text);
        for (const c of marked) assert.ok(shown.includes(prose(c)), `${what}: ${hex(c)} is written as its marker`);
        expectNoRaw(shown, `${what}: prose`);
        expectNoRaw(sec.visibleControlsLine(text), `${what}: line`);
        assert.deepEqual(JSON.parse(sec.visibleEscapes(JSON.stringify({ k: [text] }))), { k: [text] }, `${what}: json parses back`);
        const w = sec.suspiciousArgsWarning({ k: `x${text}y` });
        assert.ok(w.startsWith("⚠"), `${what}: no warning`);
        assert.equal(warningCount(w), marked.length, `${what}: warning counts exactly the marked characters: ${JSON.stringify(w)}`);
        expectNoRaw(w, `${what}: warning`);
    }
});

test("U+202E beside a listed emoji is still marked and counted, and the listed sequence draws no marker of its own", () => {
    for (const s of [HEART, FAMILY, THUMB, ENGLAND, "1\ufe0f\u20e3"]) {
        assert.deepEqual([sec.visibleControls(s), sec.visibleControlsLine(s), sec.visibleEscapes(s)], [s, s, s], `control ${JSON.stringify(s)}: drawn as it is`);
        assert.equal(sec.suspiciousArgsWarning({ k: s }), "", `control ${JSON.stringify(s)}: draws no warning`);
        for (const text of [`${s}\u202e`, `\u202e${s}`, `${s}\u202e${s}`]) {
            const got = (form) => sec.markedParts(text, form).filter((p) => p.mark).map((p) => p.text);
            assert.deepEqual(got("prose"), [prose("\u202e")], `${JSON.stringify(text)}: only U+202E is marked`);
            assert.deepEqual(got("json"), [json("\u202e")], `${JSON.stringify(text)}: only U+202E is marked in json`);
            const shown = sec.visibleControls(text);
            assert.equal(shown, text.split("\u202e").join(prose("\u202e")), `${JSON.stringify(text)}: U+202E is written as its marker and the listed sequence as it is`);
            assert.deepEqual(JSON.parse(sec.visibleEscapes(JSON.stringify({ k: [text] }))), { k: [text] }, `${JSON.stringify(text)}: json parses back`);
            const w = sec.suspiciousArgsWarning({ k: `x${text}y` });
            assert.ok(w.startsWith("⚠"), `${JSON.stringify(text)}: no warning`);
            assert.equal(warningCount(w), 1, `${JSON.stringify(text)}: counted exactly the U+202E: ${JSON.stringify(w)}`);
            expectNoRaw(w, `warning ${JSON.stringify(text)}`);
        }
    }
});

// --- a copy action keeps the exact arguments ---

test("a copy action on the arguments yields the exact original text, not the markers", async () => {
    const args = { "k\u202e": "v\u200b\u202e\nnext", n: [1] };
    const root = doc.getElementById("root");
    try {
        render(null, root); render(h(JsonNode, { v: args, allOpen: true, visible: true, path: "$" }), root);
        const rightClick = (el) => el.dispatchEvent(new win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
        const leaf = [...root.querySelectorAll(".jt-val")].find((v) => v.textContent.includes("v"));
        rightClick(leaf.closest(".jt-row"));
        assert.ok(ui.ctxMenu.value, "the row's menu opened");
        ui.ctxMenu.value.items.find((i) => i.label === "Copy value").run();
        await wait(20);
        assert.equal(copied[0], args["k\u202e"], "the exact string, raw characters included");
        const keyRow = [...root.querySelectorAll(".jt-row")].find((r) => r.querySelector(".jt-key"));
        rightClick(keyRow);
        assert.ok(ui.ctxMenu.value, "the key row's menu opened");
        ui.ctxMenu.value.items.find((i) => i.label === "Copy path").run();
        await wait(20);
        assert.equal(copied[1], '$["k\u202e"]');
    } finally { render(null, root); }
});

// --- a navigate card's no-tab words ---

test("a navigate card draws the worker's fixed no-tab verb and note only when each is that exact text for the call's own address", async () => {
    const { OPEN_TAB_VERB, noAccessText } = await import("../src/no-tab-words.ts");
    const nav = (reply, url = "https://a.example/page") => step({ url }, { tool: "navigate", renderIn: { type: "action", verb: "go to", target: url, ...reply } });
    const shown = (st) => drawn(h(ApprovalBody, { st, hash: "aaaa1111", goal: "" }), (root) => root.querySelector(".action-card").textContent);
    // The worker's own verb and note for this call's address are drawn.
    const own = shown(nav({ verb: OPEN_TAB_VERB, note: noAccessText("https://a.example") }));
    assert.ok(own.includes(OPEN_TAB_VERB), `the fixed verb is drawn: ${own}`);
    assert.ok(own.includes(noAccessText("https://a.example")), `the note for the call's own origin is drawn: ${own}`);
    // A note naming any other origin is left out; the call's own address decides the note, the fixed text the verb.
    const other = shown(nav({ verb: OPEN_TAB_VERB, note: noAccessText("https://evil.example") }));
    assert.ok(other.includes(OPEN_TAB_VERB), `the fixed verb is drawn: ${other}`);
    assert.ok(!other.includes("does not let window.ml run on"), `a note for another origin is not drawn: ${other}`);
    // A verb that is not the exact fixed text is not drawn; the sentence keeps its own verb.
    const forged = shown(nav({ verb: `${OPEN_TAB_VERB} https://evil.example`, note: noAccessText("https://a.example") }));
    assert.ok(!forged.includes(OPEN_TAB_VERB), `a forged verb is not drawn: ${forged}`);
    assert.ok(forged.includes("go to"), `the sentence keeps its own verb: ${forged}`);
    assert.ok(forged.includes(noAccessText("https://a.example")), `the note for the call's own origin is drawn: ${forged}`);
    // Only a navigate sentence reads them: a click reply carrying the same fixed words draws neither.
    const click = shown(act({ verb: OPEN_TAB_VERB, note: noAccessText("https://a.example") }));
    assert.ok(!click.includes(OPEN_TAB_VERB), `a click card draws no no-tab verb: ${click}`);
    assert.ok(!click.includes("does not let window.ml run on"), `a click card draws no no-tab note: ${click}`);
});
