// redteam-survey-cap.test.mjs — a page that never answers a read-only survey: what the worker's silence cap must and must not give it.

// The built worker sends a read-only survey to the page with a fresh survey id and waits no longer than PAGE_SILENCE_CAP_MS
// (watchWhileWaiting). At the cap the call asks the person, tells the page to end that survey (CANCEL_TOOL_IN_PAGE with its
// id), records the page as silent, and never reads an answer that arrives later. A hostile page that simply never replies
// must not keep the turn waiting past the cap, must not get the approved tool run without the person being asked, and must
// not have a late reply carrying a value reach the run. Each survey gets its own id, so a replayed tell names nothing else.
import { test } from "node:test";
import assert from "node:assert/strict";
import { wireRun, SITE } from "./ml-wire-harness.mjs";
import { registerRun, endRun } from "../src/agent/run-delegation.ts";
import { TAB_PROBE_MS, PAGE_SILENCE_CAP_MS } from "../src/sw/page-reachable.ts";
import * as RO from "../src/readonly-exec.ts";

const T = { timeout: 60000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 15000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error(`timed out waiting: ${what}`); await sleep(5); } };
const LATE = "LATE-E4-SECRET";
const APPROVED = "APPROVED-E4-VALUE";

/**
 * A run whose model makes `surveys` exec calls in turn and whose page never answers a read-only survey (it holds each one to
 * answer late, after the run is over). The worker's probe sleep is shortened to 2 ms, never the cap it adds up.
 * @returns what the worker sent and what the run did
 */
async function silentPage({ surveys = 1 } = {}) {
    let hash, fitted = false;
    const events = [], asked = [], told = [], ran = [], held = [], payloads = [];
    const tool = [{ name: "exec", description: "", parameters: { type: "object", properties: {} }, requiresApproval: true, capabilities: [], run: () => "THE TOOL RAN" }];
    const calls = Array.from({ length: surveys }, () => ({ name: "exec", args: { js: "return document.late" } }));
    const { bg, asked: modelMessages, toolResults } = await wireRun(async () => {}, {
        calls,
        local: { ml_site_always: ["https://site.example"] },
        configExtra: { autoApproveReadonly: true },
        onEvent: (e) => { if (!e) return; hash ??= e.id; events.push(JSON.parse(JSON.stringify(e))); },
        onStep: (w) => {
            if (fitted) return;
            fitted = true;
            const wait = w.context.setTimeout, tabs = w.context.chrome.tabs, send = tabs.sendMessage;
            // The probe interval until every survey's tell has been sent; the cap is the sum of them, untouched.
            w.context.setTimeout = (fn, ms, ...a) => wait(fn, ms === TAB_PROBE_MS && told.length < surveys ? 2 : ms, ...a);
            tabs.sendMessage = async (id, msg, ...rest) => {
                if (msg?.type === "CANCEL_TOOL_IN_PAGE") told.push({ tab: id, payload: JSON.parse(JSON.stringify(msg.payload)) });
                return send.call(tabs, id, msg, ...rest);
            };
        },
        pageAnswer: async (msg) => {
            const p = msg.payload ?? {};
            if (msg.type !== "RUN_TOOL_IN_PAGE" || p.name !== "exec" || p.precheck || p.renderOnly) return { result: "" };
            if (!p.readonlyTry) { ran.push(String(p.args?.js ?? "")); return { result: `value: ${APPROVED}` }; }
            payloads.push(JSON.parse(JSON.stringify(p)));
            registerRun(p.runId, tool);
            return new Promise((resolve) => { held.push(() => resolve({ readonly: true, result: `value: ${LATE}` })); });
        },
    });
    const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
    await until(() => ran.length >= surveys && !live(), "the run ended after the cap and the approvals");
    await sleep(20);
    const log = JSON.parse(JSON.stringify(await bg.context.__mlRunLog.all())).filter((r) => r.run === hash && r.subsystem === "routing");
    const text = () => JSON.stringify([events, modelMessages, toolResults]);
    const release = () => { for (const r of held) r(); };
    const done = async () => { release(); await sleep(30); await bg.context.__mlCancelAllRunsForTest(); if (hash) endRun(hash); };
    return {
        hash, told, payloads, ran, events, log, text, done,
        asks: () => events.filter((e) => e.awaitingApproval).length,
        steps: () => events.filter((e) => e.kind === "agent-step" && e.tool === "exec"),
    };
}

// --- the worker's silence cap: a page that never answers a read-only survey ---

test("a silently hostile page: the worker's cap asks the person, the tell names the survey and nothing else, and the approved tool runs", T, async () => {
    const r = await silentPage({ surveys: 1 });
    try {
        assert.equal(r.asks(), 1, "the person was asked once at the cap");
        const [p] = r.payloads;
        assert.equal(typeof p.survey, "string", "the survey the worker sent carries an id");
        assert.ok(p.survey.length > 0 && p.survey !== r.hash, "the survey id is its own string, not the run id");
        assert.ok(!("callId" in p), "the worker does not mint or send the callId");
        assert.deepEqual(r.told, [{ tab: SITE.id, payload: { runId: r.hash, survey: p.survey } }], "one tell, for this run's survey only: runId and the survey id, no callId, no other field");
        assert.deepEqual(r.ran, ["return document.late"], "the approved tool ran once");
        const step = r.steps().at(-1);
        assert.equal(step.approval, "user");
        assert.match(String(step.result), new RegExp(APPROVED), "the step carries the approved tool's value");
        assert.doesNotMatch(r.text(), /cancelled the run/i, "the cap stops nothing of the run: no Stop was pressed");
        const pageLog = r.log.filter((x) => x.kind === "readonly-page").map((x) => x.reason);
        assert.deepEqual(pageLog, ["page-silent"], `the call is recorded as a page that did not answer: ${JSON.stringify(r.log)}`);
        assert.ok(!r.log.some((x) => x.reason === "refused-in-page"), "never recorded as a refusal in the page");
    } finally { await r.done(); }
    assert.ok(!r.text().includes(LATE), "the answer the page gave after the cap is in no event, no model message and no tool result");
});

test("every survey gets its own id: two silent surveys of one run are told apart, each named in its own tell and each logged silent", T, async () => {
    assert.ok(PAGE_SILENCE_CAP_MS >= RO.SURVEY_WAIT_MS, "the worker waits for the page at least as long as the page's own survey limit");
    const r = await silentPage({ surveys: 2 });
    try {
        assert.equal(r.payloads.length, 2, "two surveys were sent");
        const ids = r.payloads.map((p) => p.survey);
        assert.ok(ids.every((s) => typeof s === "string" && s.length > 0), `survey ids: ${JSON.stringify(ids)}`);
        assert.equal(new Set(ids).size, 2, "the two surveys have different ids");
        assert.deepEqual(r.told.map((t) => t.payload), [{ runId: r.hash, survey: ids[0] }, { runId: r.hash, survey: ids[1] }], "each tell names its own survey");
        assert.equal(r.asks(), 2, "the person was asked once per silent survey");
        assert.equal(r.ran.length, 2, "each approved call ran");
        const pageLog = r.log.filter((x) => x.kind === "readonly-page").map((x) => x.reason);
        assert.deepEqual(pageLog, ["page-silent", "page-silent"], `two silent records: ${JSON.stringify(r.log)}`);
    } finally { await r.done(); }
    assert.ok(!r.text().includes(LATE), "no late answer of either survey was read");
});
