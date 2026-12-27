// stopped-call-turn.test.mjs — what a call that answers in the very turn of its Stop may still do: its answer is its step's, and nothing more is done for it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { jsonResponse, loadBackground } = createRequire(import.meta.url)("./helpers");

const T = { timeout: 30000 };
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const tick = () => new Promise((r) => setTimeout(r, 0));
const until = async (f, what) => { for (let i = 0; !f(); i++) { if (i > 5000) throw new Error(`timed out waiting: ${what}`); await tick(); } };
const PAGE = { id: 7, windowId: 1, active: true, url: "https://site.example/", title: "Site" };
const CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "sk", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off", cdp: true, autoApproveReadonly: false };
const ANSWER = "what the page answered", STOPPED = "Error: not run: its turn was stopped.";

/** One approved call whose page answers `reply`, in the turn of the Stop when `stop`. @returns the step's results and the debugger commands sent */
async function answersAtStop(call, reply, stop) {
    let turns = 0, answerIt = null;
    const events = [];
    const bg = loadBackground({
        config: CONFIG, openTabs: [PAGE], siteGate: true, debuggerPermission: true, onDebuggerCommand: () => ({}),
        onFetch: (c) => {
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            return jsonResponse({ choices: [{ message: ++turns === 1
                ? { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] }
                : { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE") {
                events.push(msg.event);
                if (msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
                return undefined;
            }
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = msg.payload;
            if (p.finish || p.renderOnly || p.precheck || p.readonlyTry || p.name !== call.name) return { result: "" };
            return new Promise((r) => { answerIt = () => r(reply); });
        },
    });
    const over = bg.context.__mlStartUserRunForTest(PAGE.id, { task: "use the page", surface: "hud" });
    await until(() => answerIt, "the call reached the page");
    if (stop) void bg.send({ type: "CANCEL_RUN", payload: { runId: events[0].id } }, { ...EXT });
    answerIt();
    await over;
    for (let i = 0; i < 100; i++) await tick();
    return { results: events.filter((e) => e?.tool === call.name && e.result !== undefined && !e.pending).map((e) => e.result), debugged: bg.debuggerCalls.length > 0, turns };
}

// --- a call that answers in the turn of its Stop ---

const LOOK = { name: "describeElement", args: { selector: "button" } }, CLICK = { name: "click", args: { selector: "x-host >>> button" } };

test("a call that answers in the turn of its Stop has its answer on its step", T, async () => {
    assert.deepEqual(await answersAtStop(LOOK, { result: ANSWER }, true), { results: [ANSWER], debugged: false, turns: 1 });
});
test("control: a page's answer that asks for a click has the worker use the debugger", T, async () => {
    const r = await answersAtStop(CLICK, { result: ANSWER, cdpShadowClick: {} }, false);
    assert.deepEqual([r.debugged, r.turns], [true, 2]);
});
test("an answer that asks for a click, in the turn of the Stop, has nothing clicked", T, async () => {
    assert.deepEqual(await answersAtStop(CLICK, { result: ANSWER, cdpShadowClick: {} }, true), { results: [STOPPED], debugged: false, turns: 1 });
});
