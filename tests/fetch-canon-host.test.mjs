// fetch-canon-host.test.mjs — a run's fetch_url through the run host's gate (sw-run-host.ts, `fetchJudgedFacts`) when a
// policy written before canonical URLs names the URL as spelled: the gate still judges the call by that spelling.
//
// The built worker in node:vm (tests/helpers.js `loadBackground`): a run the worker built on tab 7 whose model is scripted,
// the harness of tests/nav-arrival-host.test.mjs cut down to fetch_url. tests/fetch-canon.test.mjs holds the helper's
// rows and the page's and the worker ml.fetch's upgrade rows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const T = { timeout: 30000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const START = "https://site.example/page";
const SPELLED = "https://DATA.example/x";
const CANON = "https://data.example/x";
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: true };

/** A saved global policy over fetch, as the policy page stores one. */
const policy = (id, effect, source, label) => ({ id, scope: "global", consumer: "fetch", effect, source, label, origin: "person", created: 1760000000000 });
const ALLOW_HOST = policy("p-allow", "allow", '(c) => c.host === "data.example"', "data.example is fine");
/** What the code before canonical URLs let a person write: a deny naming the URL as a call spelled it. */
const DENY_SPELLED = policy("p-deny", "deny", `(c) => c.url === ${JSON.stringify(SPELLED)}`, "Not that report");

/**
 * A run the worker built on tab 7 whose model calls `calls` in turn, then answers "done". Every card is approved. Returns
 * the cards shown, what each call answered the model, and the data.example URLs requested.
 */
async function hostRun(calls, { policies = [] } = {}) {
    const tab = { id: 7, windowId: 3, active: true, url: START, title: "Site" };
    let turns = 0, bg;
    const seen = [], cards = [], fetched = [];
    const answered = new Set();
    bg = loadBackground({
        config, openTabs: [tab], siteGate: true, local: { ml_policies_global: policies, ml_site_always: ["https://site.example"] },
        onFetch: async (call) => {
            if (call.url.startsWith("https://data.example/")) { fetched.push(call.url); return { ok: true, status: 200, url: call.url, headers: { get: (h) => (/content-type/i.test(h) ? "text/plain" : null) }, text: async () => "REPORT", arrayBuffer: async () => new TextEncoder().encode("REPORT").buffer, body: null }; }
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            seen.push(call.body.messages);
            const next = calls[turns++];
            return next
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${turns}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.args) } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: `You are on ${tab.url}` };
            if (msg.type === "ML_DEBUG_TO_PAGE") {
                const e = msg.event;
                if (e?.awaitingApproval && !answered.has(`${e.id}:${e.seq}`)) {
                    answered.add(`${e.id}:${e.seq}`);
                    cards.push(e.tool);
                    void bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: e.seq, decision: true } });
                }
                return undefined;
            }
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = JSON.parse(JSON.stringify(msg.payload));
            if (p.precheck) return { result: "", precheckFailed: false };
            return { result: "" };
        },
    });
    await bg.context.__mlStartUserRunForTest(7, { task: "read the report", surface: "hud" });
    for (let i = 0; i < 600 && turns <= calls.length; i++) await sleep(1);
    await sleep(40);
    const results = (seen.at(-1) ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
    return { cards, results, fetched };
}

// --- upgrade: a deny naming a spelling, on the run's gate ---

test("UPGRADE: fetch_url called as a deny spelled it is refused by the run's gate, though an allow covers the host", T, async () => {
    const r = await hostRun([{ name: "fetch_url", args: { url: SPELLED } }], { policies: [ALLOW_HOST, DENY_SPELLED] });
    assert.deepEqual(r.fetched, [], "nothing was requested");
    assert.deepEqual(r.cards, [], "a deny shows no card");
    assert.match(r.results[0] ?? "", /"Not that report"/, "the model is told which policy refused it");
});

test("control: the canonical spelling is not what the deny names, so the allow serves it with no card", T, async () => {
    const r = await hostRun([{ name: "fetch_url", args: { url: CANON } }], { policies: [ALLOW_HOST, DENY_SPELLED] });
    assert.deepEqual(r.fetched, [CANON]);
    assert.deepEqual(r.cards, []);
});
