// fetch-lease-host.test.mjs — a worker-built run's leased fetch_url THROUGH the run host (sw-run-host.ts): the offer gate
// for `expect_ms`, the step seq the run log carries, a late JSON result's pointer type, and a same-tab navigation that
// leaves a detached fetch running. tests/fetch-lease.test.mjs holds the lease itself, on the factory.
//
// The built worker in node:vm (tests/helpers.js `loadBackground`), the model played by a script, the harness of
// tests/fetch-canon-host.test.mjs with the data host's answer held until a test releases it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, runIdOf } = require("./helpers");
const PAGE_RUN = runIdOf("pagerun-fl");
const { IDBFactory } = require("fake-indexeddb");

const T = { timeout: 30000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 8000) => { const t0 = Date.now(); while (!(await f())) { if (Date.now() - t0 > ms) throw new Error("timed out waiting"); await sleep(5); } };

const START = "https://site.example/page";
const DATA = "https://data.example/report";
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: true };
const BIG_JSON = JSON.stringify(Array.from({ length: 400 }, (_, i) => ({ id: i, name: `row ${i}` })));
const call = (name, args) => ({ content: null, tool_calls: [{ id: `c-${name}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });

/**
 * A run the worker built on tab 7. `steps[i](messages)` answers the model's i-th request: a `{ name, args }` tool call, a
 * list of them (one round), or a string. The data host's answer is held until `release()`. Every card is approved.
 */
async function hostRun(steps, { body = "REPORT", type = "text/plain" } = {}) {
    const tab = { id: 7, windowId: 3, active: true, url: START, title: "Site" };
    let bg, release, docN = 1;
    const held = new Promise((r) => { release = r; });
    const seen = [], answered = new Set();
    bg = loadBackground({
        config, openTabs: [tab], siteGate: true, indexedDB: new IDBFactory(), local: { ml_site_always: ["https://site.example"] },
        onFetch: async (c) => {
            if (c.url.startsWith("https://data.example/")) {
                await held;
                return Object.defineProperty(new Response(body, { status: 200, headers: { "content-type": type } }), "url", { value: c.url });
            }
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            seen.push(c.body);
            const step = await steps[seen.length - 1]?.(c.body.messages);
            if (step === undefined || typeof step === "string") return jsonResponse({ choices: [{ message: { content: step ?? "done" } }] });
            // Several calls in one round: one model reply, one step, a seq for each.
            if (Array.isArray(step)) return jsonResponse({ choices: [{ message: { content: null, tool_calls: step.map((c, i) => ({ id: `c-${c.name}-${i}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })) } }] });
            return jsonResponse({ choices: [{ message: call(step.name, step.args) }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: `You are on ${tab.url}` };
            if (msg.type === "ML_DEBUG_TO_PAGE") {
                const e = msg.event;
                if (e?.awaitingApproval && !answered.has(`${e.id}:${e.seq}`)) { answered.add(`${e.id}:${e.seq}`); void bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: e.seq, decision: true } }); }
                return undefined;
            }
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload?.precheck) return { result: "", precheckFailed: false };
            return { result: "" };
        },
    });
    bg.commit?.(7, { documentId: "doc-1", url: START });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "read the report", surface: "hud", maxSteps: 8 });
    const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
    return {
        bg, hash, seen, release, live,
        navigate: (url) => { tab.url = url; docN++; bg.commit(7, { documentId: `doc-${docN}`, url }); },
        events: () => bg.tabMessages.filter(([t, m]) => t === 7 && m?.type === "ML_DEBUG_TO_PAGE").map(([, m]) => m.event),
        log: async () => (await bg.context.__mlRunLog.all()).filter((e) => e.run === hash),
        rows: () => bg.sessionStore[`ml_tasks:${hash}`] ?? [],
        send: (text) => bg.context.__mlUserRunActionForTest(hash, "send", { text, surface: "hud" }),
        userTexts: (i) => (seen[i]?.messages ?? []).filter((m) => m.role === "user").map((m) => String(m.content)),
        toolResults: (i) => (seen[i]?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content)),
    };
}

/** The run's scripted fetch: detached after 100 ms, its late result arrives while the model's second request is held. */
const FETCH = { name: "fetch_url", args: { url: DATA, expect_ms: 100 } };

// --- rows the review's surviving mutants asked for ---

const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const fromTab = { tab: { id: 7, url: START }, url: START, origin: "https://site.example", frameId: 0 };
const BOGUS = { name: "dereference", args: { token: "@tool:nope" } };

/**
 * The scripted run of a late result: `before` steps first, then the leased fetch, then a second request held until `go()`,
 * which the test calls once the data host has answered and the result is in the inbox; the third request drains it, and
 * the fourth sees what the model asked of it.
 */
async function lateRun({ before = [], body, type, between, third } = {}) {
    let go;
    const gate = new Promise((r) => { go = r; });
    const n = before.length;
    const steps = [...before.map((b) => () => b), () => FETCH, async () => { await gate; return BOGUS; }, third ?? (() => BOGUS), () => "done"];
    const r = await hostRun(steps, body === undefined ? {} : { body, type });
    await until(() => r.seen.length >= n + 2);
    await between?.(r);
    r.release();
    await sleep(300);
    go();
    await until(() => r.seen.length >= n + 4 && !r.live());
    return { r, n };
}

test("a worker-built run is offered expect_ms on fetch_url through the run host", T, async () => {
    const r = await hostRun([() => "done"]);
    await until(() => r.seen.length >= 1);
    const fetchUrl = r.seen[0].tools.map((t) => t.function).find((t) => t.name === "fetch_url");
    assert.ok(fetchUrl, "positive control: fetch_url is offered");
    assert.ok(fetchUrl.parameters.properties.expect_ms, "FAILS without the lease offered: the model could not give an estimate");
    assert.match(fetchUrl.description, /detaches/);
});

test("a page-built run's fetch_url is not offered expect_ms: the page runs it, so there is no lease to estimate", T, async () => {
    const seen = [];
    const bg = loadBackground({
        config, openTabs: [{ id: 7, url: START, title: "Site" }], local: { ml_site_always: ["https://site.example"] },
        onFetch: (c) => { if (!c.url.includes("/chat/completions")) return jsonResponse({}); seen.push(c.body); return jsonResponse({ choices: [{ message: { content: "done" } }] }); },
        onTabMessage: async (_t, msg) => (msg.type === "RUN_TOOL_IN_PAGE" && msg.payload.finish ? { result: "" } : undefined),
    });
    const tools = [{ name: "fetch_url", description: "Fetch a URL.", parameters: { type: "object", properties: { url: { type: "string" } } }, requiresApproval: true, capabilities: [] }];
    void bg.send({ type: "START_RUN", payload: { runId: PAGE_RUN, task: "t", systemPrompt: "sys", tools, model: "m", think: null, maxSteps: 5, surface: "off",
        rebuild: { toolNames: ["fetch_url"], model: "m", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: false } } }, fromTab);
    await until(() => seen.length >= 1);
    const fetchUrl = seen[0].tools.map((t) => t.function).find((t) => t.name === "fetch_url");
    assert.ok(fetchUrl, "positive control: the page's run is offered fetch_url");
    assert.equal(fetchUrl.parameters.properties.expect_ms, undefined, "FAILS with the lease offered to every run: a page's fetch cannot detach");
    assert.ok(!/detaches/.test(fetchUrl.description));
});

test("the fetch/detached record and the task row carry the seq of the step that made the call", T, async () => {
    const { r } = await lateRun({ before: [BOGUS] });
    const stepSeq = r.events().find((e) => e?.kind === "agent-step" && e.tool === "fetch_url")?.seq;
    assert.equal(stepSeq, 2, "positive control: the fetch is the run's second step");
    const det = (await r.log()).find((e) => e.subsystem === "fetch" && e.kind === "detached");
    assert.ok(det, "fetch/detached recorded");
    assert.equal(det.detail.seq, stepSeq, "FAILS without the seq noted at the call, or noted wrongly: the record names another step or none");
    const rows = (await r.bg.send({ type: "TASK_LIST" }, EXT)).data.rows;
    assert.equal(rows.find((x) => x.id === det.detail.id)?.owner.step, stepSeq, "the task list row names the same step");
});

test("a late JSON result drained by the host keeps its json kind: its pointer is typed json, as an attached fetch's is", T, async () => {
    const { r, n } = await lateRun({ body: BIG_JSON, type: "application/json" });
    const msg = r.userTexts(n + 2).at(-1);
    assert.match(msg, /\[your copy is cut: @tool:[0-9a-f]+ holds \d+ chars/, "positive control: the late result has a pointer");
    const listing = r.toolResults(n + 3).at(-1);
    assert.match(listing, /task: "task t[0-9a-f]+ result"\) json \[/, `FAILS without the kind carried through the host's drain: the pointer would be typed text: ${listing}`);
});

test("a late text result's pointer is typed text (control for the json row)", T, async () => {
    const { r, n } = await lateRun({ body: "line of prose\n".repeat(600), type: "text/plain" });
    const listing = r.toolResults(n + 3).at(-1);
    assert.match(listing, /task: "task t[0-9a-f]+ result"\) text [\d,]+ chars \[/, listing);
});

test("a same-tab navigation while the fetch is detached leaves it running: the result still arrives, the task is not cancelled as page-bound", T, async () => {
    const { r, n } = await lateRun({ between: async (run) => { run.navigate("https://site.example/page2"); await sleep(100); } });
    const all = r.userTexts(n + 2).join("\n");
    assert.match(all, /\[task t[0-9a-f]{6} done after/, "the result arrived");
    assert.doesNotMatch(all, /ran in the page this run left/, "FAILS if the fetch is page-bound: the navigation cancelled it");
    const row = (await r.bg.send({ type: "TASK_LIST" }, EXT)).data.rows.find((x) => x.kind === "fetch");
    assert.equal(row.status, "done");
});

// --- the step a detached call came from: the task row's numbers are its step event's ---

/** The fetch_url step event, and the fetch's task row once it is stored. */
async function fetchStepAndRow(r) {
    await until(() => r.rows().some((x) => x.tool === "fetch_url"));
    const ev = r.events().find((e) => e?.kind === "agent-step" && e.tool === "fetch_url" && e.seq != null);
    return { ev, row: r.rows().find((x) => x.tool === "fetch_url") };
}

test("a call detached as the second of two calls in one round: its row keeps the call's seq, and its step event's step and local step", T, async () => {
    const r = await hostRun([() => [BOGUS, FETCH], () => "done", () => "done"]);
    try {
        await until(() => r.seen.length >= 2);
        const { ev, row } = await fetchStepAndRow(r);
        assert.notEqual(ev.seq, ev.step, "positive control: two calls in one round, so the fetch's seq is not its step");
        assert.equal(row.step, ev.seq, "the row's seq is the call's");
        assert.deepEqual([row.stepNo, row.localStep], [ev.step, ev.localStep], "FAILS without the stamp at detach: the row names no step, and its ask would name the seq");
    } finally { r.release(); await until(() => !r.live()); }
});

test("a call detached in a run's second turn: the row's stepNo is the transcript's cumulative step (the reveal key), its localStep the turn's own", T, async () => {
    const r = await hostRun([() => BOGUS, () => "first turn done", () => FETCH, () => "done", () => "done"]);
    try {
        await until(() => r.seen.length >= 2 && !r.live());
        await r.send("now read the report");
        await until(() => r.seen.length >= 4);
        const { ev, row } = await fetchStepAndRow(r);
        assert.ok(ev.step > ev.localStep, "positive control: a continued turn, so the cumulative step is past the turn's own");
        assert.deepEqual([row.step, row.stepNo, row.localStep], [ev.seq, ev.step, ev.localStep], "FAILS without the stamp, or stamped with the turn's own number as the reveal key");
    } finally { r.release(); await until(() => !r.live()); }
});

test("the turn's step lookup goes with the turn: a call detached under its seq once the turn has settled is stamped with nothing", T, async () => {
    let r, during;
    const seqOf = () => r.events().find((e) => e?.kind === "agent-step" && e.tool === "dereference" && e.seq != null)?.seq;
    r = await hostRun([() => BOGUS, () => { during = r.bg.context.__mlDetachTaskForTest(r.hash, "ml.sh", undefined, { step: seqOf() }); return "done"; }]);
    await until(() => r.seen.length >= 2 && !r.live());
    const after = r.bg.context.__mlDetachTaskForTest(r.hash, "ml.sh", undefined, { step: seqOf() });
    await until(() => r.rows().some((x) => x.id === after.id));
    const of = (id) => { const x = r.rows().find((y) => y.id === id); return [x.step, x.stepNo, x.localStep]; };
    assert.deepEqual(of(during.id), [seqOf(), 1, 1], "positive control: detached while the turn ran, the same seq is stamped");
    assert.deepEqual(of(after.id), [seqOf(), undefined, undefined], "FAILS when the lookup outlives its turn: a settled turn's numbers stamp a later detach");
});
