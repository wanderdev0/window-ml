// dynamic-tools-run.test.mjs — `ml.dynamicTools` in a whole run the worker built (docs/spec/FUNCTION_SURFACE.md, "What a call
// from code owes, against the top-level call", the row "Covered tab, no tab"): a call from a Python cell behaves as the
// model's own top-level call of the same function does, on a tab privacy mode covers and in a run with no tab.
//
// The built worker in node:vm (tests/helpers.js `loadBackground`); the offscreen document plays the cell, whose wire calls
// go to the worker as the real document's would. Every gate and nested ask is answered through `__mlApprovals` (a run
// started with approvalRouting "both"), which serves a run with a tab and one without alike.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { wireCall, plain } from "./ml-wire-harness.mjs";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const T = { timeout: 60000 };
const SITE = { id: 3, windowId: 1, active: true, url: "https://site.example/report", title: "Report" };
const TOOLS_URL = "http://host/api/v1/tools/";
const EXEC_URL = "http://host/api/v1/tools/id/srv1/execute";
const SPECS = [{ id: "srv1", name: "Search", meta: { description: "" }, specs: [{ name: "search", description: "Search.", parameters: { type: "object", properties: { q: { type: "string" } } } }] }];
/** Privacy mode with exactly `tabs` covered (sw-privacy.ts `PrivacyState`). */
const covering = (tabs) => ({ privacyMode: { all: false, tabs, urls: {}, pending: [] } });
const tick = () => new Promise((r) => setTimeout(r, 0));

/**
 * A run on `tab` (-1: none) whose model calls python_exec (a cell outside the dialect, so a full client) and then the
 * top-level srv1__search; the cell plays `cell(wire, bg)`. Every gate and nested ask is approved.
 * @returns what the cell recorded, the bodies sent to the tool's endpoint, the kinds of the asks answered, the tool results
 */
async function run(tab, cell, { local, result = "R" } = {}) {
    const sent = [], kinds = [], got = {};
    const calls = [
        { name: "python_exec", args: { code: "r = await ml.dynamicTools.srv1.search({'q': 'from code'})" } },
        { name: "srv1__search", args: { q: "top level" } },
    ];
    let turns = 0;
    let toolResults = [];
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", functionSurface: true, commanderServerTools: ["srv1"] },
        openTabs: [SITE], siteGate: true, ...(local ? { local } : {}),
        onFetch: (c) => {
            if (c.url === TOOLS_URL) return jsonResponse(SPECS);
            // As the server answers a call it does not stream: one JSON object, with its content type.
            if (c.url === EXEC_URL) { sent.push(c.body); return { ok: true, status: 200, headers: { get: () => "application/json" }, text: async () => JSON.stringify({ tool_id: "srv1", name: c.body?.name, result }) }; }
            if (/\/(api|v1)\/models$/.test(c.url)) return jsonResponse({ data: [{ id: "default-model" }] });
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            const n = turns++;
            toolResults = (c.body?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
            return n < calls.length
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${n}`, type: "function", function: { name: calls[n].name, arguments: JSON.stringify(calls[n].args) } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onPyRun: async (msg) => {
            if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
            await cell(plain(msg.wire), bg, got);
            return { ok: true, value: "cell ran", stdout: "" };
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "RUN_TOOL_IN_PAGE") return { result: "" };
            return undefined;
        },
    });
    const approve = setInterval(() => {
        for (const g of bg.context.__mlApprovals.list()) { kinds.push(g.askId != null ? g.tool : `gate:${g.tool}`); bg.context.__mlApprovals.resolve(g.key, true); }
    }, 1);
    try {
        await bg.context.__mlStartUserRunForTest(tab, { task: "search", surface: "hud" }, { approvalRouting: "both" });
        for (let i = 0; i < 4000 && turns <= calls.length; i++) await tick();
        for (let i = 0; i < 40; i++) await tick();
    } finally { clearInterval(approve); }
    return { got, sent, kinds, toolResults, bg };
}

/** The cell: optionally cover its tab first, then call the member and record what it answered. */
const callFromCode = (cover) => async (wire, bg, got) => {
    if (cover) { bg.setLocal(covering([SITE.id])); for (let i = 0; i < 20; i++) await tick(); }
    got.answer = await wireCall(bg, wire, "dynamicTools", ["srv1", "search", { q: "from code" }]);
};

// --- a registered value in the answer (ruling 6): the top-level call's result reaches the model as the redaction marker,
// the call from code's answer reaches the code as the session's fake; neither carries the value ---

test("a registered value in the tool's answer: the model's top-level result reads [REDACTED:<NAME>], the cell's answer reads the session's fake", T, async () => {
    const SECRET = "hunter2-correct-horse";
    const r = await run(SITE.id, callFromCode(false), { local: { ml_secret_registry: [{ name: "DB_PASS", value: SECRET }] }, result: `pass=${SECRET}` });
    const code = r.got.answer?.value;
    assert.match(String(code), new RegExp(`^pass=RDCT[A-Za-z0-9]{${SECRET.length - 4}}$`), `the cell's answer is the fake: ${JSON.stringify(r.got.answer)}`);
    const top = r.toolResults.find((t) => t.startsWith("pass="));
    assert.ok(top, `the top-level call answered: ${JSON.stringify(r.toolResults)}`);
    assert.ok(top.startsWith("pass=[REDACTED:DB_PASS]"), `the model reads the marker: ${top}`);
    assert.ok(!JSON.stringify(r.toolResults).includes(SECRET) && !String(code).includes(SECRET), "neither carries the value");
});

// --- a covered tab and no tab: the call from code runs where the top-level call runs ---

test("a tab privacy mode covers: the call from code asks and runs, as the model's own top-level call of the same function then does", T, async () => {
    const r = await run(SITE.id, callFromCode(true));
    assert.deepEqual(r.got.answer?.value, "R", JSON.stringify(r.got.answer));
    assert.ok(r.kinds.includes("server"), `the call from code asked: ${JSON.stringify(r.kinds)}`);
    assert.deepEqual(r.sent.map((b) => b.arguments.q), ["from code", "top level"], "both reached the server, the covered tab notwithstanding");
    assert.ok(r.toolResults.some((t) => t.startsWith("R")), `the top-level call answered: ${JSON.stringify(r.toolResults)}`);
});

test("a run with no tab: the call from code asks and runs, as the top-level call does", T, async () => {
    const r = await run(-1, callFromCode(false));
    assert.deepEqual(r.got.answer?.value, "R", JSON.stringify(r.got.answer));
    assert.ok(r.kinds.includes("server"), `the call from code asked: ${JSON.stringify(r.kinds)}`);
    assert.deepEqual(r.sent.map((b) => b.arguments.q), ["from code", "top level"]);
});
