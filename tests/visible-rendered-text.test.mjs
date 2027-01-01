// visible-rendered-text.test.mjs — rendered Markdown on an approval surface shows hidden characters and nothing else (formulas, link tips), and the approval surfaces that share a renderer with an output mark what they draw (src/sidebar/visible-text.tsx).
import { test, before, after } from "node:test";
import assert from "node:assert";
import { sameNodeLoose } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";   // export.ts imports a bundled .css: stubbed before it is imported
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
    assert.deepEqual(parsed(V.visibleHtml(`<span class="mrel">\u202e</span>`)).marks, ["⟨U+202E⟩"], "a relation's span exempts only a private-use glyph");
    assert.deepEqual(parsed(V.visibleHtml(`<span class="x">\u200b</span>`)).marks, ["⟨U+200B⟩"]);
});

// --- tips: marked, while the address stays exact ---

test("a link's tip shows the class and its address stays exact", () => {
    const url = "https://a.b/\u202eu\u200b?x=1&y=2";
    const a = md(`[x](${url})`).el.querySelector("a");
    assert.equal(a.getAttribute("href"), url);
    assert.equal(a.dataset.tip, "Opens a.b/⟨U+202E⟩u⟨U+200B⟩?x=1&y=2 in a new tab");
});

test("a formula that does not parse shows its source, with the class in it", () => {
    for (const [o, c] of [["$", "$"], ["$$", "$$"]]) {
        const got = md(`${o}\\frac{a\u202e${c}`);
        const code = got.el.querySelector(".tex-source");
        assert.ok(code, "its source is shown");
        assert.equal(code.textContent, `${o}\\frac{a⟨U+202E⟩${c}`);
        assert.deepEqual(got.marks, ["⟨U+202E⟩"]);
        sameNodeLoose(got.el.querySelector("[title]"), null, "and no tip of KaTeX's");
    }
});

test("a browser tip in rendered HTML shows the class", () => {
    const el = parsed(V.visibleHtml(`<span title="a\u202eb">x</span>`)).el.querySelector("[title]");
    assert.deepEqual(hiddenIn(el.title), []);
    assert.equal(el.title, "a⟨U+202E⟩b");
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

// --- every JSON tree marks, on a surface where nothing is approved too ---

const badJson = (tag) => `${tag}${HIDDEN.join("x")}z`.replace(/[\u202e\u200b\u0085]/g, (c) => `\\u${hex(c).toLowerCase()}`);
const marksOf = (el) => [...el.querySelectorAll(".ctl-mark")].map((m) => m.textContent);
/** The element's text holds none of the characters, and has a marker for them. */
function markedIn(el, what) {
    assert.ok(el, `${what}: drawn`);
    assert.deepEqual(hiddenIn(el.textContent), [], `${what}: no raw character`);
    assert.ok(el.querySelector(".ctl-mark"), `${what}: a marker`);
}
const clickAt = (el) => el.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
/** A returned value, drawn on no approval surface. */
const value = (props, body) => drawn(h(R.ValueOut, props), async (root) => { await settled(); return body(root); }, false);
const treeText = JSON.stringify({
    [bad("key")]: bad("str"),
    nest: { [bad("nested")]: 1 },
    long: bad("long") + "y".repeat(400),
    lines: `${bad("card")}\nsecond`,
});

test("the returned value's tree marks a key, a string, a preview, a nested key, a cut string and the hover card", async () => {
    await value({ text: treeText }, async (root) => {
        // Asked for over the text, so it starts folded and has a preview to read.
        clickAt([...root.querySelectorAll("button.code-tool")].find((b) => b.textContent === "tree"));
        await settled();
        const tree = () => root.querySelector(".jt-value");
        markedIn(tree(), "the tree");
        assert.ok(tree().textContent.includes(`"${badJson("key")}"`), "the key, in the JSON form");
        assert.ok(tree().textContent.includes(`"${badJson("str")}"`), "the string");
        const preview = root.querySelector(".jt-preview");
        markedIn(preview, "the collapsed preview");
        assert.ok(preview.textContent.includes(badJson("nested")));
        const cut = [...root.querySelectorAll(".jt-val")].find((v) => v.textContent.includes("long"));
        assert.match(cut.textContent, /…,$/, "cut, with the row's comma after it");
        markedIn(cut, "the cut string");
        clickAt(preview.closest(".jt-branch"));
        await settled();
        markedIn([...root.querySelectorAll(".jt-key-text")].find((k) => k.textContent.includes("nested")), "the nested key");
        const hc = [...root.querySelectorAll(".hc")].find((t) => t.textContent.includes("card"));
        hc.dispatchEvent(new win.Event("pointerenter"));
        await new Promise((r) => setTimeout(r, 500));
        const card = hc.querySelector(".hc-text");
        markedIn(card, "the hover card");
        assert.ok(card.textContent.startsWith(shownBad("card")), "the card reads as prose");
    });
});

test("the returned value's tree drawn first, open in full, marks its keys, its nested key and its strings", async () => {
    await value({ text: treeText, treeFirst: true }, async (root) => {
        markedIn(root.querySelector(".jt-value"), "the tree");
        assert.equal(root.querySelectorAll(".jt-preview").length, 0, "nothing is folded");
        const at = (sel, word) => [...root.querySelectorAll(sel)].find((e) => e.textContent.includes(word));
        markedIn(at(".jt-key-text", "key"), "the key");
        markedIn(at(".jt-key-text", "nested"), "the nested key");
        for (const word of ["str", "long", "card"]) markedIn(at(".jt-val", word), `the string ${word}`);
    });
});

test("a tool's parameter schema marks its keys and strings", async () => {
    const t = { name: "t", parameters: { [bad("p")]: bad("v") } };
    await drawn(h(D.ToolDefCard, { t }), async (root) => {
        clickAt(root.querySelector(".tooldef-head"));
        await settled();
        const params = root.querySelector(".tooldef-params");
        markedIn(params, "the schema, folded");
        clickAt(params.querySelector(".jt-branch"));
        await settled();
        markedIn(params.querySelector(".jt-string"), "the schema's string");
        markedIn(params.querySelector(".jt-node .jt-node .jt-key-text, .jt-row:not(.jt-branch) .jt-key-text"), "the schema's key");
        assert.deepEqual(hiddenIn(params.textContent), []);
    }, false);
});

// --- the text view of a returned value marks as its tree does ---

test("a JSON value's text is marked in the JSON form", async () => {
    await value({ text: JSON.stringify({ [bad("key")]: bad("str") }) }, (root) => {
        markedIn(root.querySelector("pre.code"), "the text");
        assert.ok(root.querySelector("pre.code").textContent.includes(badJson("str")));
    });
});

test("a value that is not JSON is marked in the prose form", async () => {
    await value({ text: bad("plain") }, (root) => {
        const code = root.querySelector("pre.code");
        markedIn(code, "the text");
        assert.equal(code.textContent, shownBad("plain"));
    });
});

// A character a link may hold: a Hangul filler draws nothing, and is no format or control character.
const LINK = "https://e.example/a\u3164b";

test("a value with a link is marked, the link's visible text too, and its href stays exact", async () => {
    await value({ text: `${bad("see")} ${LINK}\n${bad("after")}` }, (root) => {
        const code = root.querySelector("pre.code");
        markedIn(code, "the text");
        assert.ok(!code.textContent.includes("\u3164"));
        const a = code.querySelector("a.out-link");
        assert.deepEqual(marksOf(a), ["⟨U+3164⟩"]);
        assert.equal(a.textContent, "https://e.example/a⟨U+3164⟩b");
        assert.equal(a.getAttribute("href"), new URL(LINK).href);
    });
});

test("with line numbers on, a value with a link is marked on every numbered line", async () => {
    const { codeLineNumbers } = await import("../src/sidebar/store.ts");
    const had = codeLineNumbers.value;
    codeLineNumbers.value = true;
    try {
        await value({ text: `${bad("see")} ${LINK}\n${bad("after")}` }, (root) => {
            const code = root.querySelector("pre.code.numbered");
            assert.equal(code.querySelectorAll(".cline").length, 2);
            markedIn(code, "the text");
            assert.deepEqual(marksOf(code.querySelector("a.out-link")), ["⟨U+3164⟩"]);
        });
    } finally { codeLineNumbers.value = had; }
});

test("both halves of a split value are marked, JSON, plain, and plain with a link in one half", async () => {
    for (const [what, text, at] of [
        ["JSON", JSON.stringify({ a: bad("first"), b: bad("second") }), JSON.stringify({ a: bad("first") }).length],
        ["plain", `${bad("first")}\n${bad("second")}`, bad("first").length + 1],
        ["link first", `${bad("first")} ${LINK}\n${bad("second")}`, bad("first").length + LINK.length + 2],
        ["link second", `${bad("first")}\n${LINK} ${bad("second")}`, bad("first").length + 1],
    ]) {
        await value({ text, seen: at }, (root) => {
            const [first, second] = root.querySelectorAll("pre.code");
            assert.ok(root.querySelector(".r-unseen").contains(second), `${what}: split`);
            markedIn(first, `${what}, sent`);
            markedIn(second, `${what}, not sent`);
            assert.ok(!root.textContent.includes("\u3164"), what);
        });
    }
});

test("copying a returned value gives the exact characters, as text and as a tree", async () => {
    const copied = [];
    const was = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async (s) => { copied.push(s); } } } });
    try {
        for (const [text, treeFirst] of [[treeText, false], [treeText, true], [`${bad("see")} ${LINK}`, false]]) {
            await value({ text, treeFirst }, async (root) => {
                clickAt(root.querySelector('button[aria-label="copy the value"]'));
                await settled();
                assert.equal(copied.pop(), text);
            });
        }
    } finally { Object.defineProperty(globalThis, "navigator", was); }
});

test("the mark loses nothing: it names the exact character, and the step's raw view and both exports still carry the character", async () => {
    const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
    const { serializeSession } = await import("../src/sidebar/export/export.ts");
    const text = '{"k":"a\u202eb\u200bc"}', result = `Exec result: ${text}`;
    const st = { step: 1, seq: 1, ts: 1, tool: "exec", arguments: { js: "1" }, result, modelResult: result, renderOut: { type: "exec-out", value: text } };
    await drawn(h(D.ToolStep, { st }), async (root) => {
        if (!root.querySelector(".astep-body")) { clickAt(root.querySelector(".astep-head")); await settled(); }
        const out = [...root.querySelectorAll("details.io")].find((d) => d.querySelector(".io-label").textContent.startsWith("Out"));
        assert.deepEqual(marksOf(out.querySelector(".r-py-val")), ["\\u202e", "\\u200b"], "the value's text");
        clickAt(out.querySelector('button[aria-pressed="false"]'));
        await settled();
        assert.deepEqual(marksOf(out.querySelector(".jt-value")), ["\\u202e", "\\u200b"], "the value's tree");
        clickAt([...out.querySelectorAll(".rr-toggle button")].find((b) => b.textContent === "raw"));
        await settled();
        assert.equal(out.querySelector(".io-raw code").textContent, result, "the raw view, character for character");
    }, false);
    const session = {
        hash: "mark0001", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 2, status: "ok", config: {}, turns: [],
        task: "t", maxSteps: 20, steps: [st], answers: [], summary: "",
    };
    assert.equal(sessionToJson(session).session.steps[0].result, result, "the JSON export");
    assert.ok(serializeSession(session).md.includes(text), "the Markdown export");
});

// Green before and after the trees and the value's text began to mark: a console is what a program printed, drawn as it is.
test("console output and its print notes draw the characters as they are", async () => {
    const d = { type: "exec-out", stdout: `${bad("out")} ${LINK}\n${bad("rest")}`, seen: bad("out").length + LINK.length + 2, stdoutNotes: [bad("note")] };
    await drawn(h(R.RenderPanel, { d }), async (root) => {
        await settled();
        sameNodeLoose(root.querySelector(".ctl-mark"), null);
        for (const s of [bad("out"), LINK, bad("rest"), bad("note")]) assert.ok(root.textContent.includes(s), JSON.stringify(s));
        assert.equal(root.querySelector("a.out-link").textContent, LINK);
    }, false);
});
