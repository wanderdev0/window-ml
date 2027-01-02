// external-approver-card.test.mjs — what an outside approver's run carries for a waiting call, on the built worker.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const SITE = { id: 7, windowId: 1, active: true, url: "https://site.example/", title: "Site" };
const tick = () => new Promise((res) => setTimeout(res, 0));

// --- the event a run with an outside approver emits for a waiting call ---

test("an outside approver's waiting call: the step carries the call's statement and its arguments, and the gate its arguments", { timeout: 30000 }, async () => {
    let turns = 0;
    const events = [];
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: false },
        openTabs: [SITE], siteGate: false,
        onFetch: (c) => {
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            return turns++ === 0
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c0", type: "function", function: { name: "click", arguments: JSON.stringify({ selector: "#go" }) } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.kind === "agent-step") events.push(JSON.parse(JSON.stringify(msg.event)));
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.renderOnly) return { renderIn: { type: "action", verb: "Scroll", selector: "#other" } };
            return msg.payload.finish ? { result: "" } : {};
        },
    });
    await bg.context.__mlStartUserRunForTest(SITE.id, { task: "t", surface: "hud" }, { approvalRouting: "external" });
    for (let i = 0; i < 800 && !bg.context.__mlApprovals.list().length; i++) await tick();
    const [gate] = JSON.parse(JSON.stringify(bg.context.__mlApprovals.list()));
    assert.equal(gate.routing, "external", "the control: the gate is the outside approver's");
    assert.deepEqual(gate.arguments, { selector: "#go" });
    const shown = events.find((e) => e.approvalExternal);
    assert.equal(shown.awaitingApproval, false);
    assert.deepEqual(shown.arguments, { selector: "#go" });
    assert.deepEqual([shown.renderIn.verb, shown.renderIn.selector], ["Click", "#go"]);
    bg.context.__mlApprovals.resolve(gate.key, false);
    for (let i = 0; i < 800 && turns < 2; i++) await tick();
});
