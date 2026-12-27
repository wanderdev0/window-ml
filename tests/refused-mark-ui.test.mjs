// refused-mark-ui.test.mjs — how a step's code marks where the read-only dialect refused it (`askWhy.at`).

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import { sameNode } from "./same-node.mjs";
import "./stub-css.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
for (const k of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) globalThis[k] ??= dom.window[k];
const require = createRequire(import.meta.url);
const { h, render } = require("preact");
const { CodeBlock, REFUSED_LABEL } = await import("../src/sidebar/code-block.tsx");
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep } = require("./sidebar-helpers");

after(closeSidebarWorlds);

const CODE = ["import os", "x = 1", "os.remove('a')", "y = [", "    x,", "]"].join("\n");

function read(root) {
    const rows = [...root.querySelectorAll(".cline")];
    const nums = (pick) => rows.flatMap((r, i) => (pick(r) ? [i + 1] : []));
    return {
        span: [...root.querySelectorAll(".refused-mark")].map((e) => e.textContent).join(""),
        tint: nums((r) => r.classList.contains("cline-refused")),
        says: nums((r) => r.querySelector(`[aria-label="${REFUSED_LABEL}"]`)),
        text: rows.map((r) => r.querySelector(".lcode").textContent).join("\n"),
    };
}
const NONE = { span: "", tint: [], says: [] };
const marksOf = ({ span, tint, says }) => ({ span, tint, says });

function drawn(refused, more = {}) {
    const root = document.createElement("div");
    document.body.append(root);
    render(h(CodeBlock, { text: CODE, lang: "python", refused, ...more }), root);
    const out = { ...read(root), arrows: root.querySelectorAll(".cline-pause-arrow").length, paused: root.querySelectorAll(".cline-paused").length, boxed: [...root.querySelectorAll(".site-box")].map((e) => e.textContent).join(""),
        fail: root.querySelectorAll(".cline-fail").length, title: root.querySelectorAll("[title]").length, imgs: root.querySelectorAll("img").length };
    render(null, root); root.remove();
    return out;
}
const SPAN = { line: 3, col: 0, endLine: 3, endCol: 9 };

// --- the block ---

test("a span: underlined and announced; no tint, arrow or title; same text", () => {
    const out = drawn(SPAN);
    assert.deepEqual(marksOf(out), { span: "os.remove", tint: [], says: [3] });
    assert.equal(out.text, CODE);
    assert.deepEqual([out.arrows, out.title], [0, 0]);
});

test("a multi-line span, from the indent after the first row", () => {
    const out = drawn({ line: 4, col: 4, endLine: 6, endCol: 1 });
    assert.deepEqual(marksOf(out), { span: "[x,]", tint: [], says: [4] });
    assert.equal(out.text, CODE);
});

test("lines alone tint the rows", () => {
    const out = drawn({ line: 3, endLine: 4 });
    assert.deepEqual(marksOf(out), { span: "", tint: [3, 4], says: [3] });
    assert.deepEqual([out.arrows, out.fail], [0, 0]);
});

test("beside a pause arrow and a failed line", () => {
    const pause = { line: 3, col: 0, endLine: 3, endCol: 14 };
    const span = drawn(SPAN, { pause, markLine: 2 });
    assert.deepEqual([span.span, span.boxed, span.arrows, span.paused, span.fail], ["os.remove", "os.remove('a')", 1, 1, 1]);
    assert.equal(span.text, CODE);
    const line = drawn({ line: 3, endLine: 3 }, { pause });
    assert.deepEqual([line.tint, line.arrows, line.paused], [[3], 1, 1]);
});

test("hostile code stays text", () => {
    const text = "a = '<img src=x onerror=alert(1)>'\nb = 2";
    for (const refused of [{ line: 1, col: 4, endLine: 1, endCol: 34 }, { line: 1, endLine: 1 }]) {
        const out = drawn(refused, { text });
        assert.equal(out.imgs, 0);
        assert.equal(out.text, text);
    }
});

// --- in the transcript ---

const why = (at, cause = "outside-dialect") => ({ line: "Asking.", detail: "Asked.", cause, ...(at ? { at } : {}) });

async function show(hash, tool, args, renderIn, askWhy, surface) {
    const w = await loadSidebarWorld();
    if (surface) await w.raw({ __mlSidebarSurface: surface });
    await w.dispatch(agentStart(hash, "refused"));
    await w.dispatch(agentStep(hash, 1, { seq: 1, pending: true, awaitingApproval: true, tool, arguments: args, renderIn, askWhy }));
    if (surface) await w.flush();
    else { w.shadow.querySelector(".row").click(); await w.tick(); }
    return w;
}
const py = (hash, code, askWhy) => show(hash, "python_exec", { code }, { type: "python-in", mode: "script", code }, askWhy);
const js = (hash, code, askWhy, renderText = code) => show(hash, "exec", { js: code }, { type: "code", lang: "javascript", text: renderText, format: true }, askWhy);
const inBlock = (w) => read(w.shadow.querySelector(".astep-body .code-block"));

test("python: the span is drawn on the step's code", async () => {
    const out = inBlock(await py("r1", CODE, why(SPAN)));
    assert.deepEqual(marksOf(out), { span: "os.remove", tint: [], says: [3] });
});

test("reflowed python: span by tokens, line by the map", async () => {
    const long = "a=1\nout = f(aaaaaaaaaaaaaaaaaaaaaaaa, bbbbbbbbbbbbbbbbbbbbbbbbbb, cccccccccccccccccccccccccc, os.remove('a'), dddddddddddddddddddddd)\nz = 3";
    const col = long.split("\n")[1].indexOf("os.remove");
    const span = inBlock(await py("r2", long, why({ line: 2, col, endLine: 2, endCol: col + 9 })));
    assert.equal(span.span, "os.remove");
    assert.ok(span.says[0] > 2, "the call moved down with the reflow");
    const line = inBlock(await py("r3", long, why({ line: 3 })));
    assert.equal(line.tint.length, 1);
    assert.equal(line.text.split("\n")[line.tint[0] - 1], "z = 3");
});

test("a masked secret inside the span tints the line instead", async () => {
    const code = "x = 1\nsend('[REDACTED:KEY]')";
    const out = inBlock(await py("r4", code, why({ line: 2, col: 0, endLine: 2, endCol: 20 })));
    assert.deepEqual(marksOf(out), { span: "", tint: [2], says: [2] });
});

test("a forged, reversed or out-of-range place draws nothing", async () => {
    const bad = [{ line: 0 }, { line: 40 }, { line: "3" }, { line: 3, col: 5, endLine: 3, endCol: 2 }, { line: 3, col: 0, endLine: 2, endCol: 1 }, { line: 3, col: 0 }, "3:0", [3]];
    for (const [i, at] of bad.entries()) assert.deepEqual(marksOf(inBlock(await py(`bad${i}`, CODE, why(at)))), NONE, JSON.stringify(at));
});

test("another cause, and a reason with no place, draw nothing", async () => {
    for (const [i, cause] of ["ask-policy", "earlier-cell", "broken-policy", undefined].entries()) {
        const w = await py(`c${i}`, CODE, { line: "Asking.", detail: "Asked.", at: SPAN, ...(cause ? { cause } : {}) });
        assert.deepEqual(marksOf(inBlock(w)), NONE, String(cause));
    }
    assert.deepEqual(marksOf(inBlock(await py("c9", CODE, why(undefined)))), NONE);
});

test("the code's text is the same with the mark and without", async () => {
    const marked = inBlock(await py("t1", CODE, why(SPAN)));
    const w = await py("t2", CODE, why(undefined));
    const bare = w.shadow.querySelector(".astep-body .code-block code").textContent;
    assert.equal(marked.text, CODE);
    assert.equal(bare.replace(/\n/g, ""), CODE.replace(/\n/g, ""));
});

test("javascript: span as written, line when beautified", async () => {
    const same = "const a = 1;\nwindow.x = a;";
    const out = inBlock(await js("j1", same, why({ line: 2, col: 0, endLine: 2, endCol: 8 })));
    assert.deepEqual(marksOf(out), { span: "window.x", tint: [], says: [2] });
    const dense = "const a=1;\nif(a){window.x=a;}window.y=2;";
    const pretty = inBlock(await js("j2", dense, why({ line: 2, col: 6, endLine: 2, endCol: 14 })));
    assert.equal(pretty.span, "");
    assert.equal(pretty.tint.length, 1);
    assert.match(pretty.text.split("\n")[pretty.tint[0] - 1], /^if \(a\)/);
});

test("javascript drawn unlike what was written gets the line", async () => {
    const out = inBlock(await js("j3", "const a = 1;\nreturn @tool:abc1234;", why({ line: 2, col: 0, endLine: 2, endCol: 6 }), "const a = 1;\nreturn \"expanded\";"));
    assert.deepEqual(marksOf(out), { span: "", tint: [2], says: [2] });
});

test("the mark stays on the settled step", async () => {
    const w = await py("s1", CODE, why(SPAN));
    await w.dispatch(agentStep("s1", 1, { seq: 1, pending: false, awaitingApproval: false, approval: "user", tool: "python_exec", arguments: { code: CODE }, renderIn: { type: "python-in", mode: "script", code: CODE }, result: "ok" }));
    await w.tick();
    if (!w.shadow.querySelector(".astep-body")) { w.shadow.querySelector(".astep-head").click(); await w.tick(); }
    assert.equal(inBlock(w).span, "os.remove");
});

test("the corner card draws it, with no native title", async () => {
    for (const [tool, args, renderIn, hash] of [
        ["python_exec", { code: CODE }, { type: "python-in", mode: "script", code: CODE }, "card1"],
        ["exec", { js: "const a = 1;\nwindow.x = a;" }, { type: "code", lang: "javascript", text: "const a = 1;\nwindow.x = a;" }, "card2"],
    ]) {
        const w = await show(hash, tool, args, renderIn, why({ line: 2, col: 0, endLine: 2, endCol: 6 }), "card");
        const block = w.shadow.querySelector(".action-codeblk");
        assert.equal(read(block).says.length, 1, tool);
        sameNode(block.querySelector("[title]"), null);
    }
});
