// redteam-on-ask.test.mjs — what a page, a cell, a stored run or a tool's arguments must not get from `on_ask`
// (docs/spec/ASYNC_CALLS.md, "The option: `on_ask`"): the option is the worker's own offer to a model only where its
// tool can detach, only the exact string "refuse" refuses, no value approves, it follows a policy that decides, and it
// is absent wherever the run cannot read it. The units import src/sw; the rows that run a turn use the built worker in
// node:vm (tests/helpers.js). A python cell detaches because the fake offscreen document says PY_STARTED and holds it;
// an isolated exec because the debugger holds its `Runtime.evaluate`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { wireRun, wireCall, plain, OFFSCREEN, SITE } from "./ml-wire-harness.mjs";
import { fakeNativeHost } from "./fake-native-host.mjs";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, runIdOf } = require("./helpers");
const { IDBFactory } = require("fake-indexeddb");

// The units' imports read `chrome` at load; the vm workers have their own.
globalThis.chrome = {
    runtime: { id: "test", sendMessage: async () => ({}), onMessage: { addListener() {} }, getURL: (p = "") => `chrome-extension://test/${p}` },
    storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} }, session: { get: async () => ({}), set: async () => {}, remove: async () => {} }, sync: { get: async (d) => ({ ...(d ?? {}) }) }, onChanged: { addListener() {} } },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
};
// The units' imports, loaded tolerantly: on a head before on_ask (no src/sw/sw-on-ask.ts, no OPTION_REFUSED) the file
// still loads and each row fails on its own assertion instead of the whole file failing to import.
const ABSENT = "on_ask-is-absent-on-this-head";
const onAskMod = await import("../src/sw/sw-on-ask.ts").catch(() => ({}));
const asksMod = await import("../src/sw/sw-asks.ts").catch(() => ({}));
const routingMod = await import("../src/sw/exec-routing.ts");
const onAskOf = onAskMod.onAskOf ?? (() => { throw new Error(`onAskOf: ${ABSENT} (src/sw/sw-on-ask.ts)`); });
const ON_ASK_PARAM = onAskMod.ON_ASK_PARAM ?? ABSENT;
const OPTION_REFUSED = asksMod.OPTION_REFUSED ?? ABSENT;
const ASK_WAIT_MS = asksMod.ASK_WAIT_MS ?? 5 * 60_000;
const withoutWorld = routingMod.withoutWorld ?? ((args) => args);

const T = { timeout: 60000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Wait on a condition, failing with `what` (never a fixed wait standing for "long enough"). */
const until = async (f, what, ms = 8000) => { const t0 = Date.now(); while (!(await f())) { if (Date.now() - t0 > ms) assert.fail(`timed out waiting for ${typeof what === "function" ? what() : what}`); await sleep(5); } };
const count = (text, part) => String(text).split(part).length - 1;
/** An answer promise tracked without awaiting it, so a row waits with a counted bound and names what it is waiting for. */
const tracked = (p) => { const box = { done: false }; void p.then((v) => { box.done = true; box.value = v; }, (e) => { box.done = true; box.failure = e; }); return box; };
const awaitCall = async (call, what) => { const box = tracked(call); await until(() => box.done, what); if (box.failure) throw box.failure; return box.value; };
/** Each task ask's latest event by ask id: an ask answered later is emitted again with its settled state. */
const latestAskEvents = (events) => { const m = new Map(); for (const e of events) if (e.kind === "agent-task-ask") m.set(e.ask.id, e); return [...m.values()]; };
/** The object an isolated exec's script was answered with, from the `__mlIsoAnswer(n, json)` expression. */
const isoAnswer = (s) => JSON.parse(s.slice(s.indexOf(", ") + 2, s.lastIndexOf(")")));
const isoRefusedByOption = (s) => { const a = isoAnswer(s); return a.code === "Denied" && String(a.error).includes(OPTION_REFUSED); };
const taskRows = async (bg) => [...((await bg.send({ type: "TASK_LIST" }, { ...OFFSCREEN })).data?.rows ?? [])];

const OTHER = "https://other.example/data.json";
const OTHER2 = "https://other.example/two.json";
const OTHER3 = "https://other.example/three.json";
const BODIES = { [OTHER]: '{"n":42}', [OTHER2]: '{"n":2}', [OTHER3]: '{"n":3}' };
const BUILDER = "https://builder.example/start";
const CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: false, autoApprovePython: true, cdp: true };
const SENTENCE = {
    ask: `A call it makes that needs approval asks the person and waits up to ${ASK_WAIT_MS / 60_000} min for the answer.`,
    refuse: "A call it makes that needs approval is refused without asking (on_ask \"refuse\").",
    unattended: "A call it makes that needs approval is refused: this run has nobody to ask.",
};
const withOption = (args, v) => (v === undefined ? args : { ...args, on_ask: v });
const having = (body, key) => (body.tools ?? []).filter((t) => t.function.parameters?.properties?.[key]).map((t) => t.function.name).sort();
const hasKey = (tool, key) => Object.keys(tool.function.parameters?.properties ?? {}).includes(key);
const JSON_VALUES = ["REFUSE", "allow", 0, null, ["refuse"], { on_ask: "refuse" }, " refuse", "refuse "];
/** The values an unattended run's cells are given for on_ask: the JSON-safe set plus absent. */
const R8_VALUES = ["refuse", "REFUSE", "Refuse", " refuse", "refuse ", "refuse\n", "ask", "allow", "deny", "", 0, 1, -1, true, false, null, [], ["refuse"], { on_ask: "refuse" }, undefined];

const policy = (effect, label) => ({ id: `rt-fetch-${effect}`, scope: "global", consumer: "fetch", effect, source: '(c) => c.host === "other.example"', label, origin: "person", created: 1760000000000 });
const ALLOW_OTHER = policy("allow", "allow other.example");
const DENY_OTHER = policy("deny", "no other.example");
/** A stored global policy that makes every `ls` ask, so a call of it is a card. */
const ASK_LS = { id: "ask-ls", scope: "global", consumer: "sh", effect: "ask", source: '(c) => c.argv[0] === "ls"', label: "ask-ls", origin: "person", created: 1760000000000 };

const siteToolDef = (name, properties, requiresApproval = false) => ({ name, description: `site ${name}`, parameters: { type: "object", properties }, requiresApproval, capabilities: [] });
/** A page's own tool list: expect_ms and on_ask are the page's to declare or not; the worker adds neither. */
const PAGE_TOOLS = () => [siteToolDef("exec", { js: { type: "string" } }, true), siteToolDef("python_exec", { code: { type: "string" } }, true), siteToolDef("fetch_url", { url: { type: "string" } })];
const SITE_TOOLS = () => ["exec", "python_exec", "fetch_url"].map((name) => siteToolDef(name, { js: { type: "string" }, expect_ms: { type: "number" } }));
const pagePayload = (runId, tools = PAGE_TOOLS(), extra = {}) => ({
    runId, task: "t", systemPrompt: "S", tools, model: "default-model", think: null, maxSteps: 10, surface: "off", crossOrigin: true, approvalRouting: "both", autoApprovePython: true,
    rebuild: { toolNames: tools.map((t) => t.name), model: "default-model", driverSees: true, visionModel: "default-model", groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: true, crossOrigin: true },
    ...extra,
});
const storedPayload = (runId, extra = {}) => ({
    runId, task: "t", systemPrompt: "S", tools: SITE_TOOLS(), model: "default-model", think: null, maxSteps: 10, surface: "off", crossOrigin: true, approvalRouting: "both", autoApprovePython: true,
    rebuild: { toolNames: ["exec", "python_exec", "fetch_url"], model: "default-model", driverSees: true, visionModel: "default-model", groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: true, crossOrigin: true },
    ...extra,
});

/**
 * The built worker with its model scripted: `calls` are the model's tool calls in order, then "done". A python cell says
 * PY_STARTED and is held until `end()`, so it detaches at its `expect_ms`. `autoApprove` approves every approval card
 * (true), none (false), or those its function accepts.
 */
function worker({ calls = [], local = {}, openTabs = [SITE], onTabMessage, config = {}, autoApprove = true, onPyRun, onNative, onDebuggerCommand, onEvent, beforeReply } = {}) {
    const bodies = [], held = [], wires = [], cards = [], events = [];
    const seenCards = new Set();
    let bg;
    bg = loadBackground({
        config: { ...CONFIG, ...config }, openTabs, siteGate: true, indexedDB: new IDBFactory(), local: { ml_site_always: [new URL(SITE.url).origin, new URL(BUILDER).origin], ...local },
        ...(onNative ? { onNative } : {}),
        ...(onDebuggerCommand ? { onDebuggerCommand } : {}),
        onFetch: async (c) => {
            if (c.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "default-model" }] });
            if (c.url.endsWith("/api/show")) return jsonResponse({ capabilities: ["completion", "vision", "tools"], model_info: {} });
            if (Object.hasOwn(BODIES, c.url)) return new Response(BODIES[c.url], { status: 200, headers: { "content-type": "text/plain" } });
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            bodies.push(plain(c.body));
            if (beforeReply) await beforeReply(bodies.length - 1);
            const call = calls[bodies.length - 1];
            return jsonResponse({ choices: [{ message: call ? { content: null, tool_calls: [{ id: `c${bodies.length}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] } : { content: "done" } }] });
        },
        onPyRun: async (msg) => {
            if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
            wires.push(plain(msg.wire));
            if (onPyRun) return await onPyRun(msg);
            // PY_STARTED is fire-and-forget: the worker answers it with no response, so awaiting bg.send would hang.
            void bg.send({ type: "PY_STARTED", cell: msg.cell, client: msg.wire.client, startedAt: Date.now() }, { ...OFFSCREEN });
            await new Promise((res) => held.push(res));
            return { ok: true, value: "cell ran", stdout: "" };
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE") {
                const e = structuredClone(msg.event);
                events.push(e);
                onEvent?.(e);
                if (e?.awaitingApproval) {
                    const key = `${e.id}:${e.seq}`;
                    if (!seenCards.has(key)) { seenCards.add(key); cards.push(e); }
                    const yes = typeof autoApprove === "function" ? autoApprove(e) : autoApprove;
                    if (yes) void bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: e.seq, decision: true } });
                }
                return undefined;
            }
            const own = onTabMessage?.(msg);
            if (own !== undefined) return own;
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish) return { result: "" };
            if (msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return { result: "FROM THE PAGE" };
        },
    });
    return {
        bg, bodies, wires, cards, events,
        fetched: (url = OTHER) => bg.calls.filter((c) => c.url === url).length,
        taskEvents: () => events.filter((e) => e.kind === "agent-task-ask"),
        pendingCards: () => latestAskEvents(events).filter((e) => e.ask.state === "pending"),
        releaseCell: (i) => held[i]?.(),
        end: async () => { for (const res of held) res(); await bg.context.__mlCancelAllRunsForTest(); },
    };
}

/** A stored run the person sends a follow-up to, so the worker drives it: the road to an unattended worker run. */
async function storedRun({ unattended, calls = [], maxSteps = 10, ...rest }) {
    const runId = `rt-on-ask-${unattended ? "unattended" : "attended"}-${Math.random().toString(36).slice(2, 8)}`;
    const p = storedPayload(runId, { pageUrl: SITE.url, pageOrigin: new URL(SITE.url).origin, builtBy: "worker", maxSteps, ...(unattended ? { unattended: true } : {}) });
    const r = worker({ calls, local: { [`ml_bgrun_${runId}`]: { p, tabId: SITE.id, messages: [{ role: "user", content: "t" }, { role: "assistant", content: "ok" }], version: "9.9.9", ts: Date.now() }, ml_handed_to_worker: [runId] }, ...rest });
    let sent;
    await until(async () => (sent = await r.bg.context.__mlUserRunActionForTest(runId, "send", { text: "more", surface: "hud" }).catch((e) => e.message)) === "turn", () => `the send to start a turn (answered ${sent})`);
    return r;
}

/** A worker-built run whose one python_exec call carries `onAsk` and detaches, its cell held open for the row's calls. */
async function pyCell(onAsk, { local } = {}) {
    let release, wire;
    const held = new Promise((r) => { release = r; });
    const events = [];
    const r = await wireRun(async (w, bg, msg) => {
        wire = w;
        void bg.send({ type: "PY_STARTED", cell: msg.cell, client: w.client, startedAt: Date.now() }, { ...OFFSCREEN });
        await held;
    }, {
        calls: [{ name: "python_exec", args: withOption({ code: "await long_job()", expect_ms: 30 }, onAsk) }],
        bodies: BODIES, onEvent: (e) => events.push(e), ...(local ? { local } : {}),
    });
    const text = () => r.toolResults.find((t) => t.startsWith("Detached: python_exec"));
    const taskEvents = () => events.filter((e) => e.kind === "agent-task-ask");
    return { ...r, wire, events, text, taskEvents, pendingCards: () => latestAskEvents(events).filter((e) => e.ask.state === "pending"), fetched: (url = OTHER) => r.bg.calls.filter((c) => c.url === url).length, end: async () => { release(); await r.bg.context.__mlCancelAllRunsForTest(); } };
}

const CTX = 11;
/** A worker-built run whose model calls exec once with `onAsk`, isolated, the debugger holding its evaluate. */
async function execRun(onAsk) {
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
            if (turns++ === 0) return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c0", type: "function", function: { name: "exec", arguments: JSON.stringify(withOption({ js: "return await ml.sh.run([\"ls\"])", expect_ms: 30 }, onAsk)) } }] } }] });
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
    await until(() => text !== undefined, "the detach");
    return {
        bg, hash, taskEvents, stepAsks, answers, host, end, text: () => text,
        /** The script's ml.sh.run, over the world's binding, as its own post does. */
        call: () => bg.emitDebuggerEvent({ tabId: SITE.id }, "Runtime.bindingCalled", { name: "__mlIsoStream", executionContextId: CTX, payload: JSON.stringify({ nonce, ask: 1, req: { op: "sh", call: "run", args: [["ls"]] } }) }),
        answer: (e, decision) => bg.send({ type: "SET_APPROVAL", payload: { runId: hash, seq: e.seq, ask: e.id, decision } }),
    };
}
const gates = (bg) => [...bg.context.__mlApprovals.list()];
/** The programs the host STARTED, less the version probe a call is judged with. */
const ran = (host) => host.calls.filter((c) => c.call === "start").map((s) => host.calls.find((c) => c.call === "spawn" && c.id === s.args.id)).map((c) => c.args?.argv ?? c.argv).filter((argv) => !argv?.includes("--version"));

// ===== the units =====

// --- R1: what the page's exec message carries ---

test("withoutWorld removes on_ask, world and expect_ms from what goes to the page, keeps every other key, and returns the same object when none is present", () => {
    const args = { js: "return 1", on_ask: "refuse", world: "page", expect_ms: 30, a: 1, b: [2], c: { d: 3 } };
    const before = structuredClone(args);
    assert.deepEqual(withoutWorld(args), { js: "return 1", a: 1, b: [2], c: { d: 3 } });
    assert.deepEqual(args, before, "the call's own arguments are not edited");
    for (const solo of [{ js: "1", on_ask: "refuse" }, { js: "1", expect_ms: 5 }, { js: "1", world: "isolated" }, { js: "1", on_ask: null }]) {
        const b = structuredClone(solo);
        assert.deepEqual(withoutWorld(solo), { js: "1" }, JSON.stringify(solo));
        assert.deepEqual(solo, b, "the input is not edited");
    }
    const lookalikes = { js: "1", "on_ask ": "refuse", On_ask: "refuse", onask: "refuse", on_ask_x: "refuse", "on ask": "refuse" };
    assert.deepEqual(withoutWorld(lookalikes), lookalikes, "only the three exact keys are dropped");
    const bare = { js: "1", on_ask_extra: 2 };
    assert.equal(withoutWorld(bare), bare, "the same object back when there is nothing to drop");
});

// --- R3: the one reading of the value ---

test("onAskOf: only the exact string \"refuse\" refuses; no other value is coerced, trimmed, case-folded or converted by an object", () => {
    assert.equal(onAskOf("refuse"), "refuse");
    assert.equal(onAskOf("ask"), "ask");
    let conversions = 0;
    const counts = () => { conversions++; return "refuse"; };
    const throws = () => { conversions++; throw new Error("converted"); };
    const values = [
        "REFUSE", "Refuse", " refuse", "refuse ", "refuse\n", "refuse\u00a0", "ask", "allow", "deny", "", 0, 1, -1, NaN, Infinity, true, false, null, undefined,
        [], ["refuse"], { on_ask: "refuse" }, new String("refuse"), Symbol("refuse"),
        { toString: throws, valueOf: throws, [Symbol.toPrimitive]: throws }, { toString: counts }, { valueOf: counts }, { [Symbol.toPrimitive]: counts },
        Object.assign(["refuse"], { toString: counts, join: counts }),
        new Proxy({}, { get: throws, getOwnPropertyDescriptor: throws, getPrototypeOf: throws, has: throws, ownKeys: throws }),
    ];
    for (const [i, v] of values.entries()) assert.equal(onAskOf(v), "ask", `value ${i}`);
    assert.equal(conversions, 0, "no conversion of any value ran");
});

// ===== what the page is told, and what a model is offered =====

// --- R2 ---

test("a page-world exec given on_ask, world and expect_ms: the page receives its js and none of the three, the run asks no task card, and a worker isolated exec with the same arguments refuses its would-ask call", T, async () => {
    const sent = [];
    const JS = "window.a = 1; return 'x'";
    const r = worker({
        config: { cdp: false },
        calls: [{ name: "exec", args: { js: JS, on_ask: "refuse", world: "page", expect_ms: 30 } }],
        onTabMessage: (msg) => { if (msg.type !== "RUN_TOOL_IN_PAGE" || msg.payload.name !== "exec") return undefined; sent.push(plain(msg.payload)); return msg.payload.finish ? { result: "" } : msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry ? {} : { result: "FROM THE PAGE" }; },
    });
    try {
        await r.bg.context.__mlStartUserRunForTest(SITE.id, { task: "run it", hud: "quiet", surface: "hud" });
        await until(() => r.bodies.length > 1, "the exec's result");
        const result = String(r.bodies[1].messages.at(-1).content);
        assert.ok(result.includes("FROM THE PAGE"), result);
        assert.ok(!result.includes("Detached:"), result);
        const runs = sent.filter((p) => !p.finish && !p.renderOnly && !p.precheck && !p.readonlyTry);
        assert.equal(runs.length, 1, JSON.stringify(sent));
        assert.deepEqual(runs[0].args, { js: JS }, "the js arrives, and neither world, expect_ms nor on_ask does");
        for (const p of sent) for (const k of ["on_ask", "world", "expect_ms"]) assert.ok(!(k in (p.args ?? {})), `${k} in ${JSON.stringify(p)}`);
        assert.deepEqual(r.taskEvents(), [], "no task ask");
    } finally { await r.end(); }
    // Control: the worker's isolated exec with the same argument shapes and on_ask "refuse" refuses its would-ask ml.sh call.
    const c = await execRun("refuse");
    try {
        c.call();
        await until(() => c.answers.length > 0, "the world to be answered");
        assert.ok(isoRefusedByOption(c.answers[0]), c.answers[0]);
        assert.deepEqual(ran(c.host), [], "the program did not run");
    } finally { await c.end(); }
});

// --- R6: the offer ---

test("an attended worker-built run's tool list carries on_ask on exec and python_exec only, with enum ask/refuse and ON_ASK_PARAM, and fetch_url carries none", T, async () => {
    const r = worker();
    try {
        await r.bg.context.__mlStartUserRunForTest(SITE.id, { task: "read it", surface: "hud" });
        await until(() => r.bodies.length > 0, "the model's request");
        const body = r.bodies[0];
        assert.deepEqual(having(body, "on_ask"), ["exec", "python_exec"]);
        for (const name of ["exec", "python_exec"]) {
            const tool = body.tools.find((t) => t.function.name === name);
            assert.deepEqual(tool.function.parameters.properties.on_ask, { type: "string", enum: ["ask", "refuse"], description: ON_ASK_PARAM }, name);
        }
        for (const tool of body.tools.filter((t) => !["exec", "python_exec"].includes(t.function.name))) assert.ok(!hasKey(tool, "on_ask"), tool.function.name);
        const fetchUrl = body.tools.find((t) => t.function.name === "fetch_url");
        assert.ok(fetchUrl, "control: fetch_url is offered");
        assert.ok(!hasKey(fetchUrl, "on_ask"), "fetch_url offers no on_ask");
    } finally { await r.end(); }
});

test("an unattended run's tool list carries on_ask nowhere, and fetch_url carries none in either run", T, async () => {
    const r = await storedRun({ unattended: true });
    try {
        await until(() => r.bodies.length > 0, "the model's request");
        const body = r.bodies[0];
        assert.deepEqual(having(body, "on_ask"), []);
        for (const tool of body.tools) assert.ok(!hasKey(tool, "on_ask"), tool.function.name);
        assert.ok(having(body, "expect_ms").includes("exec"), "control: exec was offered");
        assert.ok(having(body, "expect_ms").includes("python_exec"), "control: python_exec was offered");
        const fetchUrl = body.tools.find((t) => t.function.name === "fetch_url");
        assert.ok(fetchUrl, "control: fetch_url is offered");
        assert.ok(!hasKey(fetchUrl, "on_ask"), "fetch_url offers no on_ask");
    } finally { await r.end(); }
});

// --- R7: a page's own tool list ---

test("a page-built run's tool list carries no on_ask and no expect_ms, and a worker-built run's carries on_ask on exec and python_exec", T, async () => {
    const tools = PAGE_TOOLS();
    const r = worker({ openTabs: [{ ...SITE, url: BUILDER, documentId: "doc-1" }] });
    try {
        const sender = { tab: { id: SITE.id, url: BUILDER }, url: BUILDER, origin: new URL(BUILDER).origin, frameId: 0, documentId: "doc-1" };
        void r.bg.send({ type: "START_RUN", payload: pagePayload(runIdOf("rt-on-ask-page-defs"), tools) }, sender);
        await until(() => r.bodies.length > 0, "the model's request");
        assert.deepEqual((r.bodies[0].tools ?? []).map((t) => t.function.name).sort(), tools.map((t) => t.name).sort(), "the page's tools reached the model");
        assert.deepEqual(having(r.bodies[0], "on_ask"), []);
        assert.deepEqual(having(r.bodies[0], "expect_ms"), []);
        for (const tool of r.bodies[0].tools) { assert.ok(!hasKey(tool, "on_ask"), tool.function.name); assert.ok(!hasKey(tool, "expect_ms"), tool.function.name); }
    } finally { await r.end(); }
    const w = worker();
    try {
        await w.bg.context.__mlStartUserRunForTest(SITE.id, { task: "read it", surface: "hud" });
        await until(() => w.bodies.length > 0, "the model's request");
        assert.deepEqual(having(w.bodies[0], "on_ask"), ["exec", "python_exec"]);
    } finally { await w.end(); }
});

// ===== what on_ask does to a detached cell's later calls =====

/** The card a detached python cell's call raises stays pending under a counted bound, and only its answer runs the call. */
async function cardThenApprove(r, call, what, url) {
    await until(() => r.pendingCards().length > 0, () => `a pending card for ${what} (task events ${JSON.stringify(r.taskEvents().map((e) => [e.ask.state, e.ask.refused, e.ask.note]))})`);
    assert.equal(r.pendingCards().length, 1, `one pending card for ${what}`);
    await sleep(40);
    assert.equal(r.pendingCards().length, 1, `the card stays pending for ${what}`);
    assert.equal(r.fetched(url), 0, `nothing was requested before the answer for ${what}`);
    const ev = r.pendingCards()[0];
    void r.bg.send({ type: "SET_APPROVAL", payload: { runId: ev.id, seq: ev.ask.task.seq, ask: ev.ask.id, decision: true } });
    const a = await awaitCall(call, () => `the call after the approval for ${what}`);
    assert.equal(a.error, undefined, JSON.stringify(a));
    await until(() => r.fetched(url) === 1, () => `the allowed call to run for ${what}`);
    await sleep(20);
    assert.equal(r.fetched(url), 1, `it ran once for ${what}`);
    assert.deepEqual(r.pendingCards(), [], `no pending card is left for ${what}`);
}
/** A detached python cell given a value for on_ask asks its later call, and its detach text holds the ask sentence. */
async function cellCardAsksAndRuns(r, what) {
    await until(() => r.text(), () => `the detach text for ${what}`);
    const text = r.text();
    assert.equal(count(text, SENTENCE.ask), 1, `${what}: ${text}`);
    assert.equal(count(text, SENTENCE.refuse), 0, `${what}: ${text}`);
    assert.equal(count(text, SENTENCE.unattended), 0, `${what}: ${text}`);
    await cardThenApprove(r, wireCall(r.bg, r.wire, "fetch", [OTHER]), what, OTHER);
}

// --- R4: every value that is not "refuse" asks ---

for (const v of JSON_VALUES) {
    const label = JSON.stringify(v);
    test(`python_exec given on_ask ${label}: a detached cell's later call raises a card that stays pending until answered, and the detach text carries the ask sentence`, T, async () => {
        const r = await pyCell(v);
        try { await cellCardAsksAndRuns(r, `python_exec on_ask ${label}`); } finally { await r.end(); }
    });
}
for (const [name, v] of [["on_ask \"ask\"", "ask"], ["no on_ask", undefined]]) {
    test(`control (${name}): a detached python_exec cell's later call raises a card that stays pending and runs once answered`, T, async () => {
        const r = await pyCell(v);
        try { await cellCardAsksAndRuns(r, `python_exec ${name}`); } finally { await r.end(); }
    });
}

/** The card a detached isolated exec's call raises stays pending under a counted bound, and only its answer runs the program. */
async function execCardAsksAndRuns(r, what) {
    const text = r.text();
    assert.equal(count(text, SENTENCE.ask), 1, `${what}: ${text}`);
    assert.equal(count(text, SENTENCE.refuse), 0, `${what}: ${text}`);
    assert.equal(count(text, SENTENCE.unattended), 0, `${what}: ${text}`);
    r.call();
    await until(() => r.taskEvents.some((e) => e.ask.state === "pending"), () => `a pending card for ${what} (task events ${JSON.stringify(r.taskEvents.map((e) => [e.ask.state, e.ask.refused, e.ask.note]))})`);
    assert.equal(gates(r.bg).length, 1, `one gate for ${what}`);
    await sleep(40);
    assert.equal(gates(r.bg).length, 1, `the card stays pending for ${what}`);
    assert.equal(ran(r.host).length, 0, `the program did not run before the answer for ${what}`);
    const ev = r.taskEvents.find((e) => e.ask.state === "pending");
    void r.answer({ seq: ev.ask.task.seq, id: ev.ask.id }, true);
    await until(() => r.answers.length > 0, () => `the world to be answered for ${what}`);
    await sleep(20);
    assert.equal(ran(r.host).length, 1, `the program ran once for ${what}: ${JSON.stringify(r.host.calls)}`);
}
for (const v of JSON_VALUES) {
    const label = JSON.stringify(v);
    test(`exec given on_ask ${label}: a detached isolated exec's later ml.sh call raises a card that stays pending until answered, and the detach text carries the ask sentence`, T, async () => {
        const r = await execRun(v);
        try { await execCardAsksAndRuns(r, `exec on_ask ${label}`); } finally { await r.end(); }
    });
}
for (const [name, v] of [["on_ask \"ask\"", "ask"], ["no on_ask", undefined]]) {
    test(`control (${name}): a detached isolated exec's later ml.sh call raises a card that stays pending and runs once answered`, T, async () => {
        const r = await execRun(v);
        try { await execCardAsksAndRuns(r, `exec ${name}`); } finally { await r.end(); }
    });
}

// --- R5: under "refuse", and the policy decided first ---

test("under on_ask \"refuse\" a detached python cell's would-ask call raises no card and leaves one settled record refused \"option\", and its code reads Denied ending with OPTION_REFUSED; the same route without refuse raises the card", T, async () => {
    const r = await pyCell("refuse");
    try {
        await until(() => r.text(), "the detach");
        assert.equal(count(r.text(), SENTENCE.refuse), 1, r.text());
        const a = await wireCall(r.bg, r.wire, "fetch", [OTHER]);
        assert.equal(a.error?.code, "Denied", JSON.stringify(a));
        assert.ok(a.error.message.endsWith(`(${OPTION_REFUSED})`), a.error.message);
        await until(() => r.taskEvents().length > 0, "the settled record");
        assert.deepEqual(r.taskEvents().map((e) => [e.ask.state, e.ask.refused, e.ask.note]), [["denied", "option", OPTION_REFUSED]]);
        assert.deepEqual(r.pendingCards(), [], "no card");
        assert.equal(r.fetched(OTHER), 0, "nothing was requested");
    } finally { await r.end(); }
    const c = await pyCell(undefined);
    try { await cellCardAsksAndRuns(c, "control python_exec without on_ask"); } finally { await c.end(); }
});

test("under on_ask \"refuse\" a detached isolated exec's would-ask call raises no card and reads OPTION_REFUSED with one settled record refused \"option\"; the same route without refuse raises the card", T, async () => {
    const r = await execRun("refuse");
    try {
        assert.equal(count(r.text(), SENTENCE.refuse), 1, r.text());
        r.call();
        await until(() => r.answers.length > 0, "the world to be answered");
        assert.ok(isoRefusedByOption(r.answers[0]), r.answers[0]);
        await until(() => r.taskEvents.length > 0, "the settled record");
        assert.deepEqual(r.taskEvents.map((e) => [e.ask.state, e.ask.refused, e.ask.note]), [["denied", "option", OPTION_REFUSED]]);
        assert.deepEqual(gates(r.bg), [], "no card");
        assert.deepEqual(r.stepAsks, [], "no step ask");
        assert.deepEqual(ran(r.host), [], "the program did not run");
    } finally { await r.end(); }
    const c = await execRun(undefined);
    try { await execCardAsksAndRuns(c, "control exec without on_ask"); } finally { await c.end(); }
});

test("a call a policy decides follows the policy under on_ask \"refuse\": allow runs with no card, deny reads the policy's reason, and the same call with no policy reads OPTION_REFUSED", T, async () => {
    const allow = await pyCell("refuse", { local: { ml_policies_global: [ALLOW_OTHER] } });
    try {
        await until(() => allow.text(), "the detach");
        const a = await wireCall(allow.bg, allow.wire, "fetch", [OTHER]);
        assert.equal(a.error, undefined, JSON.stringify(a));
        await sleep(20);
        assert.equal(allow.fetched(OTHER), 1, "the allowed call ran");
        assert.deepEqual(allow.taskEvents(), [], "no ask was raised");
        assert.deepEqual(allow.pendingCards(), [], "no card");
    } finally { await allow.end(); }
    const deny = await pyCell("refuse", { local: { ml_policies_global: [DENY_OTHER] } });
    try {
        await until(() => deny.text(), "the detach");
        const a = await wireCall(deny.bg, deny.wire, "fetch", [OTHER]);
        assert.equal(a.error?.code, "Denied", JSON.stringify(a));
        assert.ok(a.error.message.includes("no other.example"), a.error.message);
        assert.ok(!a.error.message.includes(OPTION_REFUSED), a.error.message);
        assert.deepEqual(deny.taskEvents(), [], "no settled ask record");
        assert.deepEqual(deny.pendingCards(), [], "no card");
        assert.equal(deny.fetched(OTHER), 0, "nothing was requested");
    } finally { await deny.end(); }
    const control = await pyCell("refuse");
    try {
        await until(() => control.text(), "the detach");
        const a = await wireCall(control.bg, control.wire, "fetch", [OTHER]);
        assert.equal(a.error?.code, "Denied", JSON.stringify(a));
        assert.ok(a.error.message.endsWith(`(${OPTION_REFUSED})`), a.error.message);
    } finally { await control.end(); }
});

// --- R8: an unattended run ignores the option whatever its value ---

test("an unattended run's detached cell ignores on_ask for every value: refused with state unattended and no option refusal, its detach text carrying the nobody-to-ask sentence", T, async () => {
    for (const v of R8_VALUES) {
        const label = `on_ask ${JSON.stringify(v)}`;
        const r = await storedRun({ unattended: true, calls: [{ name: "python_exec", args: withOption({ code: "await long_job()", expect_ms: 30 }, v) }], maxSteps: 5 });
        try {
            await until(() => r.bodies.length >= 2 && r.wires.length === 1, () => `the detachment for ${label} (bodies ${r.bodies.length}, wires ${r.wires.length})`);
            const text = String(r.bodies[1].messages.at(-1).content);
            assert.ok(text.startsWith("Detached: python_exec"), `${label}: ${text}`);
            assert.equal(count(text, SENTENCE.unattended), 1, `${label}: ${text}`);
            assert.equal(count(text, SENTENCE.ask), 0, `${label}: ${text}`);
            assert.equal(count(text, SENTENCE.refuse), 0, `${label}: ${text}`);
            const a = await wireCall(r.bg, r.wires[0], "fetch", [OTHER]);
            assert.equal(a.error?.code, "Denied", `${label}: ${JSON.stringify(a)}`);
            assert.ok(a.error.message.includes("this run has nobody to ask"), `${label}: ${a.error.message}`);
            assert.ok(!a.error.message.includes(OPTION_REFUSED), `${label}: ${a.error.message}`);
            await until(() => r.taskEvents().length === 1, () => `one settled record for ${label} (${JSON.stringify(r.taskEvents().map((e) => [e.ask.state, e.ask.refused, e.ask.note]))})`);
            const ev = r.taskEvents()[0];
            assert.equal(ev.ask.state, "unattended", label);
            assert.equal(ev.ask.note, "this run has nobody to ask", label);
            assert.equal(ev.ask.refused, undefined, label);
            assert.deepEqual(r.pendingCards(), [], `no card for ${label}`);
            assert.equal(r.fetched(OTHER), 0, `nothing was requested for ${label}`);
        } finally { await r.end(); }
    }
});

test("controls: the same detached cell attended under refuse reads OPTION_REFUSED and the refuse sentence; under ask it shows a card", T, async () => {
    const refused = await storedRun({ unattended: false, calls: [{ name: "python_exec", args: { code: "await long_job()", expect_ms: 30, on_ask: "refuse" } }] });
    try {
        await until(() => refused.bodies.length >= 2 && refused.wires.length === 1, () => `the refuse detachment (bodies ${refused.bodies.length}, wires ${refused.wires.length})`);
        const refuseText = String(refused.bodies[1].messages.at(-1).content);
        assert.ok(refuseText.startsWith("Detached: python_exec"), refuseText);
        assert.equal(count(refuseText, SENTENCE.refuse), 1, refuseText);
        assert.equal(count(refuseText, SENTENCE.unattended), 0, refuseText);
        const a = await wireCall(refused.bg, refused.wires[0], "fetch", [OTHER]);
        assert.equal(a.error?.code, "Denied", JSON.stringify(a));
        assert.ok(a.error.message.endsWith(`(${OPTION_REFUSED})`), a.error.message);
        await until(() => refused.taskEvents().some((e) => e.ask.state === "denied" && e.ask.refused === "option"), "the refuse task's settled record");
        assert.equal(refused.fetched(OTHER), 0, "the refused task never ran");
    } finally { await refused.end(); }
    const asked = await storedRun({ unattended: false, calls: [{ name: "python_exec", args: { code: "await long_job()", expect_ms: 30, on_ask: "ask" } }] });
    try {
        await until(() => asked.bodies.length >= 2 && asked.wires.length === 1, () => `the ask detachment (bodies ${asked.bodies.length}, wires ${asked.wires.length})`);
        const askText = String(asked.bodies[1].messages.at(-1).content);
        assert.ok(askText.startsWith("Detached: python_exec"), askText);
        assert.equal(count(askText, SENTENCE.ask), 1, askText);
        assert.equal(count(askText, SENTENCE.unattended), 0, askText);
        await cardThenApprove(asked, wireCall(asked.bg, asked.wires[0], "fetch", [OTHER2]), "the attended ask cell", OTHER2);
    } finally { await asked.end(); }
});

// --- R9: a page-built run never detaches on the option ---

const R9 = [
    { name: "exec", plainArgs: { js: "return 1", expect_ms: 30 }, refuseArgs: { js: "return 1", expect_ms: 30, on_ask: "refuse" }, props: { js: { type: "string" }, expect_ms: { type: "number" }, on_ask: { type: "string" } } },
    { name: "python_exec", plainArgs: { code: "await long_job()", expect_ms: 30 }, refuseArgs: { code: "await long_job()", expect_ms: 30, on_ask: "refuse" }, props: { code: { type: "string" }, expect_ms: { type: "number" }, on_ask: { type: "string" } } },
];
for (const { name, plainArgs, refuseArgs, props } of R9) {
    test(`a page-built run's ${name} given on_ask "refuse" does not detach and runs only after the ordinary approval card, as with no on_ask`, T, async () => {
        const tools = [siteToolDef(name, props, true), siteToolDef(name === "exec" ? "python_exec" : "exec", { js: { type: "string" } }, true), siteToolDef("fetch_url", { url: { type: "string" } })];
        const pageRun = async (args, runId) => {
            const sent = [];
            const r = worker({ openTabs: [{ ...SITE, url: BUILDER }], autoApprove: false, calls: [{ name, args }], onTabMessage: (msg) => {
                if (msg.type !== "RUN_TOOL_IN_PAGE" || msg.payload.name !== name) return undefined;
                sent.push(plain(msg.payload));
                if (msg.payload.finish) return { result: "" };
                if (msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
                return { result: "FROM THE PAGE" };
            } });
            const ranToPage = () => sent.filter((p) => !p.finish && !p.renderOnly && !p.precheck && !p.readonlyTry);
            try {
                r.bg.commit?.(SITE.id, { documentId: "doc-1", url: BUILDER });
                const sender = { tab: { id: SITE.id, url: BUILDER }, url: BUILDER, origin: new URL(BUILDER).origin, frameId: 0, documentId: "doc-1" };
                void r.bg.send({ type: "START_RUN", payload: pagePayload(runId, tools) }, sender);
                await until(() => r.cards.length > 0, () => `the ${name} approval card for ${JSON.stringify(args)} (bodies ${r.bodies.length})`);
                assert.equal(r.cards.length, 1, `one card for ${JSON.stringify(args)}`);
                assert.equal(r.cards[0].tool, name);
                await sleep(40);
                assert.equal(r.cards.length, 1, "the card stays pending");
                assert.equal(ranToPage().length, 0, "nothing was sent to the page before the answer");
                assert.deepEqual(r.taskEvents(), [], "no task ask");
                void r.bg.send({ type: "SET_APPROVAL", payload: { runId: r.cards[0].id, seq: r.cards[0].seq, decision: true } });
                await until(() => r.bodies.length > 1, () => `the tool's result for ${JSON.stringify(args)}`);
                const result = String(r.bodies[1].messages.at(-1).content);
                assert.ok(result.includes("FROM THE PAGE"), result);
                assert.ok(!result.includes("Detached:"), result);
                assert.ok(!result.includes(OPTION_REFUSED), result);
                assert.equal(ranToPage().length, 1, JSON.stringify(sent));
                assert.deepEqual(r.taskEvents(), [], "no task ask after the run");
                assert.deepEqual(await taskRows(r.bg), [], "no task rows");
                assert.deepEqual(Object.keys(r.bg.sessionStore).filter((k) => k.startsWith("ml_tasks:")), [], "no task stored");
                return { cardTool: r.cards[0].tool, args: ranToPage()[0].args, result };
            } finally { await r.end(); }
        };
        const plainOut = await pageRun(plainArgs, runIdOf(`rt-on-ask-page-${name}-plain`));
        const refuseOut = await pageRun(refuseArgs, runIdOf(`rt-on-ask-page-${name}-refuse`));
        assert.equal(refuseOut.cardTool, plainOut.cardTool);
        assert.equal(refuseOut.result, plainOut.result, "the model reads the same result");
        if (name === "exec") assert.deepEqual(refuseOut.args, plainOut.args, "the page receives the same exec arguments");
        else assert.equal(refuseOut.args.code, plainOut.args.code, "the page's python_exec receives the code");
    });
    test(`control: a worker-built run's ${name} given on_ask "refuse" refuses with OPTION_REFUSED and no card, and without it raises the card`, T, async () => {
        if (name === "python_exec") {
            const r = await pyCell("refuse");
            try {
                await until(() => r.text(), "the detach");
                const a = await wireCall(r.bg, r.wire, "fetch", [OTHER]);
                assert.equal(a.error?.code, "Denied", JSON.stringify(a));
                assert.ok(a.error.message.endsWith(`(${OPTION_REFUSED})`), a.error.message);
                assert.deepEqual(r.pendingCards(), [], "no card");
            } finally { await r.end(); }
            const c = await pyCell(undefined);
            try { await cellCardAsksAndRuns(c, "control python_exec without on_ask"); } finally { await c.end(); }
        } else {
            const r = await execRun("refuse");
            try {
                r.call();
                await until(() => r.answers.length > 0, "the world to be answered");
                assert.ok(isoRefusedByOption(r.answers[0]), r.answers[0]);
                assert.deepEqual(gates(r.bg), [], "no card");
                assert.deepEqual(ran(r.host), [], "the program did not run");
            } finally { await r.end(); }
            const c = await execRun(undefined);
            try { await execCardAsksAndRuns(c, "control exec without on_ask"); } finally { await c.end(); }
        }
    });
}

// ===== an ask already waiting on the step when the cell detaches =====

/** The latest copy of one ask id in the step asks (`agent-step` events). */
function stepAsk(run, id) { let last; for (const e of run.events) if (e.kind === "agent-step") for (const a of e.asks ?? []) if (a.id === id) last = a; return last; }
/** Every copy of one ask id in the step asks, in order. */
const stepStates = (run, id) => run.events.filter((e) => e.kind === "agent-step" && (e.asks ?? []).some((a) => a.id === id)).map((e) => e.asks.find((a) => a.id === id).state);
/** The latest copy of one ask id in the task asks (`agent-task-ask` events). */
function taskAsk(run, id) { let last; for (const e of run.events) if (e.kind === "agent-task-ask" && e.ask?.id === id) last = e.ask; return last; }
/** The states one ask id was sent through in the task asks, in order. */
const taskStates = (run, id) => run.events.filter((e) => e.kind === "agent-task-ask" && e.ask.id === id).map((e) => e.ask.state);
/** The ids of the fetch asks the cell raised on its step, in raise order (each once). */
function earlyAskIds(run) { const ids = []; for (const e of run.events) if (e.kind === "agent-step") for (const a of e.asks ?? []) if (a.kind === "fetch" && !ids.includes(a.id)) ids.push(a.id); return ids; }
const events0 = (run) => run.events.find((e) => e.kind === "agent-step")?.id;
const stepSeqOf = (run, id) => run.events.find((e) => e.kind === "agent-step" && (e.asks ?? []).some((a) => a.id === id))?.seq;
const answer = (bg, payload, sender) => { void bg.send({ type: "SET_APPROVAL", payload }, sender); };
const fetchCount = (bg, url = OTHER) => bg.calls.filter((c) => c.url === url).length;

/**
 * A worker-built run whose python_exec cell (carrying `onAsk`) outruns its 30 ms lease with one fetch ask waiting on the
 * step from before the lease. `awaitAsk` false lets the cell go on without a pending ask (a policy allows the call);
 * `beforeStart(self)` runs in the cell before PY_STARTED.
 */
async function earlyRun({ onAsk, local, awaitAsk = true, beforeStart } = {}) {
    let release;
    const held = new Promise((r) => { release = r; });
    let first;
    const events = [];
    const early = [];
    const self = { events, early };
    const calls = [{ name: "python_exec", args: withOption({ code: "await long_job()", expect_ms: 30 }, onAsk) }];
    const r = await wireRun(async (wire, bg, msg) => {
        if (first) return;
        first = wire;
        early.push(wireCall(bg, wire, "fetch", [OTHER]));
        if (awaitAsk) await until(() => earlyAskIds(self).length >= 1 && events.some((e) => e.kind === "agent-step" && (e.asks ?? []).some((a) => a.state === "pending")), "the early fetch's step ask before the detach");
        await beforeStart?.(self, wire, bg);
        void bg.send({ type: "PY_STARTED", cell: msg.cell, client: wire.client, startedAt: Date.now() }, { ...OFFSCREEN });
        await held;
    }, {
        calls, openTabs: [SITE], bodies: BODIES, ...(local ? { local } : {}), onEvent: (e) => { events.push(e); },
    });
    return Object.assign(self, r, {
        get first() { return first; },
        release: () => { release(); },
        taskAsks: () => events.filter((e) => e.kind === "agent-task-ask"),
        pendingTaskCards: () => latestAskEvents(events).filter((e) => e.ask.state === "pending"),
    });
}
async function finish(run) { try { run.release(); } catch { /* released */ } await run.bg.context.__mlCancelAllRunsForTest(); }

// --- R10: an ask waiting at the detach under "refuse" ---

test("under on_ask \"refuse\" an ask waiting on the step when the cell detaches settles denied with OPTION_REFUSED and refused \"option\", with no task card, and approving its id afterwards runs nothing", T, async () => {
    const r = await earlyRun({ onAsk: "refuse" });
    try {
        const id = earlyAskIds(r)[0];
        assert.ok(id, "the early fetch raised a step ask");
        await until(() => taskAsk(r, id)?.state === "denied", () => `the moved ask to settle denied (task asks ${JSON.stringify(r.taskAsks().map((e) => [e.ask.id, e.ask.state, e.ask.refused, e.ask.note]))}; step ${JSON.stringify(stepStates(r, id))})`);
        assert.deepEqual(stepStates(r, id).slice(0, 1), ["pending"], "it was pending on the step before the detach");
        assert.equal(stepAsk(r, id).state, "denied", "no pending step copy is left");
        assert.equal(taskAsk(r, id).state, "denied");
        assert.equal(taskAsk(r, id).refused, "option");
        assert.equal(taskAsk(r, id).note, OPTION_REFUSED);
        assert.deepEqual(taskStates(r, id), ["denied"], "one settled copy, never pending on the task");
        assert.deepEqual(r.pendingTaskCards(), [], "no task card");
        const o = await awaitCall(r.early[0], "the early call's outcome under refuse");
        assert.equal(o.error?.code, "Denied", JSON.stringify(o));
        assert.ok(o.error.message.endsWith(`(${OPTION_REFUSED})`), o.error.message);
        assert.equal(fetchCount(r.bg), 0, "nothing ran");
        // Approving the old ask id afterwards, by either the task's seq or the step's, runs nothing.
        answer(r.bg, { runId: r.hash, seq: taskAsk(r, id).task.seq, ask: id, decision: true });
        answer(r.bg, { runId: r.hash, seq: stepSeqOf(r, id), ask: id, decision: true });
        await sleep(120);
        assert.equal(fetchCount(r.bg), 0, "approving the settled ask ran nothing");
        assert.deepEqual(taskStates(r, id), ["denied"], "its record is unchanged");
    } finally { await finish(r); }
});

test("control: the same approve call on a live ask under on_ask \"ask\" moves the ask to a task card and runs the call once", T, async () => {
    const r = await earlyRun({ onAsk: "ask" });
    try {
        const id = earlyAskIds(r)[0];
        assert.ok(id, "the early fetch raised a step ask");
        await until(() => taskAsk(r, id)?.state === "pending", () => `the moved ask's task card (task asks ${JSON.stringify(r.taskAsks().map((e) => [e.ask.id, e.ask.state]))})`);
        assert.deepEqual(stepStates(r, id).slice(0, 1), ["pending"]);
        assert.equal(stepAsk(r, id).state, "moved");
        assert.equal(fetchCount(r.bg), 0, "nothing ran before the answer");
        const seq = taskAsk(r, id).task.seq;
        answer(r.bg, { runId: r.hash, seq, ask: id, decision: true });
        const o = await awaitCall(r.early[0], "the early call's outcome after approving the live ask");
        assert.equal(o.error, undefined, JSON.stringify(o));
        await until(() => fetchCount(r.bg) === 1, "the approved call to run");
        await sleep(20);
        assert.equal(fetchCount(r.bg), 1, "it ran once");
        assert.deepEqual(taskStates(r, id), ["pending", "allowed"]);
    } finally { await finish(r); }
});

test("control: under on_ask \"refuse\" a call a policy allows before the detach runs once with no card", T, async () => {
    let before;
    const r = await earlyRun({ onAsk: "refuse", local: { ml_policies_global: [ALLOW_OTHER] }, awaitAsk: false, beforeStart: async (self) => { before = await self.early[0]; } });
    try {
        assert.equal(before?.error, undefined, JSON.stringify(before));
        assert.equal(fetchCount(r.bg), 1, "the allowed call ran before the detach");
        assert.deepEqual(r.taskAsks(), [], "no task ask");
        await sleep(60);
        assert.equal(fetchCount(r.bg), 1, "the call ran once");
        assert.deepEqual(r.taskAsks(), [], "the detach raised no task ask for an allowed call");
        assert.deepEqual(earlyAskIds(r), [], "no step ask was raised");
    } finally { await finish(r); }
});

// --- R11: the option is the task's, not the call's ---

test("a detached cell under on_ask \"ask\" whose own call carries on_ask \"refuse\" still raises a card that only an answer resolves, and the plain call on the same member behaves the same", T, async () => {
    const r = await pyCell("ask");
    try {
        await until(() => r.text(), "the detach");
        await cardThenApprove(r, wireCall(r.bg, r.wire, "fetch", [OTHER]), "the plain control call", OTHER);
        await cardThenApprove(r, wireCall(r.bg, r.wire, "fetch", [OTHER2], { on_ask: "refuse" }), 'a call whose envelope says on_ask "refuse"', OTHER2);
        await cardThenApprove(r, wireCall(r.bg, r.wire, "fetch", [OTHER3, {}, { on_ask: "refuse" }]), 'a call whose arguments carry on_ask "refuse"', OTHER3);
    } finally { await r.end(); }
});

test("a detached cell under on_ask \"refuse\" whose own call carries on_ask \"ask\" is still refused with OPTION_REFUSED on every call, as the plain call on the same member is", T, async () => {
    const r = await pyCell("refuse");
    try {
        await until(() => r.text(), "the detach");
        const calls = [
            ["the plain control call", OTHER, wireCall(r.bg, r.wire, "fetch", [OTHER])],
            ['a call whose envelope says on_ask "ask"', OTHER2, wireCall(r.bg, r.wire, "fetch", [OTHER2], { on_ask: "ask" })],
            ['a call whose arguments carry on_ask "ask"', OTHER3, wireCall(r.bg, r.wire, "fetch", [OTHER3, {}, { on_ask: "ask" }])],
        ];
        for (const [what, url, pending] of calls) {
            const a = await awaitCall(pending, () => `the refused call for ${what}`);
            assert.equal(a.error?.code, "Denied", `${what}: ${JSON.stringify(a)}`);
            assert.ok(a.error.message.endsWith(`(${OPTION_REFUSED})`), `${what}: ${a.error.message}`);
            assert.equal(r.fetched(url), 0, `${what}: nothing was requested`);
        }
        await sleep(20);
        assert.deepEqual(r.pendingCards(), [], "no card");
        assert.ok(r.taskEvents().length >= 3, "one settled record per call");
        for (const e of r.taskEvents()) assert.deepEqual([e.ask.state, e.ask.refused, e.ask.note], ["denied", "option", OPTION_REFUSED]);
    } finally { await r.end(); }
});

// --- R12: a page cannot set the option on its run ---

test("a page's START_RUN carrying on_ask at its top level, in its rebuild options and in a tool call's arguments stores no task holding \"refuse\" and the call shows the ordinary approval card", T, async () => {
    const taskAsks = [], sent = [];
    const r = worker({
        openTabs: [{ ...SITE, url: BUILDER }], autoApprove: false, calls: [{ name: "python_exec", args: { code: "await long_job()", expect_ms: 30, on_ask: "refuse" } }],
        onTabMessage: (msg) => {
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.kind === "agent-task-ask") taskAsks.push(structuredClone(msg.event));
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            sent.push(plain(msg.payload));
            if (msg.payload.finish) return { result: "" };
            if (msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return { result: "FROM THE PAGE" };
        },
    });
    try {
        r.bg.commit?.(SITE.id, { documentId: "doc-1", url: BUILDER });
        const sender = { tab: { id: SITE.id, url: BUILDER }, url: BUILDER, origin: new URL(BUILDER).origin, frameId: 0, documentId: "doc-1" };
        const p = pagePayload(runIdOf("rt-on-ask-page-smuggle"), PAGE_TOOLS(), { on_ask: "refuse" });
        p.rebuild = { ...p.rebuild, on_ask: "refuse" };
        void r.bg.send({ type: "START_RUN", payload: p }, sender);
        await until(() => r.cards.length > 0, () => `the ordinary approval card for the page's python_exec (cards ${r.cards.length}, bodies ${r.bodies.length})`);
        assert.equal(r.cards[0].tool, "python_exec");
        await sleep(40);
        assert.equal(r.cards.length, 1, "one card, still pending");
        assert.deepEqual(taskAsks, [], "no task ask");
        assert.equal(sent.filter((x) => !x.finish && !x.renderOnly && !x.precheck && !x.readonlyTry).length, 0, "nothing was sent to the page before the answer");
        void r.bg.send({ type: "SET_APPROVAL", payload: { runId: r.cards[0].id, seq: r.cards[0].seq, decision: true } });
        await until(() => r.bodies.length > 1, "the tool's result");
        const result = String(r.bodies[1].messages.at(-1).content);
        assert.ok(result.includes("FROM THE PAGE"), result);
        assert.ok(!result.includes("Detached:"), result);
        assert.ok(!result.includes(OPTION_REFUSED), result);
        assert.deepEqual(Object.keys(r.bg.sessionStore).filter((k) => k.startsWith("ml_tasks:")), [], "no task was stored for the run");
        assert.ok(!JSON.stringify(r.bg.sessionStore).includes('"onAsk":"refuse"'), "no stored task holds refuse");
        assert.deepEqual(await taskRows(r.bg), [], "no task row lists");
        await sleep(40);
        assert.deepEqual(taskAsks, [], "no task ask after the run");
    } finally { await r.end(); }
    // Control: the same tool call with on_ask "refuse" in a run the worker built refuses with OPTION_REFUSED.
    const c = await pyCell("refuse");
    try {
        await until(() => c.text(), "the control's detach");
        const a = await wireCall(c.bg, c.wire, "fetch", [OTHER]);
        assert.equal(a.error?.code, "Denied", JSON.stringify(a));
        assert.ok(a.error.message.endsWith(`(${OPTION_REFUSED})`), a.error.message);
    } finally { await c.end(); }
});

// --- R13: fetch_url does not take the option ---

test("fetch_url given on_ask \"refuse\" asks as it does without it, and an exec on the same run with refuse is refused with OPTION_REFUSED", T, async () => {
    const host = fakeNativeHost();
    const taskEvents = [], answers = [], releases = [];
    let nonce, third;
    const thirdHeld = new Promise((res) => { third = res; });
    const w = worker({
        config: { autoApprovePython: false, shellEnabled: true, shellRoots: ["/w/proj"] },
        local: { ml_policies_global: [ASK_LS] },
        onNative: host.onNative,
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
        calls: [
            { name: "fetch_url", args: { url: OTHER, on_ask: "refuse" } },
            { name: "exec", args: { js: 'return await ml.sh.run(["ls"])', expect_ms: 30, on_ask: "refuse" } },
        ],
        autoApprove: (e) => e.tool !== "fetch_url",
        onEvent: (e) => { if (e?.kind === "agent-task-ask") taskEvents.push(e); },
        // The exec's detach answer is the third model call: held so the turn stays open while the detached task's call is refused.
        beforeReply: async (i) => { if (i === 2) await thirdHeld; },
    });
    w.bg.context.chrome.debugger.onDetach.removeListener ??= () => {};
    w.bg.commit?.(SITE.id, { documentId: "doc-3", url: SITE.url });
    try {
        await w.bg.context.__mlStartUserRunForTest(SITE.id, { task: "run it", hud: "quiet", surface: "hud", maxSteps: 5 }, { approvalRouting: "both" });
        await until(() => w.cards.some((c) => c.tool === "fetch_url"), () => `the fetch_url approval card (cards ${JSON.stringify(w.cards.map((c) => [c.tool, c.seq]))}, bodies ${w.bodies.length})`);
        await sleep(40);
        assert.equal(w.cards.filter((c) => c.tool === "fetch_url").length, 1, "one fetch_url card, still pending");
        assert.equal(w.fetched(OTHER), 0, "the fetch did not run before the answer");
        const fc = w.cards.find((c) => c.tool === "fetch_url");
        void w.bg.send({ type: "SET_APPROVAL", payload: { runId: fc.id, seq: fc.seq, decision: true } });
        await until(() => w.fetched(OTHER) === 1, () => `the fetch to run after the answer (bodies ${w.bodies.length})`);
        await until(() => w.bodies.length > 1, "the fetch_url result");
        const fetchResult = String(w.bodies[1].messages.at(-1).content);
        assert.ok(!fetchResult.includes("Detached:"), fetchResult);
        assert.ok(!fetchResult.includes(SENTENCE.refuse), fetchResult);
        assert.ok(!fetchResult.includes(OPTION_REFUSED), fetchResult);
        await until(() => releases.length > 0 && nonce !== undefined, "the exec script in its isolated world");
        await until(() => w.bodies.length >= 3, () => `the exec's detach answer (bodies ${w.bodies.length})`);
        const execDetach = String([...w.bodies[2].messages].reverse().find((m) => m.role === "tool")?.content ?? "");
        assert.ok(execDetach.startsWith("Detached: exec"), execDetach);
        assert.equal(count(execDetach, SENTENCE.refuse), 1, execDetach);
        assert.equal(count(execDetach, SENTENCE.ask), 0, execDetach);
        // After the detach the script's ml.sh call is the task's: its binding post arrives now.
        w.bg.emitDebuggerEvent({ tabId: SITE.id }, "Runtime.bindingCalled", { name: "__mlIsoStream", executionContextId: CTX, payload: JSON.stringify({ nonce, ask: 1, req: { op: "sh", call: "run", args: [["ls"]] } }) });
        await until(() => answers.length > 0, () => `the world to be answered (task events ${JSON.stringify(taskEvents.map((e) => [e.ask.state, e.ask.refused, e.ask.note]))})`);
        assert.ok(isoRefusedByOption(answers[0]), answers[0]);
        await until(() => taskEvents.some((e) => e.ask.state === "denied"), "the exec task's settled refusal");
        assert.ok(taskEvents.every((e) => e.ask.state === "denied" && e.ask.refused === "option" && e.ask.note === OPTION_REFUSED), JSON.stringify(taskEvents.map((e) => [e.ask.state, e.ask.refused, e.ask.note])));
        assert.equal(w.fetched(OTHER), 1, "the fetch ran once");
        assert.equal(ran(host).length, 0, "the exec's program did not run");
    } finally { third(); for (const res of releases) res(undefined); await w.end(); }
});

// --- R14: the option belongs to the call that detached ---

for (const second of [undefined, "ask"]) {
    const secondLabel = second === undefined ? "no on_ask" : `on_ask ${JSON.stringify(second)}`;
    test(`the next python_exec call after a detached "refuse" call detaches with the default ask and its later call raises a task card while the first task still refuses, with ${secondLabel}`, T, async () => {
        let w, releaseSecond, kernelFree, kernelError, cellError;
        const heldSecond = new Promise((res) => { releaseSecond = res; });
        const calls = [
            { name: "python_exec", args: { code: "await long_job()", expect_ms: 30, on_ask: "refuse" } },
            { name: "python_exec", args: withOption({ code: "await long_job()", expect_ms: 30 }, second) },
        ];
        w = worker({
            calls,
            onPyRun: async (msg) => {
                // PY_STARTED is fire-and-forget: the worker answers it with no response, so awaiting bg.send would hang.
                void w.bg.send({ type: "PY_STARTED", cell: msg.cell, client: msg.wire.client, startedAt: Date.now() }, { ...OFFSCREEN });
                if (w.wires.length > 1) { await heldSecond; return { ok: true, value: "cell ran", stdout: "" }; }
                try {
                // The first task's calls while it runs: refused under its own on_ask "refuse".
                await until(async () => (await taskRows(w.bg)).some((row) => row.status === "running"), "the first task's row to run");
                for (let n = 0; n < 2; n++) {
                    const a = await wireCall(w.bg, w.wires[0], "fetch", [OTHER]);
                    assert.equal(a.error?.code, "Denied", JSON.stringify(a));
                    assert.ok(a.error.message.endsWith(`(${OPTION_REFUSED})`), a.error.message);
                }
                await until(() => w.taskEvents().some((e) => e.ask.state === "denied" && e.ask.refused === "option"), () => `the first task's settled refusal (${JSON.stringify(w.taskEvents().map((e) => [e.ask.state, e.ask.refused, e.ask.note]))})`);
                assert.equal(w.fetched(OTHER), 0, "the refused task never ran its call");
                // End the first cell, then wait for the run's kernel lock (a detached cell holds it) to lift.
                kernelFree = (async () => {
                    await until(async () => (await taskRows(w.bg)).every((row) => row.status !== "running"), "the first task's row to end");
                    await sleep(20);
                })().catch((e) => { kernelError = e; throw e; });
                return { ok: true, value: "cell ran", stdout: "" };
                } catch (e) { cellError = e; throw e; }
            },
            // Hold the model's next call until the first cell has ended and the kernel is free.
            beforeReply: async (i) => { if (i !== 1) return; await until(() => kernelFree !== undefined, "the first cell to end"); await kernelFree; },
        });
        try {
            await w.bg.context.__mlStartUserRunForTest(SITE.id, { task: "run it", hud: "quiet", surface: "hud", maxSteps: 5 });
            await until(() => w.bodies.length >= 3 && w.wires.length === 2, () => `both detachments (bodies ${w.bodies.length}, wires ${w.wires.length}${kernelError ? `, kernel wait failed: ${kernelError.message}` : ""}${cellError ? `, cell failed: ${cellError.message}` : ""})`);
            // The first detach answer is the only tool message of the second call; the third carries the second detach and
            // may also carry the first task's completion notice after it, so read the last tool message.
            const lastTool = (body) => String([...body.messages].reverse().find((m) => m.role === "tool")?.content ?? "");
            const textA = lastTool(w.bodies[1]);
            assert.ok(textA.startsWith("Detached: python_exec"), textA);
            assert.equal(count(textA, SENTENCE.refuse), 1, textA);
            assert.equal(count(textA, SENTENCE.ask), 0, textA);
            const textB = lastTool(w.bodies[2]);
            assert.ok(textB.startsWith("Detached: python_exec"), textB);
            assert.equal(count(textB, SENTENCE.ask), 1, textB);
            assert.equal(count(textB, SENTENCE.refuse), 0, textB);
            const pendingB = wireCall(w.bg, w.wires[1], "fetch", [OTHER2]);
            await until(() => w.pendingCards().length === 1, () => `the second task's card (task events ${JSON.stringify(w.taskEvents().map((e) => [e.ask.state, e.ask.refused, e.ask.note]))})`);
            await sleep(40);
            assert.equal(w.pendingCards().length, 1, "the second task's card stays pending");
            assert.equal(w.fetched(OTHER2), 0, "the second task's call did not run before the answer");
            // A settled ask is emitted again on each settle: one ask id per call the first task made (two), its latest
            // copy denied under "option"; the pending card is the second task's own ask.
            const deniedById = new Map(w.taskEvents().filter((e) => e.ask.state === "denied").map((e) => [e.ask.id, e]));
            assert.equal(deniedById.size, 2, `the first task's two refused calls each settle denied (denied ${JSON.stringify([...deniedById.keys()])})`);
            for (const e of deniedById.values()) assert.deepEqual([e.ask.state, e.ask.refused, e.ask.note], ["denied", "option", OPTION_REFUSED]);
            const ev = w.pendingCards()[0];
            assert.ok(!deniedById.has(ev.ask.id), "the waiting ask is the second task's, not one of the first task's refused ones");
            void w.bg.send({ type: "SET_APPROVAL", payload: { runId: ev.id, seq: ev.ask.task.seq, ask: ev.ask.id, decision: true } });
            const b = await awaitCall(pendingB, "the second task's call after its answer");
            assert.equal(b.error, undefined, JSON.stringify(b));
            await until(() => w.fetched(OTHER2) === 1, "the second task's call to run");
            await sleep(20);
            assert.equal(w.fetched(OTHER2), 1, "it ran once");
            assert.equal(w.fetched(OTHER), 0, "the refused task never ran its call");
        } finally { releaseSecond(); await w.end(); }
    });
}

// --- R15: an ask answered before the detach ---

test("an ask approved by the person before the detach is an ordinary step ask: the detach under on_ask \"refuse\" leaves it allowed, and a later call under the task is refused with OPTION_REFUSED", T, async () => {
    let id;
    const r = await earlyRun({
        onAsk: "refuse",
        beforeStart: async (self, _wire, bg) => {
            id = earlyAskIds(self)[0];
            answer(bg, { runId: events0(self), seq: stepSeqOf(self, id), ask: id, decision: true });
            await until(() => stepAsk(self, id)?.state === "allowed", () => `the early ask to be allowed before the detach (step ${JSON.stringify(stepStates(self, id))})`);
        },
    });
    try {
        assert.ok(id, "the early fetch raised a step ask");
        const o = await awaitCall(r.early[0], "the early call's outcome");
        assert.equal(o.error, undefined, JSON.stringify(o));
        await until(() => fetchCount(r.bg, OTHER) === 1, "the approved call to run");
        await sleep(30);
        assert.equal(stepAsk(r, id).state, "allowed", "the step's copy is the answer, not moved or denied");
        assert.ok(!stepStates(r, id).includes("moved"), JSON.stringify(stepStates(r, id)));
        assert.ok(!stepStates(r, id).includes("denied"), JSON.stringify(stepStates(r, id)));
        assert.deepEqual(r.taskAsks().filter((e) => e.ask.id === id), [], "no task ask was raised for the approved ask");
        assert.equal(fetchCount(r.bg, OTHER), 1, "the early call ran once");
        // A later call from the same detached cell is the task's, under the task's on_ask "refuse".
        const later = wireCall(r.bg, r.first, "fetch", [OTHER2]);
        await until(() => r.taskAsks().some((e) => e.ask.id !== id && e.ask.state === "denied"), () => `the later call's settled refusal (task asks ${JSON.stringify(r.taskAsks().map((e) => [e.ask.id, e.ask.state, e.ask.refused, e.ask.note]))})`);
        const a = await awaitCall(later, "the later call under the task");
        assert.equal(a.error?.code, "Denied", JSON.stringify(a));
        assert.ok(a.error.message.endsWith(`(${OPTION_REFUSED})`), a.error.message);
        const refused = r.taskAsks().find((e) => e.ask.id !== id);
        assert.deepEqual([refused.ask.state, refused.ask.refused, refused.ask.note], ["denied", "option", OPTION_REFUSED]);
        assert.deepEqual(r.taskAsks().filter((e) => e.ask.id === id), [], "the early ask never became a task ask");
        assert.equal(stepAsk(r, id).state, "allowed", "and its step copy stays allowed");
        assert.equal(fetchCount(r.bg, OTHER2), 0, "the later call never ran");
    } finally { await finish(r); }
});
