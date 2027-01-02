// on-ask.test.mjs — the `on_ask` option of a call that can detach (docs/spec/ASYNC_CALLS.md, "The option: `on_ask`"):
// where it is offered, how it is read, what a detached cell's later call gets under it, what the page is told, and the
// detach text's sentence. A policy deciding before the option is in tests/task-ask-wiring.test.mjs, beside its harness.
//
// The units import src/sw; the rows that run a turn use the built worker in node:vm (tests/helpers.js). A python cell
// detaches because the fake offscreen document says PY_STARTED and holds it; an isolated exec because the debugger holds
// its `Runtime.evaluate`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { wireRun, wireCall, plain, OFFSCREEN, SITE } from "./ml-wire-harness.mjs";
import { fakeNativeHost } from "./fake-native-host.mjs";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, runIdOf } = require("./helpers");
const { IDBFactory } = require("fake-indexeddb");
const PAGE_RUN = runIdOf("on-ask-page");

// The units' imports read `chrome` at load; the vm workers have their own.
globalThis.chrome = {
    runtime: { id: "test", sendMessage: async () => ({}), onMessage: { addListener() {} }, getURL: (p = "") => `chrome-extension://test/${p}` },
    storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} }, session: { get: async () => ({}), set: async () => {}, remove: async () => {} }, sync: { get: async (d) => ({ ...(d ?? {}) }) }, onChanged: { addListener() {} } },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
};
const { withOnAsk, onAskOf, ON_ASK_PARAM } = await import("../src/sw/sw-on-ask.ts");
const { OPTION_REFUSED, ASK_WAIT_MS, unapprovedWords } = await import("../src/sw/sw-asks.ts");
const { withExecLease } = await import("../src/sw/sw-exec-task.ts");
const { withFetchLease } = await import("../src/agent/fetch-lease.ts");
const { withoutWorld } = await import("../src/sw/exec-routing.ts");

const T = { timeout: 30000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Wait on a condition, failing with `what` (never a fixed wait standing for "long enough"). */
const until = async (f, what, ms = 8000) => { const t0 = Date.now(); while (!(await f())) { if (Date.now() - t0 > ms) assert.fail(`timed out waiting for ${typeof what === "function" ? what() : what}`); await sleep(5); } };

const OTHER = "https://other.example/data.json";
const SENTENCE = {
    ask: `A call it makes that needs approval asks the person and waits up to ${ASK_WAIT_MS / 60_000} min for the answer.`,
    refuse: "A call it makes that needs approval is refused without asking (on_ask \"refuse\").",
    unattended: "A call it makes that needs approval is refused: this run has nobody to ask.",
};
/** The values that are not the exact string "refuse", by what a row calls them. */
const ASKS = [["ask", "ask"], ["absent", undefined], ["\"Refuse\"", "Refuse"]];
const withOption = (args, v) => (v === undefined ? args : { ...args, on_ask: v });

// --- the offer: the parameter on a tool list ---

const tool = (name, properties) => ({ name, description: `${name}.`, parameters: { type: "object", properties, required: [] } });
const BASE = () => {
    const [exec] = withExecLease([tool("exec", { js: { type: "string" } })]);
    const [fetchUrl] = withFetchLease([tool("fetch_url", { url: { type: "string" } })]);
    const python = tool("python_exec", { code: { type: "string" }, expect_ms: { type: "number" }, maxChars: { type: "number" } });
    return [exec, python, fetchUrl, tool("click", { token: { type: "string" } }), tool("python_exec", { code: { type: "string" } }), { name: "exec" }];
};

test("withOnAsk adds on_ask (enum ask/refuse, ON_ASK_PARAM) to exec and python_exec right after expect_ms, and edits neither input", () => {
    const tools = BASE(), before = JSON.stringify(tools);
    const out = withOnAsk(tools, false);
    for (const i of [0, 1]) {
        const props = out[i].parameters.properties;
        assert.deepEqual(props.on_ask, { type: "string", enum: ["ask", "refuse"], description: ON_ASK_PARAM }, out[i].name);
        const keys = Object.keys(props);
        assert.equal(keys.indexOf("on_ask"), keys.indexOf("expect_ms") + 1, `${out[i].name}: ${keys}`);
        assert.deepEqual(keys.filter((k) => k !== "on_ask"), Object.keys(tools[i].parameters.properties), "the other parameters, in order");
    }
    assert.equal(Object.keys(out[1].parameters.properties).at(-1), "maxChars", "what followed expect_ms still follows");
    assert.equal(JSON.stringify(tools), before, "the input tools are not edited");
});

test("withOnAsk leaves alone a tool with no expect_ms, fetch_url that has one, and every tool of an unattended run", () => {
    const tools = BASE();
    assert.ok(tools[2].parameters.properties.expect_ms, "control: fetch_url has expect_ms");
    const out = withOnAsk(tools, false);
    for (const i of [2, 3, 4, 5]) assert.equal(out[i], tools[i], `${tools[i].name} is the same object`);
    const unattended = withOnAsk(tools, true);
    assert.equal(unattended, tools, "the same array back");
    assert.ok(unattended.every((t) => !t.parameters?.properties?.on_ask));
});

test("withOnAsk applied twice changes nothing", () => {
    const once = withOnAsk(BASE(), false), twice = withOnAsk(once, false);
    assert.equal(JSON.stringify(twice), JSON.stringify(once));
    once.forEach((t, i) => assert.equal(twice[i], t, `${t.name} is the same object`));
});

// --- the offer: what the model is sent ---

const BUILDER = "https://builder.example/start";
const CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: false, autoApprovePython: true, cdp: true };
/** Which of a request's tools carry `on_ask`, and which `expect_ms`. */
const having = (body, key) => (body.tools ?? []).filter((t) => t.function.parameters?.properties?.[key]).map((t) => t.function.name).sort();
const toolNames = (body) => (body.tools ?? []).map((t) => t.function.name);

/** A page's tool as `START_RUN` carries it, already holding `expect_ms`, so only who drives the run decides the offer. */
const siteTool = (name) => ({ name, description: `site ${name}`, parameters: { type: "object", properties: { js: { type: "string" }, expect_ms: { type: "number" } } }, requiresApproval: false, capabilities: [] });
const SITE_TOOLS = () => ["exec", "python_exec", "fetch_url"].map(siteTool);
const rebuild = { toolNames: ["exec", "python_exec", "fetch_url"], model: "default-model", driverSees: true, visionModel: "default-model", groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: true, crossOrigin: true };
const payload = (runId, extra = {}) => ({ runId, task: "t", systemPrompt: "S", tools: SITE_TOOLS(), model: "default-model", think: null, maxSteps: 10, surface: "off", crossOrigin: true, approvalRouting: "both", autoApprovePython: true, rebuild, ...extra });

/**
 * The built worker with its model scripted: `calls` are the model's tool calls in order, then "done". A python cell says
 * PY_STARTED and is held until `end()`, so it detaches at its `expect_ms`.
 * @returns the worker, every model request's body, and `end`
 */
function worker({ calls = [], local = {}, openTabs = [SITE], onTabMessage, config = {} } = {}) {
    const bodies = [], held = [];
    let bg;
    bg = loadBackground({
        config: { ...CONFIG, ...config }, openTabs, siteGate: true, indexedDB: new IDBFactory(), local: { ml_site_always: [new URL(SITE.url).origin, new URL(BUILDER).origin], ...local },
        onFetch: async (c) => {
            if (c.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "default-model" }] });
            if (c.url.endsWith("/api/show")) return jsonResponse({ capabilities: ["completion", "vision", "tools"], model_info: {} });
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            bodies.push(plain(c.body));
            const call = calls[bodies.length - 1];
            return jsonResponse({ choices: [{ message: call ? { content: null, tool_calls: [{ id: `c${bodies.length}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] } : { content: "done" } }] });
        },
        onPyRun: async (msg) => {
            if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
            await bg.send({ type: "PY_STARTED", cell: msg.cell, client: msg.wire.client, startedAt: Date.now() }, { ...OFFSCREEN });
            await new Promise((res) => held.push(res));
            return { ok: true, value: "cell ran", stdout: "" };
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            const own = onTabMessage?.(msg);
            if (own !== undefined) return own;
            return msg.type === "RUN_TOOL_IN_PAGE" ? { result: "" } : undefined;
        },
    });
    return { bg, bodies, end: async () => { for (const res of held) res(); await bg.context.__mlCancelAllRunsForTest(); } };
}

/** A stored run the person sends a follow-up to, so the worker drives it: the only road to an unattended worker run. */
async function storedRun({ unattended, calls = [] }) {
    const runId = unattended ? "on-ask-unattended" : "on-ask-attended";
    const p = payload(runId, { pageUrl: SITE.url, pageOrigin: new URL(SITE.url).origin, builtBy: "worker", ...(unattended ? { unattended: true } : {}) });
    const r = worker({ calls, local: { [`ml_bgrun_${runId}`]: { p, tabId: SITE.id, messages: [{ role: "user", content: "t" }, { role: "assistant", content: "ok" }], version: "9.9.9", ts: Date.now() }, ml_handed_to_worker: [runId] } });
    // The stored run is hydrated as the worker starts; the send is refused until it is.
    let sent;
    await until(async () => (sent = await r.bg.context.__mlUserRunActionForTest(runId, "send", { text: "more", surface: "hud" }).catch((e) => e.message)) === "turn", () => `the send to start a turn (answered ${sent})`);
    return r;
}

test("a run the worker built: the model is sent on_ask on exec and python_exec, and not on fetch_url", T, async () => {
    const r = worker();
    try {
        await r.bg.context.__mlStartUserRunForTest(SITE.id, { task: "read it", surface: "hud" });
        await until(() => r.bodies.length > 0, "the model's request");
        assert.ok(having(r.bodies[0], "expect_ms").includes("fetch_url"), "control: fetch_url offers expect_ms");
        assert.deepEqual(having(r.bodies[0], "on_ask"), ["exec", "python_exec"]);
        const exec = r.bodies[0].tools.find((t) => t.function.name === "exec").function.parameters.properties;
        assert.deepEqual(exec.on_ask, { type: "string", enum: ["ask", "refuse"], description: ON_ASK_PARAM });
    } finally { await r.end(); }
});

test("an unattended run the worker drives is sent on_ask nowhere; the same stored run attended is sent it on exec and python_exec", T, async () => {
    for (const [unattended, want] of [[false, ["exec", "python_exec"]], [true, []]]) {
        const r = await storedRun({ unattended });
        try {
            await until(() => r.bodies.length > 0, "the model's request");
            for (const n of ["exec", "python_exec"]) assert.ok(having(r.bodies[0], "expect_ms").includes(n), `control: ${n} offers expect_ms (${toolNames(r.bodies[0])})`);
            assert.deepEqual(having(r.bodies[0], "on_ask"), want, `unattended ${unattended}`);
        } finally { await r.end(); }
    }
});

test("a page-built run the worker does not drive is sent on_ask nowhere, though its tools hold expect_ms", T, async () => {
    const r = worker({ openTabs: [{ ...SITE, url: BUILDER, documentId: "doc-1" }] });
    try {
        const sender = { tab: { id: SITE.id, url: BUILDER }, url: BUILDER, origin: new URL(BUILDER).origin, frameId: 0, documentId: "doc-1" };
        void r.bg.send({ type: "START_RUN", payload: payload(PAGE_RUN) }, sender);
        await until(() => r.bodies.length > 0, "the model's request");
        assert.deepEqual(having(r.bodies[0], "expect_ms"), ["exec", "fetch_url", "python_exec"], "control: the page's three tools reached the model");
        assert.deepEqual(having(r.bodies[0], "on_ask"), []);
    } finally { await r.end(); }
});

// --- the one reading of the value ---

test("onAskOf: only the exact string \"refuse\" refuses; every other value asks, and no conversion of an object runs", () => {
    assert.equal(onAskOf("refuse"), "refuse");
    let conversions = 0;
    const counts = () => { conversions++; return "refuse"; };
    const throws = () => { conversions++; throw new Error("converted"); };
    const hostile = [
        { toString: throws, valueOf: throws, [Symbol.toPrimitive]: throws },
        { toString: counts }, { valueOf: counts }, { [Symbol.toPrimitive]: counts },
        Object.assign(["refuse"], { toString: counts, join: counts }),
    ];
    for (const [i, v] of ["ask", undefined, null, "Refuse", " refuse", "refuse ", 1, ["refuse"], new String("refuse"), ...hostile].entries()) assert.equal(onAskOf(v), "ask", `value ${i}`);
    assert.equal(conversions, 0, "no conversion was called");
});

// --- a detached python cell's later call, end to end ---

/**
 * A worker-built run whose one python_exec call carries `on_ask`. `detach`: the cell says PY_STARTED, so it detaches, and
 * stays open for the row to call from; otherwise `inCell` runs inside the attached cell.
 * @returns the run, the cell's wire, every event, the detach text the model was given, and `end`
 */
async function pyRun(onAsk, { detach = true, inCell } = {}) {
    let release, wire;
    const held = new Promise((r) => { release = r; });
    const events = [];
    const out = {};
    const r = await wireRun(async (w, bg, msg) => {
        wire = w;
        if (!detach) { out.value = await inCell(w, bg, events); return; }
        await bg.send({ type: "PY_STARTED", cell: msg.cell, client: w.client, startedAt: Date.now() }, { ...OFFSCREEN });
        await held;
    }, {
        calls: [{ name: "python_exec", args: withOption({ code: "await long_job()", expect_ms: detach ? 30 : 100000 }, onAsk) }],
        bodies: { [OTHER]: '{"n":42}' }, onEvent: (e) => events.push(e),
    });
    const text = () => r.toolResults.find((t) => t.startsWith("Detached: python_exec"));
    return { ...r, ...out, wire, events, text, taskEvents: () => events.filter((e) => e.kind === "agent-task-ask"), fetched: () => r.bg.calls.filter((c) => c.url === OTHER).length, end: async () => { release(); await r.bg.context.__mlCancelAllRunsForTest(); } };
}
const gates = (bg) => [...bg.context.__mlApprovals.list()];
/** The task-ask cards a python run raised: its routing is the panel's, so a card is a pending event, not an external gate. */
const pendingCards = (r) => r.taskEvents().filter((e) => e.ask.state === "pending");

test("python_exec with on_ask \"refuse\", detached: its later call is denied with no card and one settled record, refused \"option\"", T, async () => {
    const r = await pyRun("refuse");
    try {
        await until(() => r.text(), "the detach");
        const a = await wireCall(r.bg, r.wire, "fetch", [OTHER]);
        assert.equal(a.error?.code, "Denied", JSON.stringify(a));
        await until(() => r.taskEvents().length > 0, "the settled record");
        assert.deepEqual(r.taskEvents().map((e) => [e.ask.state, e.ask.refused, e.ask.note]), [["denied", "option", OPTION_REFUSED]]);
        assert.deepEqual(pendingCards(r), [], "no card");
        assert.equal(r.fetched(), 0, "nothing was requested");
    } finally { await r.end(); }
});

test("python_exec with on_ask \"refuse\", detached: the refused ml.fetch reads OPTION_REFUSED to its code", T, async () => {
    const r = await pyRun("refuse");
    try {
        await until(() => r.text(), "the detach");
        const a = await wireCall(r.bg, r.wire, "fetch", [OTHER]);
        assert.ok(a.error?.message.includes(OPTION_REFUSED), JSON.stringify(a.error));
    } finally { await r.end(); }
});

test("python_exec given on_ask is not told it is an unknown property", T, async () => {
    const r = await pyRun("refuse");
    try {
        await until(() => r.text(), "the detach");
        assert.doesNotMatch(r.text(), /unknown property "on_ask"/);
    } finally { await r.end(); }
});

for (const [label, value] of ASKS) {
    test(`python_exec with on_ask ${label}, detached: its later call shows a card`, T, async () => {
        const r = await pyRun(value);
        try {
            await until(() => r.text(), "the detach");
            const call = wireCall(r.bg, r.wire, "fetch", [OTHER]);
            await until(() => r.taskEvents().some((e) => e.ask.state === "pending"), "the card");
            assert.equal(pendingCards(r).length, 1, "one card");
            const [ev] = pendingCards(r);
            void r.bg.send({ type: "SET_APPROVAL", payload: { runId: ev.id, seq: ev.ask.task.seq, ask: ev.ask.id, decision: false } });
            assert.equal((await call).error?.code, "Denied");
        } finally { await r.end(); }
    });
}

test("python_exec with on_ask \"refuse\" that never detaches: its call shows a card as usual and runs once allowed", T, async () => {
    let asked = false;
    const r = await pyRun("refuse", {
        detach: false,
        inCell: async (wire, bg, events) => {
            const call = wireCall(bg, wire, "fetch", [OTHER]);
            const pending = () => events.flatMap((e) => (e.kind === "agent-step" ? (e.asks ?? []).map((a) => ({ e, a })) : [])).find((x) => x.a.state === "pending");
            await until(pending, "the step's card");
            asked = true;
            const { e, a } = pending();
            void bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: e.seq, ask: a.id, decision: true } });
            return await call;
        },
    });
    try {
        assert.ok(asked, "a card showed");
        assert.equal(r.value.error, undefined, JSON.stringify(r.value));
        assert.equal(r.fetched(), 1);
        assert.deepEqual(r.taskEvents(), [], "no task ask");
    } finally { await r.end(); }
});

// --- the words of an ask that was not allowed ---

test("unapprovedWords: an answered no reads \"declined\"; every refusal with no card reads its own reason, never \"declined\"", () => {
    const o = (more) => ({ allowed: false, state: "denied", raisedAt: 0, answeredAt: 0, waitedMs: 0, ...more });
    assert.equal(unapprovedWords(o({})), "declined");
    assert.equal(unapprovedWords(o({ note: "what the person typed" })), "declined");
    for (const refused of ["option", "rest", "limit"]) assert.equal(unapprovedWords(o({ refused, note: `why ${refused}` })), `not approved (why ${refused})`);
    assert.equal(unapprovedWords(o({ state: "timeout", note: "nobody answered in time" })), "not approved (nobody answered in time)");
    assert.equal(unapprovedWords(o({ state: "ended" })), "not approved (ended)");
});

// --- a detached isolated exec's later call, end to end ---

const CTX = 11;
/** A stored global policy that makes every `ls` ask, so a call of it is a card. */
const ASK_LS = { id: "ask-ls", scope: "global", consumer: "sh", effect: "ask", source: '(c) => c.argv[0] === "ls"', label: "ask-ls", origin: "person", created: 1760000000000 };

/**
 * A run whose model calls exec once with `on_ask`, in the isolated world, the debugger holding the script's evaluate (as
 * tests/task-ask-detached-exec.test.mjs does). `detach` false gives it an estimate it stays inside.
 */
async function execRun(onAsk, { detach = true } = {}) {
    const host = fakeNativeHost();
    let turns = 0, bg, nonce, openTurn, text;
    const turnHeld = new Promise((res) => { openTurn = res; });
    const releases = [], taskEvents = [], stepAsks = [], answers = [];
    bg = loadBackground({
        config: { ...CONFIG, autoApprovePython: false, shellEnabled: true, shellRoots: ["/w/proj"] }, openTabs: [SITE], indexedDB: new IDBFactory(),
        onNative: host.onNative, local: { ml_site_always: [new URL(SITE.url).origin], ml_policies_global: [ASK_LS] },
        onDebuggerCommand: (method, params) => {
            if (method === "Runtime.evaluate") {
                const expr = String(params?.expression ?? "");
                if (expr.includes("__mlIsoAnswer(")) { answers.push(expr); return undefined; }
                nonce = /__mlIsoStarted = "([^"]+)"/.exec(expr)?.[1];
                return new Promise((res) => releases.push(res));
            }
            if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "frame-1" } } };
            if (method === "Page.createIsolatedWorld") return { executionContextId: CTX };
            return undefined;
        },
        onFetch: async (c) => {
            if (c.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "default-model" }] });
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            if (turns++ === 0) return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c0", type: "function", function: { name: "exec", arguments: JSON.stringify(withOption({ js: "return await ml.sh.run([\"ls\"])", expect_ms: detach ? 30 : 100000 }, onAsk)) } }] } }] });
            text = String([...c.body.messages].reverse().find((m) => m.role === "tool")?.content);
            // Held: an exec's task ends when the model answers.
            await turnHeld;
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE") {
                const e = msg.event;
                if (e?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: e.seq, decision: true } });
                if (e?.kind === "agent-task-ask") taskEvents.push(structuredClone(e));
                for (const a of e?.asks ?? []) if (a.state === "pending" && !stepAsks.some((x) => x.id === a.id)) stepAsks.push({ ...structuredClone(a), seq: e.seq });
                return undefined;
            }
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish) return { result: "" };
            if (msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return { result: "FROM THE PAGE" };
        },
    });
    // The helper's chrome has no removeListener on onDetach, which the exec's debugger hold calls when its task ends.
    bg.context.chrome.debugger.onDetach.removeListener ??= () => {};
    bg.commit?.(SITE.id, { documentId: "doc-3", url: SITE.url });
    const { hash } = await bg.context.__mlStartUserRunForTest(SITE.id, { task: "run it", hud: "quiet", surface: "hud", maxSteps: 5 }, { approvalRouting: "both" });
    const end = async () => { openTurn(); for (const res of releases) res(undefined); await bg.context.__mlCancelAllRunsForTest(); };
    await until(() => releases.length > 0 && nonce !== undefined, "the script in its world");
    if (detach) await until(() => text !== undefined, "the detach");
    return {
        bg, hash, taskEvents, stepAsks, answers, host, end, text: () => text,
        /** The script's ml.sh.run, over the world's binding, as its own post does. */
        call: () => bg.emitDebuggerEvent({ tabId: SITE.id }, "Runtime.bindingCalled", { name: "__mlIsoStream", executionContextId: CTX, payload: JSON.stringify({ nonce, ask: 1, req: { op: "sh", call: "run", args: [["ls"]] } }) }),
        answer: (e, decision) => bg.send({ type: "SET_APPROVAL", payload: { runId: hash, seq: e.seq, ask: e.id, decision } }),
    };
}
/** The programs the host STARTED, less the version probe a call is judged with. A `spawn` only describes a call; `start` runs it. */
const ran = (host) => host.calls.filter((c) => c.call === "start").map((s) => host.calls.find((c) => c.call === "spawn" && c.id === s.args.id)).map((c) => c.args?.argv ?? c.argv).filter((argv) => !argv?.includes("--version"));

test("an isolated exec with on_ask \"refuse\", detached: its ml.sh call reads OPTION_REFUSED with no card and one settled record, refused \"option\"", T, async () => {
    const r = await execRun("refuse");
    try {
        r.call();
        await until(() => r.answers.length > 0, "the world to be answered");
        assert.ok(r.answers[0].includes("this task was detached with on_ask"), r.answers[0]);
        await until(() => r.taskEvents.length > 0, "the settled record");
        assert.deepEqual(r.taskEvents.map((e) => [e.ask.state, e.ask.refused, e.ask.note]), [["denied", "option", OPTION_REFUSED]]);
        assert.deepEqual(gates(r.bg), [], "no card");
        assert.deepEqual(r.stepAsks, [], "no step ask");
        assert.deepEqual(ran(r.host), [], "the program did not run");
    } finally { await r.end(); }
});

for (const [label, value] of ASKS) {
    test(`an isolated exec with on_ask ${label}, detached: its ml.sh call shows a card`, T, async () => {
        const r = await execRun(value);
        try {
            r.call();
            await until(() => r.taskEvents.some((e) => e.ask.state === "pending"), "the card");
            assert.equal(gates(r.bg).length, 1, "one card");
            const { ask } = r.taskEvents[0];
            void r.answer({ seq: ask.task.seq, id: ask.id }, true);
            await until(() => r.answers.length > 0, "the world to be answered");
            // The control for the refuse row's "did not run": an allowed call is seen here.
            assert.equal(ran(r.host).length, 1, JSON.stringify(r.host.calls));
        } finally { await r.end(); }
    });
}

test("an isolated exec with on_ask \"refuse\" that has not detached: its ml.sh call shows a card as usual", T, async () => {
    const r = await execRun("refuse", { detach: false });
    try {
        r.call();
        await until(() => r.stepAsks.length > 0, () => `the step's card (answers ${JSON.stringify(r.answers)})`);
        assert.equal(gates(r.bg).length, 1, "one card");
        assert.deepEqual(r.taskEvents, []);
        void r.answer(r.stepAsks[0], false);
        await until(() => r.answers.length > 0, "the world to be answered");
    } finally { await r.end(); }
});

// --- what the page is told ---

test("withoutWorld drops on_ask, alone and beside world and expect_ms, and edits nothing", () => {
    const args = { js: "1", on_ask: "refuse" };
    assert.deepEqual(withoutWorld(args), { js: "1" });
    assert.equal(args.on_ask, "refuse", "the call's own arguments are not edited");
    assert.deepEqual(withoutWorld({ js: "1", on_ask: null }), { js: "1" });
    assert.deepEqual(withoutWorld({ js: "1", on_ask: "ask", expect_ms: 5000, world: "page" }), { js: "1" });
    assert.deepEqual(withoutWorld({ js: "1", on_ask: "ask", expect_ms: 5000 }), { js: "1" });
    assert.deepEqual(withoutWorld({ js: "1", on_ask: "ask", world: "page" }), { js: "1" });
    const bare = { js: "1" };
    assert.equal(withoutWorld(bare), bare);
});

test("a page's-world exec given on_ask: what is sent to the page carries no on_ask", T, async () => {
    const sent = [];
    // No isolation: the page's own world.
    const r = worker({
        config: { cdp: false },
        calls: [{ name: "exec", args: { js: "window.a = 1; return 'x'", on_ask: "refuse" } }],
        onTabMessage: (msg) => { if (msg.type !== "RUN_TOOL_IN_PAGE" || msg.payload.name !== "exec") return undefined; sent.push(plain(msg.payload)); return msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry ? {} : { result: "FROM THE PAGE" }; },
    });
    try {
        await r.bg.context.__mlStartUserRunForTest(SITE.id, { task: "run it", hud: "quiet", surface: "hud" });
        await until(() => r.bodies.length > 1, "the exec's result");
        assert.ok(String(r.bodies[1].messages.at(-1).content).includes("FROM THE PAGE"), "control: the page ran it");
        const withArgs = sent.filter((p) => p.args?.js);
        assert.ok(withArgs.some((p) => !p.renderOnly && !p.precheck && !p.readonlyTry), "control: the run message was seen with its arguments");
        for (const p of sent) assert.ok(!("on_ask" in (p.args ?? {})), JSON.stringify(p));
    } finally { await r.end(); }
});

// --- the detach text's sentence ---

/** A detach text with its sentence taken out, and the task's random id and the elapsed time evened out. */
const without = (text, sentence) => text.replace(`${sentence} `, "").replace(/\bt[0-9a-f]{6}\b/g, "tID").replace(/after \d+ s/, "after N s");
const count = (text, part) => text.split(part).length - 1;

/** The text holds its own sentence once, neither other one, and no run of two spaces. */
function oneSentence(text, which) {
    for (const [k, s] of Object.entries(SENTENCE)) assert.equal(count(text, s), k === which ? 1 : 0, `${k} sentence in: ${text}`);
    assert.equal(count(text, "A call it makes"), 1, text);
    assert.doesNotMatch(text, / {2}/);
}

test("the figure in the ask sentence is ASK_WAIT_MS in minutes: 5", () => {
    assert.equal(ASK_WAIT_MS, 5 * 60_000);
    assert.ok(SENTENCE.ask.includes("up to 5 min"));
});

for (const [kind, start] of [["python_exec", async (v) => { const r = await pyRun(v); await until(() => r.text(), "the detach"); return r; }], ["exec", execRun]]) {
    test(`${kind}'s detach text holds the ask or the refuse sentence once, and is otherwise the same text`, T, async () => {
        const got = {};
        for (const [label, value] of [["refuse", "refuse"], ...ASKS]) {
            const r = await start(value);
            got[label] = r.text();
            await r.end();
            oneSentence(got[label], label === "refuse" ? "refuse" : "ask");
        }
        const rest = without(got.refuse, SENTENCE.refuse);
        assert.doesNotMatch(rest, / {2}|A call it makes/);
        // A value outside the enum asks, and python_exec's argument check says so; an isolated exec's call is not checked.
        const note = '\n\n⚠ Argument schema issue(s): "on_ask" not in [ask, refuse]';
        if (kind === "python_exec") assert.ok(got['"Refuse"'].includes(note), got['"Refuse"']);
        for (const [label, value] of ASKS) assert.equal(without(value === "Refuse" ? got[label].replace(note, "") : got[label], SENTENCE.ask), rest, label);
    });
}

test("an unattended run's detach text holds the nobody-to-ask sentence, whatever on_ask says, and is otherwise the attended text", T, async () => {
    const detachText = async (unattended, onAsk) => {
        const r = await storedRun({ unattended, calls: [{ name: "python_exec", args: withOption({ code: "await long_job()", expect_ms: 30 }, onAsk) }] });
        try {
            await until(() => r.bodies.length > 1, "the detach");
            const text = String(r.bodies[1].messages.at(-1).content);
            assert.ok(text.startsWith("Detached: python_exec"), text);
            return text;
        } finally { await r.end(); }
    };
    const attended = await detachText(false, "ask");
    oneSentence(attended, "ask");
    for (const v of ["refuse", "ask", undefined]) {
        const t = await detachText(true, v);
        oneSentence(t, "unattended");
        assert.equal(without(t, SENTENCE.unattended), without(attended, SENTENCE.ask), `on_ask ${v}`);
    }
});
