// visible-approval-text.test.mjs — every text of an approval surface shows control and direction characters visibly: a tool's own render of its input, names, titles, reasons, grants, nested asks, the deck, a call being written, and the page prompts (src/sidebar/visible-text.tsx).
import { test, before, after } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
const require_ = createRequire(import.meta.url);

let h, render, doc, win, D, ui, CodeRender, ApprovalBody, AskList, FactList, LiveCall, PageAskFacts, ApprovalRow, approval, handle;

/** The channels opened by what is imported here (src/page-channel.ts opens one on import): left open, one keeps this file's process alive. */
const channels = [];

before(async () => {
    const Real = globalThis.MessageChannel;
    globalThis.MessageChannel = class extends Real { constructor() { super(); channels.push(this); } };
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.Node = dom.window.Node;
    globalThis.NodeFilter = dom.window.NodeFilter;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    doc = dom.window.document;
    win = dom.window;
    ({ h, render } = require_("preact"));
    ui = await import("../src/sidebar/ui-kit.tsx");
    D = await import("../src/sidebar/transcript/agent-detail.tsx");
    ({ CodeRender } = await import("../src/sidebar/transcript/render-panel.tsx"));
    ({ ApprovalBody } = await import("../src/sidebar/card/card-approval.tsx"));
    ({ AskList, FactList } = await import("../src/sidebar/transcript/ask-card.tsx"));
    ({ LiveCall } = await import("../src/sidebar/transcript/live-call.tsx"));
    ({ PageAskFacts } = await import("../src/sidebar/transcript/page-ask-card.tsx"));
    ({ ApprovalRow } = await import("../src/sidebar/transcript/approval-row.tsx"));
    approval = await import("../src/agent/approval.ts");
    handle = await import("../src/ml/ml-agent-handle.ts");
});
after(() => { render(null, doc.getElementById("root")); doc.defaultView.close(); for (const c of channels) c.port1.close(); });

/** One of each kind the marker is for: a direction override, a zero-width space, a C1 control, a line separator. */
const HIDDEN = ["\u202e", "\u200b", "\u0085", "\u2028"];
const hex = (c) => c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0");
/** A text that carries every one of them, with `tag` naming the place it was put. */
const bad = (tag) => `${tag}${HIDDEN.join("x")}z`;
const shownBad = (tag) => `${tag}${HIDDEN.map((c) => `⟨U+${hex(c)}⟩`).join("x")}z`;

/** The same text as JavaScript a person approves: a line separator ends a line, so what follows it is drawn on the next. */
const shownBadJs = (tag) => shownBad(tag).replace("⟨U+2028⟩", "⟨U+2028⟩\n");

/** Draws one node and gives the root to `body`. */
function drawn(node, body) {
    const root = doc.getElementById("root");
    try { render(null, root); render(node, root); return body(root); } finally { render(null, root); }
}
/** The same for a body that waits for a redraw. */
async function drawnLater(node, body) {
    const root = doc.getElementById("root");
    try { render(null, root); render(node, root); return await body(root); } finally { render(null, root); }
}
/** A redraw a click asked for has happened. */
const settled = () => new Promise((r) => setTimeout(r, 20));
/** Every tag's text is drawn with markers that are elements, and no text of the surface holds a hidden character. */
function shows(root, ...tags) { showsAs(shownBad, root, tags); }
function showsAs(form, root, tags) {
    const text = root.textContent;
    for (const t of tags) assert.ok(text.includes(form(t)), `${t} is drawn with its markers: ${JSON.stringify(text.slice(0, 400))}`);
    assert.deepEqual(HIDDEN.filter((c) => text.includes(c)).map(hex), [], "nothing hidden is left in the drawn text");
    assert.ok(root.querySelectorAll(".ctl-mark").length >= tags.length * HIDDEN.length, "each marker is an element of its own");
}
/** The cursor tip a trigger shows, as text. */
function tipOf(el) {
    ui.cursorTip.value = null;
    el.dispatchEvent(new win.MouseEvent("pointermove", { bubbles: true }));
    const v = ui.cursorTip.value;
    ui.cursorTip.value = null;
    return v?.text ?? "";
}
const inBlock = (d) => h(D.IoBlock, { label: "In", preview: "", render: d, raw: "" });
const outBlock = (d) => h(D.IoBlock, { label: "Out", preview: "", render: d, raw: "" });

// --- a tool's own render of its input, every type of it ---

/** The formatter breaks a line after U+2028, so formatted code is checked marker by marker: each is there, and nothing hidden is left. */
function showsEach(root, tag) {
    const text = root.textContent;
    assert.ok(text.includes(`${tag}⟨U+202E⟩x⟨U+200B⟩x⟨U+0085⟩x⟨U+2028⟩`), `${tag}: ${JSON.stringify(text.slice(0, 400))}`);
    assert.deepEqual(HIDDEN.filter((c) => text.includes(c)).map(hex), [], "nothing hidden is left in the drawn text");
}

/** Each render type a tool can give its input, with the texts of it that are drawn. */
const RENDERS = {
    "code": [{ type: "code", text: `f("${bad("src")}")`, lang: "javascript", note: bad("note") }, "src", "note"],
    "code with rules": [{ type: "code", text: "x", lang: "javascript", rules: [{ effect: "allow", source: `"${bad("r1")}"`, note: bad("n1") }, { effect: "deny", source: `"${bad("r2")}"`, note: bad("n2") }] }, "r1", "n1", "r2", "n2"],
    "python-in": [{ type: "python-in", mode: "script", code: `x = "${bad("py")}"`, tables: [{ name: bad("var"), columns: [bad("col")], rows: [[bad("cell")]], source: { kind: "fetch", label: bad("from") } }] }, "py", "var", "col", "cell", "from"],
    "table": [{ type: "table", columns: [bad("col")], rows: [[bad("cell")]] }, "col", "cell"],
    "keyval": [{ type: "keyval", pairs: [[bad("key"), bad("val")]] }, "key", "val"],
    "elements": [{ type: "elements", items: [{ path: `#${bad("path")}`, text: bad("text") }] }, "path", "text"],
    "action on an element": [{ type: "action", verb: "click", selector: `#${bad("path")}`, target: bad("name") }, "path", "name"],
    "action on an address": [{ type: "action", verb: bad("verb"), target: bad("to"), input: bad("typed"), note: bad("note"), ask: bad("ask"), pipe: bad("pipe") }, "verb", "to", "typed", "note", "ask", "pipe"],
    "action with no target": [{ type: "action", verb: "go", note: "n" }],
    "image": [{ type: "image", src: "data:,", label: bad("label") }, "label"],
};
for (const [name, [d, ...tags]] of Object.entries(RENDERS)) {
    test(`the In cell's render shows the class: ${name}`, () => {
        if (!tags.length) { drawn(inBlock({ ...d, extra: "a\u202eb" }), (root) => { assert.ok(!root.textContent.includes("\u202e")); assert.ok(root.textContent.includes("a\\u202eb"), "inside JSON it is the JSON escape"); }); return; }
        drawn(inBlock(d), (root) => shows(root, ...tags));
    });
}

test("the In cell's render shows the class: code, formatted", () => {
    drawn(inBlock({ type: "code", text: `f("${bad("src")}")`, lang: "javascript", format: true }), (root) => showsEach(root, "src"));
});

test("a render of a tool's OUTPUT keeps its text as it was", () => {
    for (const [d] of [RENDERS.keyval, RENDERS.table, RENDERS.elements]) drawn(outBlock(d), (root) => {
        assert.equal(root.querySelectorAll(".ctl-mark").length, 0, d.type);
        assert.ok(root.textContent.includes("\u202e"), d.type);
    });
});

test("a revised call's diff shows the class on both sides", async () => {
    const revision = { ref: "ab12", tool: "python_exec", before: `a = "${bad("old")}"`, claim: bad("claim") };
    await drawnLater(inBlock({ type: "python-in", mode: "script", code: `a = "${bad("new")}"`, revision }), async (root) => {
        const tab = [...root.querySelectorAll(".r-diff-tools button")].find((b) => b.textContent.trim() === "diff");
        tab.click();
        await settled();
        shows(root, "old", "new", "claim");
    });
});

test("a setting's, a package's and a files rule's card leave nothing of the class hidden", () => {
    const all = ["\u202e", "\u200b", "\u0085", "\u2028", "\u2029", "\ud83d"];
    const v = `a${all.join("x")}z`;
    const cards = [
        { type: "setting", key: "k", name: "n", class: "guarded", from: [v], to: [v], why: v },
        { type: "files-rule", effect: "show", title: "t", reason: v, rule: v, before: [], paths: [v], after: [], always: false },
        { type: "packages", request: { name: v }, verdict: { ok: false, at: v, reason: "no-build" } },
    ];
    for (const d of cards) drawn(inBlock(d), (root) => assert.deepEqual(all.filter((c) => root.textContent.includes(c)).map(hex), [], d.type));
});

test("a rule card marks the model's own text of the rule itself, with no approval surface round it", async () => {
    const card = { effect: "allow", title: "T", under: [], rows: [], matches: "M", label: { title: "L", text: "x" }, sentence: "s", sentenceOpen: false, written: 0 };
    const d = { type: "code", text: "(c) => true", lang: "javascript", note: "", card };
    await drawnLater(h(CodeRender, { d, args: { rules: [{ when: bad("own") }] } }), async (root) => {
        root.querySelector(".rulec-switch").click();
        await settled();
        root.querySelector(".rulec-which .tt:last-child button").click();
        await settled();
        showsAs(shownBadJs, root.querySelector(".rulec-written"), ["own"]);
    });
});

// --- the step's own words: name, title, schema notes, why, grants ---

const step = (o) => ({ step: 1, seq: 1, tool: "t", pending: true, awaitingApproval: true, arguments: { a: 1 }, ...o });

test("a step waiting for approval shows the class in the tool's name, the model's title and the schema notes", async () => {
    await drawnLater(h(D.ToolStep, { st: step({ tool: bad("tool"), arguments: { a: 1, title: bad("title") }, argIssues: [bad("issue")] }) }), async (root) => {
        if (!root.querySelector(".astep-body")) { root.querySelector(".astep-head").click(); await settled(); }
        shows(root, "tool", "issue");
        assert.ok(root.querySelector(".tool-name").textContent === shownBad("tool"));
        assert.ok(root.querySelector(".astep-said").textContent.includes(shownBad("title")));
        assert.ok(tipOf(root.querySelector(".arg-warn")).includes(shownBad("issue")));
    });
});

test("the reason a call asks shows the class in its line and its tip", () => {
    drawn(h(D.AskWhyLine, { why: { line: bad("line"), detail: bad("detail"), cause: "ask-policy" } }), (root) => {
        shows(root, "line");
        assert.equal(tipOf(root.querySelector(".appr-askwhy")), shownBad("detail"));
    });
});

test("a grant's addresses and a raised limit's reason show the class", () => {
    drawn(h(D.GrantCard, { grants: [{ kind: "fetch-url", urls: [bad("https://a.example/")] }] }), (root) => shows(root, "https://a.example/"));
    drawn(h(D.OutputRaiseNote, { tool: "exec", args: { maxChars: 50000, maxCharsReason: bad("because") } }), (root) => shows(root, "because"));
});

test("a sheet's title shows the class", () => {
    drawn(h("div", null, h(D.IoBlock, { label: "In", preview: "", raw: "", render: { type: "python-in", mode: "script", code: "1", tables: [{ name: "t", source: { kind: "sheet-external", label: "id1", name: bad("sheet") } }] } })), (root) => shows(root, "sheet"));
});

// --- the off-mode card ---

test("the off-mode card shows the class in the goal, the code and the tool's name", () => {
    drawn(h(ApprovalBody, { st: { tool: "exec", arguments: { js: `f("${bad("code")}")` } }, hash: "h", goal: bad("goal") }), (root) => { shows(root, "goal"); showsEach(root, "code"); });
    drawn(h(ApprovalBody, { st: { tool: bad("tool"), arguments: {} }, hash: "h", goal: "g" }), (root) => shows(root, "tool"));
    drawn(h(ApprovalBody, { st: { tool: "python_install", arguments: {}, renderIn: { type: "keyval", pairs: [[bad("key"), bad("val")]] } }, hash: "h", goal: "g" }), (root) => shows(root, "key", "val"));
});

// --- nested asks ---

const ask = (o) => ({ id: "a0123456789abcdef01234567", state: "pending", raisedAt: 0, facts: {}, ...o });
const asks = (a) => h(AskList, { st: { step: 3, seq: 3, tool: "exec", pending: true, asks: [a] }, hash: "r1", live: true });

test("an ask of a kind this build does not know shows the class in its name, its facts and its reason", () => {
    drawn(asks(ask({ kind: bad("kind"), facts: { [bad("label")]: bad("value") }, why: { line: bad("why"), detail: bad("tip"), cause: "x" } })), (root) => {
        shows(root, "kind", "label", "value", "why");
        assert.equal(tipOf(root.querySelector(".appr-note")), shownBad("tip"));
    });
});

test("a fact list shows the class in the command, the facts and their tips, and copies the exact command", async () => {
    let copied;
    Object.defineProperty(win.navigator, "clipboard", { configurable: true, value: { writeText: async (t) => { copied = t; } } });
    if (globalThis.navigator !== win.navigator) Object.defineProperty(globalThis, "navigator", { configurable: true, value: win.navigator });
    drawn(h(FactList, { lines: [{ label: "command", value: bad("cmd"), command: true }, { label: bad("label"), value: bad("value"), tip: bad("tip") }] }), (root) => {
        shows(root, "cmd", "label", "value");
        assert.equal(tipOf(root.querySelector("dd.has-tip")), shownBad("tip"));
        root.querySelector(".code-tools button").click();
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(copied, bad("cmd"));
});

test("an arrival's line shows the class", () => {
    drawn(asks(ask({ kind: "arrival", facts: { url: bad("https://b.example/") } })), (root) => shows(root, "https://b.example/"));
});

test("the page card's own rows show the class: origin, tool, secret names and the reason", () => {
    drawn(h(PageAskFacts, { a: ask({ kind: "page", facts: { origin: bad("origin"), tool: bad("tool"), builtinName: true, args: {}, secrets: [{ name: bad("secret"), fake: bad("fake") }] }, why: { line: bad("why"), detail: bad("tip") } }) }), (root) => {
        shows(root, "origin", "tool", "secret", "fake", "why");
        assert.equal(tipOf(root.querySelector(".appr-note")), shownBad("tip"));
    });
});

test("the answer that always allows a program shows the class in the program's name", () => {
    drawn(h(ApprovalRow, { grants: false, decide() {}, always: { program: bad("prog"), allow() {} } }), (root) => assert.ok(root.querySelector(".appr-always").textContent.includes(shownBad("prog"))));
});

// --- a call still being written ---

test("a call being written shows the class in its name and its arguments", async () => {
    const call = (name, args) => ({ index: 0, name, args, chars: args.length });
    drawn(h(LiveCall, { call: call(bad("tool"), JSON.stringify({ [bad("key")]: "a\u202eb" })) }), (root) => {
        assert.equal(root.querySelector(".tool-name").textContent, shownBad("tool"));
        const text = root.querySelector(".astep-body").textContent;
        assert.deepEqual(HIDDEN.filter((c) => text.includes(c)).map(hex), []);
        assert.ok(text.includes("a\\u202eb"), text);
    });
    const root = doc.getElementById("root");
    render(h(LiveCall, { call: call("python_exec", JSON.stringify({ code: `x = "${bad("py")}"` })) }), root);
    try {
        for (let i = 0; i < 100 && !root.textContent.includes(shownBad("py")); i++) await new Promise((r) => setTimeout(r, 20));
        assert.ok(root.textContent.includes(shownBad("py")), root.textContent.slice(0, 300));
    } finally { render(null, root); }
});

// --- the page prompts ---

test("the page prompts show the class in the tool's name and the arguments", () => {
    const seen = [];
    win.confirm = (t) => { seen.push(t); return true; };
    const req = { tool: bad("tool"), arguments: { [bad("key")]: "a\u202eb", list: ["\u200b"] } };
    approval.defaultApprove(req);
    handle.approveOnce.call({})(req);
    assert.equal(seen.length, 2);
    for (const t of seen) {
        assert.ok(t.includes(shownBad("tool")), t);
        assert.deepEqual(HIDDEN.filter((c) => t.includes(c)).map(hex), [], "nothing hidden is left in the prompt");
        assert.ok(t.includes("a⟨U+202E⟩b"), "a text argument");
        assert.ok(t.includes(`["\\u200b"]`), "inside JSON it is the JSON escape");
    }
});
