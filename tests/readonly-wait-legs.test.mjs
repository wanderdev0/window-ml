// readonly-wait-legs.test.mjs — the limit on a survey's waiting in each place a run evaluates one.

// The worker's wait for a survey it sent to the page (`PAGE_SILENCE_CAP_MS`, page-reachable.ts), what the page is told when it
// ends, and the survey of a run the page built. docs/dev/readonly-exec.md, "Halting". The built worker in node:vm; the page leg
// is the page's own interpreter over a jsdom page. The worker's probe interval is shortened, never the sum it adds up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import { wireRun } from "./ml-wire-harness.mjs";
import { registerRun, runDelegatedTool, endRun, stopSurvey } from "../src/agent/run-delegation.ts";
import { AnswerSet, makeAnswerFacade } from "../src/pointers/answer-set.ts";
import { evalReadonly, SURVEY_WAIT_MS } from "../src/readonly-exec.ts";
import { TAB_PROBE_MS, PAGE_SILENCE_CAP_MS } from "../src/sw/page-reachable.ts";

const { streamResponse, loadPageWorld } = createRequire(import.meta.url)("./helpers");

const T = { timeout: 60000 };
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 15000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error(`timed out waiting: ${what}`); await sleep(5); } };
const LATE = "the-late-value";

/**
 * A run whose model surveys a page value that is not there yet. `hold` keeps the worker's message to the page that long.
 * @param opts.quick the worker's probes come at once, so its wait for the page ends at the cap @param opts.stop the run is stopped instead
 * @param opts.tab what the browser says of the tab from when the survey waits until the person is asked: a closed one (null), or its fields
 * @returns what the run did, and the means to go on
 */
async function pageLeg({ quick, stop = false, hold = 0, tab }) {
    let hash, arrive, waited = 0, fitted = false, turns = 0;
    const late = new Promise((r) => { arrive = r; }), events = [], told = [], surveys = [], ran = [], ends = [];
    const d = new JSDOM("<!doctype html><title>T</title>", { url: "https://site.example/page" });
    d.window.document.late = { then(ok) { waited++; void late.then(() => ok(LATE)); } };
    const globals = ["document", "Element", "window"].map((k) => [k, globalThis[k]]);
    Object.assign(globalThis, { document: d.window.document, Element: d.window.Element, window: d.window });
    d.window.ml = {};
    const says = [{ tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "exec", arguments: JSON.stringify({ js: "const kept = 41; return document.late" }) } }] }, { content: "done" }];
    const { bg } = await wireRun(async () => {}, {
        local: { ml_site_always: ["https://site.example"] }, configExtra: { autoApproveReadonly: true }, stream: true,
        respond: async (c) => c.url.includes("/chat/completions") ? streamResponse([`data: ${JSON.stringify({ choices: [{ delta: says[turns++] ?? { content: "done" } }] })}\n`, "data: [DONE]\n"]) : undefined,
        onEvent: (e) => { if (!e) return; hash ??= e.id; events.push(JSON.parse(JSON.stringify(e))); },
        onStep: (w) => {
            if (fitted) return;
            fitted = true;
            const wait = w.context.setTimeout, tabs = w.context.chrome.tabs, send = tabs.sendMessage;
            if (quick) w.context.setTimeout = (fn, ms, ...a) => wait(fn, ms === TAB_PROBE_MS && !told.length ? 2 : ms, ...a);   // until the survey's cap
            const get = tabs.get;
            if (tab !== undefined) tabs.get = async (id) => { if (!waited || events.some((e) => e.awaitingApproval)) return get.call(tabs, id); if (!tab) throw new Error(`No tab with id: ${id}.`); return { ...await get.call(tabs, id), ...tab }; };
            tabs.sendMessage = async (id, msg, ...rest) => {
                if (msg?.type === "CANCEL_TOOL_IN_PAGE") { told.push(JSON.parse(JSON.stringify(msg.payload))); setTimeout(() => stopSurvey(msg.payload.runId, msg.payload.survey), hold); }
                return send.call(tabs, id, msg, ...rest);
            };
        },
        stopped: () => waited > 0,
        pageAnswer: async (msg) => {
            const { runId, name, args, readonlyTry, survey } = msg.payload ?? {};
            if (name !== "exec" || msg.payload.renderOnly || msg.payload.precheck) return { result: "" };
            if (!readonlyTry) { ran.push(args.js); await sleep(hold * 2); return { result: "value: approved" }; }
            registerRun(runId, [{ name: "exec", description: "", parameters: { type: "object", properties: {} }, requiresApproval: true, capabilities: [], run: () => "the tool ran" }]);
            surveys.push(survey);
            const env = await runDelegatedTool(runId, "exec", { ...args }, { readonlyTry: true, survey });
            ends.push(env);
            return JSON.parse(JSON.stringify(env));
        },
    });
    const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
    const step = () => events.filter((e) => e.kind === "agent-step" && e.tool === "exec").at(-1);
    try {
        await until(() => waited > 0, "the page waits for the value");
        if (stop) { await sleep(30); void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, { ...EXT }); }
        await until(() => (stop || turns >= 2 || events.some((e) => e.kind === "agent-result")) && !live(), "the run ended");
        if (tab === undefined) await until(() => ends.length > 0, "the page's survey ended");
        const log = JSON.parse(JSON.stringify((await bg.context.__mlRunLog.all()).filter((r) => r.run === hash && r.subsystem === "routing"))).map((r) => [r.kind, r.reason]);
        return { hash, told, surveys, ran, ends, text: () => JSON.stringify(events), step, log, arrive, bg, asks: events.filter((e) => e.awaitingApproval).length };
    } finally {
        arrive(); await sleep(20);
        await bg.context.__mlCancelAllRunsForTest(); if (hash) endRun(hash);
        for (const [k, v] of globals) globalThis[k] = v;
    }
}

// --- the worker's wait for the page ---

test("a page survey that answers nothing for the whole cap: the call asks the person, and the page's survey is ended by its name", T, async () => {
    const r = await pageLeg({ quick: true });
    assert.equal(r.asks, 1, "the person was asked once");
    assert.equal(r.ran.length, 1, "and the approved script ran");
    assert.deepEqual(r.told, [{ runId: r.hash, survey: r.surveys[0] }], "the page was told once, and which survey");
    assert.equal(typeof r.surveys[0], "string");
    assert.deepEqual(r.ends.map((e) => [e.readonly, e.result]), [[false, ""]], "the page's survey ended as a refusal");
    assert.ok(!r.text().includes(LATE), "the value that arrived later is in no event");
});

test("the cap is recorded as a page that did not answer, and nothing of a Stop is", T, async () => {
    const r = await pageLeg({ quick: true }), step = r.step();
    assert.equal(step.approval, "user");
    assert.match(step.result, /approved/);
    assert.deepEqual([step.cell?.realm, step.cell?.why], ["page", { kind: "no-answer" }]);
    assert.deepEqual(r.log[0], ["readonly-page", "page-silent"]);
    assert.doesNotMatch(r.text(), /cancelled the run/);
});

test("a tab that was closed or crashed while it surveyed is not recorded as a page that did not answer, and is told nothing", T, async () => {
    for (const [what, tab] of [["closed", null], ["crashed", { status: "unloaded", discarded: false }]]) {
        const r = await pageLeg({ quick: true, tab }), step = r.step();
        assert.deepEqual(r.told, [], what);
        assert.equal(r.surveys.length, 1, what);
        assert.deepEqual(r.log[0], ["readonly-page", "refused-in-page"], what);
        assert.deepEqual([step.cell?.realm, step.cell?.why], ["page", undefined], what);
        assert.equal(r.asks, 1, `${what}: the person is asked`);
    }
});

test("an approved run of the same script is not ended by a message to the page that arrives after it began", T, async () => {
    const r = await pageLeg({ quick: true, hold: 150 });
    assert.match(r.step().result, /approved/);
    assert.equal(r.ran.length, 1);
});

test("the person's Stop names the run and no one survey, and the step says the run was stopped", T, async () => {
    const r = await pageLeg({ quick: false, stop: true });
    assert.deepEqual(r.told, [{ runId: r.hash }]);
    assert.equal(r.asks, 0);
    assert.match(r.step().result, /the user cancelled the run/i);
});

test("on the page, a message that names a survey ends that one and leaves the run's other one", T, async () => {
    const d = new JSDOM("<!doctype html>", { url: "https://site.example/" });
    const globals = ["document", "Element", "window"].map((k) => [k, globalThis[k]]);
    Object.assign(globalThis, { document: d.window.document, Element: d.window.Element, window: d.window });
    let arrive; d.window.ml = {}; d.window.document.late = new Promise((r) => { arrive = r; });
    try {
        registerRun("two", [{ name: "exec", description: "", parameters: { type: "object", properties: {} }, requiresApproval: true, capabilities: [], run: () => "" }]);
        const ask = (survey) => runDelegatedTool("two", "exec", { js: "return document.late" }, { readonlyTry: true, survey });
        const first = ask("a"), second = ask("b");
        await sleep(20);
        stopSurvey("two", "a"); stopSurvey("two", "no-such");
        assert.equal((await first).readonly, false);
        arrive(LATE);
        assert.match((await second).result, new RegExp(LATE));
    } finally { endRun("two"); for (const [k, v] of globals) globalThis[k] = v; }
});

// --- the content script between them ---

test("the content script passes on which survey to end, and nothing when the name is no string", T, async () => {
    const w = loadPageWorld({});
    await sleep(20);
    const posted = [];
    w.fromContent((e) => { if (e.data?.type === "PAGE_TOOL_CANCEL") posted.push(JSON.parse(JSON.stringify(e.data))); });
    for (const survey of ["s1", 7, null, ["s1"], {}]) await w.fireRuntimeMessage({ type: "CANCEL_TOOL_IN_PAGE", payload: { runId: "r1", survey } });
    await sleep(20);
    assert.deepEqual(posted, [{ type: "PAGE_TOOL_CANCEL", runId: "r1", survey: "s1" }]);
});

test("the content script waits for a survey longer than the worker does, and for another call as long as before", T, async () => {
    const delays = [];
    const w = loadPageWorld({});
    await sleep(20);
    const wait = w.context.setTimeout;
    w.context.setTimeout = (fn, ms, ...a) => { delays.push(ms); return wait(fn, Math.min(ms ?? 0, 5), ...a); };
    const told = (payload) => w.fireRuntimeMessage({ type: "RUN_TOOL_IN_PAGE", payload: { runId: "r1", name: "exec", args: { js: "1" }, ...payload } });
    for (const payload of [{ readonlyTry: true }, {}, { readonlyTry: "true" }, { readonlyTry: true, name: "wait" }]) await told(payload);
    const long = delays.filter((ms) => ms > 60000);
    assert.equal(long.length, 4, JSON.stringify(delays));
    assert.ok(long[0] > PAGE_SILENCE_CAP_MS, "a survey: the worker's wait ends first");
    assert.deepEqual(long.slice(1), [120000, 120000, 120000]);
    // A page that says a call is a survey starts no wait at all: only the worker's message is a call.
    delays.length = 0;
    for (const data of [{ type: "RUN_TOOL_IN_PAGE", payload: { runId: "r1", name: "exec", args: { js: "1" }, readonlyTry: true } }, { type: "PAGE_TOOL_RUN", callId: "c", runId: "r1", name: "exec", args: { js: "1" }, readonlyTry: true }]) {
        w.asInjected(data);
        w.context.window.postMessage(data);
    }
    await sleep(20);
    assert.deepEqual(delays.filter((ms) => ms > 60000), []);
});

// --- a run the page built ---

/** A run the page hosts itself, whose model surveys `js` once: what it asked about, and the run's result. */
async function pageBuilt(js, { signal, shown } = {}) {
    const asked = [];
    const turns = [{ content: "", tool_calls: [{ id: "c1", name: "exec", arguments: { js } }] }, { content: "done", tool_calls: [] }];
    const world = loadPageWorld({
        config: { pageApprovalAllowed: true, autoApproveReadonly: true },
        // The page's own timer, before injected.js takes it: the limit as it ships, and nothing else, comes at once.
        beforeInjected: `{ const t = setTimeout; globalThis.setTimeout = (f, ms, ...a) => t(f, ms === ${SURVEY_WAIT_MS} ? ${shown ?? 30} : ms, ...a); }`,
        onRuntimeMessage: (m) => (m.type === "GET_CONFIG" || m.type === "MODEL_CAPS" ? undefined : { data: turns.shift() ?? { content: "done", tool_calls: [] } }),
    });
    const res = await world.ml.agent("x", { host: "page", vision: false, signal, approve: (req) => { asked.push(req.tool); return false; } });
    return { asked, res };
}

test("a page-built run's survey that waits past the limit asks the person, and one that does not wait is answered", T, async () => {
    assert.deepEqual((await pageBuilt("return { then: (ok) => 1 }")).asked, ["exec"]);
    const control = await pageBuilt("return 41");
    assert.deepEqual(control.asked, []);
    assert.match(String(control.res.transcript[0].result), /41/);
});

test("a page-built run stopped while its survey waits for what it returned ends at the Stop, and the script's tool did not run", T, async () => {
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 150);
    const t0 = Date.now(), r = await pageBuilt("return { then: (ok) => 1 }", { signal: ctl.signal, shown: 30000 });
    assert.ok(Date.now() - t0 < 10000);
    assert.equal(r.res.cancelled, true);
});

test("what a survey added to the run's answer set is taken out when it ends at the limit, and when it ends at a Stop", T, async () => {
    const d = new JSDOM("<!doctype html><p id='x'>hi</p>").window.document;
    for (const how of ["limit", "stop"]) {
        const set = new AnswerSet(), ctl = new AbortController();
        if (how === "stop") setTimeout(() => ctl.abort(), 40);
        const end = await evalReadonly("ml.answer.add(document.querySelector('#x')); return { then: (ok) => 1 }", d, {}, makeAnswerFacade(set, () => "x"),
            { checkpoint: () => set.checkpoint(), signal: ctl.signal, waitMs: how === "limit" ? 40 : 30000 }).catch((e) => e.constructor.name);
        assert.deepEqual([end, set.dump().length], [how === "limit" ? "WaitedOut" : "Stopped", 0], how);
    }
});
