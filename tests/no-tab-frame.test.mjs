// no-tab-frame.test.mjs — a run with NO tab must never ask the browser about the sentinel tab's frame. Chrome checks
// `webNavigation.getFrame`'s argument SYNCHRONOUSLY: a tab id below 0 (`NO_TAB`, no-tab.ts) throws before any promise
// exists, so `Promise.resolve(getFrame(…)).catch()` does not catch it. Found 2026-12-08 in a real browser: every
// delegated tool call of a run with no tab failed "inside the extension" (sw-run-host.ts `documentOn`), while the
// node:vm suite, whose mock answered asynchronously, passed. tests/helpers.js now refuses as Chrome does.
import { test } from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const PAGE = { url: "chrome-extension://test/sidebar/chat.html" };
const T = { timeout: 30000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
/** Waits until `done()` holds, for at most `cap` macrotasks. */
async function until(done, cap = 4000) { for (let i = 0; i < cap && !done(); i++) await tick(); return done(); }

/**
 * One run started with no tab, the start form's way (`agent.start`, a `detached` target), whose model calls `calls` in
 * order and then says "done".
 * @param {{ name: string, args: object }[]} calls
 * @returns {Promise<{ results: string[] }>} what the model read back for each call
 */
async function noTabRun(calls) {
    const script = [...calls];
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off" },
        openTabs: [{ id: 8, windowId: 3, active: true, url: "https://other.example/doc", title: "Other" }],
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const step = script.shift();
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${Math.random()}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } }] });
        },
    });
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "cmd", id: 900, command: { type: "agent.start", runtime: "local", task: "probe", maxSteps: 6, target: { kind: "detached" } } });
    assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === 900)), "agent.start is answered");
    const answer = port.messages.find((m) => m.type === "result" && m.id === 900).result;
    assert.equal(answer.ok, true, `agent.start with no tab starts: ${JSON.stringify(answer)}`);
    const hash = answer.data.session.hash;
    assert.ok(await until(() => !bg.context.__mlRunStateForTest().controllers.includes(hash)), "the run ends");
    const bodies = bg.calls.filter((c) => c.url.includes("/chat/completions")).map((c) => c.body);
    const last = bodies[bodies.length - 1];
    const results = (last?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
    return { results };
}

// --- the test double refuses the sentinel as the browser does ---

test("the getFrame double throws synchronously for a tab id below 0, as Chrome's argument check does, and answers a real tab", T, async () => {
    const bg = loadBackground({ openTabs: [{ id: 8, windowId: 3, active: true, url: "https://other.example/doc", title: "Other" }] });
    const getFrame = bg.context.chrome.webNavigation.getFrame;
    assert.throws(() => getFrame({ tabId: -1, frameId: 0 }), /tabId': Value must be at least 0/);
    assert.throws(() => Promise.resolve(getFrame({ tabId: -1, frameId: 0 })).catch(() => null), /must be at least 0/, "the idiom's catch is never reached");
    assert.equal((await getFrame({ tabId: 8, frameId: 0 }))?.documentId, "doc-8");
});

// --- a run with no tab: its worker tools answer ---

test("a run with no tab: a worker tool answers, and no call fails inside the extension over the sentinel's frame", T, async () => {
    const { results } = await noTabRun([{ name: "agent_api_docs", args: {} }]);
    assert.equal(results.length, 1);
    assert.doesNotMatch(results[0], /getFrame|failed inside the extension/, results[0]);
});

// --- the state inspector's read of a run with no tab ---

test("a run with no tab: the state inspector's site.levels reads no site and run.env no page, with no error from the sentinel's tabs.get or getFrame", T, async () => {
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off" },
        openTabs: [{ id: 8, windowId: 3, active: true, url: "https://other.example/doc", title: "Other" }],
        onFetch: async (call) => (call.url.endsWith("/api/models") ? jsonResponse({ data: [{ id: "m" }] }) : jsonResponse({ choices: [{ message: { content: "done" } }] })),
    });
    // The double is as strict as the browser for both calls the read could make.
    assert.throws(() => bg.context.chrome.tabs.get(-1), /tabId': Value must be at least 0/);
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "cmd", id: 901, command: { type: "agent.start", runtime: "local", task: "probe", maxSteps: 2, target: { kind: "detached" } } });
    assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === 901)));
    const hash = port.messages.find((m) => m.type === "result" && m.id === 901).result.data.session.hash;
    const dump = await bg.send({ type: "DUMP_RUN_STATE", payload: { run: hash } }, PAGE);
    // The member is declared; a read that holds nothing leaves no entry, and a read that throws leaves one with `error`.
    assert.ok(dump.data.members.some((m) => m.id === "site.levels"), "site.levels is a member");
    const entry = dump.data.entries.find((e) => e.id === "site.levels");
    assert.equal(entry?.error, undefined, `no error: ${entry?.error}`);
    assert.equal(entry, undefined, "no site");
    assert.equal(dump.data.pageError, undefined, `no page is asked, so none is said closed: ${dump.data.pageError}`);
    // run.env (ml.current.env) reads the run's tab as -1 too (sw-current-env.ts `currentEnv`): no page, and no error.
    const env = dump.data.entries.find((e) => e.id === "run.env");
    assert.equal(env?.error, undefined, `no error: ${env?.error}`);
    // Tier 1 (TABLESS_RUN.md, "As built, part 7"): with no tab `page` is null, and every exec route is refused.
    assert.equal(env?.value?.page, null, `no page: ${JSON.stringify(env?.value)}`);
    assert.deepEqual(env?.value?.exec, { readsNeither: "refused", readsCurrent: "refused", readsPointer: "refused" });
});
