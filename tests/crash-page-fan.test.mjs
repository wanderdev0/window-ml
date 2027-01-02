// crash-page-fan.test.mjs — what a PAGE-started run's turn a crash ended leaves on the surfaces: the worker fans the agent-result its dead caller cannot, once, on every latched crash (#2527).
import { test } from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";
import { CRASH_SUMMARY, SITE_URL, OTHER_URL, until } from "./crash-run-harness.mjs";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, runIdOf } = require("./helpers");

const T = { timeout: 30_000 };
const GONE = "A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received";
const tools = [{ name: "findByText", description: "find", parameters: { type: "object", properties: { text: { type: "string" } } }, requiresApproval: false, capabilities: [] }];
const find = { name: "findByText", args: { text: "x" } };

/**
 * A real bundle with tabs 7 and 8 (and 9 for a replace), model steps played from `script`, and every page tool call
 * handed to `onTool(tab, n, ctl)`: it may throw GONE after `ctl.crash(tab)`, as a renderer crash shows, or hold the call.
 * `ctl.gone` makes tabs.get throw (a closed tab); `ctl.unflip(tab)` makes a tab read complete again.
 */
function setup({ script = [], onTool = () => ({ result: "ran" }), siteGate = false, local } = {}) {
    const crashed = new Set(), gone = new Set(), reads = new Map();
    let n = 0;
    const ctl = { crash: (t) => crashed.add(t), unflip: (t) => crashed.delete(t), flipAfter: (t, k) => reads.set(t, k), gone: (t) => gone.add(t), crashed };
    const bg = loadBackground({
        ...(siteGate ? { siteGate, local } : {}),
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "devtools" },
        openTabs: [
            { id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" },
            { id: 8, windowId: 3, active: false, url: OTHER_URL, title: "Other" },
        ],
        onTabsGet: (id, answer) => {
            if (gone.has(id)) throw new Error(`No tab with id: ${id}.`);
            if (reads.has(id)) { const k = reads.get(id); if (k <= 0) crashed.delete(id); else reads.set(id, k - 1); }
            if (crashed.has(id) && answer) { answer.status = "unloaded"; answer.discarded = false; }
        },
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const step = script.shift();
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: step.map((c, i) => ({ id: `c${Math.random()}-${i}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })) } }] });
        },
        onTabMessage: async (t, msg) => {
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish || msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            if (crashed.has(t)) throw new Error(GONE);
            if (msg.payload.name !== "findByText") return { result: `ran on ${t}` };
            return onTool(t, ++n, ctl);
        },
    });
    bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    bg.commit?.(8, { documentId: "doc-8", url: OTHER_URL });
    return { bg, script, ctl };
}

/** Starts a page-started run on `tab` (what a page script's ml.agent does), and the promise of its START_RUN answer. */
function startPage(r, runId, tab, surface) {
    const url = tab === 8 ? OTHER_URL : SITE_URL;   // the page's own url, or the run reads as having navigated
    const page = { tab: { id: tab, url }, url, origin: new URL(url).origin, frameId: 0 };
    return r.bg.send({ type: "START_RUN", payload: { runId, task: "probe", systemPrompt: "S", tools, model: "m", think: null, maxSteps: 4, surface, autoApproveReadonly: false } }, page);
}

/** A DevTools panel port on `tabId`: the agent-result events it was sent for `runId`. */
function panel(bg, tabId, runId) {
    const port = bg.connect("ml-devtools");
    port.send({ type: "ml-devtools-init", tabId });
    const results = () => port.messages.map((m) => m?.__mlDebug).filter((e) => e?.kind === "agent-result" && e.id === runId);
    return { port, results };
}

/** The session index row for `hash`, as a chat page's session port last heard it. */
function sessions(bg) {
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    port.send({ type: "sessions" });
    return (hash) => {
        for (let i = port.messages.length - 1; i >= 0; i--) {
            const u = port.messages[i]?.type === "index" ? port.messages[i].update : null;
            if (u?.type === "upsert" && u.session.id.hash === hash) return u.session;
            if (u?.type === "snapshot") { const s = u.sessions.find((x) => x.id.hash === hash); if (s) return s; }
        }
        return undefined;
    };
}

const settled = (bg, id) => () => !bg.context.__mlRunStateForTest().controllers.includes(id);
/** The agent-result events the page UI of `tab` was sent for `runId`. */
const pageResults = (bg, tab, runId) => bg.tabMessages.filter(([t, m]) => t === tab && m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === runId).map(([, m]) => m.event);
const idle = async () => { for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, 0)); };

// --- a crash ends a page-started run's turn: the worker fans the result its dead caller cannot ---

test("a devtools run a page started whose tab crashes under its tool call gets exactly one agent-result on the panel, with the crash summary, and its index row is not running", T, async () => {
    const r = setup({ script: [[find]], onTool: (t, n, ctl) => { ctl.crash(t); throw new Error(GONE); } });
    const p = panel(r.bg, 7, runIdOf("pr1")), row = sessions(r.bg);
    const res = await startPage(r, runIdOf("pr1"), 7, "devtools");
    assert.ok(await until(settled(r.bg, runIdOf("pr1"))), "the turn ends");
    assert.ok(JSON.stringify(res).includes(CRASH_SUMMARY), "the turn ends as a crash");
    await idle();
    assert.equal(p.results().length, 1);
    assert.equal(p.results()[0].summary, CRASH_SUMMARY);
    assert.ok(await until(() => row(runIdOf("pr1")) && row(runIdOf("pr1")).status !== "running"), "the row leaves running");
});

test("a devtools run whose page call does not crash is fanned no agent-result by the worker", T, async () => {
    const r = setup({ script: [[find]] });
    const p = panel(r.bg, 7, runIdOf("pr2"));
    await startPage(r, runIdOf("pr2"), 7, "devtools");
    assert.ok(await until(settled(r.bg, runIdOf("pr2"))), "the turn ends");
    await idle();
    assert.equal(p.results().length, 0, "the page-side caller emits it, which this harness does not play");
});

test("an overlay run whose tab crashes gets exactly one agent-result in the messages to its tab", T, async () => {
    const r = setup({ script: [[find]], onTool: (t, n, ctl) => { ctl.crash(t); throw new Error(GONE); } });
    const res = await startPage(r, runIdOf("pr3"), 7, "overlay");
    assert.ok(await until(settled(r.bg, runIdOf("pr3"))), "the turn ends");
    assert.ok(JSON.stringify(res).includes(CRASH_SUMMARY), "the turn ends as a crash");
    await idle();
    const got = pageResults(r.bg, 7, runIdOf("pr3"));
    assert.equal(got.length, 1);
    assert.equal(got[0].summary, CRASH_SUMMARY);
});

// --- a caller that is still there emits its own result ---

test("a tab that read unloaded at the send but reads complete again at the turn's end still gets the worker's one agent-result: no liveness probe decides it", T, async () => {
    const r = setup({ script: [[find]], onTool: (t, n, ctl) => { ctl.crash(t); ctl.flipAfter(t, 1); throw new Error(GONE); } });
    const p = panel(r.bg, 7, runIdOf("pr4"));
    const res = await startPage(r, runIdOf("pr4"), 7, "devtools");
    assert.ok(await until(settled(r.bg, runIdOf("pr4"))), "the turn ends");
    assert.ok(JSON.stringify(res).includes(CRASH_SUMMARY), "the turn still ends as a crash");
    await idle();
    // A caller alive after all sends its own copy too; each surface admits one of the two (result-key.ts).
    assert.equal(p.results().length, 1);
});

// --- which tab and which run ---

test("a tab replaced during the turn and then crashed under its next call gets exactly one agent-result on a panel on the new tab", T, async () => {
    let release;
    const hold = new Promise((res) => { release = res; });
    let first = true;
    const r = setup({
        script: [[find], [find]],
        onTool: async (t, n, ctl) => {
            if (first) { first = false; await hold; return { result: "ran" }; }
            ctl.crash(t); throw new Error(GONE);
        },
    });
    const p9 = panel(r.bg, 9, runIdOf("pr5"));
    const res = startPage(r, runIdOf("pr5"), 7, "devtools");
    assert.ok(await until(() => !first), "the first page call is out");
    r.bg.replaceTab(7, 9);
    release();
    const answer = await res;
    assert.ok(await until(settled(r.bg, runIdOf("pr5"))), "the turn ends");
    assert.ok(JSON.stringify(answer).includes(CRASH_SUMMARY), "the turn ends as a crash");
    await idle();
    assert.equal(p9.results().length, 1);
});

test("a crash of one tab's run fans nothing to another tab's run: tab 8's panel hears no agent-result, tab 7's hears one", T, async () => {
    let held8;
    const hold8 = new Promise((res) => { held8 = res; });
    const r = setup({
        script: [[find], [find]],
        onTool: async (t, n, ctl) => {
            if (t === 8) { await hold8; return { result: "ran" }; }
            ctl.crash(t); throw new Error(GONE);
        },
    });
    const p7 = panel(r.bg, 7, runIdOf("pr6a")), p8 = panel(r.bg, 8, runIdOf("pr6b"));
    const a = startPage(r, runIdOf("pr6a"), 7, "devtools");
    await a;
    assert.ok(await until(settled(r.bg, runIdOf("pr6a"))), "tab 7's turn ends");
    const b = startPage(r, runIdOf("pr6b"), 8, "devtools");
    held8();
    await b;
    assert.ok(await until(settled(r.bg, runIdOf("pr6b"))), "tab 8's turn ends");
    await idle();
    assert.equal(p7.results().length, 1);
    assert.equal(p8.results().length, 0);
});

// --- out of scope today: a tab that is closed is not a crash ---

test("a tab closed when the send fails does not end the turn as a crash: the run takes the navigation path and the worker fans its ordinary result (today's behaviour)", T, async () => {
    const r = setup({ script: [[find]], onTool: (t, n, ctl) => { ctl.gone(t); throw new Error(GONE); } });
    const p = panel(r.bg, 7, runIdOf("pr7"));
    const res = await startPage(r, runIdOf("pr7"), 7, "devtools");
    assert.ok(await until(settled(r.bg, runIdOf("pr7"))), "the turn ends");
    assert.ok(!JSON.stringify(res).includes(CRASH_SUMMARY), "not a crash");
    await idle();
    assert.deepEqual(p.results().map((e) => e.summary), ["done"]);
});

// --- a run the worker holds ---

test("a page run handed to the worker by a navigation onto a site that may not use window.ml, then crashed, gets exactly one agent-result", T, async () => {
    let release, first = true;
    const hold = new Promise((res) => { release = res; });
    const r = setup({
        script: [[find], [find]], siteGate: true, local: { ml_site_always: [new URL(SITE_URL).origin] },
        onTool: async (t, n, ctl) => {
            if (first) { first = false; await hold; return { result: "ran" }; }
            ctl.crash(t); throw new Error(GONE);
        },
    });
    const p = panel(r.bg, 7, runIdOf("pr8"));
    const res = startPage(r, runIdOf("pr8"), 7, "devtools");
    assert.ok(await until(() => !first), "the first page call is out");
    r.bg.commit(7, { documentId: "doc-7b", url: "https://elsewhere.example/landing" });
    release();
    const answer = await res;
    assert.ok(await until(settled(r.bg, runIdOf("pr8"))), "the turn ends");
    assert.match(JSON.stringify(answer), /handed to the extension/, "the page that lost the run is told so");
    await idle();
    const got = p.results();
    assert.equal(got.length, 1, "the worker's copy is the only one: the worker already fanned for a run it holds, and the crash adds no second");
    assert.equal(got[0].summary, CRASH_SUMMARY);
    assert.equal(got[0].steps, 2, "the crash came under the second call, after the hand-over");
});

// --- a reload between the crash and the emit ---

test("an overlay run whose tab reads complete again after the crash (a reload) still gets exactly one agent-result in its tab's messages", T, async () => {
    const r = setup({ script: [[find]], onTool: (t, n, ctl) => { ctl.crash(t); ctl.flipAfter(t, 1); throw new Error(GONE); } });
    const res = await startPage(r, runIdOf("pr9"), 7, "overlay");
    assert.ok(await until(settled(r.bg, runIdOf("pr9"))), "the turn ends");
    assert.ok(JSON.stringify(res).includes(CRASH_SUMMARY), "the turn still ends as a crash");
    await idle();
    const got = pageResults(r.bg, 7, runIdOf("pr9"));
    assert.equal(got.length, 1);
    assert.equal(got[0].summary, CRASH_SUMMARY);
});

// --- a turn that throws after its crash was latched: the worker's copy is the page's, scrubbed ---

test("a turn that throws after a latched crash, with the server address in its error, fans one agent-result that carries none of it, and the panel admits one of it and the page's own copy", T, async () => {
    const SERVER = "http://host/api/chat/completions";
    const r = setup({ script: [[find]], onTool: (t, n, ctl) => { ctl.crash(t); throw new Error(GONE); } });
    // A double, in the test's own chrome: the worker's first result to the tab throws as it is sent, so the turn reaches
    // its failure path with the crash still latched. The real sendMessage is async; this one throws before it returns.
    const send = r.bg.context.chrome.tabs.sendMessage;
    let armed = true;
    r.bg.context.chrome.tabs.sendMessage = (tab, msg, opts) => {
        if (armed && msg?.type === "ML_DEBUG_TO_PAGE" && msg.event?.kind === "agent-result") { armed = false; throw new Error(`fetch to ${SERVER} failed`); }
        return send(tab, msg, opts);
    };
    const p = panel(r.bg, 7, runIdOf("pr-throw"));
    const res = await startPage(r, runIdOf("pr-throw"), 7, "devtools");
    assert.ok(await until(settled(r.bg, runIdOf("pr-throw"))), "the turn ends");
    assert.equal(armed, false, "the double fired");
    assert.ok(res.error, "the turn failed");
    await idle();
    const failed = p.results().filter((e) => e.error);
    assert.equal(failed.length, 1, "the worker fanned the failure once");
    assert.ok(!JSON.stringify(failed[0]).includes("host/api"), `the fanned copy names no server: ${failed[0].error}`);
    assert.ok(!JSON.stringify(res).includes("host/api"), "nor does the page's answer");
    // The page's own copy, as ml-agent-run.ts builds it from the rejection it was answered with.
    const { onDebug } = await import("../src/sidebar/debug-reducer.ts");
    const { sessionMap } = await import("../src/sidebar/store.ts");
    sessionMap.clear();
    const own = { kind: "agent-result", id: runIdOf("pr-throw"), ts: failed[0].ts + 5, save: false, session: { hash: runIdOf("pr-throw"), turn: 0 }, summary: "", steps: 0, hitCap: false, error: res.error };
    onDebug({ kind: "agent", id: runIdOf("pr-throw"), ts: 1, save: false, session: { hash: runIdOf("pr-throw"), turn: 0 }, task: "probe", model: "m", maxSteps: 4, config: null });
    onDebug(failed[0]);
    onDebug(own);
    assert.equal(sessionMap.get(runIdOf("pr-throw"))?.answers?.length, 1, "one of the two copies is shown");
});
