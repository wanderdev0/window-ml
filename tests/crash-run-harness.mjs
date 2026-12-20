// crash-run-harness.mjs — a worker-built run in the real bundle whose tab's page crashes at a chosen exec, played as Chrome shows a crash: the send loses its channel and the tab reads `unloaded`, not discarded (tests/e2e/page-health.spec.mjs).
//
// Shared by the crash rows (crash-ends-turn-run.test.mjs) and the reload rows that need a session whose turn a crash ended.
import assert from "node:assert";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

export const SITE_URL = "https://site.example/page";
export const OTHER_URL = "https://other.example/page";
export const tick = () => new Promise((r) => setTimeout(r, 0));
export const CRASH_UNSENT = "Not run: this turn ended because the page in this run's tab crashed.";
export const CRASH_SUMMARY = "The page in this run's tab crashed, so the turn ended.";
/** Not read-only, so it goes to the gate and then to the page. */
export const exec = { name: "exec", args: { js: "document.body.remove()" } };
export const shellOn = (tabId) => ({ tab: { id: tabId, url: SITE_URL }, url: SITE_URL, origin: "https://site.example", frameId: 0 });
export async function until(done, cap = 4000) { for (let i = 0; i < cap && !done(); i++) await tick(); return done(); }

/**
 * A worker-built run on tab 7. Each model step is a list of calls (`steps`, then "done"). Tab 7 crashes at its
 * `crashAt`-th exec: from then on every page send to it loses its channel and the tab reads unloaded.
 */
export async function startCrashedRun({ steps = [], crashAt = 1, indexedDB } = {}) {
    const script = steps.map((s) => s);
    const crashed = new Set();
    let execs = 0, bg;
    bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off" },
        ...(indexedDB ? { indexedDB } : {}),
        openTabs: [
            { id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" },
            { id: 8, windowId: 3, active: false, url: OTHER_URL, title: "Other" },
        ],
        onTabsGet: (id, answer) => { if (crashed.has(id) && answer) { answer.status = "unloaded"; answer.discarded = false; } },
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const step = script.shift();
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: step.map((c, i) => ({ id: `c${Math.random()}-${i}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })) } }] });
        },
        onTabMessage: async (t, msg) => {
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } }, shellOn(t));
            if (crashed.has(t) && (msg.type === "RUN_TOOL_IN_PAGE" || msg.type === "ADOPT_RUN_NOW")) throw new Error("A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received");
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish || msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            if (msg.payload.name === "exec" && t === 7 && ++execs === crashAt) {
                crashed.add(7);
                throw new Error("A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received");
            }
            return { result: `ran on ${t}` };
        },
    });
    bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    bg.commit?.(8, { documentId: "doc-8", url: OTHER_URL });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 6 });
    const results = () => bg.tabMessages.map((a) => a[1]).filter((m) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === hash).map((m) => m.event);
    const modelCalls = () => bg.calls.filter((c) => c.url.includes("/chat/completions"));
    const settledNow = (n) => () => results().length >= n && !bg.context.__mlRunStateForTest().controllers.includes(hash);
    assert.ok(await until(settledNow(1)), "the first turn settles");
    return { bg, hash, script, crashed, results, modelCalls, settledNow };
}
