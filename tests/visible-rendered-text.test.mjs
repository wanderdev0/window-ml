// visible-rendered-text.test.mjs — rendered Markdown on an approval surface shows hidden characters and nothing else (formulas, link tips), and the approval surfaces that share a renderer with an output mark what they draw (src/sidebar/visible-text.tsx).
import { test, before, after } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
const require_ = createRequire(import.meta.url);

let h, render, doc, win, V, F, ui, D, R, Code, SplitLines, LiveCall, Prose, TaskAskDeck, S, sessionMap;

/** The channels opened by what is imported here: left open, one keeps this file's process alive. */
const channels = [];

before(async () => {
    const Real = globalThis.MessageChannel;
    globalThis.MessageChannel = class extends Real { constructor() { super(); channels.push(this); } };
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.Node = dom.window.Node;
    globalThis.ShadowRoot = dom.window.ShadowRoot;
    globalThis.NodeFilter = dom.window.NodeFilter;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    doc = dom.window.document;
    win = dom.window;
    ({ h, render } = require_("preact"));
    V = await import("../src/sidebar/visible-text.tsx");
    F = await import("../src/sidebar/format.ts");
    ui = await import("../src/sidebar/ui-kit.tsx");
    D = await import("../src/sidebar/transcript/agent-detail.tsx");
    R = await import("../src/sidebar/transcript/render-panel.tsx");
    ({ CodeBlock: Code } = await import("../src/sidebar/code-block.tsx"));
    ({ SplitLines } = await import("../src/sidebar/code-diff.tsx"));
    ({ LiveCall } = await import("../src/sidebar/transcript/live-call.tsx"));
    ({ Prose } = await import("../src/sidebar/transcript/prose.tsx"));
    ({ TaskAskDeck } = await import("../src/sidebar/transcript/task-ask-deck.tsx"));
    S = await import("../src/sidebar/services.ts");
    ({ sessionMap } = await import("../src/sidebar/store.ts"));
});
after(() => { render(null, doc.getElementById("root")); doc.defaultView.close(); for (const c of channels) c.port1.close(); });

const HIDDEN = ["\u202e", "\u200b", "\u0085"];
const hex = (c) => c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0");
/** A text that carries each of them, with `tag` naming the place it was put. */
const bad = (tag) => `${tag}${HIDDEN.join("x")}z`;
const shownBad = (tag) => `${tag}${HIDDEN.map((c) => `⟨U+${hex(c)}⟩`).join("x")}z`;
const hiddenIn = (text) => HIDDEN.filter((c) => text.includes(c)).map(hex);

/** Draws one node inside an approval surface, or outside one, and gives the root to `body`. */
async function drawn(node, body, on = true) {
    const root = doc.getElementById("root");
    try {
        render(null, root);
        render(on ? h(V.ApprovalSurface.Provider, { value: true }, node) : node, root);
        return await body(root);
    } finally { render(null, root); }
}
/** A redraw an effect or a click asked for has happened. */
const settled = () => new Promise((r) => setTimeout(r, 40));
/** What the cursor tip of a trigger shows, as text. */
function tipOf(el) {
    ui.cursorTip.value = null;
    el.dispatchEvent(new win.MouseEvent("pointermove", { bubbles: true }));
    const v = ui.cursorTip.value;
    ui.cursorTip.value = null;
    if (!v?.node) return v?.text ?? "";
    const box = doc.createElement("div");
    render(v.node, box);
    const text = box.textContent;
    render(null, box);
    return text;
}
/** An HTML string's drawn text and its markers. */
function parsed(html) {
    const el = doc.createElement("div");
    el.innerHTML = html;
    return { el, text: el.textContent, marks: [...el.querySelectorAll(".ctl-mark")].map((m) => m.textContent) };
}
const md = (src) => parsed(V.visibleHtml(F.markdown(src, { math: true })));

// --- formulas: what KaTeX writes for itself is no hidden character, what the model wrote is ---

test("a formula draws no marker of its own", () => {
    for (const src of ["$x_1$", "$x_1^2$", "$\\sqrt{x}$", "$$\\frac{a}{b}$$", "$$\\sum_{i=0}^n i$$"]) {
        assert.ok(F.markdown(src, { math: true }).includes(`<span class="vlist-s">\u200b</span>`), `${src} holds KaTeX's own character`);
        assert.deepEqual(md(src).marks, [], src);
    }
});

test("a hidden character inside a formula's text is marked, beside KaTeX's own", () => {
    for (const c of ["\u200b", "\u202e"]) assert.deepEqual(md(`$x_1 \\text{a${c}b}$`).marks, [`⟨U+${hex(c)}⟩`], hex(c));
});

test("a relation KaTeX draws with a glyph of its own font draws no marker", () => {
    const own = ["\\neq", "\\not=", "\\not\\in", "\\nleqslant", "\\nleqq", "\\lvertneqq", "\\nshortmid", "\\varsubsetneq", "\\varsubsetneqq", "\\ngeqslant", "\\ngeqq", "\\gvertneqq",
        "\\nshortparallel", "\\nsupseteqq", "\\varsupsetneq", "\\varsupsetneqq", "\\nsubseteqq", "\\color{red}\\neq", "\\large\\nleqq"];
    for (const tex of own) {
        const src = `$a ${tex} b$`;
        assert.match(F.markdown(src, { math: true }), /[\ue000-\uf8ff]/, `${tex} holds a glyph of KaTeX's font`);
        assert.deepEqual(md(src).marks, [], tex);
    }
});

test("the same glyph written by the model is marked", () => {
    for (const src of ["$a \ue020 b$", "$\\text{\ue020}$", "$a \\char\"E020 b$", "$\\mathrel{\\char\"E020}$", "$\\mathrel{\ue020}$", "\ue020"]) assert.ok(md(src).marks.includes("⟨U+E020⟩"), src);
});

test("the exemption is the zero-width span's one character: typed as text it is marked, and any more in it is marked", () => {
    assert.deepEqual(md(`<span class="vlist-s">\u200b</span>`).marks, ["⟨U+200B⟩"], "typed markup is text");
    assert.deepEqual(parsed(V.visibleHtml(`<span class="vlist-s">\u200b\u202e</span>`)).marks, ["⟨U+200B⟩", "⟨U+202E⟩"]);
    assert.deepEqual(parsed(V.visibleHtml(`<span class="x">\u200b</span>`)).marks, ["⟨U+200B⟩"]);
});

// --- tips: marked, while the address stays exact ---

test("a link's tip shows the class and its address stays exact", () => {
    const url = "https://a.b/\u202eu\u200b?x=1&y=2";
    const a = md(`[x](${url})`).el.querySelector("a");
    assert.equal(a.getAttribute("href"), url);
    assert.equal(a.dataset.tip, "Opens a.b/⟨U+202E⟩u⟨U+200B⟩?x=1&y=2 in a new tab");
});

test("a formula that does not parse shows the class in the browser's own tip", () => {
    const el = md("$\\frac{a\u202e$").el.querySelector("[title]");
    assert.ok(el, "KaTeX puts its error in a title");
    assert.deepEqual(hiddenIn(el.title), []);
    assert.ok(el.title.includes("⟨U+202E⟩"), el.title);
});

test("prose marks its link's tip on an approval surface only", async () => {
    const node = () => h(Prose, { md: "[x](https://a.b/\u202eu) and $x_1$" });
    await drawn(node(), (root) => { assert.equal(root.querySelector("a").dataset.tip, "Opens a.b/⟨U+202E⟩u in a new tab"); assert.equal(root.querySelectorAll(".ctl-mark").length, 0); });
    await drawn(node(), (root) => assert.equal(root.querySelector("a").dataset.tip, "Opens a.b/\u202eu in a new tab"), false);
});

// --- Markdown and code notes ---

test("an answer being written shows the class, and a formula in it no marker", async () => {
    const args = JSON.stringify({ text: `${bad("said")} $x_1$` });
    await drawn(h(LiveCall, { call: { index: 0, name: "answer", args, chars: args.length } }), (root) => {
        const body = root.querySelector(".live-call-md");
        assert.ok(body.textContent.includes(shownBad("said")), body.textContent);
        assert.equal(body.querySelectorAll(".ctl-mark").length, HIDDEN.length);
        assert.ok(body.querySelector(".katex"));
    }, false);
});

test("a code line's note shows the class where the code does, and a formula in it no marker", async () => {
    const node = (visible) => h(Code, { text: "a = 1", lang: "python", notes: new Map([[1, `${bad("note")} $x_1$`]]), ...(visible ? { visible } : {}) });
    await drawn(node("prose"), (root) => {
        const note = root.querySelector(".lnote-txt");
        assert.ok(note.textContent.includes(shownBad("note")), note.textContent);
        assert.equal(note.querySelectorAll(".ctl-mark").length, HIDDEN.length);
    });
    await drawn(node(), (root) => assert.ok(root.querySelector(".lnote-txt").textContent.includes(bad("note"))), false);
});

// --- a revised call: two columns, and the words of its head ---

test("a diff in two columns shows the class on both sides, on an approval surface only", async () => {
    const rows = [{ kind: "del", text: bad("old"), a: 1 }, { kind: "add", text: bad("new"), b: 1 }];
    await drawn(h(SplitLines, { rows }), (root) => {
        assert.ok(root.querySelector(".scell-old .dtext").textContent.includes(shownBad("old")));
        assert.ok(root.querySelector(".scell-new .dtext").textContent.includes(shownBad("new")));
        assert.deepEqual(hiddenIn(root.textContent), []);
    });
    await drawn(h(SplitLines, { rows }), (root) => assert.equal(root.querySelectorAll(".ctl-mark").length, 0), false);
});

test("a revised call's head shows the class: its label, its tip and the full-size title", async () => {
    const revision = { ref: "ab12", tool: "python_exec", label: bad("label"), before: "a = 1" };
    await drawn(h(R.CodeDiff, { revision, after: "a = 2", lang: "python" }), async (root) => {
        const chip = root.querySelector(".r-diff-ref");
        assert.equal(chip.querySelector("code").textContent, `python_exec: ${shownBad("label")}`);
        assert.ok(chip.querySelector("[role=tooltip]").textContent.includes(shownBad("label")));
        root.querySelector(".r-diff-max").click();
        await settled();
        const title = doc.querySelector(".r-max-title");
        assert.ok(title.textContent.includes(shownBad("label")), title.textContent);
    });
});

// --- tips of a shared render ---

test("the tip of a fetch's question shows the class in the reader's name", async () => {
    await drawn(h(D.IoBlock, { label: "In", preview: "", raw: "", render: { type: "action", verb: "fetch", target: "https://a.b/", ask: "q", answeredBy: bad("reader") } }), (root) => {
        const tip = tipOf(root.querySelector(".r-action-ask-lbl"));
        assert.ok(tip.includes(shownBad("reader")), tip);
        assert.deepEqual(hiddenIn(tip), []);
    });
});

test("the tip of a table's column shows the class in its name", async () => {
    await drawn(h(D.IoBlock, { label: "In", preview: "", raw: "", render: { type: "table", columns: [bad("col")], rows: [["a"]] } }), (root) => {
        const tip = tipOf([...root.querySelectorAll("th")].find((t) => !t.classList.contains("r-df-idx")));
        assert.ok(tip.includes(shownBad("col")), tip);
        assert.deepEqual(hiddenIn(tip), []);
    });
});

// --- the sheet-grant note and the task deck ---

test("the note on a call that opens a sheet shows the class in the sheet's title", async () => {
    const was = S.services();
    S.installServices({ ...was, sheetTitle: async () => bad("sheet") });
    try {
const code = `df = ml.table("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOp/edit")\nprint(df)`;
        const args = { code };
        await drawn(h(D.ToolStep, { st: { step: 1, seq: 1, tool: "python_exec", pending: true, awaitingApproval: true, arguments: args }, hash: "sheet1" }), async (root) => {
            await settled();
            const chip = root.querySelector(".astep-approve .sheet-chip-name");
            assert.ok(chip, "the note names the sheet");
            assert.equal(chip.textContent, shownBad("sheet"));
        }, false);
    } finally { S.installServices(was); }
});

test("the task deck shows the class in the reason and in the cell's code", async () => {
    const hash = "deck0001", code = `x = "${bad("cell")}"\nml.fetch(x)`;
    sessionMap.set(hash, { hash, steps: [{ step: 3, seq: 7, localStep: 2, tool: "python_exec", arguments: { code } }] });
    const ask = {
        id: `a${"1".padStart(24, "0")}`, kind: "fetch", facts: { url: "https://a.b/" }, state: "pending", raisedAt: Date.now(),
        why: { line: bad("why"), detail: bad("detail"), cause: "x" },
        site: { line: 2, col: 0, endLine: 2, endCol: 11, call: "ml.fetch" },
        task: { id: "t1", step: 3, localStep: 2, seq: 7, detachedAt: Date.now() - 60_000 }, expiresAt: Date.now() + 600_000,
    };
    try {
        await drawn(h(TaskAskDeck, { asks: [ask], hash, live: true }), async (root) => {
            await settled();
            const note = root.querySelector(".task-ask-card > .appr-note");
            assert.equal(note.textContent.trim(), shownBad("why"));
            assert.equal(tipOf(note), shownBad("detail"));
            const cell = root.querySelector(".task-ask-excerpt code");
            assert.ok(cell, "the excerpt is drawn");
            assert.ok(cell.textContent.includes(shownBad("cell")), cell.textContent);
        }, false);
    } finally { sessionMap.delete(hash); }
});
