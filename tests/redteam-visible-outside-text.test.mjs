// redteam-visible-outside-text.test.mjs — a hostile tool definition or system prompt carries bidi, invisible, control,
// tag and separator characters, Markdown and HTML-like text; the sidebar must draw every marked character visibly in
// its own element and leave ordinary text, emoji sequences, addresses and the exports untouched.
import { test, before, after } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";
const require_ = createRequire(import.meta.url);

let h, render, doc, win, D, A;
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
    for (const k of ["Element", "Range", "KeyboardEvent", "DOMRect", "MutationObserver", "Window", "requestAnimationFrame", "cancelAnimationFrame"]) globalThis[k] = dom.window[k];
    dom.window.Range.prototype.getClientRects = () => [];
    dom.window.Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 });
    globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    doc = dom.window.document;
    win = dom.window;
    ({ h, render } = require_("preact"));
    D = await import("../src/sidebar/transcript/agent-detail.tsx");
    A = await import("../src/sidebar/transcript/answer-render.tsx");
});
after(() => { render(null, doc.getElementById("root")); doc.defaultView.close(); for (const c of channels) c.port1.close(); });

const settled = () => new Promise((r) => setTimeout(r, 40));
async function drawn(node, body) {
    const root = doc.getElementById("root");
    try { render(null, root); render(node, root); await settled(); return await body(root); }
    finally { render(null, root); }
}
const clickAt = (el) => el.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
const markOf = (cp) => `⟨U+${cp.toString(16).toUpperCase().padStart(4, "0")}⟩`;
/** One character, its marker and whether it is drawn with a marker: `expect` marks it. */
function chars(list) {
    return list.map(([cp, expect = true]) => ({ ch: String.fromCodePoint(cp), mark: markOf(cp), expect }));
}
function checks(el, label, list) {
    assert.ok(el, `${label}: drawn`);
    const text = el.textContent;
    for (const c of list) {
        if (c.expect) {
            assert.ok(!text.includes(c.ch), `${label}: U+${c.ch.codePointAt(0).toString(16)} is not raw in ${JSON.stringify(text.slice(0, 300))}`);
            const marks = [...el.querySelectorAll(".ctl-mark")].map((m) => m.textContent);
            assert.ok(marks.includes(c.mark), `${label}: ${c.mark} is a .ctl-mark element: ${JSON.stringify(marks)}`);
        }
    }
    const raw = list.map((c) => (c.expect ? c.mark : c.ch)).join("|");
    assert.ok(text.includes(raw), `${label}: drawn with its markers in order: wanted ${JSON.stringify(raw)} in ${JSON.stringify(text.slice(0, 400))}`);
}
const toolCard = (t, body) => drawn(h(D.ToolDefCard, { t }), async (root) => {
    clickAt(root.querySelector(".tooldef-head"));
    await settled();
    return body(root);
});
const promptOf = (system, body) => drawn(h(D.AgentOptionsBlock, { s: { model: "m", agentConfig: { maxSteps: 20, env: true, system, tools: [{ name: "t" }] } } }), async (root) => {
    clickAt(root.querySelector(".agent-opts .block-head"));
    await settled();
    clickAt(root.querySelector(".agent-opts .sys-block .disc-head"));
    await settled();
    return body(root.querySelector(".agent-opts .sys-block pre.code"));
});

const BIDI = chars([[0x2066], [0x2067], [0x2068], [0x2069], [0x202a], [0x202b], [0x202c], [0x202d], [0x202e]]);
const INVISIBLE = chars([[0x061c], [0x200e], [0x200f], [0x200b], [0x200c], [0x200d], [0x2060], [0xfeff], [0x00ad], [0x3164], [0x034f], [0xfe0f], [0xe0041]]);
const CONTROLS = chars([[0x0007], [0x000b], [0x001b], [0x007f], [0x0085], [0x2028], [0x2029]]);
const seq = (name, list) => `${name}${list.map((c) => c.ch).join("|")}end`;

// --- place 1: ToolDefCard, a tool definition's name ---

test("redteam: a tool definition's name marks bidi isolates, embeddings and overrides", async () => {
    const name = seq("n", BIDI);
    await toolCard({ name, description: "d" }, (root) => checks(root.querySelector(".tooldef-name"), "name", BIDI));
});

test("redteam: a tool definition's name marks directional marks, zero-width and tag characters", async () => {
    const name = seq("n", INVISIBLE);
    await toolCard({ name, description: "d" }, (root) => checks(root.querySelector(".tooldef-name"), "name", INVISIBLE));
});

test("redteam: a tool definition's name marks control characters and separators", async () => {
    const name = seq("n", CONTROLS);
    await toolCard({ name, description: "d" }, (root) => checks(root.querySelector(".tooldef-name"), "name", CONTROLS));
});

test("redteam: a repeated character in a tool definition's name draws one element per occurrence", async () => {
    await toolCard({ name: `n\u202e\u202eend`, description: "d" }, (root) => {
        const el = root.querySelector(".tooldef-name");
        assert.equal(el.textContent, "n⟨U+202E⟩⟨U+202E⟩end");
        assert.deepEqual([...el.querySelectorAll(".ctl-mark")].map((m) => m.textContent), ["⟨U+202E⟩", "⟨U+202E⟩"]);
    });
});

test("redteam: an emoji sequence in a tool definition's name stays whole and a control after it is marked", async () => {
    await toolCard({ name: "👩‍👩‍👧\u202eend", description: "d" }, (root) => {
        const el = root.querySelector(".tooldef-name");
        assert.equal(el.textContent, "👩‍👩‍👧⟨U+202E⟩end");
        assert.deepEqual([...el.querySelectorAll(".ctl-mark")].map((m) => m.textContent), ["⟨U+202E⟩"]);
    });
});

// --- place 1: ToolDefCard, a tool definition's description drawn as Markdown ---

test("redteam: a tool definition's description marks controls in prose, emphasis, code and links, and keeps the link address exact", async () => {
    const desc = `prose \u202e **bold \u200b** \`code \u2060\`\n\n\`\`\`\nblock \u2066\n\`\`\`\n\n[link \u202d](https://e.example/a\u202eb)`;
    await toolCard({ name: "t", description: desc }, (root) => {
        const el = root.querySelector(".tooldef-desc");
        assert.ok(el, "description drawn");
        const text = el.textContent;
        for (const [ch, marker] of [["\u202e", "⟨U+202E⟩"], ["\u200b", "⟨U+200B⟩"], ["\u2060", "⟨U+2060⟩"], ["\u2066", "⟨U+2066⟩"], ["\u202d", "⟨U+202D⟩"]]) {
            assert.ok(!text.includes(ch), `no raw U+${ch.codePointAt(0).toString(16)}: ${JSON.stringify(text)}`);
            assert.ok(text.includes(marker), `${marker} is drawn: ${JSON.stringify(text)}`);
        }
        assert.equal(el.querySelector("strong .ctl-mark")?.textContent, "⟨U+200B⟩", "emphasis kept, its control marked");
        assert.equal(el.querySelector("code .ctl-mark")?.textContent, "⟨U+2060⟩", "inline code kept, its control marked");
        assert.equal(el.querySelector("pre .ctl-mark")?.textContent, "⟨U+2066⟩", "fenced code kept, its control marked");
        const a = el.querySelector("a.md-link");
        assert.ok(a, "link kept");
        assert.equal(a.getAttribute("href"), "https://e.example/a\u202eb", "the address is exact, never a marker");
        assert.ok(!a.textContent.includes("\u202d") && a.textContent.includes("⟨U+202D⟩"), "link text is marked");
        const tip = a.getAttribute("data-tip") ?? "";
        assert.ok(!tip.includes("\u202e") && tip.includes("⟨U+202E⟩"), `a link tip is marked: ${JSON.stringify(tip)}`);
    });
});

test("redteam: a tool definition's description cannot forge markers or HTML, while a real control beside it is marked", async () => {
    const desc = `<span class="ctl-mark">forged</span> <img src=x onerror=alert(1)> \u202e`;
    await toolCard({ name: "t", description: desc }, (root) => {
        const el = root.querySelector(".tooldef-desc");
        assert.equal(el.querySelector("img"), null, "no HTML element from the description");
        const marks = [...el.querySelectorAll(".ctl-mark")];
        assert.deepEqual(marks.map((m) => m.textContent), ["⟨U+202E⟩"], "only the real control is a marker");
        assert.ok(el.textContent.includes("<span class=\"ctl-mark\">forged</span>"), `the forged tag is text: ${JSON.stringify(el.textContent)}`);
        assert.ok(!el.textContent.includes("\u202e"), "the real control is not raw");
    });
});

test("redteam: a tool definition's description draws typed marker words as words and still marks the real control", async () => {
    const desc = "**⟨U+202E⟩** and ⟨U+200B⟩ end \u202e";
    await toolCard({ name: "t", description: desc }, (root) => {
        const el = root.querySelector(".tooldef-desc");
        assert.deepEqual([...el.querySelectorAll(".ctl-mark")].map((m) => m.textContent), ["⟨U+202E⟩"]);
        assert.ok(el.textContent.includes("⟨U+202E⟩ and ⟨U+200B⟩ end ⟨U+202E⟩"), el.textContent);
    });
});

// --- place 11: the run's options block, the system prompt ---

test("redteam: a system prompt marks bidi isolates, embeddings and overrides", async () => {
    const system = seq("s", BIDI);
    await promptOf(system, (pre) => checks(pre, "system", BIDI));
});

test("redteam: a system prompt marks directional marks, zero-width and tag characters", async () => {
    const system = seq("s", INVISIBLE);
    await promptOf(system, (pre) => checks(pre, "system", INVISIBLE));
});

test("redteam: a system prompt marks control characters and separators, a carriage return on a CRLF line included", async () => {
    const list = [...CONTROLS, { ch: "\r", mark: "⟨U+000D⟩", expect: true }];
    const system = `a${list.map((c) => c.ch).join("|")}b\r\nnext line`;
    await promptOf(system, (pre) => {
        checks(pre, "system", list);
        assert.ok(pre.textContent.includes("next line"), "the next line still reads");
        assert.ok(!pre.textContent.includes("\r"), "no raw carriage return");
    });
});

test("redteam: a system prompt marks controls inside Markdown-highlighted tokens and keeps the lines", async () => {
    const system = "# head \u202e\nconst s = \"a\u200bb\";\n// end \u2069";
    await promptOf(system, (pre) => {
        const text = pre.textContent;
        for (const [ch, mark] of [["\u202e", "⟨U+202E⟩"], ["\u200b", "⟨U+200B⟩"], ["\u2069", "⟨U+2069⟩"]]) {
            assert.ok(!text.includes(ch), `no raw U+${ch.codePointAt(0).toString(16)}`);
            assert.ok(text.includes(mark), `${mark} is drawn: ${JSON.stringify(text)}`);
        }
        assert.ok(text.includes("# head"), "the Markdown text is code, drawn as written");
        assert.ok(text.includes("const s ="), "the code line is drawn");
    });
});

test("redteam: a system prompt cannot forge markers or HTML, while a real control beside it is marked", async () => {
    const system = `<span class="ctl-mark">forged</span> <img src=x onerror=alert(1)> \u202e`;
    await promptOf(system, (pre) => {
        assert.equal(pre.querySelector("img"), null, "no HTML element from the prompt");
        const marks = [...pre.querySelectorAll(".ctl-mark")];
        assert.deepEqual(marks.map((m) => m.textContent), ["⟨U+202E⟩"], "only the real control is a marker");
        assert.ok(pre.textContent.includes("<span class=\"ctl-mark\">forged</span>"), `the forged tag is text: ${JSON.stringify(pre.textContent)}`);
    });
});

test("redteam: a repeated character in a system prompt draws one element per occurrence", async () => {
    await promptOf("a\u200b\u200bb", (pre) => {
        assert.equal(pre.textContent, "a⟨U+200B⟩⟨U+200B⟩b");
        assert.deepEqual([...pre.querySelectorAll(".ctl-mark")].map((m) => m.textContent), ["⟨U+200B⟩", "⟨U+200B⟩"]);
    });
});

// --- options block: systemAppend (also outside text, drawn in its own options list) ---

test("redteam: the options list marks controls in systemAppend", async () => {
    await drawn(h(D.AgentOptionsBlock, { s: { model: "m", agentConfig: { maxSteps: 20, env: true, system: "s", systemAppend: "a\u202eb\u200bc", tools: [{ name: "t" }] } } }), async (root) => {
        clickAt(root.querySelector(".agent-opts .block-head"));
        await settled();
        const pre = root.querySelector(".agent-opts pre.opts");
        const text = pre.textContent;
        assert.ok(!text.includes("\u202e") && !text.includes("\u200b"), `no raw control: ${JSON.stringify(text)}`);
        assert.ok(text.includes("a⟨U+202E⟩b⟨U+200B⟩c"), `systemAppend is marked: ${JSON.stringify(text)}`);
    });
});

// --- place: an editor's completion list (suggest), labels and details from outside text ---

test("redteam: a suggest completion list marks its rows, keeps the markers after a keystroke narrows the list and after the selection moves, and inserts the exact text", async () => {
    await import("../src/sidebar/cm-editor.ts");
    const { EditorView } = await import("@codemirror/view");
    const HID = "a\u202eb\u200bc", SHOWN = "a⟨U+202E⟩b⟨U+200B⟩c";
    const SECOND = "a\u2066Second", SECOND_SHOWN = "a⟨U+2066⟩Second";
    const rows = () => [
        { kind: "key", label: HID, detail: HID, insert: HID, from: 2 },
        { kind: "key", label: SECOND, detail: SECOND, insert: SECOND, from: 2 },
        { kind: "key", label: "qwen", detail: "plain", insert: "qwen", from: 2 },
    ];
    const parent = doc.createElement("div");
    doc.body.append(parent);
    const handle = win.__mlCodeEditor.mount(parent, { value: "", onChange: () => {}, language: "javascript", suggest: rows });
    const view = EditorView.findFromDOM(parent.querySelector(".cm-editor"));
    try {
        view.focus();
        view.dispatch({ changes: { from: 0, insert: "x." }, selection: { anchor: 2 }, userEvent: "input.type" });
        await new Promise((r) => setTimeout(r, 250));   // past the completion list's own delay
        const items = () => [...parent.querySelectorAll(".cm-tooltip-autocomplete li")];
        const key = (k, extra = {}) => view.contentDOM.dispatchEvent(new win.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...extra }));
        const marked = (li, shown, marks) => {
            for (const sel of [".cm-completionLabel", ".cm-completionDetail"]) {
                const el = li.querySelector(sel);
                assert.ok(el, `${sel} drawn`);
                for (const raw of [HID, SECOND]) assert.ok(!el.textContent.includes(raw), `${sel}: no raw hostile text in ${JSON.stringify(el.textContent)}`);
                assert.ok(el.textContent.includes(shown), `${sel}: ${JSON.stringify(shown)} in ${JSON.stringify(el.textContent)}`);
                assert.deepEqual([...el.querySelectorAll(".ctl-mark")].map((m) => m.textContent), marks, `${sel}: one marker element per hostile character`);
            }
        };
        let list = items();
        assert.equal(list.length, 3, "all three rows are offered at first");
        marked(list[0], SHOWN, ["⟨U+202E⟩", "⟨U+200B⟩"]);
        marked(list[1], SECOND_SHOWN, ["⟨U+2066⟩"]);

        // A keystroke narrows the list; the surviving rows' markers are still there and the hostile text never raw.
        view.dispatch({ changes: { from: 2, insert: "a" }, selection: { anchor: 3 }, userEvent: "input.type" });
        // The list re-queries after its own typing delay (CodeMirror's activateOnTypingDelay + updateSyncTime); wait on the drawn rows.
        for (let i = 0; i < 40 && items().length !== 2; i++) await new Promise((r) => setTimeout(r, 50));
        list = items();
        assert.equal(list.length, 2, "typing `a` narrows the list by its label filter: qwen is gone");
        marked(list[0], SHOWN, ["⟨U+202E⟩", "⟨U+200B⟩"]);
        marked(list[1], SECOND_SHOWN, ["⟨U+2066⟩"]);

        // Moving the selection redraws or updates the rows; every surviving row's markers are still there.
        key("ArrowDown");
        await settled();
        list = items();
        assert.equal(list.length, 2);
        assert.ok(list.some((li) => li.hasAttribute("aria-selected")), "ArrowDown selects a row");
        for (const li of list) {
            const isFirst = li.querySelector(".cm-completionLabel").textContent.includes(SHOWN);
            marked(li, isFirst ? SHOWN : SECOND_SHOWN, isFirst ? ["⟨U+202E⟩", "⟨U+200B⟩"] : ["⟨U+2066⟩"]);
        }
        key("ArrowDown");
        await settled();
        list = items();
        const selected = list.find((li) => li.hasAttribute("aria-selected"));
        assert.ok(selected, "ArrowDown again selects a row");
        for (const li of list) {
            const isFirst = li.querySelector(".cm-completionLabel").textContent.includes(SHOWN);
            marked(li, isFirst ? SHOWN : SECOND_SHOWN, isFirst ? ["⟨U+202E⟩", "⟨U+200B⟩"] : ["⟨U+2066⟩"]);
        }
        const selectedSecond = selected.querySelector(".cm-completionLabel").textContent.includes(SECOND_SHOWN);
        key("Enter");
        await settled();
        assert.equal(handle.getValue(), `x.${selectedSecond ? SECOND : HID}`, "accepting the selected row inserts its exact text, never a marker");
    } finally {
        handle.destroy();
        parent.remove();
    }
});

// --- exports stay exact ---

test("redteam: both exports keep the exact hostile tool name and system prompt", async () => {
    const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
    const { serializeSession } = await import("../src/sidebar/export/export.ts");
    const system = "sys \u202e \u200b \u2066";
    const name = "tool \u202d \u2069";
    const session = {
        hash: "mark9001", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 2, status: "ok", config: {}, turns: [],
        task: "t", maxSteps: 20, steps: [], answers: [], summary: "",
        agentConfig: { maxSteps: 20, env: true, system, tools: [{ name }] },
    };
    const json = sessionToJson(session).session;
    assert.equal(json.config.system, system, "JSON export system");
    assert.equal(json.config.tools[0].name, name, "JSON export tool name");
    const md = serializeSession(session).md;
    assert.ok(md.includes(system), "Markdown export system");
    assert.ok(md.includes(name), "Markdown export tool name");
});
