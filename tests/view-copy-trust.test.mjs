// view-copy-trust.test.mjs — who may write the copy a `| view:` embed draws against (AgentStep.viewCopy, viewCopyChars).
//
// The embed draws a view over that copy with the copied-value mark, so a tool result or a page that could supply one
// could have its own text drawn as a fetched value. Only the loop writes it: off its own dereference, or beside a JSON
// whole the run host passed for a tool the worker ran itself (docs/spec/PROVENANCE_TEMPLATES.md, "Applying a compiled view").

import { test } from "node:test";
import assert from "node:assert/strict";

const { runAgentLoop } = await import("../src/agent/agent-loop.ts");
const { TokenStore } = await import("../src/pointers/token-pipe.ts");
const { withoutPageCuts } = await import("../src/event-admission.ts");

const BODY = JSON.stringify({ hotels: [{ name: "A", stars: 4 }] });

/**
 * One step of `tool` whose run returns `tr`, through the real loop: the DONE event.
 * @param {string} tool the tool's name
 * @param {object} tr what the tool's run returns
 * @param {object} [deps] extra loop deps
 */
async function stepOf(tool, tr, deps = {}) {
    const emits = [];
    let turn = 0;
    await runAgentLoop("go", { tools: [{ name: tool }], maxSteps: () => 3, tokenStore: new TokenStore(), toolTokens: true, runHash: "abc12345" }, {
        callModel: async () => (turn++ === 0 ? { content: "", tool_calls: [{ id: "c1", name: tool, arguments: {} }] } : { content: "done", tool_calls: [] }),
        approve: async () => true, autoApprove: () => null,
        buildMessages: (task) => [{ role: "user", content: task }],
        pushAssistant: (m, msg) => m.push({ role: "assistant", ...msg }),
        runTool: async () => tr,
        pushToolResult: (m, call, content) => m.push({ role: "tool", tool_call_id: call.id, content }),
        emit: (ev) => emits.push(ev),
        ...deps,
    });
    return emits.find((e) => e.tool === tool && e.result != null && !e.pending);
}

// --- the loop takes the copy only beside a JSON whole the host passed ---

test("a view copy beside a JSON whole the host passed rides the step; past the cap only the length does", async () => {
    const done = await stepOf("fetch_url", { result: `Fetched x — HTTP 200, type: json.\n\n${BODY}`, textValue: "k1", textKind: "json", viewCopy: BODY });
    assert.equal(done.viewCopy, BODY);
    assert.equal("viewCopyChars" in done, false);
    const big = await stepOf("fetch_url", { result: "Fetched x — HTTP 200, type: json.\n\n{", textValue: "k1", textKind: "json", viewCopyChars: 20000 });
    assert.equal(big.viewCopyChars, 20000);
    assert.equal("viewCopy" in big, false);
});

test("a tool result that names a view copy without a JSON whole the host passed writes none: no textValue, a text whole, or a length beside a copy", async () => {
    for (const [why, tr] of [
        ["no textValue", { result: "x", viewCopy: BODY, viewCopyChars: 5 }],
        ["a text whole", { result: "x", textValue: "k1", viewCopy: BODY, viewCopyChars: 5 }],
        ["a site's tool with no whole", { result: BODY, renderOut: { type: "exec-out", value: BODY }, viewCopy: "[1]" }],
    ]) {
        const done = await stepOf(why === "a site's tool with no whole" ? "hotel_search" : "fetch_url", tr);
        assert.equal("viewCopy" in done, false, why);
        assert.equal("viewCopyChars" in done, false, why);
    }
    const both = await stepOf("fetch_url", { result: "x", textValue: "k1", textKind: "json", viewCopy: BODY, viewCopyChars: 99 });
    assert.equal(both.viewCopy, BODY);
    assert.equal("viewCopyChars" in both, false, "a length is read only where there is no copy");
});

test("a view copy the scrub cannot take is dropped, so the embed falls back rather than drawing the unscrubbed text", async () => {
    const done = await stepOf("fetch_url", { result: "x", textValue: "k1", textKind: "json", viewCopy: BODY }, {
        scrubStored: async (v) => { if (typeof v === "string") throw new Error("registry unreadable"); return v; },
    });
    assert.equal("viewCopy" in done, false);
});

// --- a page's events lose it ---

test("a page's step event loses viewCopy and viewCopyChars; the event itself is untouched", () => {
    const ev = { step: 1, tool: "fetch_url", result: "ok", viewCopy: BODY, viewCopyChars: 3 };
    const kept = withoutPageCuts(ev);
    assert.equal("viewCopy" in kept, false);
    assert.equal("viewCopyChars" in kept, false);
    assert.equal(kept.result, "ok");
    assert.equal(ev.viewCopy, BODY, "the event itself is untouched");
    for (const k of ["viewCopy", "viewCopyChars"]) assert.equal(k in withoutPageCuts({ step: 1, [k]: k === "viewCopy" ? BODY : 1 }), false, `${k} alone`);
});

test("a page's step event loses madeBy, alone or beside the rest, so it cannot claim the worker made its output", () => {
    for (const ev of [{ step: 1, tool: "exec", madeBy: "worker" }, { step: 1, tool: "exec", madeBy: "worker", viewCopy: BODY }]) {
        const kept = withoutPageCuts(ev);
        assert.equal("madeBy" in kept, false);
        assert.equal(kept.tool, "exec");
    }
});

// --- the copy never raises a class: the class is the stored step's tool, whatever text the draw reads ---

test("a step's view copy never changes the class its view draws with: exec and dereference stay COMPUTED, fetch_url VERBATIM, with or without one", async () => {
    const { stepOrigin } = await import("../src/view/view-embed.ts");
    const { viewSavedCopy } = await import("../src/sidebar/transcript/answer-render.tsx");
    for (const [tool, cls] of [["exec", "computed"], ["python_exec", "computed"], ["dereference", "computed"], ["fetch_url", "verbatim"]]) {
        const bare = { step: 2, seq: 2, tool, result: `head\n\n${BODY}` };
        const withCopy = { ...bare, viewCopy: BODY, viewCopyChars: 9 };
        assert.equal(stepOrigin(withCopy).cls, cls, tool);
        assert.deepEqual(stepOrigin(withCopy), stepOrigin(bare), `${tool}: the copy is not an input to the origin`);
        assert.equal(viewSavedCopy(withCopy), BODY, `${tool}: the copy is only the text drawn`);
    }
});

// --- over the hub: a step too large for the wire loses its view copy before its text, and the embed falls back ---

test("the hub's slimming drops a step's view copy before its result, names it in `omitted`, and the draw then reads the result and falls back", async () => {
    const { fitEvent, jsonBytes } = await import("../src/session/fit-event.ts");
    const { viewSavedCopy } = await import("../src/sidebar/transcript/answer-render.tsx");
    const { drawViewEmbed } = await import("../src/view/view-embed.ts");
    const big = JSON.stringify({ hotels: Array.from({ length: 300 }, (_, i) => ({ name: `Hotel ${i}`, stars: i % 5 })) });
    const result = `Fetched https://x.example/h.json — HTTP 200, type: json.\n\n${big.slice(0, 4000)}…`;
    const ev = { type: "step", step: 1, seq: 1, tool: "fetch_url", result, viewCopy: big };
    const fitted = fitEvent(ev, jsonBytes(ev) - 100);
    assert.ok(fitted, "the step still goes");
    assert.equal("viewCopy" in fitted, false, "the copy is dropped");
    assert.ok(fitted.omitted.includes("viewCopy"), "and named as omitted");
    assert.equal(fitted.result, result, "the result is kept");
    assert.equal(viewSavedCopy(fitted), result, "the draw reads the result");
    const out = drawViewEmbed({ template: "<Text>{data.hotels.length}</Text>", handle: "@tool:abcdef1" }, "0123456", viewSavedCopy(fitted));
    assert.match(out.why, /saved copy is not one whole JSON value, so view @view:0123456 is shown as plain output/);
});
