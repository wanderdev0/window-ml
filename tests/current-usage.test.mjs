// current-usage.test.mjs — `ml.current.usage` (src/agent/current-usage.ts): what a run's model calls cost, as data. Every
// figure is true or null: a call that reported nothing makes a sum null, never smaller.
import { test } from "node:test";
import assert from "node:assert/strict";

const { usageOf } = await import("../src/agent/current-usage.ts");
const { runAgentLoop } = await import("../src/agent/agent-loop.ts");
const { snapshotCurrent } = await import("../src/agent/current-context.ts");
const { evalReadonly } = await import("../src/readonly-exec.ts");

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

// --- vision sub-calls ---

test("usage.vision: absent when none ran; a model's row whose calls reported nothing is null, and so is the total", () => {
    assert.equal("vision" in usageOf([call(1, 1)]), false);
    assert.equal("vision" in usageOf([call(1, 1)], { prompt: 0, completion: 0, calls: 0 }), false);
    const rec = (model, prompt, completion) => ({ model, ts: 1, ms: 1, prompt, completion });
    const known = usageOf([], { prompt: 30, completion: 3, calls: 2, byModel: [{ model: "a", prompt: 30, completion: 3, calls: 2 }], calls_: [rec("a", 10, 1), rec("a", 20, 2)] }).vision;
    assert.deepEqual(known, { calls: 2, inTokens: 30, outTokens: 3, byModel: [{ model: "a", calls: 2, inTokens: 30, outTokens: 3 }] });
    const part = usageOf([], { prompt: 30, completion: 3, calls: 2, byModel: [{ model: "a", prompt: 30, completion: 3, calls: 1 }, { model: "b", prompt: 0, completion: 0, calls: 1 }], calls_: [rec("a", 30, 3), rec("b", 0, 0)] }).vision;
    assert.deepEqual(part, { calls: 2, inTokens: null, outTokens: null, byModel: [{ model: "a", calls: 1, inTokens: 30, outTokens: 3 }, { model: "b", calls: 1, inTokens: null, outTokens: null }] });
});

test("UPGRADE: a tally stored without its single calls cannot say each one reported, so its tokens are null and its count stands", () => {
    const v = usageOf([], { prompt: 30, completion: 3, calls: 2, byModel: [{ model: "a", prompt: 30, completion: 3, calls: 2 }] }).vision;
    assert.deepEqual(v, { calls: 2, inTokens: null, outTokens: null, byModel: [{ model: "a", calls: 2, inTokens: null, outTokens: null }] });
    assert.deepEqual(usageOf([], { prompt: 30, completion: 3, calls: 2 }).vision, { calls: 2, inTokens: null, outTokens: null, byModel: [] });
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
    assert.equal("vision" in seen[0][1], false);
    assert.deepEqual(seen[1][1].vision, { calls: 1, inTokens: 7, outTokens: 2, byModel: [{ model: "eyes", calls: 1, inTokens: 7, outTokens: 2 }] });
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

test("a call that reported nothing still counts as a call of the turn", async () => {
    let snap;
    await runAgentLoop("t", { tools: [{ name: "exec" }], runHash: "h", contextSink: (f) => { snap = f; } }, deps([{ content: "", tool_calls: [{ id: "c", name: "exec", arguments: { js: "1" } }] }, { content: "done", usage: call(9, 1) }]));
    assert.deepEqual([snap({}).usage.calls, snap({}).usage.inTokens, snap({}).usage.contextTokens], [2, null, 9]);
});

// --- a survey reads it ---

test("a survey reads usage and run.backend as its own copy, and writing it changes nothing the next read sees", async () => {
    const snap = snapshotCurrent({ run: { id: "h", model: "m", backend: "Ollama (native)", step: 1, maxSteps: 5, startedTs: 1 }, messages: [], recorded: [], usage: usageOf([call(100, 10)]), now: 2 });
    const survey = (js) => evalReadonly(js, null, {}, undefined, { realm: "worker", current: snap });
    assert.equal((await survey("return ml.current.usage.contextTokens + ' ' + ml.current.run.backend")).value, "100 Ollama (native)");
    await survey("ml.current.usage.contextTokens = 1; return 1");
    assert.equal(snap.usage.contextTokens, 100);
});
