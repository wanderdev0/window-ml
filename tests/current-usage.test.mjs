// current-usage.test.mjs — `ml.current.usage` (src/agent/current-usage.ts): what a run's model calls cost, as data. Every
// figure is true or null: a call that reported nothing makes a sum null, never smaller.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CURRENT_READ_ONLY } from "../src/agent/current-read-only.ts";

const { usageOf, usageSample, carriedUsages } = await import("../src/agent/current-usage.ts");
const { runAgentLoop } = await import("../src/agent/agent-loop.ts");
const { snapshotCurrent } = await import("../src/agent/current-context.ts");
const { evalReadonly } = await import("../src/readonly-exec.ts");
const { DATA_URL, returnedValue, runOn } = await import("./isolated-harness.mjs");

const call = (p, c, over = {}) => ({ promptTokens: p, completionTokens: c, totalTokens: p + c, ...over });

// --- the figures: true or null ---

test("usage: sums over the turn's calls, and the last call's prompt as the context in use", () => {
    const u = usageOf([call(100, 10, { genMs: 1000 }), call(150, 30, { genMs: 1000 })]);
    assert.deepEqual(u, { calls: 2, contextTokens: 150, inTokens: 250, outTokens: 40, tokensPerSec: 20, rateBasis: "wall", estimatedSystemTokens: null, estimatedToolTokens: null });
});

test("usage: one call that reported nothing makes the sums null, wherever it is; the count of calls stays true", () => {
    for (const samples of [[undefined, call(150, 30)], [call(150, 30), undefined], [call(0, 0), call(150, 30)]]) {
        const u = usageOf(samples);
        assert.deepEqual([u.calls, u.inTokens, u.outTokens], [2, null, null], JSON.stringify(samples));
    }
    assert.equal(usageOf([undefined, call(150, 30)]).contextTokens, 150, "the last call's own count is known");
    assert.equal(usageOf([call(150, 30), undefined]).contextTokens, null, "an earlier call's count is not the last one's");
});

test("usage: nothing reported at all is null everywhere, never 0", () => {
    for (const samples of [[], [undefined], [null, undefined]]) {
        const { calls, ...rest } = usageOf(samples);
        assert.equal(calls, samples.length);
        assert.deepEqual(Object.values(rest).filter((v) => v !== null), [], JSON.stringify(samples));
    }
});

test("usage: the provider's own field names count too, as the loop's other counters read them", () => {
    const u = usageOf([{ prompt_tokens: 100, completion_tokens: 12 }]);
    assert.deepEqual([u.contextTokens, u.inTokens, u.outTokens], [100, 100, 12]);
});

test("usage: the overhead is the host's estimate, null where the host gave none", () => {
    const u = usageOf([call(1, 1)], undefined, { systemTokens: 100, toolTokens: 40 });
    assert.deepEqual([u.estimatedSystemTokens, u.estimatedToolTokens], [100, 40]);
});

test("usage: a call with a time and no output count is left out of the rate, and alone gives no rate", () => {
    const silent = { promptTokens: 200, genMs: 3000 };
    const u = usageOf([call(100, 40, { genMs: 1000 }), silent]);
    assert.deepEqual([u.tokensPerSec, u.rateBasis], [40, "wall"]);
    assert.deepEqual([usageOf([silent]).tokensPerSec, usageOf([silent]).rateBasis], [null, null]);
});

test("a stored sample holds the counts and times only, whatever names the provider used", () => {
    assert.deepEqual(usageSample({ prompt_tokens: 100, completion_tokens: 12, genMs: 5, raw: { cost: 1 } }), { promptTokens: 100, completionTokens: 12, totalTokens: 112, genMs: 5 });
    assert.equal(usageSample(undefined), null);
});

test("UPGRADE: a snapshot with no stored calls reads null sums, not zeros; one that has them gives them back as a copy", () => {
    const messages = [{ role: "user" }, { role: "assistant" }, { role: "user" }, { role: "assistant" }, { role: "tool" }, { role: "assistant" }];
    const u = usageOf(carriedUsages({ messages }));
    assert.deepEqual([u.calls, u.contextTokens, u.inTokens, u.outTokens, u.tokensPerSec], [2, null, null, null, null]);
    const usages = [call(100, 10)], back = carriedUsages({ messages, usages });
    assert.deepEqual(back, usages);
    assert.notEqual(back, usages, "the turn adds to its own list");
});

// --- the tools' own model calls ---

test("usage.subcalls: absent when none ran; a model's row whose calls reported nothing is null, and so is the total", () => {
    assert.equal("subcalls" in usageOf([call(1, 1)]), false);
    assert.equal("subcalls" in usageOf([call(1, 1)], { prompt: 0, completion: 0, calls: 0 }), false);
    const rec = (model, prompt, completion) => ({ model, ts: 1, ms: 1, prompt, completion });
    const known = usageOf([], { prompt: 30, completion: 3, calls: 2, byModel: [{ model: "a", prompt: 30, completion: 3, calls: 2 }], calls_: [rec("a", 10, 1), rec("a", 20, 2)] }).subcalls;
    assert.deepEqual(known, { calls: 2, inTokens: 30, outTokens: 3, byModel: [{ model: "a", calls: 2, inTokens: 30, outTokens: 3 }] });
    const part = usageOf([], { prompt: 30, completion: 3, calls: 2, byModel: [{ model: "a", prompt: 30, completion: 3, calls: 1 }, { model: "b", prompt: 0, completion: 0, calls: 1 }], calls_: [rec("a", 30, 3), rec("b", 0, 0)] }).subcalls;
    assert.deepEqual(part, { calls: 2, inTokens: null, outTokens: null, byModel: [{ model: "a", calls: 1, inTokens: 30, outTokens: 3 }, { model: "b", calls: 1, inTokens: null, outTokens: null }] });
});

test("UPGRADE: a tally stored without its single calls cannot say each one reported, so its tokens are null and its count stands", () => {
    const v = usageOf([], { prompt: 30, completion: 3, calls: 2, byModel: [{ model: "a", prompt: 30, completion: 3, calls: 2 }] }).subcalls;
    assert.deepEqual(v, { calls: 2, inTokens: null, outTokens: null, byModel: [{ model: "a", calls: 2, inTokens: null, outTokens: null }] });
    assert.deepEqual(usageOf([], { prompt: 30, completion: 3, calls: 2 }).subcalls, { calls: 2, inTokens: null, outTokens: null, byModel: [] });
});

test("UPGRADE: a tally stored without its single calls, then one more call: three calls and one record are not a sum", () => {
    const rec = { model: "a", ts: 1, ms: 1, prompt: 10, completion: 1 };
    const v = usageOf([], { prompt: 40, completion: 4, calls: 3, byModel: [{ model: "a", prompt: 40, completion: 4, calls: 3 }], calls_: [rec] }).subcalls;
    assert.deepEqual(v, { calls: 3, inTokens: null, outTokens: null, byModel: [{ model: "a", calls: 3, inTokens: null, outTokens: null }] });
});

test("fetch_url's ask is one of the tools' model calls: it reads text, and it is counted", { timeout: 60000 }, async () => {
    // The fake model answers in order: the step after the fetch goes to the reader's own request, so the survey is the one after.
    const { results } = await runOn("readonly", [{ name: "exec", args: { js: "return 1" } }, () => "return JSON.stringify(ml.current.usage.subcalls ?? null)"],
        { fetches: [{ url: DATA_URL, ask: "how many rows?" }], bodies: { [DATA_URL]: "one row" }, types: { [DATA_URL]: "text/plain" } });
    const sub = JSON.parse(returnedValue(results[0]));
    assert.equal(sub?.calls, 1, JSON.stringify(results));
    assert.deepEqual(sub.byModel.map((m) => m.calls), [1]);
});

// --- against the tool: one loop state, both forms ---

const deps = (turns, over = {}) => {
    let i = 0;
    return {
        callModel: async () => turns[i++] || { content: "" }, runTool: async () => ({ result: "ok" }), approve: async () => true, autoApprove: () => "readonly",
        buildMessages: (task) => [{ role: "system", content: "sys" }, { role: "user", content: task }],
        pushAssistant: (m, msg) => m.push({ role: "assistant", ...msg }), pushToolResult: (m, c, r) => m.push({ role: "tool", tool_call_id: c.id, content: r }),
        pushUser: (m, t) => m.push({ role: "user", content: t }), drainInbox: () => [], ...over,
    };
};

test("usage equals what chat_metadata prints from the same loop state: on the first call, and after a sub-call", async () => {
    const meta = (id, usage) => ({ content: "", tool_calls: [{ id, name: "chat_metadata", arguments: {} }], usage });
    const rec = { model: "eyes", ts: 1, ms: 1, prompt: 7, completion: 2 };
    let sub = { prompt: 0, completion: 0, calls: 0 }, snap;
    const seen = [];
    const d = deps([meta("a", call(100, 10, { evalMs: 500 })), meta("b", call(160, 30, { evalMs: 500 })), { content: "done", usage: call(200, 5) }], { subcallTokens: () => sub });
    d.pushToolResult = (m, c, r) => { m.push({ role: "tool", tool_call_id: c.id, content: r }); seen.push([r, snap({}).usage]); sub = { prompt: 7, completion: 2, calls: 1, byModel: [{ model: "eyes", prompt: 7, completion: 2, calls: 1 }], calls_: [rec] }; };
    await runAgentLoop("t", { tools: [{ name: "chat_metadata", capabilities: ["meta"] }], runHash: "h", contextSink: (f) => { snap = f; } }, d);
    assert.equal(seen.length, 2);
    for (const [text, u] of seen) {
        assert.match(text, new RegExp(`context in use: ~${u.contextTokens} tokens`));
        assert.match(text, new RegExp(`generated this turn: ${u.outTokens} tokens over ${u.calls} model call`));
        assert.match(text, new RegExp(`cumulative tokens this turn: ${u.inTokens} in \\+ ${u.outTokens} out`));
        assert.match(text, new RegExp(`generation rate: ${u.tokensPerSec.toFixed(1)} tok/s`));
    }
    assert.equal("subcalls" in seen[0][1], false);
    assert.deepEqual(seen[1][1].subcalls, { calls: 1, inTokens: 7, outTokens: 2, byModel: [{ model: "eyes", calls: 1, inTokens: 7, outTokens: 2 }] });
});

test("with a call that reported nothing, chat_metadata says the turn's counts are unknown and prints no partial sum", async () => {
    const seen = [], usages = [];
    let snap;
    const turn = (id, usage) => ({ content: "", tool_calls: [{ id, name: "chat_metadata", arguments: {} }], usage });
    const d = deps([turn("a", call(100, 10)), turn("b"), { content: "done", usage: call(200, 5) }]);
    d.pushToolResult = (m, c, r) => { m.push({ role: "tool", tool_call_id: c.id, content: r }); seen.push(r); usages.push(snap({}).usage); };
    await runAgentLoop("t", { tools: [{ name: "chat_metadata", capabilities: ["meta"] }], runHash: "h", contextSink: (f) => { snap = f; } }, d);
    assert.match(seen[0], /generated this turn: 10 tokens over 1 model call /);
    assert.match(seen[1], /tokens this turn: unknown \(2 model calls, not all with a reported count\)/);
    assert.doesNotMatch(seen[1], /generated this turn|cumulative tokens|context in use/, "no figure of an earlier call stands for this one");
    assert.deepEqual([usages[1].inTokens, usages[1].outTokens, usages[1].contextTokens], [null, null, null]);
    // One call alone, silent or with one of its two counts: the line is in the singular, and neither place gives a sum.
    for (const usage of [undefined, { promptTokens: 100 }]) {
        seen.length = usages.length = 0;
        const one = deps([turn("a", usage), { content: "done", usage: call(200, 5) }]);
        one.pushToolResult = d.pushToolResult;
        await runAgentLoop("t", { tools: [{ name: "chat_metadata", capabilities: ["meta"] }], runHash: "h", contextSink: (f) => { snap = f; } }, one);
        assert.match(seen[0], /tokens this turn: unknown \(1 model call, which did not report its counts\)/);
        assert.doesNotMatch(seen[0], /generated this turn|cumulative tokens/);
        assert.deepEqual([usages[0].inTokens, usages[0].outTokens], [null, null]);
    }
});

test("chat_metadata's rate is usage.tokensPerSec: a call with a time and no output count neither lowers it nor prints 0", async () => {
    const turn = (id, usage) => ({ content: "", tool_calls: [{ id, name: "chat_metadata", arguments: {} }], usage });
    const silent = { promptTokens: 200, genMs: 3000 };
    const last = async (turns) => {
        let snap, seen;
        const d = deps([...turns, { content: "done" }]);
        d.pushToolResult = (m, c, r) => { m.push({ role: "tool", tool_call_id: c.id, content: r }); seen = [r, snap({}).usage.tokensPerSec]; };
        await runAgentLoop("t", { tools: [{ name: "chat_metadata", capabilities: ["meta"] }], runHash: "h", contextSink: (f) => { snap = f; } }, d);
        return seen;
    };
    const [text, rate] = await last([turn("a", call(100, 40, { genMs: 1000 })), turn("b", silent)]);
    assert.equal(rate, 40);
    assert.ok(text.includes(`generation rate: ${rate.toFixed(1)} tok/s`), text);
    const [none, noRate] = await last([turn("a", silent)]);
    assert.equal(noRate, null);
    assert.doesNotMatch(none, /generation rate/);
});

test("a call that reported nothing still counts as a call of the turn", async () => {
    let snap;
    await runAgentLoop("t", { tools: [{ name: "exec" }], runHash: "h", contextSink: (f) => { snap = f; } }, deps([{ content: "", tool_calls: [{ id: "c", name: "exec", arguments: { js: "1" } }] }, { content: "done", usage: call(9, 1) }]));
    assert.deepEqual([snap({}).usage.calls, snap({}).usage.inTokens, snap({}).usage.contextTokens], [2, null, 9]);
});

// --- a survey reads it ---

test("a survey reads usage and run.backend, and a write to either throws and changes nothing", async () => {
    const snap = snapshotCurrent({ run: { id: "h", model: "m", backend: "Ollama (native)", step: 1, maxSteps: 5, startedTs: 1 }, messages: [], recorded: [], usage: usageOf([call(100, 10)]), now: 2 });
    const survey = (js) => evalReadonly(js, null, {}, undefined, { realm: "worker", current: snap });
    assert.equal((await survey("return ml.current.usage.contextTokens + ' ' + ml.current.run.backend")).value, "100 Ollama (native)");
    for (const js of ["ml.current.usage.contextTokens = 1; return 1", "ml.current.run.backend = 'x'; return 1", "ml.current.usage = {}; return 1"])
        await assert.rejects(survey(js), (e) => e instanceof TypeError && e.message === CURRENT_READ_ONLY, js);
    assert.equal(snap.usage.contextTokens, 100);
    assert.equal(snap.run.backend, "Ollama (native)");
});
