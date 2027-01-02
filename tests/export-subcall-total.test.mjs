// export-subcall-total.test.mjs — the JSON export counts each delegated sub-call of a run once, from what a real run's steps record.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { onDebug, forgetSessionReduced } = await import("../src/sidebar/debug-reducer.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");
const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
const { loadBackground, jsonResponse, runIdOf } = createRequire(import.meta.url)("./helpers");
const R1 = runIdOf("r1");

const T = { timeout: 60000 };
const ORIGIN = "https://site.example", U = `${ORIGIN}/page`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 15000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error(`timed out waiting: ${typeof what === "function" ? what() : what}`); await sleep(2); } };
const page = { tab: { id: 7, url: U }, url: U, origin: ORIGIN, frameId: 0, documentId: "doc-7" };
const tool = (name) => ({ name, description: name, parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [] });
const spent = (prompt, completion, ts) => ({ prompt, completion, calls: 1, byModel: [{ model: "v", prompt, completion, calls: 1 }], ...(ts ? { calls_: [{ model: "v", ts, ms: 5, prompt, completion }] } : {}) });

/**
 * A worker whose tab 7 holds an approved page that starts runs. The model makes the tool calls its turn's
 * task names, one a step, then answers.
 * @param onPage `(name)`: what the page answers the call
 * @param stored  what the worker finds in `chrome.storage.local` besides the site's approval
 * @param session `chrome.storage.session`, which a restarted worker of the same browser session finds again
 */
function world(onPage, stored = {}, session = {}) {
    const w = { events: [] };
    let n = 0;
    const bg = w.bg = loadBackground({
        config: { chatUrl: "http://llm.test/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        siteGate: true, siteAgents: null, session, openTabs: [{ id: 7, url: U, title: "Site" }],
        local: { ml_site_schema: 2, ml_site_always: [ORIGIN], ml_site_agents: { [ORIGIN]: "always" }, ...stored },
        onFetch: async (c) => {
            if (!c.url.includes("/chat/completions")) return jsonResponse({ data: [{ id: "m" }] });
            const at = c.body.messages.findLastIndex((m) => m.role === "user"), name = /use (.*)$/.exec(c.body.messages[at].content)?.[1].split(" ")[c.body.messages.slice(at).filter((m) => m.role === "tool").length];
            return jsonResponse({ choices: [{ message: !name ? { content: "done" } : { content: null, tool_calls: [{ id: `c${n++}`, type: "function", function: { name, arguments: "{}" } }] } }] });
        },
        onTabMessage: async (_t, m) => {
            if (m.type === "ML_DEBUG_TO_PAGE") { w.events.push(m.event); return undefined; }
            const p = m.payload;
            if (m.type !== "RUN_TOOL_IN_PAGE") return undefined;
            return p.finish || p.renderOnly || p.precheck || p.readonlyTry || !p.name ? {} : await onPage(p.name);
        },
    });
    const ends = () => w.events.filter((e) => e?.kind === "agent-result").length;
    /** Run one turn to its end: `names` are the tools it calls, in order. */
    w.turn = async (names, more = {}, type = "START_RUN") => {
        const before = ends();
        void bg.send({ type, payload: { runId: R1, task: `use ${names.join(" ")}`, ...(type === "START_RUN" ? { systemPrompt: "S", tools: ["look", "scroll"].map(tool), model: "m", think: null, maxSteps: 9, autoApprovePython: false, autoApproveReadonly: false, surface: "off" } : {}), ...more } }, page).then((r) => { w.answered = r; });
        await until(() => ends() > before, () => `the turn ended (${JSON.stringify(w.answered)?.slice(0, 300)})`);
    };
    return w;
}


/** The history a handle sends with its next turn, and the numbers its rows go on from. */
const goesOn = (base) => ({ resumeMessages: [{ role: "system", content: "S" }, { role: "user", content: "before" }, { role: "assistant", content: "ok" }], stepBase: base, seqBase: base });

/** What the JSON export says of the session these events build. */
function exported(events) {
    forgetSessionReduced(R1); sessionMap.clear();
    onDebug({ kind: "agent", id: R1, ts: 1, save: false, session: { hash: R1, turn: 0 }, task: "t", model: "m", maxSteps: 9, config: {} });
    for (const e of events) onDebug(e);
    return sessionToJson([...sessionMap.values()][0]).session.totals;
}
const v = (t) => { const m = t.byModel.find((x) => x.model === "v"); return m && [m.tokensIn, m.tokensOut, m.calls]; };
const look = (...a) => world(async (name) => (name === "look" ? { result: "seen", subUsage: spent(...a) } : { result: "ok" }));

// --- a step's record is the run's tally so far, so the export takes it once ---

test("one sub-call of 730 tokens followed by three more steps is 730 in the export", T, async () => {
    const w = look(700, 30);
    await w.turn(["look", "scroll", "scroll", "scroll"]);
    const t = exported(w.events);
    assert.equal(t.subcallTokens, 730);
    assert.deepEqual(v(t), [700, 30, 1]);
});

test("two sub-calls of one turn are both in the export, once each", T, async () => {
    const w = look(700, 30);
    await w.turn(["look", "scroll", "look", "scroll"]);
    const t = exported(w.events);
    assert.equal(t.subcallTokens, 1460);
    assert.deepEqual(v(t), [1400, 60, 2]);
});

// --- the tally across turns, a resume and a worker that lost the run ---

test("a handle's next turn goes on with the tally, and the export counts the first turn's spend once", T, async () => {
    const w = look(700, 30);
    await w.turn(["look", "scroll"]);
    await w.turn(["scroll", "look"], goesOn(10));
    const t = exported(w.events);
    assert.equal(t.subcallTokens, 1460);
    assert.deepEqual(v(t), [1400, 60, 2]);
});

test("a resumed run goes on with the tally, and the export counts the first turn's spend once", T, async () => {
    const w = look(700, 30);
    await w.turn(["look", "scroll"]);
    await w.turn(["scroll", "look"], {}, "RESUME_RUN");
    const t = exported(w.events);
    assert.equal(t.subcallTokens, 1460);
    assert.deepEqual(v(t), [1400, 60, 2]);
});

/**
 * A turn cut by a worker restart while its second call was out, and the turn the next worker resumes it with. The export
 * of both workers' events, `reply` being what the second worker's `look` spent and `edit` what became of the stored run.
 */
async function cutAndResumed(first, reply, names, edit = (s) => s) {
    let kept, cutAt;
    const one = world(async (name) => {
        if (name === "look") return { result: "seen", subUsage: first };
        kept ??= structuredClone(one.bg.localStore[`ml_bgrun_${R1}`]); cutAt ??= one.events.length;
        return { result: "ok" };
    });
    await one.turn(["look", "scroll"]);
    assert.equal(kept.sub.prompt, 700, "the stored run holds the tally so far");
    const two = world(async (name) => (name === "look" ? { result: "seen", subUsage: reply } : { result: "ok" }), { [`ml_bgrun_${R1}`]: edit(kept) }, structuredClone(one.bg.sessionStore));
    await two.turn(names, {}, "RESUME_RUN");
    return exported([...one.events.slice(0, cutAt), ...two.events]);
}
const noTally = ({ sub: _sub, ...rest }) => rest;

test("a run resumed after a worker restart goes on with the stored tally: the spend before the restart is counted once", T, async () => {
    const t = await cutAndResumed(spent(700, 30), spent(500, 20), ["scroll", "look"]);
    assert.equal(t.subcallTokens, 1250);
    assert.deepEqual(v(t), [1200, 50, 2]);
});

test("a stored run with no tally starts again from nothing: the export adds the spend from before it", T, async () => {
    const t = await cutAndResumed(spent(700, 30), spent(500, 20), ["scroll", "look", "scroll"], noTally);
    assert.equal(t.subcallTokens, 1250);
    assert.deepEqual(v(t), [1200, 50, 2]);
});

test("the same when the new tally is already the higher one: the first call it lists is another call", T, async () => {
    const t = await cutAndResumed(spent(700, 30, 1000), spent(900, 40, 2000), ["look", "scroll"], noTally);
    assert.equal(t.subcallTokens, 1670);
    assert.deepEqual(v(t), [1600, 70, 2]);
});

// --- two calls that overlapped ---

test("the later record is the total even when its row is the earlier one", () => {
    const step = (seq, ts, subUsage) => ({ kind: "agent-step", id: R1, ts, save: false, session: { hash: R1, turn: 1 }, step: 1, seq, tool: "look", arguments: {}, result: "seen", subUsage });
    const both = { prompt: 1200, completion: 50, calls: 2, byModel: [{ model: "v", prompt: 1200, completion: 50, calls: 2 }] };
    const t = exported([step(1, 3000, both), step(2, 2000, spent(500, 20))]);
    assert.equal(t.subcallTokens, 1250);
    assert.deepEqual(v(t), [1200, 50, 2]);
});

test("a tally that started again and is still the smaller one is added to the larger one before it", () => {
    const step = (seq, ts, subUsage) => ({ kind: "agent-step", id: R1, ts, save: false, session: { hash: R1, turn: 1 }, step: seq, seq, tool: "look", arguments: {}, result: "seen", subUsage });
    const two = { prompt: 1400, completion: 60, calls: 2, byModel: [{ model: "v", prompt: 1400, completion: 60, calls: 2 }] };
    const t = exported([step(1, 1000, spent(700, 30)), step(2, 2000, two), step(3, 3000, spent(500, 20))]);
    assert.equal(t.subcallTokens, 1980);
    assert.deepEqual(v(t), [1900, 80, 3]);
});

// pin: with no list of the calls there is nothing to tell this from one tally that grew (docs/dev/export.md)
test("a restarted tally that is higher at its first record and lists no calls is read as the earlier one gone on", () => {
    const step = (seq, ts, subUsage) => ({ kind: "agent-step", id: R1, ts, save: false, session: { hash: R1, turn: 1 }, step: seq, seq, tool: "look", arguments: {}, result: "seen", subUsage });
    const higher = { prompt: 900, completion: 40, calls: 2 };
    assert.equal(exported([step(1, 1000, spent(700, 30)), step(2, 2000, higher)]).subcallTokens, 940);
});

// --- what tells one tally that grew from one that started again ---

const row = (seq, ts, subUsage) => ({ kind: "agent-step", id: R1, ts, save: false, session: { hash: R1, turn: 1 }, step: seq, seq, tool: "look", arguments: {}, result: "seen", subUsage });
/** The tally of these calls, `[prompt, completion, ts]` each, listed one by one as a run records them. */
const listed = (...calls) => {
    const sum = (i) => calls.reduce((n, c) => n + c[i], 0), all = { prompt: sum(0), completion: sum(1), calls: calls.length };
    return { ...all, byModel: [{ model: "v", ...all }], calls_: calls.map(([prompt, completion, ts]) => ({ model: "v", ts, ms: 5, prompt, completion })) };
};

test("a tally that lists its calls and grows is one tally: each listed call counts once", () => {
    const A = [700, 30, 900], B = [500, 20, 1900];
    const t = exported([row(1, 1000, listed(A)), row(2, 2000, listed(A, B)), row(3, 3000, listed(A, B))]);
    assert.equal(t.subcallTokens, 1250);
    assert.deepEqual(v(t), [1200, 50, 2]);
});

test("of two records of the same moment the higher tally is the later one, whichever row holds it", () => {
    const A = [700, 30, 900], B = [500, 20, 1900];
    const t = exported([row(1, 2000, listed(A, B)), row(2, 2000, listed(A))]);
    assert.equal(t.subcallTokens, 1250);
    assert.deepEqual(v(t), [1200, 50, 2]);
});

for (const [what, second, total, counts] of [
    ["prompt", { prompt: 600, completion: 60, calls: 2 }, 1390, [1300, 90, 4]],
    ["completion", { prompt: 900, completion: 20, calls: 2 }, 1650, [1600, 50, 4]],
    ["call count", { prompt: 900, completion: 60, calls: 1 }, 1690, [1600, 90, 3]],
]) test(`a tally of which only the ${what} fell has started again: both are added`, () => {
    const first = { prompt: 700, completion: 30, calls: 2 };
    const t = exported([first, second].map((u, i) => row(i + 1, 1000 * (i + 1), { ...u, byModel: [{ model: "v", ...u }] })));
    assert.equal(t.subcallTokens, total);
    assert.deepEqual(v(t), counts);
});

// --- a spend that was announced after its step ---

test("a run whose second call was on its step and one where it was announced later export the same total", () => {
    const A = [700, 30, 900], B = [500, 20, 1900], both = listed(A, B);
    const onStep = exported([row(1, 1000, listed(A)), row(2, 2000, both), row(3, 3000, both)]);
    const later = exported([row(1, 1000, listed(A)), row(2, 2000, listed(A)), row(3, 3000, listed(A)),
                            { kind: "agent-spend", id: R1, ts: 4000, save: false, session: { hash: R1, turn: 1 }, subUsage: both }]);
    assert.equal(onStep.subcallTokens, 1250);
    assert.deepEqual([later.subcallTokens, v(later)], [onStep.subcallTokens, v(onStep)]);
});
