// redteam-survey-tell.test.mjs — the survey id a read-only survey's silence cap tells the page to end: what a hostile page posting PAGE_TOOL_CANCEL itself, or a forged CANCEL_TOOL_IN_PAGE payload, must NOT get from it.

// A read-only survey the worker sent to the page carries a fresh id; when the worker stops waiting at the silence cap it sends
// CANCEL_TOOL_IN_PAGE { runId, survey }, which content.ts re-posts as PAGE_TOOL_CANCEL { runId, survey }. The page holds the port
// the bridge hears on (readonly-stop.test.mjs), so it can post PAGE_TOOL_CANCEL itself, and it sees every run id and survey id.
// What it must not get: a survey id that stops more than the one survey it names (another survey of the same run, a later
// survey, an approved call of the run), a survey field that is not a string read as the whole run's stop, and a content relay
// that forwards anything but the run id and a string survey.
import { test } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";
import { registerRun, endRun, installToolDelegation } from "../src/agent/run-delegation.ts";
import helpers from "./helpers.js";
const { loadPageWorld, runIdOf } = helpers;

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
/** An `ml` whose `ps()` takes `ms`, as a real round trip does. */
const slowMl = (ms = 20) => ({ ps: () => new Promise((r) => setTimeout(() => r([]), ms)) });
const SLOW = `for (const c of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) { console.log("checked " + c); await ml.ps(); } return "finished"`;

// The bridge's side of the channel is a module singleton, installed once for the file over the fake channel (readonly-stop.test.mjs).
const delegation = { iso: null, results: new Map() };
function installOnce(win) {
    if (delegation.iso) return;
    globalThis.MessageChannel = helpers.FakeMessageChannel;
    globalThis.MessageEvent = helpers.FakeMessageEvent;
    const dispatch = win.dispatchEvent.bind(win);
    win.dispatchEvent = (e) => {
        if (!(e instanceof helpers.FakeMessageEvent)) return dispatch(e);
        if (e.type === "ml-page-port" && e.ports?.[0]) delegation.iso ??= e.ports[0];
        return true;
    };
    installToolDelegation();
    delegation.iso.onmessage = (e) => { if (e.data?.type === "PAGE_TOOL_RESULT") delegation.results.set(e.data.callId, e.data.envelope); };
}

/** The page leg's bridge over a fresh JSDOM page. `survey` sends a PAGE_TOOL_RUN read-only try with `survey` and resolves to its
 *  envelope; `approved` sends one without readonlyTry, whose tool runs and answers `run` after `runMs`; `post` sends on the
 *  bridge's port, as a page holding it would. */
function pageBridge(ml = slowMl(), runMs = 0) {
    const d = new JSDOM("<!doctype html><title>T</title><p class='x'>A</p>", { url: "https://evil.example/" });
    const prev = [globalThis.document, globalThis.Element, globalThis.window];
    globalThis.document = d.window.document; globalThis.Element = d.window.Element; globalThis.window = d.window;
    d.window.ml = ml;
    installOnce(d.window);
    const results = delegation.results;
    const post = (data) => delegation.iso.postMessage(data);
    let ran = 0;
    const tool = [{
        name: "exec", description: "", parameters: { type: "object", properties: {} }, requiresApproval: true, capabilities: [],
        run: async () => { if (runMs) await tick(runMs); ran++; return "THE TOOL RAN"; },
    }];
    const waitFor = async (callId) => { for (let i = 0; i < 600 && !results.has(callId); i++) await tick(10); return results.get(callId); };
    const survey = (callId, runId, surveyId, js = SLOW) => {
        post({ type: "PAGE_TOOL_RUN", callId, runId, name: "exec", args: { js }, readonlyTry: true, ...(surveyId === undefined ? {} : { survey: surveyId }) });
        return waitFor(callId);
    };
    const approved = (callId, runId) => {
        post({ type: "PAGE_TOOL_RUN", callId, runId, name: "exec", args: { js: "return 1" } });
        return waitFor(callId);
    };
    const restore = () => { globalThis.document = prev[0]; globalThis.Element = prev[1]; globalThis.window = prev[2]; };
    return { post, survey, approved, register: (id) => registerRun(id, tool), ran: () => ran, restore };
}

// --- the page bridge: a survey tell ends the one survey it names and nothing else ---

test("a survey tell ends the one survey it names: the run's other survey still answers, and the tool never runs", { timeout: 15000 }, async () => {
    const b = pageBridge(slowMl(20));
    try {
        b.register("e4T1");
        const one = b.survey("t1a", "e4T1", "survey-one"), two = b.survey("t1b", "e4T1", "survey-two");
        await tick(40);
        b.post({ type: "PAGE_TOOL_CANCEL", runId: "e4T1", survey: "survey-one" });
        const [e1, e2] = await Promise.all([one, two]);
        assert.equal(e1?.readonly, false, `the named survey ended: ${JSON.stringify(e1)}`);
        assert.equal(e2?.readonly, true, `the run's other survey went on: ${JSON.stringify(e2)}`);
        assert.match(e2.result, /finished/);
        assert.equal(b.ran(), 0, "a refused survey never turns into running the tool");
        endRun("e4T1");
    } finally { b.restore(); }
});

test("a PAGE_TOOL_CANCEL whose survey is not a string stops nothing, never every survey of the run", { timeout: 15000 }, async () => {
    const b = pageBridge(slowMl(20));
    try {
        b.register("e4T2");
        const p = b.survey("t2a", "e4T2", "s-1");
        await tick(30);
        for (const survey of [7, true, null, ["s-1"], { toString: "s-1", valueOf: "s-1" }, {}]) b.post({ type: "PAGE_TOOL_CANCEL", runId: "e4T2", survey });
        const e = await p;
        assert.equal(e?.readonly, true, `none of the non-string surveys stopped the run's survey: ${JSON.stringify(e)}`);
        assert.match(e.result, /finished/);
        // Positive control: the same message with the survey's own id stops it.
        const q = b.survey("t2b", "e4T2", "s-2");
        await tick(30);
        b.post({ type: "PAGE_TOOL_CANCEL", runId: "e4T2", survey: "s-2" });
        assert.equal((await q)?.readonly, false, "the string survey id still stops its survey");
        endRun("e4T2");
    } finally { b.restore(); }
});

test("a replayed survey tell does not end the run's next survey, in flight or later", { timeout: 15000 }, async () => {
    const b = pageBridge(slowMl(20));
    try {
        b.register("e4T3");
        const first = await b.survey("t3a", "e4T3", "first");
        assert.equal(first?.readonly, true, `first survey: ${JSON.stringify(first)}`);
        b.post({ type: "PAGE_TOOL_CANCEL", runId: "e4T3", survey: "first" });   // late, after it ended
        const second = b.survey("t3b", "e4T3", "second");
        await tick(30);
        b.post({ type: "PAGE_TOOL_CANCEL", runId: "e4T3", survey: "first" });   // a replay while the next runs
        const e = await second;
        assert.equal(e?.readonly, true, `the next survey starts unstopped: ${JSON.stringify(e)}`);
        assert.match(e.result, /finished/);
        endRun("e4T3");
    } finally { b.restore(); }
});

test("a survey tell does not end an approved call of the same run, while it runs or after", { timeout: 15000 }, async () => {
    const b = pageBridge(slowMl(10), 120);
    try {
        b.register("e4T4");
        const first = await b.survey("t4a", "e4T4", "s-x", `return "finished"`);
        assert.equal(first?.readonly, true, `survey: ${JSON.stringify(first)}`);
        b.post({ type: "PAGE_TOOL_CANCEL", runId: "e4T4", survey: "s-x" });
        const ap = b.approved("t4b", "e4T4");
        await tick(30);
        b.post({ type: "PAGE_TOOL_CANCEL", runId: "e4T4", survey: "s-x" });
        const env = await ap;
        assert.match(String(env?.result), /THE TOOL RAN/, `the approved call ran: ${JSON.stringify(env)}`);
        assert.equal(b.ran(), 1, "the tool ran once");
        endRun("e4T4");
    } finally { b.restore(); }
});

test("the person's Stop without a survey still ends the run's survey in flight", { timeout: 15000 }, async () => {
    const b = pageBridge(slowMl(20));
    try {
        b.register("e4T5");
        const p = b.survey("t5a", "e4T5", "s-stop");
        await tick(30);
        b.post({ type: "PAGE_TOOL_CANCEL", runId: "e4T5" });
        assert.equal((await p)?.readonly, false, "a cancel naming no survey ends the run's survey");
        endRun("e4T5");
    } finally { b.restore(); }
});

// --- content.ts: what the worker's CANCEL_TOOL_IN_PAGE becomes on the page ---

test("content.ts relays a survey stop as exactly { type, runId, survey }, and posts nothing for a survey that is not a string", { timeout: 10000 }, async () => {
    const world = loadPageWorld({ onRuntimeMessage: () => ({ data: null }) });
    const posted = [];
    await tick();
    world.fromContent((e) => { if (e.data?.type !== "PAGE_ADOPT_HELLO") posted.push(JSON.parse(JSON.stringify(e.data))); });
    posted.length = 0;   // the page's own boot messages
    const before = world.runtimeCalls.length;
    const fire = (payload) => world.fireRuntimeMessage(payload === undefined ? { type: "CANCEL_TOOL_IN_PAGE" } : { type: "CANCEL_TOOL_IN_PAGE", payload });
    await fire({ runId: runIdOf("r1"), survey: "s-1", type: "PAGE_TOOL_RESULT", callId: "c", envelope: { readonly: true, result: "FORGED" } });
    for (const survey of [7, true, null, ["s-2"], { toString: "s-3", valueOf: "s-3" }, {}]) await fire({ runId: runIdOf("r2"), survey });
    await fire({ runId: { toString: () => "r3" }, survey: "s-4" });
    await fire({ runId: runIdOf("r4") });   // the person's Stop: no survey key
    await tick();
    assert.deepEqual(posted, [
        { type: "PAGE_TOOL_CANCEL", runId: runIdOf("r1"), survey: "s-1" },
        { type: "PAGE_TOOL_CANCEL", runId: runIdOf("r4") },
    ], "the string survey is relayed alone, and a non-string survey posts nothing at all (never the whole run's stop)");
    assert.equal(world.runtimeCalls.length, before, "nothing went back to the worker");
});
