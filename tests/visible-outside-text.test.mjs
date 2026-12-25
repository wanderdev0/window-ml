// visible-outside-text.test.mjs — names, descriptions, notes and errors written outside the extension show control, direction and invisible characters visibly wherever the sidebar draws them: a tool's definition, a schema note, exec and python output, a cited value (src/sidebar/visible-text.tsx).
import { test, before, after } from "node:test";
import assert from "node:assert";
import { sameNodeLoose } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";   // export.ts imports a bundled .css: stubbed before it is imported
const require_ = createRequire(import.meta.url);

let h, render, doc, win, D, R, A, sessionMap;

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
    D = await import("../src/sidebar/transcript/agent-detail.tsx");
    R = await import("../src/sidebar/transcript/render-panel.tsx");
    A = await import("../src/sidebar/transcript/answer-render.tsx");
    ({ sessionMap } = await import("../src/sidebar/store.ts"));
});
after(() => { render(null, doc.getElementById("root")); doc.defaultView.close(); for (const c of channels) c.port1.close(); });

/** A text that carries a direction override and a zero-width space, with `tag` naming the place it was put. */
const bad = (tag) => `${tag}\u202ex\u200bz`;
const shownBad = (tag) => `${tag}⟨U+202E⟩x⟨U+200B⟩z`;
/** The same markers typed as ordinary words. */
const typed = (tag) => `${tag} ⟨U+202E⟩ ⟨U+200B⟩ end`;

/** Each tag is drawn in `el` with a marker element per character, and neither character is in the element's text. */
function marked(el, ...tags) {
    assert.ok(el, `${tags[0]}: drawn`);
    const text = el.textContent;
    assert.ok(!/[\u202e\u200b]/.test(text), `${tags[0]}: no raw character in ${JSON.stringify(text.slice(0, 300))}`);
    for (const t of tags) assert.ok(text.includes(shownBad(t)), `${t}: drawn with its markers: ${JSON.stringify(text.slice(0, 300))}`);
    const marks = [...el.querySelectorAll(".ctl-mark")].map((m) => m.textContent);
    for (const m of ["⟨U+202E⟩", "⟨U+200B⟩"]) assert.ok(marks.filter((x) => x === m).length >= tags.length, `${tags[0]}: ${m} is an element of its own`);
}
/** `el` draws each typed tag as words, with no marker element. */
function asTyped(el, ...tags) {
    assert.ok(el, `${tags[0]}: drawn`);
    for (const t of tags) assert.ok(el.textContent.includes(typed(t)), `${t}: ${JSON.stringify(el.textContent.slice(0, 300))}`);
    sameNodeLoose(el.querySelector(".ctl-mark"), null, `${tags[0]}: no marker`);
}

/** A redraw an effect or a click asked for has happened. */
const settled = () => new Promise((r) => setTimeout(r, 40));
/** Draws one node, on no approval surface of the caller's, and gives the root to `body`. */
async function drawn(node, body) {
    const root = doc.getElementById("root");
    try {
        render(null, root);
        render(node, root);
        await settled();
        return await body(root);
    } finally { render(null, root); }
}
const clickAt = (el) => el.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));

// --- a tool's definition: its name and its description ---

const toolCard = (t, body) => drawn(h(D.ToolDefCard, { t }), async (root) => {
    clickAt(root.querySelector(".tooldef-head"));
    await settled();
    return body(root);
});

test("a tool definition's name shows control and direction characters visibly", async () => {
    await toolCard({ name: bad("name"), description: "d" }, (root) => marked(root.querySelector(".tooldef-name"), "name"));
});

test("a tool definition's description, drawn as Markdown, shows control and direction characters visibly", async () => {
    await toolCard({ name: "t", description: `**${bad("bold")}** and ${bad("desc")}` }, (root) => {
        const desc = root.querySelector(".tooldef-desc");
        marked(desc, "bold", "desc");
        assert.ok(desc.querySelector("strong .ctl-mark"), "still Markdown");
    });
});

test("a tool definition's name and description draw ordinary words as they are", async () => {
    await toolCard({ name: typed("name"), description: typed("desc") }, (root) => {
        asTyped(root.querySelector(".tooldef-name"), "name");
        asTyped(root.querySelector(".tooldef-desc"), "desc");
    });
});

// --- a schema note's tip, on the raw argument tree of a step waiting for approval ---

/** A step waiting for approval, of a tool whose parameters carry these two descriptions; the body gets the In cell's raw tree. */
async function waitingStep(top, nested, body) {
    const hash = "note0001";
    sessionMap.set(hash, { hash, steps: [], agentConfig: { tools: [{ name: "t", parameters: { type: "object", properties: {
        a: { type: "string", description: top },
        o: { type: "object", properties: { in: { type: "string", description: nested } } },
    } } }] } });
    try {
        const st = { step: 1, seq: 1, tool: "t", pending: true, awaitingApproval: true, arguments: { a: "v", o: { in: "w" } } };
        await drawn(h(D.ToolStep, { st, hash }), async (root) => {
            if (!root.querySelector(".astep-body")) { clickAt(root.querySelector(".astep-head")); await settled(); }
            assert.ok(root.querySelector(".astep-approve"), "the step waits for a decision");
            const tips = [...root.querySelectorAll(".io-raw .jt-key-doc .tt-pop")];
            assert.equal(tips.length, 2, "both notes are drawn with the tree");
            await body(tips);
        });
    } finally { sessionMap.delete(hash); }
}

test("a schema note's tip on a step waiting for approval shows control and direction characters visibly", async () => {
    await waitingStep(bad("top"), bad("nested"), ([a, b]) => { marked(a, "top"); marked(b, "nested"); });
});

test("a schema note's tip draws ordinary words as they are", async () => {
    await waitingStep(typed("top"), typed("nested"), ([a, b]) => { asTyped(a, "top"); asTyped(b, "nested"); });
});

// --- exec and python output: the token line and the error ---

/** An Out render inside a step, beside an In block whose second line a frame can jump to. */
const outInStep = (d, body) => drawn(h("div", { class: "astep" },
    h("div", { "data-cite": "in" }, h("span", { class: "cline", "data-line": "2" }, "x")),
    h(R.RenderPanel, { d })), body);
/** Clicking the frame's button marks line 2 of the In block. */
function jumps(root) {
    const button = root.querySelector("button.tb-line");
    assert.ok(button, "the line is a button");
    clickAt(button);
    assert.ok(root.querySelector('.cline[data-line="2"]').classList.contains("cline-pulse-fail"), "the jump marks the line");
}
const tokenLine = (root) => root.querySelector(".r-py-token code") ?? root.querySelector("code.r-hoverable");
const pyToken = (root) => root.querySelector("code.r-hoverable");

test("an exec Out's token line shows control and direction characters visibly", async () => {
    await outInStep({ type: "exec-out", token: bad("@pt·") }, (root) => marked(tokenLine(root), "@pt·"));
});

test("an exec error with a line number shows control and direction characters visibly on both sides of its button, and the button jumps", async () => {
    await outInStep({ type: "exec-out", error: `${bad("before")} (line 2) ${bad("after")}`, errorLine: 2 }, (root) => {
        marked(root.querySelector(".r-py-err pre"), "before", "after");
        jumps(root);
    });
});

test("an exec error with no line number shows control and direction characters visibly", async () => {
    await outInStep({ type: "exec-out", error: bad("plain") }, (root) => marked(root.querySelector(".r-py-err pre"), "plain"));
});

test("an exec Out's token line and errors draw ordinary words as they are", async () => {
    await outInStep({ type: "exec-out", token: typed("token") }, (root) => asTyped(tokenLine(root), "token"));
    await outInStep({ type: "exec-out", error: `${typed("before")} (line 2) ${typed("after")}`, errorLine: 2 }, (root) => asTyped(root.querySelector(".r-py-err pre"), "before", "after"));
    await outInStep({ type: "exec-out", error: typed("plain") }, (root) => asTyped(root.querySelector(".r-py-err pre"), "plain"));
});

const traceback = (w) => `${w("head")}\n  File "<exec>", line 1, in ${w("outer")}\n  File "<python_exec>", line 2, in ${w("frame")}\n${w("last")}`;

test("a python Out's token line shows control and direction characters visibly", async () => {
    await outInStep({ type: "python-out", token: bad("@box·") }, (root) => marked(pyToken(root), "@box·"));
});

test("a traceback shows control and direction characters visibly in its plain rows and around a frame's button, and the button jumps", async () => {
    await outInStep({ type: "python-out", error: traceback(bad) }, (root) => {
        marked(root.querySelector("pre.tb"), "head", "outer", "frame", "last");
        jumps(root);
    });
});

test("a python Out's token line and traceback draw ordinary words as they are", async () => {
    await outInStep({ type: "python-out", token: typed("token") }, (root) => asTyped(pyToken(root), "token"));
    await outInStep({ type: "python-out", error: traceback(typed) }, (root) => asTyped(root.querySelector("pre.tb"), "head", "outer", "frame", "last"));
});

// --- an inline value cited in an answer ---

/** An answer citing one step's result mid-sentence, as `cast` says; the body gets the inline value. */
async function cited(result, cast, body) {
    const run = { hash: "cite0001", steps: [{ seq: 1, step: 1, tool: "exec", token: "abcdef5", result }] };
    await drawn(h(A.AnswerBody, { text: `It is ![v](@tool:abcdef5:out${cast}) here.`, run }), (root) => body(root.querySelector("code.tok-val"), root));
}

for (const [what, cast] of [["", ""], [" with `| raw`", " | raw"]]) {
    test(`an inline value cited in an answer${what} shows control and direction characters visibly`, async () => {
        await cited(bad("value"), cast, (code) => marked(code, "value"));
    });

    test(`an inline value cited in an answer${what} draws ordinary words as they are`, async () => {
        await cited(typed("value"), cast, (code) => asTyped(code, "value"));
    });

    // A character a link may hold: a Hangul filler draws nothing. An address holding a direction override or a zero-width
    // space is never drawn as a link (src/sidebar/output-links.ts).
    const link = "https://e.example/a\u3164b";

    test(`a link in an inline value cited in an answer${what} keeps its exact address`, async () => {
        await cited(`see ${link}`, cast, (code) => assert.equal(code.querySelector("a.out-link").getAttribute("href"), new URL(link).href));
    });

    test(`an inline value cited in an answer${what} that holds a link shows hidden characters visibly, in the link's text too`, async () => {
        await cited(`${link} ${bad("tail")}`, cast, (code) => {
            marked(code, "tail");
            assert.equal(code.querySelector("a.out-link").textContent, "https://e.example/a⟨U+3164⟩b");
        });
    });
}

// --- the step's raw view and the exports keep the exact characters ---

test("the step's raw view and both exports carry the exact characters of an exec error, and both exports those of a tool description", async () => {
    const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
    const { serializeSession } = await import("../src/sidebar/export/export.ts");
    const { config } = await import("../src/sidebar/store.ts");
    const error = bad("error"), description = bad("described"), result = `Error: ${error}`;
    const st = { step: 1, seq: 1, ts: 1, tool: "exec", arguments: { js: "1" }, result, modelResult: result, renderOut: { type: "exec-out", error } };
    await drawn(h(D.ToolStep, { st }), async (root) => {
        if (!root.querySelector(".astep-body")) { clickAt(root.querySelector(".astep-head")); await settled(); }
        const out = [...root.querySelectorAll("details.io")].find((d) => d.querySelector(".io-label").textContent.startsWith("Out"));
        clickAt([...out.querySelectorAll(".rr-toggle button")].find((b) => b.textContent === "raw"));
        await settled();
        assert.equal(out.querySelector(".io-raw code").textContent, result, "the raw view, character for character");
    });
    const session = {
        hash: "mark0002", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 2, status: "ok", config: {}, turns: [],
        task: "t", maxSteps: 20, steps: [st], answers: [], summary: "",
        agentConfig: { maxSteps: 20, env: true, system: "s", tools: [{ name: "t", description, parameters: {} }] },
    };
    const json = sessionToJson(session).session;
    assert.equal(json.steps[0].result, result, "the JSON export: the error");
    assert.equal(json.config.tools[0].description, description, "the JSON export: the description");
    const was = config.value;
    config.value = { ...was, exportToolDefs: true };
    try {
        const md = serializeSession(session).md;
        assert.ok(md.includes(result), "the Markdown export: the error");
        assert.ok(md.includes(description), "the Markdown export: the description");
    } finally { config.value = was; }
});

// --- the run's options block: the list of tool names, for a run whose tools carry names only ---

/** The opened "agent options" text of a run with one tool of this name and no definition. */
const optionsOf = (name, body) => drawn(h(D.AgentOptionsBlock, { s: { model: "m", agentConfig: { maxSteps: 20, env: true, system: "s", tools: [{ name }] } } }), async (root) => {
    clickAt(root.querySelector(".agent-opts .block-head"));
    await settled();
    return body(root.querySelector(".agent-opts pre.opts"));
});

test("the agent options' list of tool names shows control and direction characters visibly", async () => {
    await optionsOf(bad("listed"), (pre) => {
        marked(pre, "listed");
        assert.ok(pre.textContent.includes("tools (1): "), pre.textContent);
    });
});

test("the agent options' list of tool names draws ordinary words as they are", async () => {
    await optionsOf(typed("listed"), (pre) => asTyped(pre, "listed"));
});

// --- the run's options block: the system prompt ---

/** The opened "system prompt" code of a run given this prompt. */
const promptOf = (system, body) => drawn(h(D.AgentOptionsBlock, { s: { model: "m", agentConfig: { maxSteps: 20, env: true, system, tools: [{ name: "t" }] } } }), async (root) => {
    clickAt(root.querySelector(".agent-opts .block-head"));
    await settled();
    clickAt(root.querySelector(".agent-opts .sys-block .disc-head"));
    await settled();
    return body(root.querySelector(".agent-opts .sys-block pre.code"));
});

test("the agent options' system prompt shows control and direction characters visibly", async () => {
    await promptOf(bad("prompt"), (pre) => marked(pre, "prompt"));
});

test("a system prompt of ordinary words is drawn as written", async () => {
    await promptOf(typed("prompt"), (pre) => {
        assert.equal(pre.textContent, typed("prompt"));
        sameNodeLoose(pre.querySelector(".ctl-mark"), null);
    });
});

test("both exports carry the exact characters of a system prompt", async () => {
    const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
    const { serializeSession } = await import("../src/sidebar/export/export.ts");
    const system = bad("prompt");
    const session = {
        hash: "mark0003", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 2, status: "ok", config: {}, turns: [],
        task: "t", maxSteps: 20, steps: [], answers: [], summary: "",
        agentConfig: { maxSteps: 20, env: true, system, tools: [] },
    };
    assert.equal(sessionToJson(session).session.config.system, system, "the JSON export");
    assert.ok(serializeSession(session).md.includes(system), "the Markdown export");
});
