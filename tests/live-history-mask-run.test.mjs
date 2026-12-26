// live-history-mask-run.test.mjs — a run of the built worker whose registered secrets change while a request is retried,
// between turns, or while a task's result waits to join the history (docs/spec/SECRET_HANDLES.md, "The scrub as built").
// The check itself is tests/live-history-mask.test.mjs; a list that turns unreadable is tests/registry-unreadable-run.test.mjs.
// guards: src/sw/sw-run-host.ts (drainInbox, callModel), src/sw/sw-scrub.ts (forHistory)

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, streamResponse, loadBackground } = require("./helpers");
const { IDBFactory } = require("fake-indexeddb");

const T = { timeout: 60000 };
const KEY = "ml_secret_registry", VALUE = "Late5ecretValue4420", LIST = [{ name: "LATE", value: VALUE }], MARK = "[REDACTED:LATE]";
const plain = (x) => JSON.parse(JSON.stringify(x));
const until = async (f, ms = 8000) => { for (const t0 = Date.now(); Date.now() - t0 < ms; await new Promise((r) => setTimeout(r, 2))) if (await f()) return true; return false; };
/** A refusal the client asks again after, at once. */
const limited = () => ({ ok: false, status: 429, headers: { get: (k) => (k.toLowerCase() === "retry-after" ? "0" : null) }, text: async () => "slow down", json: async () => ({}) });
/** An answer that calls a tool no one offers, its name and arguments holding the value; or the last answer. */
const calls = () => ({ content: null, tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "no_such_tool", arguments: JSON.stringify({ q: VALUE }) } }] });
const whole = (message) => jsonResponse({ choices: [{ message }] });
const streamed = (delta) => streamResponse([`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`, "data: [DONE]\n\n"]);

/** The worker with one tab; `answer(n, bg)` is the model's nth answer. */
function worker(answer) {
    const bodies = [];
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off" },
        local: { [KEY]: [] }, indexedDB: new IDBFactory(),
        openTabs: [{ id: 7, windowId: 3, active: true, url: "https://site.example/page", title: "Site" }],
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({ data: [{ id: "m" }] });
            bodies.push(plain(call.body));
            return await answer(bodies.length, bg);
        },
        onTabMessage: async (_t, msg) => (msg.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined),
    });
    bg.commit?.(7, { documentId: "doc-7", url: "https://site.example/page" });
    const start = async (more = {}) => (await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 5, ...more })).hash;
    const events = () => bg.tabMessages.filter(([, m]) => m?.type === "ML_DEBUG_TO_PAGE").map(([, m]) => plain(m.event));
    const ended = (n) => until(() => events().filter((e) => e.kind === "agent-result").length >= n);
    const masked = async () => plain(await bg.context.__mlRunLog.all()).filter((e) => e.kind === "history-masked").map((e) => e.detail);
    return { bg, bodies, start, events, ended, masked };
}
/** Registers the value and gives the worker time to take the changed list in; each row's control says that it did. */
const register = async (bg) => { bg.setLocal({ [KEY]: LIST }); await new Promise((r) => setTimeout(r, 50)); };

// --- a request sent again after the list changed ---

test("a streamed request sent again after a refusal is masked under the list as it is then", T, async () => {
    const w = worker(async (n, bg) => {
        if (n === 1) return streamed(calls());
        if (n === 2) { await register(bg); return limited(); }
        return streamed({ content: "done" });
    });
    await w.start({ stream: true });
    assert.ok(await w.ended(1));
    assert.equal(w.bodies.length, 3);
    assert.ok(w.bodies.every((b) => b.stream === true), "control: the streamed path");
    assert.deepEqual(w.bodies[2].messages.length, w.bodies[1].messages.length, "control: the same step, asked again");
    assert.ok(!JSON.stringify(w.bodies[2]).includes(VALUE));
    assert.ok(JSON.stringify(w.bodies[2]).includes(MARK));
});

// --- what joins the history while the run goes on ---

test("a task's result is masked when it joins the history, in the request and in the transcript", T, async () => {
    let task;
    const w = worker(async (n, bg) => {
        if (n === 1) {
            const run = bg.context.__mlRunStateForTest().controllers[0];
            task = bg.context.__mlDetachTaskForTest(run, "ml.sh");
            task.finish({ text: `got ${VALUE}` });
            assert.ok(await until(() => JSON.stringify(bg.sessionStore).includes(`got ${VALUE}`)), "control: the task ended with its text");
            await register(bg);
            return limited();
        }
        return whole(n === 2 ? calls() : { content: "done" });
    });
    await w.start();
    assert.ok(await w.ended(1));
    const said = w.bodies.at(-1).messages.filter((m) => String(m.content).startsWith(`[task ${task.id} `));
    assert.equal(said.length, 1, "control: the result reached the model");
    assert.ok(said[0].content.includes(`got ${MARK}`), said[0].content);
    const drawn = w.events().filter((e) => JSON.stringify(e).includes(`[task ${task.id} done after`));
    assert.ok(drawn.length, "control: the transcript draws it");
    assert.ok(!JSON.stringify(drawn).includes(VALUE));
});

// --- the record ---

test("a resumed run's record names the step as the transcript does, counted on from its stored turns", T, async () => {
    const w = worker(async (n) => whole(n === 1 || n === 3 ? calls() : { content: "done" }));
    const hash = await w.start();
    assert.ok(await w.ended(1));
    assert.deepEqual(await w.masked(), [], "control: nothing to mask yet");
    await register(w.bg);
    const before = w.events().length;
    await w.bg.context.__mlUserRunActionForTest(hash, "send", { text: "go on", surface: "hud" });
    assert.ok(await w.ended(2));
    assert.equal(w.bodies.length, 4);
    const drawn = w.events().slice(before).filter((e) => e.kind === "agent-step" && e.tool === "no_such_tool").map((e) => e.step);
    assert.ok(drawn.length && drawn.every((s) => s === 2), `control: the second turn's first step is the run's second (${drawn})`);
    assert.deepEqual((await w.masked()).map((d) => d.step), [2]);
});
