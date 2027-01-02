// late-subcall-spend.test.mjs — what a call's own model calls spent is in the run's total when it arrives after the turn ended.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { loadBackground, jsonResponse, runIdOf } = createRequire(import.meta.url)("./helpers");
const R1 = runIdOf("r1");

const T = { timeout: 60000 };
const ORIGIN = "https://site.example", U = `${ORIGIN}/page`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 15000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error(`timed out waiting: ${what}`); await sleep(2); } };
const page = { tab: { id: 7, url: U }, url: U, origin: ORIGIN, frameId: 0, documentId: "doc-7" };
const tool = (name) => ({ name, description: name, parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [] });
const spent = (prompt, completion) => ({ prompt, completion, calls: 1, byModel: [{ model: "v", prompt, completion, calls: 1 }] });
const totals = (u) => u && [u.prompt, u.completion, u.calls];

/**
 * A worker whose tab 7 holds an approved page that starts runs. The model asks for one tool call a turn, the tool the
 * turn offers, then answers.
 * @param onPage `(name)`: what the page answers the call
 */
function world(onPage) {
    const w = { events: [] };
    let n = 0;
    const bg = w.bg = loadBackground({
        config: { chatUrl: "http://llm.test/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        siteGate: true, siteAgents: null, session: {}, openTabs: [{ id: 7, url: U, title: "Site" }],
        local: { ml_site_schema: 2, ml_site_always: [ORIGIN], ml_site_agents: { [ORIGIN]: "always" } },
        onFetch: async (c) => {
            if (!c.url.includes("/chat/completions")) return jsonResponse({ data: [{ id: "m" }] });
            const answered = c.body.messages.at(-1).role === "tool", name = c.body.tools?.[0]?.function?.name;
            return jsonResponse({ choices: [{ message: answered || !name ? { content: "done" } : { content: null, tool_calls: [{ id: `c${n++}`, type: "function", function: { name, arguments: "{}" } }] } }] });
        },
        onTabMessage: async (_t, m) => {
            if (m.type === "ML_DEBUG_TO_PAGE") { w.events.push(m.event); return undefined; }
            const p = m.payload;
            if (m.type !== "RUN_TOOL_IN_PAGE") return undefined;
            return p.finish || p.renderOnly || p.precheck || p.readonlyTry || !p.name ? {} : await onPage(p.name);
        },
    });
    w.start = (name, more = {}) => void bg.send({ type: "START_RUN", payload: { runId: R1, task: `use ${name}`, systemPrompt: "S", tools: [tool(name)], model: "m", think: null, maxSteps: 4, autoApprovePython: false, autoApproveReadonly: false, surface: "off", ...more } }, page);
    w.next = (name) => w.start(name, { resumeMessages: [{ role: "system", content: "S" }, { role: "user", content: "use look" }, { role: "assistant", content: "ok" }], stepBase: 1, seqBase: 1 });
    w.stop = () => bg.send({ type: "CANCEL_RUN", payload: { runId: R1 } }, page);
    /** The turns that have ended so far, by their end events. */
    w.ends = () => w.events.filter((e) => e?.kind === "agent-result").length;
    /** The run's total on the newest step of `name` that carries one. */
    w.total = (name) => totals(w.events.filter((e) => e?.kind === "agent-step" && e.tool === name).at(-1)?.subUsage);
    return w;
}

// --- the turn was stopped with the call still out ---

test("a stopped call's sub-call spend, arriving after its turn has ended, is in the next turn's total", T, async () => {
    let answer, out = false; const held = new Promise((r) => { answer = r; });
    const w = world(async (name) => { if (name !== "look") return { result: "ok" }; out = true; return await held; });
    w.start("look");
    await until(() => out, "the call is in the page");
    w.stop();
    await until(() => w.ends() === 1, "the turn ended"); await sleep(50);
    answer({ result: "seen", subUsage: spent(700, 30) }); await sleep(50);
    w.next("scroll");
    await until(() => w.ends() === 2, "the next turn ended");
    assert.deepEqual(w.total("scroll"), [700, 30, 1]);
});

test("a stopped call's sub-call spend, arriving while the next turn runs, is in that turn's total", T, async () => {
    let answer, on, out = false, next = false; const held = new Promise((r) => { answer = r; }), gate = new Promise((r) => { on = r; });
    const w = world(async (name) => { if (name === "scroll") { next = true; await gate; return { result: "ok" }; } out = true; return await held; });
    w.start("look");
    await until(() => out, "the call is in the page");
    w.stop();
    await until(() => w.ends() === 1, "the turn ended"); await sleep(50);
    w.next("scroll");
    await until(() => next, "the next turn's call is in the page");
    answer({ result: "seen", subUsage: spent(700, 30) }); await sleep(50); on();
    await until(() => w.ends() === 2, "the next turn ended");
    assert.deepEqual(w.total("scroll"), [700, 30, 1]);
});

test("control: a spend that arrives in time is counted once", T, async () => {
    const w = world(async (name) => (name === "look" ? { result: "seen", subUsage: spent(700, 30) } : { result: "ok" }));
    w.start("look");
    await until(() => w.ends() === 1, "the turn ended");
    assert.deepEqual(w.total("look"), [700, 30, 1]);
    w.next("scroll");
    await until(() => w.ends() === 2, "the next turn ended");
    assert.deepEqual(w.total("scroll"), [700, 30, 1]);
});

// --- the event on the surfaces: a count, no row and no state ---

const { onDebug, batchReduce, forgetSessionReduced } = await import("../src/sidebar/debug-reducer.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");
const { sessionSubcall } = await import("../src/sidebar/transcript/usage.tsx");
const { pageMayWrite, WORKER_ONLY_KINDS } = await import("../src/event-admission.ts");
const ev = (kind, ts, more) => ({ kind, id: R1, ts, save: false, session: { hash: R1, turn: 0 }, ...more });
const spend = (ts, p, c, calls) => ev("agent-spend", ts, { subUsage: { prompt: p, completion: c, calls } });
/** A stopped run of two steps as a surface holds it. */
function stopped() {
    forgetSessionReduced(R1); sessionMap.clear();
    onDebug(ev("agent", 1, { task: "t", model: "m", maxSteps: 9, config: {} }));
    onDebug(ev("agent-step", 2, { step: 1, seq: 1, tool: "look", arguments: {}, result: "a", subUsage: spent(700, 30) }));
    onDebug(ev("agent-step", 3, { step: 2, seq: 2, tool: "look", arguments: {}, result: "stopped", subUsage: spent(700, 30) }));
    onDebug(ev("agent-result", 4, { summary: "", cancelled: true }));
    return sessionMap.get(R1);
}
/** A session without its steps' spend: everything a late count may not touch. */
const rest = (s) => JSON.stringify({ ...s, steps: s.steps.map(({ subUsage: _u, ...x }) => x) });

test("a late total shows on the stopped run, and nothing else of the session changes", () => {
    const before = rest(stopped());
    onDebug(spend(50, 1200, 50, 2));
    const s = sessionMap.get(R1);
    assert.deepEqual(sessionSubcall(s), { tokens: 1250, calls: 2 });
    assert.equal(rest(s), before, "no row, no state, no time");
});

test("the same event again, or an older one after it, changes nothing", () => {
    stopped();
    onDebug(spend(50, 1200, 50, 2));
    const after = JSON.stringify(sessionMap.get(R1));
    onDebug(spend(50, 1200, 50, 2)); onDebug(spend(40, 700, 30, 1));
    assert.equal(JSON.stringify(sessionMap.get(R1)), after);
});

test("a late total is on every row recorded after the last one, so the latest record by time says it too", () => {
    stopped();
    onDebug(ev("agent-step", 9, { step: 1, seq: 1, tool: "look", arguments: {}, result: "a", subUsage: spent(700, 30) }));
    onDebug(spend(50, 1200, 50, 2));
    assert.deepEqual(sessionMap.get(R1).steps.map((x) => x.subUsage.calls), [2, 2]);
});

test("a late total read inside a batch keeps the steps the batch records after it", () => {
    stopped();
    batchReduce(() => {
        onDebug(ev("agent-step", 9, { step: 3, seq: 3, tool: "look", arguments: {}, result: "b", subUsage: spent(700, 30) }));
        onDebug(spend(50, 1200, 50, 2));
        onDebug(ev("agent-step", 60, { step: 4, seq: 4, tool: "wait", arguments: {}, result: "c", subUsage: { prompt: 1200, completion: 50, calls: 2 } }));
    });
    assert.deepEqual(sessionMap.get(R1).steps.map((x) => [x.seq, x.subUsage.calls]), [[1, 1], [2, 1], [3, 2], [4, 2]]);
});

test("a page may not write one", () => {
    assert.ok(WORKER_ONLY_KINDS.has("agent-spend"));
    for (const claim of ["owns", "hosts", "none"]) assert.equal(pageMayWrite("agent-spend", claim), false);
});

test("UPGRADE: a surface older than a kind leaves the session as it was (an app that does not know agent-spend)", () => {
    const before = JSON.stringify(stopped());
    onDebug({ ...spend(50, 1200, 50, 2), kind: "agent-not-known-here" });
    assert.equal(JSON.stringify(sessionMap.get(R1)), before);
});

// --- the tally, whatever ended the turn: a stop, a timeout or its own end all settle it ---

const { callSpend, openTally } = await import("../src/sw/subcall-tally.ts");

test("a spend after its turn settled goes to the caller, whole and with no total when no turn is live", () => {
    const told = [];
    const t = openTally("t1", spent(700, 30), (...a) => told.push(a));
    t.settle(); t.add(spent(500, 20));
    assert.deepEqual(told, [[spent(500, 20), undefined]]);
    assert.equal(t.snap().prompt, 700, "the settled turn's own total stays as it was stored");
});

test("a spend after its turn settled goes into the live turn's tally, and the caller is told that turn's total", () => {
    const told = [], first = openTally("t2", undefined, (_s, total) => told.push(totals(total)));
    first.settle();
    const second = openTally("t2", spent(700, 30), () => assert.fail("the live turn passed nothing on"));
    first.add(spent(500, 20));
    assert.deepEqual(totals(second.snap()), [1200, 50, 2]);
    assert.deepEqual(told, [[1200, 50, 2]]);
    second.settle();
});

test("a call that made no model call counts nothing, before or after the turn settled", () => {
    const t = openTally("t3", undefined, () => assert.fail("nothing to pass on"));
    t.add(undefined); t.add({ prompt: 0, completion: 0, calls: 0 }); t.settle(); t.add(undefined);
    assert.equal(t.calls(), 0);
});

test("a call's count holds that call alone, and what it spends after its report goes on", () => {
    const later = [], one = callSpend((s) => later.push(totals(s))), two = callSpend();
    const rec = (prompt, completion) => ({ model: "v", ts: 1, ms: 1, prompt, completion });
    one.count(rec(700, 30)); two.count(rec(500, 20));
    assert.deepEqual([totals(one.report()), totals(two.report())], [[700, 30, 1], [500, 20, 1]]);
    one.count(rec(7, 3));
    assert.deepEqual(later, [[7, 3, 1]]);
    assert.equal(callSpend().report(), undefined, "no model call, no report");
});

test("a spend no step reports is in the live turn's total, and the caller is told that total", () => {
    const told = [], t = openTally("t4", spent(1, 1), (s, total) => told.push([totals(s), totals(total)]));
    t.addLate(spent(700, 30));
    assert.deepEqual([totals(t.snap()), told], [[701, 31, 2], [[[700, 30, 1], [701, 31, 2]]]]);
    t.settle(); t.addLate(spent(5, 5));
    assert.deepEqual(told[1], [[5, 5, 1], undefined], "told once, with no total: the turn has ended");
    assert.equal(told.length, 2);
});

// --- the stored run, which a restarted worker continues from ---

const { IDBFactory, IDBKeyRange } = createRequire(import.meta.url)("fake-indexeddb");
globalThis.IDBKeyRange ??= IDBKeyRange;
const { SessionStore, indexedDbBackend } = await import("../src/session/session-store.ts");
const { sumSpent } = await import("../src/sw/subcall-tally.ts");
const storeOver = (idb) => new SessionStore(indexedDbBackend(idb), { flushMs: 60_000 });
const messages = [{ role: "user", content: "look" }];
/** A store holding one saved run, its history queued, or written too. */
async function savedRun(sub, written) {
    const idb = new IDBFactory(), store = storeOver(idb);
    await store.open();
    store.putSummary({ id: { runtime: "local", hash: "s1" }, kind: "agent", status: "done", createdTs: 1000, lastTs: 2000, pendingApprovals: 0, saved: true, task: "t" });
    store.putHistory("s1", { kind: "agent", messages, payload: { runId: "s1", task: "t", tools: [] }, ...(sub ? { sub } : {}) });
    if (written) await store.flush();
    return { idb, store };
}

for (const written of [true, false]) for (const prior of [spent(700, 30), undefined]) {
    test(`a stored run (${written ? "written" : "still queued"}, ${prior ? "with" : "with no"} tally) holds the late spend for the next worker`, async () => {
        const { idb, store } = await savedRun(prior, written);
        await store.rewriteSpend("s1", (sub) => sumSpent(sub, spent(500, 20)));
        await store.flush();
        const after = await storeOver(idb).history("s1");
        assert.deepEqual(totals(after.sub), prior ? [1200, 50, 2] : [500, 20, 1]);
        assert.deepEqual(after.messages, messages, "the conversation is as it was");
    });
}

test("a late spend of a run the store does not hold makes no session", async () => {
    const { store } = await savedRun(spent(700, 30), true);
    await store.rewriteSpend("gone", (sub) => sumSpent(sub, spent(500, 20)));
    assert.equal(await store.history("gone"), null);
});

// --- the session index ---

const { SessionIndex } = await import("../src/session/session-index.ts");

test("the index passes a total on once, never makes a session of it, and the row does not move", () => {
    let clock = 100;
    const ix = new SessionIndex({ runtime: "local", spawn: "s", now: () => clock }), from = { runtime: "local", tabId: 7, trusted: true };
    assert.equal(ix.ingest(spend(50, 1200, 50, 2), from).accepted, false);
    ix.ingest(ev("agent", 1, { task: "t", model: "m", maxSteps: 9, config: {} }), from);
    ix.ingest(ev("agent-result", 4, { summary: "done" }), from);
    const before = { ...ix.get(R1) };
    clock = 9000;
    assert.equal(ix.ingest(spend(50, 1200, 50, 2), from).accepted, true);
    assert.equal(ix.ingest(spend(50, 1200, 50, 2), from).accepted, false, "the same total again");
    assert.equal(ix.ingest(spend(40, 700, 30, 1), from).accepted, false, "an older total");
    assert.equal(ix.ingest(spend(60, 9e9, 0, 99), { ...from, trusted: false }).accepted, false, "a page's");
    const after = ix.get(R1);
    assert.deepEqual([after.status, after.lastTs], [before.status, before.lastTs]);
});
