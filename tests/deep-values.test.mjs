// deep-values.test.mjs — a value nested very deep, as the panel draws it and the exports write it: a tree opens by itself
// no deeper than JT_LEVELS levels (src/sidebar/transcript/json-tree.tsx), what is below stays folded until it is clicked,
// and the answers around a cited one still draw.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import "./stub-css.mjs";

const dom = new JSDOM("<!doctype html><body></body>", { pretendToBeVisual: true });
const w = dom.window;
Object.assign(globalThis, { window: w, document: w.document, getComputedStyle: w.getComputedStyle, HTMLElement: w.HTMLElement, Node: w.Node, Element: w.Element, Event: w.Event, ShadowRoot: w.ShadowRoot });
const { h, render } = createRequire(import.meta.url)("preact");   // the copy the TSX modules load
const { AgentRunView, RawArgs } = await import("../src/sidebar/transcript/agent-detail.tsx");
const { JsonNode, JT_LEVELS, jtOpenSet } = await import("../src/sidebar/transcript/json-tree.tsx");
const { serializeSession } = await import("../src/sidebar/export/export.ts");
const { serializeSessionJson } = await import("../src/sidebar/export/export-json.ts");
test.after(() => w.close());

/** The JSON text of `leaf` inside `levels` arrays. */
const deepText = (levels, leaf = "1") => "[".repeat(levels) + leaf + "]".repeat(levels);
const deep = (levels, leaf) => JSON.parse(deepText(levels, leaf));
/** A string that draws a marker: a zero-width space in it. */
const MARKED = JSON.stringify("a\u200bb");
const mounted = async (node) => { const el = document.createElement("div"); document.body.appendChild(el); render(node, el); await settle(); return el; };
const settle = () => new Promise((r) => setTimeout(r, 20));
const branches = (el) => [...el.querySelectorAll(".jt-branch")];
/** The containers drawn open: an open one's row ends in its bracket, a folded one's shows a preview. */
const opened = (el) => branches(el).filter((b) => !b.querySelector(".jt-preview")).length;
const folded = (el) => branches(el).filter((b) => b.querySelector(".jt-preview"));
const fold = (el) => { assert.equal(folded(el).length, 1, "one container is folded: the first below the limit"); return folded(el)[0]; };

const step = (n, value, more = {}) => ({ seq: n, step: n, localStep: 1, tool: "python_exec", token: `a1b2c3${n}`, arguments: {}, result: value, renderOut: { type: "python-out", value }, ts: n, ...more });
const session = (steps, answers) => ({
    hash: "h1", kind: "agent", model: "m", task: "t", createdTs: 1, lastTs: 200, status: "ok", turns: [],
    config: { system: "", model: "m", think: false, schema: false, toolIds: [], maxTokens: 1, save: false },
    steps, answers: answers.map(([text, atStep], i) => ({ text, ts: 100 + i, atStep, status: "ok" })), says: [], summary: answers.at(-1)[0],
});
/** A run that cites its first step's value between two other answers. */
const citing = (value) => session([step(1, value)], [["Before it.", 1], ["Here:\n\n![the value](@tool:a1b2c31)", 1], ["After it.", 1]]);

// --- a tree opens by itself no deeper than the limit, however it was asked to open ---

test("a tree whose every level is asked open draws, opens to the limit and keeps the rest folded; a click opens the next level", async () => {
    for (const levels of [300, 1000, 3000]) {
        const el = await mounted(h(JsonNode, { v: deep(levels), allOpen: true, defaultOpen: true }));
        assert.equal(opened(el), JT_LEVELS, `${levels} levels`);
        for (let more = 1; more <= 3; more++) {
            fold(el).click(); await settle();
            assert.equal(opened(el), JT_LEVELS + more, `${levels} levels, click ${more}`);
        }
        render(null, el);
    }
});

test("a tree whose every level is asked open, and whose value ends at the limit, has nothing folded and no chevron", async () => {
    const el = await mounted(h(JsonNode, { v: deep(JT_LEVELS), allOpen: true, defaultOpen: true }));
    assert.equal(opened(el), JT_LEVELS);
    assert.equal(folded(el).length, 0);
    assert.equal(el.querySelectorAll(".jt-clickable").length, 0);
    render(null, el);
});

test("a marked character opens the containers over it down to the limit, and none past it", async () => {
    const at = async (levels) => { const v = deep(levels, MARKED), el = await mounted(h(JsonNode, { v, opened: jtOpenSet(v, 20) })); const n = opened(el), mark = !!el.querySelector(".ctl-mark"); render(null, el); return { n, mark }; };
    assert.deepEqual(await at(JT_LEVELS), { n: JT_LEVELS, mark: true });
    for (const levels of [JT_LEVELS + 1, 1000, 5990]) {
        const got = await at(levels);
        assert.ok(got.n > 1 && got.n <= JT_LEVELS, `${levels} levels: ${got.n} open`);
        assert.equal(got.mark, false);
    }
});

// --- a run that holds one ---

test("an answer citing a value deeper than the limit draws it with the answers before and after, and \"text\" shows all of it", async () => {
    for (const [levels, leaf] of [[JT_LEVELS + 1, MARKED], [1000, MARKED], [1000, "1"]]) {
        const el = await mounted(h(AgentRunView, { s: citing(deepText(levels, leaf)) }));
        const answers = [...el.querySelectorAll(".msg.asst")].map((a) => a.textContent);
        assert.match(answers[0], /Before it\./);
        assert.match(answers.at(-1), /After it\./);
        const cited = el.querySelector(".tok-block");
        assert.ok(cited.querySelector(".jt-value .jt-row"), `${levels} levels: the tree`);
        assert.ok(opened(cited) <= JT_LEVELS);
        [...cited.querySelectorAll("button.code-tool")].find((b) => b.textContent === "text").click(); await settle();
        assert.equal((cited.querySelector("pre.code").textContent.match(/\[/g) ?? []).length, levels, "every level is in the text");
        render(null, el);
    }
});

test("a call's raw arguments nested 3000 levels draw, open to the limit", async () => {
    const el = await mounted(h(RawArgs, { args: { rows: deep(3000) } }));
    assert.equal(opened(el), JT_LEVELS);
    render(null, el);
});

test("a run holding arguments and a returned value nested 3000 levels is written by the Markdown and the JSON export", () => {
    const s = session([step(1, deepText(3000), { arguments: { rows: deep(3000) } })], [["Here:\n\n![the value](@tool:a1b2c31)", 1]]);
    const opens = (text) => text.match(/\[/g).length;
    // Once in the arguments, once in what came back.
    assert.ok(opens(serializeSession(s).md) >= 2 * 3000, "the Markdown export holds both whole");
    const json = serializeSessionJson(s);
    JSON.parse(json);
    assert.ok(opens(json) >= 2 * 3000, "the JSON export holds both whole");
});
