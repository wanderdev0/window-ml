// stopped-call-writes.test.mjs — a call that was stopped writes nothing after its stop, on a run a page started.

// Stop ends a turn at once and does not wait for the call that is running (agent-loop.ts `orStopped`), so a call can go
// on after it. Each row holds a call at one place, stops its run, lets the call on, and asks what a later call, another
// run on the tab or a script of the page then finds. The built worker in node:vm (tests/helpers.js `loadBackground`).
// The rows of a run the worker built are in stopped-call-runs.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { READOPT_TIMEOUT_MS } from "../src/sw/nav-barrier.ts";

const { loadBackground, jsonResponse, runIdOf } = createRequire(import.meta.url)("./helpers");
const R1 = runIdOf("r1"), R2 = runIdOf("r2");

const T = { timeout: 60000 };
const ORIGIN = "https://site.example", U = `${ORIGIN}/page`, V = `${ORIGIN}/next`, NAMED = "https://named.example/data.txt";
const SHEET = "https://docs.google.com/spreadsheets/d/SHEETabc123/export?format=csv&gid=0";
const CODE = `import js\nt = await ml.table("https://docs.google.com/spreadsheets/d/SHEETabc123/edit#gid=0")\nprint('named')`;
const GONE = "A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 15000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error(`timed out waiting: ${what}`); await sleep(2); } };
const page = (url = U, documentId = "doc-7") => ({ tab: { id: 7, url }, url, origin: ORIGIN, frameId: 0, documentId });
const tool = (name, more = {}) => ({ name, description: name, parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [], ...more });
const refused = (answer) => /^Refused/.test(answer?.error ?? "");

/**
 * A worker whose tab 7 holds an approved page, for runs that page starts. Every approval card is approved.
 * @param calls the model's one tool call by task name: `{ name, args }`, asked for once `wait` is over when it has one
 * @param onPage `(payload, world)`: what the page answers a call that runs there
 * @returns the worker, the run events and model requests it saw, and `start` / `stop` / `live` / `end`
 */
function pageWorld(calls, onPage) {
    const asked = {}, w = { events: [], bodies: [] };
    const bg = w.bg = loadBackground({
        config: { chatUrl: "http://llm.test/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        siteGate: true, siteAgents: null, session: {}, openTabs: [{ id: 7, url: U, title: "Site" }],
        local: { ml_site_schema: 2, ml_site_always: [ORIGIN], ml_site_agents: { [ORIGIN]: "always" } },
        onFetch: async (c) => {
            if (c.url.includes("docs.google.com")) return new Response("a,b\n1,2\n", { status: 200, headers: { "content-type": "text/csv" } });
            if (c.url === NAMED) return new Response("named text", { status: 200, headers: { "content-type": "text/plain" } });
            if (!c.url.includes("/chat/completions")) return new Response(JSON.stringify({ result: "server ran", data: [{ id: "m" }] }), { status: 200, headers: { "content-type": "application/json" } });
            const id = /task (\w+)/.exec(JSON.stringify(c.body.messages.filter((m) => m.role === "user").at(-1)))?.[1];
            const n = asked[id] = (asked[id] ?? 0) + 1, call = calls[id];
            w.bodies.push({ id, messages: c.body.messages });
            if (n === 1) await call?.wait;
            return jsonResponse({ choices: [{ message: n === 1 && call ? { content: null, tool_calls: [{ id: `${id}0`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] } : { content: "done" } }] });
        },
        onPyRun: async (m) => m.type === "PY_RUN" ? { ok: true, value: "cell ran", stdout: "" } : { ok: true, prewarm: "started" },
        onTabMessage: async (_t, m) => {
            if (m.type === "ML_DEBUG_TO_PAGE") {
                w.events.push(m.event);
                if (m.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: m.event.id, seq: m.event.seq, decision: true } }, page());
                return undefined;
            }
            const p = m.payload;
            if (m.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (p.finish || p.renderOnly || p.precheck || p.readonlyTry || !p.name) return {};
            return await onPage(p, w);
        },
    });
    w.start = (runId, task, tools, more = {}) => void bg.send({ type: "START_RUN", payload: { runId, task: `task ${task}`, systemPrompt: "S", tools, model: "m", think: null, maxSteps: 4, autoApprovePython: false, autoApproveReadonly: false, surface: "off", ...more } }, page());
    w.crossPage = (task, tools) => ({ crossPage: true, rebuild: { task, tools: [], toolNames: tools.map((t) => t.name) } });
    w.stop = (runId) => void bg.send({ type: "CANCEL_RUN", payload: { runId } }, page());
    w.live = (runId) => bg.context.__mlRunStateForTest().controllers.includes(runId);
    w.end = () => bg.context.__mlCancelAllRunsForTest();
    /** The last tool result the model of `id`'s turn read. */
    w.read = (id) => w.bodies.filter((b) => b.id === id).at(-1)?.messages.filter((m) => m.role === "tool").at(-1)?.content;
    return w;
}
/** Calls `at(stack)` whenever the worker asks which document a tab holds; it waits for what `at` returns. */
function watchDocument(bg, at) {
    const nav = bg.context.chrome.webNavigation, getFrame = nav.getFrame;
    nav.getFrame = async (...x) => { await at(String(new Error().stack)); return getFrame.apply(nav, x); };
}
const gate = () => { let open; const wait = new Promise((r) => { open = r; }); return { open, wait }; };

// --- what a call was given, asked for by the page or by another run after the stop ---

const GIVEN = {
    python: { tools: [tool("python_exec", { requiresApproval: true })], name: "python_exec", args: { code: CODE, tables: { s: SHEET } },
        asks: [{ type: "FETCH_SHEET", payload: { url: SHEET } }, { type: "PYTHON_EXEC", payload: { code: CODE } }] },
    server: { tools: [tool("find_docs", { requiresApproval: true, remote: { via: "openwebui", toolId: "srv1", fn: "search" } })], name: "find_docs", args: { q: "x" },
        asks: [{ type: "SERVER_TOOL_EXEC", payload: { toolId: "srv1", name: "search", args: { q: "x" } } }] },
};
/**
 * A run whose approved call is held, stopped and let on.
 * @param held "before": held before it is given anything; "after": held once it was given it
 * @param by "page": a script of the page asks for what the call was given; "run": the page asks while another run's script runs there
 * @returns the answers, and `during`: the same asks while the call was live and held (only for "after")
 */
async function given(kind, held, by) {
    const K = GIVEN[kind], first = gate(), second = gate();
    let stage = "", answers;
    const asks = async () => { const out = []; for (const m of K.asks) out.push(await w.bg.send(m, page())); return out; };
    const w = pageWorld({ one: K, two: { name: "exec", args: { js: "document.body.remove()" } } }, async (p) => {
        if (p.runId === R2) answers = await asks();
        return { result: "ok" };
    });
    w.bg.context.__mlStartAskTimeoutMsForTest = 3000;
    watchDocument(w.bg, async (st) => {
        if (!w.events.some((e) => e?.awaitingApproval)) return;
        if (held === "before" && !stage && st.includes("handOverSettled") && st.includes("againIfHandedOver") && !st.includes("sendTool")) { stage = "before"; await first.wait; }
        else if (held === "after" && !stage && st.includes("documentOn")) { stage = "after"; await second.wait; }
        else if (stage === "on" && st.includes("documentOn")) { stage = "went on"; await second.wait; }
    });
    try {
        w.start(R1, "one", K.tools);
        await until(() => stage === held, "the call is held");
        const during = held === "after" ? await asks() : [];
        w.stop(R1);
        await until(() => !w.live(R1), "the turn ended");
        if (held === "before") { stage = "on"; first.open(); await sleep(150); }
        if (by === "run") { stage = "over"; w.start(R2, "two", [tool("exec", { requiresApproval: true })]); await until(() => answers, "the other run's script ran"); }
        else answers = await asks();
        return { during, answers };
    } finally { first.open(); second.open(); await w.end(); }
}
for (const kind of Object.keys(GIVEN)) for (const by of ["page", "run"]) {
    test(`a stopped ${kind} call's grants end at its stop, asked for by ${by === "page" ? "the page" : "another run on the tab"}`, T, async () => {
        const { during, answers } = await given(kind, "after", by);
        assert.ok(during.length && !during.some(refused), `control: the live call's grants answer: ${JSON.stringify(during)}`);
        assert.deepEqual(answers.map(refused), answers.map(() => true), JSON.stringify(answers));
    });
    test(`a ${kind} call stopped before it was given anything is given nothing, asked for by ${by === "page" ? "the page" : "another run on the tab"}`, T, async () => {
        const { answers } = await given(kind, "before", by);
        assert.deepEqual(answers.map(refused), answers.map(() => true), JSON.stringify(answers));
    });
}

// --- the end of a call, by every path ---

const SCRIPT = { name: "exec", args: { js: `document.body.remove(); await ml.fetch(${JSON.stringify(NAMED)})` } };
/** One approved script that names a URL, ended by `how(finish, world)`; counts the stop listeners its call left behind. */
async function endOfCall(how) {
    let finish, out = false, added = 0, removed = 0;
    const answer = new Promise((res, rej) => { finish = { res, rej }; }); answer.catch(() => {});
    const w = pageWorld({ one: SCRIPT }, async () => { out = true; return await answer; });
    const proto = w.bg.context.AbortSignal?.prototype ?? AbortSignal.prototype, { addEventListener: on, removeEventListener: off } = proto, mine = new Set();
    proto.addEventListener = function (type, fn, ...r) { if (type === "abort" && /dropCallGrants/.test(String(fn))) { mine.add(fn); added++; } return on.call(this, type, fn, ...r); };
    proto.removeEventListener = function (type, fn, ...r) { if (mine.has(fn)) removed++; return off.call(this, type, fn, ...r); };
    const probe = () => w.bg.send({ type: "FETCH_URL", payload: { url: NAMED } }, page());
    try {
        w.start(R1, "one", [tool("exec", { requiresApproval: true })]);
        await until(() => out, "the page runs the script");
        const during = await probe();
        how(finish, w);
        await until(() => !w.live(R1), "the turn ended"); await sleep(50);
        return { during, after: await probe(), added, removed, read: w.read("one") };
    } finally { finish.res({ result: "x" }); await w.end(); Object.assign(proto, { addEventListener: on, removeEventListener: off }); }
}
const ENDS = {
    "answered": ({ res }) => res({ result: "ran" }),
    "failed in the page": ({ rej }) => rej(new Error("no such frame")),
    "stopped, then answered": ({ res }, w) => { w.stop(R1); setTimeout(() => res({ result: "ran" }), 30); },
    "stopped in the tick it answered": ({ res }, w) => { res({ result: "ran" }); w.stop(R1); },
    "answered in the tick it was stopped": ({ res }, w) => { w.stop(R1); res({ result: "ran" }); },
};
for (const [name, how] of Object.entries(ENDS)) test(`the grant a call was given is dropped when it is over, and its stop listener with it: ${name}`, T, async () => {
    const { during, after, added, removed } = await endOfCall(how);
    assert.ok(!refused(during) && during.data, `control: the live script reads the URL it named: ${JSON.stringify(during)}`);
    assert.ok(refused(after), JSON.stringify(after));
    assert.equal(added, 1, "control: the call listens for its stop once");
    assert.equal(removed, 1);
});

// --- what the next page tells the run ---

/** A run whose call is held in the page and ended or stopped, and another run whose navigate loads the next page. */
async function nextPage(stop) {
    let fail, end, out = false;
    const held = new Promise((r, j) => { end = r; fail = j; }); held.catch(() => {});
    const w = pageWorld({ one: { name: "scroll", args: {} }, two: { name: "navigate", args: { url: V } } }, async (p) => {
        if (p.runId === R1) { out = true; return await held; }
        if (p.name !== "navigate") return { result: "ok" };
        setTimeout(() => {
            w.bg.commit(7, { documentId: "doc-8", url: V });
            void w.bg.send({ type: "RUN_READOPTED", payload: { pageInfo: "TITLE of the next page" } }, page(V, "doc-8"));
            if (stop) fail(new Error(GONE));
        }, 20);
        return { result: "Navigating" };
    });
    try {
        w.bg.commit(7, { documentId: "doc-7", url: U });
        w.start(R1, "one", [tool("scroll")], w.crossPage("one", [tool("scroll")]));
        await until(() => out, "the first call is in the page");
        if (stop) w.stop(R1); else end({ result: "ok" });
        await until(() => !w.live(R1), "the first run ended");
        w.start(R2, "two", [tool("navigate")], w.crossPage("two", [tool("navigate")]));
        await until(() => w.bodies.filter((b) => b.id === "two").length >= 2, "the navigate was answered", 30000);
        return w.read("two");
    } finally { end({ result: "x" }); await w.end(); }
}
test("control: the first call ended, and the next run's navigate reads the page it loaded", T, async () => { assert.match(await nextPage(false), /TITLE of the next page/); });
test("a stopped call leaves the next page's text to the call it is for", T, async () => { assert.match(await nextPage(true), /TITLE of the next page/); });

/** Two runs on the tab; the first is stopped `ticks` microtasks after the page went away under its call. The order of the stop and of a wait for the next page, and whether the other's next call reaches the page (`reach`). */
async function reachAfterStop(ticks, reach) {
    let fail, out = false, reached = false; const later = gate();
    const held = new Promise((_r, j) => { fail = j; }); held.catch(() => {});
    let onAbort = () => {};
    const w = pageWorld({ one: { name: "scroll", args: {} }, two: { name: "look", args: {}, wait: later.wait } }, async (p) => { if (p.runId === R1) { out = true; return await held; } reached = true; return { result: "ok" }; });
    try {
        w.bg.commit(7, { documentId: "doc-7", url: U });
        w.start(R2, "two", [tool("look")], w.crossPage("two", [tool("look")]));
        await until(() => w.bodies.length === 1, "the other run asked its model");
        w.bg.context.AbortController = class extends AbortController { abort(...r) { onAbort(); return super.abort(...r); } };
        w.start(R1, "one", [tool("scroll")], w.crossPage("one", [tool("scroll")]));
        await until(() => out, "the call is in the page");
        const order = [], timer = w.bg.context.setTimeout;
        w.bg.context.setTimeout = (fn, ms, ...r) => { if (ms === READOPT_TIMEOUT_MS) order.push("waits"); return timer(fn, ms, ...r); };
        onAbort = () => { if (!order.includes("stopped")) order.push("stopped"); };
        fail(new Error(GONE));
        for (let i = 0; i < ticks; i++) await null;
        w.stop(R1);
        await until(() => !w.live(R1), "the stopped run ended"); await sleep(20);
        onAbort = () => {};
        const seen = [...order];
        if (reach) { later.open(); await until(() => reached, "the other run's call reaches the page", 3000); }
        return seen;
    } finally { onAbort = () => {}; later.open(); await w.end(); }
}
test("a call stopped as its page went away holds back no call of another run", T, async () => {
    assert.deepEqual(await reachAfterStop(0, true), ["stopped"]);
    // The stop lands at each step of the way from the page's answer to the wait for its next page.
    const orders = [];
    for (let i = 0; i < 28; i++) orders.push((await reachAfterStop(i, false)).join(" "));
    assert.ok(orders.includes("stopped") && orders.includes("waits stopped"), `control: the stop landed on both sides of the wait: ${orders}`);
    assert.deepEqual(orders.filter((o) => o !== "stopped" && o !== "waits stopped"), []);
});

// --- what a call spent ---

test("a stopped call's sub-call spend, arriving before the turn has settled, is in the run's total", T, async () => {
    let end, out = false; const held = new Promise((r) => { end = r; });
    const w = pageWorld({ one: { name: "look", args: {} }, two: { name: "scroll", args: {} } }, async (p) => { if (p.name !== "look") return { result: "ok" }; out = true; return await held; });
    try {
        w.start(R1, "one", [tool("look")]);
        await until(() => out, "the call is in the page");
        w.stop(R1); end({ result: "seen", subUsage: { prompt: 700, completion: 30, calls: 1, byModel: [{ model: "v", prompt: 700, completion: 30, calls: 1 }] } });
        await until(() => !w.live(R1), "the turn ended"); await sleep(50);
        const from = w.events.length, step = () => w.events.slice(from).find((e) => e?.kind === "agent-step" && e.tool);
        w.start(R1, "two", [tool("scroll")], { resumeMessages: [{ role: "system", content: "S" }, { role: "user", content: "task one" }, { role: "assistant", content: "ok" }], stepBase: 1, seqBase: 1 });
        await until(step, "the next turn has a step");
        assert.deepEqual([step().subUsage?.prompt, step().subUsage?.completion, step().subUsage?.calls], [700, 30, 1]);
    } finally { end({ result: "x" }); await w.end(); }
});
