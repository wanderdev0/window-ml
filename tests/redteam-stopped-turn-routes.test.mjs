// redteam-stopped-turn-routes.test.mjs — the red-team rows for a stopped turn's route sends (#2701): what a stopped
// turn's pending send may not do, and what a new turn, a detached task or a page-hosted loop does after the Stop.
//
// Work redteam-e4. The worker bundle runs in node:vm (tests/helpers.js `loadBackground`), driven as tests/ml-wire-harness.mjs
// and tests/review-verify.test.mjs drive it. The rule is stated once here and nowhere in public text.
//
// The stopped-turn cdpClick guard is the worker-built route (a page answer envelope's cdpClick): rows 3 (click stopped
// at its press) and the type row cover it. A page-hosted loop's own tool result never reaches the debugger at all (row 8).

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { wireRun, wireCall, plain, OFFSCREEN, SITE } from "./ml-wire-harness.mjs";

const require = createRequire(import.meta.url);
const { loadBackground, loadPageWorld, jsonResponse, aimAnswer, runIdOf } = require("./helpers");
const T = { timeout: 60000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 5000) => { const t0 = Date.now(); while (!(await f())) { if (Date.now() - t0 > ms) throw new Error("timed out waiting"); await sleep(10); } return true; };
const ORIGIN = new URL(SITE.url).origin;
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const LISTS = { ml_site_schema: 2, ml_site_always: [ORIGIN], ml_site_agents: { [ORIGIN]: "always" } };
const STOP_LANDS_MS = 150;
const NEXT = "https://site.example/next";
const GEOMETRY = { mint: { token: "@pt:0000abcd" }, view: { w: 1024, h: 768, dpr: 1, sx: 0, sy: 0 }, target: { rect: { left: 10, top: 10, right: 210, bottom: 40, width: 200, height: 30 } }, legend: { controls: [], media: [], boundaries: [], text: [], moreControls: 0, moreMedia: 0 }, crossesText: false };
const SEES = (c) => (c.url.endsWith("/api/show") ? jsonResponse({ capabilities: ["completion", "tools", "vision"], model_info: {} }) : undefined);
const isCall = (p) => !!p?.name && !["renderOnly", "precheck", "readonlyTry", "geometry", "finish", "pageRead"].some((k) => p[k]);
const verifyOf = (p) => !!(p && (p.verifyAt || p.verifyViewport || p.verifyText || p.verifyElement || p.verifyFocus));

/**
 * A worker-built run whose model makes `call` (or `calls`), with a Stop that lands at an await `o.at` names, recording
 * every RUN_TOOL_IN_PAGE send to the page by shape, every geometry question and every debugger command, each tagged
 * with the turn (`phase`) and whether the Stop had been asked for yet.
 * @param call the model's call (or `o.calls`)
 * @param o `at(where, detail, type)`: whether the Stop lands here; `answer`: the page's answer to the call; `extra`:
 *   more `wireRun` options; `navigate(bg, hash, pass)`: what a `navigate` answer does; `after(ctx)`: runs after the
 *   turn's first wait, before the cleanup
 */
async function workerCall(call, o = {}) {
    let hash, bg, hit = false, resumed = false, stoppedAsked = false;
    const commands = [], sends = [], questions = [];
    let phase = 1;
    const tag = () => ({ phase, stopped: stoppedAsked });
    const pass = async (where, detail, type) => {
        if (hit || !o.at?.(where, detail, type)) return;
        hit = true;
        void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, { ...EXT });
        stoppedAsked = true;
        await sleep(STOP_LANDS_MS);
        resumed = true;
    };
    const calls = o.calls ?? [call];
    const ctx = { sends, questions, commands, get hash() { return hash; }, setPhase: (n) => { phase = n; }, get stoppedAsked() { return stoppedAsked; } };
    const ownRespond = o.extra?.respond;
    const r = await wireRun(async () => {}, {
        ...o.extra,
        respond: async (c) => { if (c.url.endsWith("/api/show")) await pass("vision"); return ownRespond?.(c); },
        calls, openTabs: [SITE], local: LISTS, configExtra: { autoApproveReadonly: false }, stopped: () => resumed,
        onEvent: (e) => { hash ??= e?.id; },
        beforeModel: (n, b) => {
            if (n !== 0) return;
            bg = b;
            ctx.bg = b;
            const nav = b.context.chrome.webNavigation, getFrame = nav.getFrame;
            nav.getFrame = (...a) => { const st = String(new Error().stack); return pass("frame", st).then(() => getFrame.apply(nav, a)); };
            const tabs = b.context.chrome.tabs, send = tabs.sendMessage;
            tabs.sendMessage = async (...a) => {
                const m = a[1];
                if (m?.type === "CLICK_HIDE" && m.hidden) await pass("hide");
                if (m?.type === "RUN_TOOL_IN_PAGE") sends.push({ payload: plain(m.payload), ...tag() });
                return send.apply(tabs, a);
            };
        },
        onDebuggerCommand: async (method, params) => {
            commands.push({ method, type: params?.type, key: params?.key, ...tag() });
            await pass("command", method, params?.type);
            return o.debug?.(method, params);
        },
        pageAnswer: async (msg) => {
            const p = plain(msg.payload ?? {});
            if (p.geometry) { questions.push({ op: p.geometry.op, ...tag() }); return { result: "", geometry: { seq: p.geometry.seq, reply: GEOMETRY[p.geometry.op] ?? null } }; }
            if (p.pageRead) return { result: "", pageRead: { document: { url: SITE.url, html: "<h1>north</h1>" } } };
            if (!isCall(p)) {
                if (verifyOf(p)) return { result: "the area shows Save" };
                return { result: "" };
            }
            if (p.name === "navigate" && o.navigate) { o.navigate(bg, hash, pass); return { result: "Navigating" }; }
            await o.during?.(bg);
            await pass("answer");
            return o.answer ?? { result: "ran" };
        },
    });
    await sleep(300);
    try {
        await o.after?.(ctx);
        return { ...r, ...ctx, landed: hit && resumed, inputs: commands.filter((c) => /^Input\./.test(c.method)) };
    } finally { await r.bg.context.__mlCancelAllRunsForTest(); }
}

const shaped = (sends, pred) => sends.filter((s) => pred(s.payload));

// --- 1. the three send sites with no row: locate, the page-built ring verify, the navigate verify ---

test("Stop before a locate's first question: the page is asked nothing", T, async () => {
    const call = { name: "locate", args: { description: "the report", strategy: "marks" } };
    const extra = { respond: SEES };
    const whole = await workerCall(call, { extra });
    assert.ok(whole.questions.length > 0, `control: with no Stop the page is asked (${whole.questions.length}; ${JSON.stringify(whole.toolResults).slice(0, 160)})`);
    const run = await workerCall(call, { extra, at: (w, st) => w === "frame" && st.includes("at sendTool") });
    assert.ok(run.landed, `control: the Stop landed there; got ${JSON.stringify(run.questions)}`);
    assert.equal(run.questions.length, 0, `the page was asked after the Stop: ${JSON.stringify(run.questions)}`);
});

test("Stop before a navigate's text verify: no verify is sent to the page", T, async () => {
    const call = { name: "navigate", args: { url: NEXT, verify: "text" } };
    const readopt = (bg, hash, ms) => setTimeout(() => {
        const s = { tab: { id: SITE.id, url: NEXT }, url: NEXT, origin: new URL(NEXT).origin, frameId: 0, documentId: "doc-B" };
        bg.commit(SITE.id, { documentId: "doc-B", url: NEXT });
        void bg.send({ type: "CONTENT_READY" }, s);
        void bg.send({ type: "RUN_READOPTED", payload: { runId: hash, pageInfo: "next" } }, s);
    }, ms);
    const whole = await workerCall(call, { navigate: (bg, hash) => readopt(bg, hash, 20) });
    const all = shaped(whole.sends, (p) => p.verifyText === "strip");
    assert.ok(all.length > 0, `control: with no Stop the verify is sent (${JSON.stringify(whole.sends.map((s) => s.payload))})`);
    const run = await workerCall(call, {
        at: (w) => w === "navigate",
        navigate: (bg, hash, pass) => { setTimeout(() => void pass("navigate"), 10); readopt(bg, hash, 80); },
    });
    assert.ok(run.landed, "control: the Stop landed there");
    assert.equal(shaped(run.sends, (p) => p.verifyText).length, 0, `the verify was sent after the Stop: ${JSON.stringify(run.sends.map((s) => s.payload))}`);
});

test("Stop before a page-built run's ring verify: no verify is sent to the page", T, async () => {
    const SITE7 = { id: 7, windowId: 3, active: true, url: "https://site.example/page", title: "Site" };
    const CAPS = { "text-driver": ["completion", "tools"], "reader-vl": ["completion", "vision"] };
    const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "text-driver", apiFormat: "openai", ocrModel: "reader-vl", debugMode: "off", cdp: true };
    async function pageClickRun(stopAtRelease) {
        const driverBodies = [], verifies = [];
        let bg, hit = false, resumed = false;
        bg = loadBackground({
            config, openTabs: [SITE7], local: LISTS,
            onCaptureTab: async () => "data:image/png;base64,AAAA",
            onDebuggerCommand: async (method, params) => {
                if (stopAtRelease && !hit && method === "Input.dispatchMouseEvent" && params?.type === "mouseReleased") {
                    hit = true;
                    void bg.send({ type: "CANCEL_RUN", payload: { runId: runIdOf("page-run") } }, { ...EXT });
                    await sleep(STOP_LANDS_MS);
                    resumed = true;
                }
                return aimAnswer(method, params, { x: 10, y: 20 });
            },
            onFetch: async (call) => {
                if (call.url.endsWith("/api/show")) { const caps = CAPS[call.body?.model]; return caps ? jsonResponse({ capabilities: caps, model_info: {} }) : jsonResponse({}, 404); }
                if (!call.url.includes("/chat/completions")) return jsonResponse({});
                if (!(Array.isArray(call.body?.tools) && call.body.tools.length)) return jsonResponse({ model: "reader-vl", choices: [{ message: { content: "It changed." } }], usage: { prompt_tokens: 50, completion_tokens: 5 } });
                driverBodies.push(call.body);
                const calls = [{ name: "click", args: { selector: "canvas#board" } }];
                const next = calls[driverBodies.length - 1];
                return next ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${driverBodies.length}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.args) } }] }, finish_reason: "tool_calls" }] })
                    : jsonResponse({ choices: [{ message: { content: "done" } }] });
            },
            onTabMessage: async (_tabId, msg) => {
                if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
                if (msg.type === "SHOT_RECTS") return { vw: 1024, vh: 768, rects: [] };
                if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
                if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
                const p = plain(msg.payload);
                if (p.geometry) return { result: "", geometry: { seq: p.geometry.seq, reply: GEOMETRY[p.geometry.op] ?? null } };
                if (p.finish || p.renderOnly || p.precheck) return { result: "" };
                if (p.name === "click") return { result: "Clicked.", cdpClick: { x: 10, y: 20, verify: true } };
                if (verifyOf(p)) { verifies.push(p); return { result: "the area shows Save" }; }
                return { result: `ran ${p.name}` };
            },
        });
        const tool = (name) => ({ name, description: name, parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [] });
        void bg.send({ type: "START_RUN", payload: { runId: runIdOf("page-run"), task: "do it", systemPrompt: "sys", tools: ["click"].map(tool), model: "text-driver", think: null, maxSteps: 40, surface: "off",
            rebuild: { toolNames: ["click"], model: "text-driver", driverSees: false, visionModel: "reader-vl", groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: true, crossOrigin: false } } },
            { tab: { id: SITE7.id, url: SITE7.url }, url: SITE7.url, frameId: 0 });
        try {
            for (let i = 0; i < 3000; i++) {
                for (const g of bg.context.__mlApprovals.list()) bg.context.__mlApprovals.resolve(g.key, true);
                if (stopAtRelease ? (hit && resumed) : verifies.length > 0) break;
                await sleep(2);
            }
            await sleep(250);
            return { bg, verifies, resumed, hit };
        } finally { await bg.context.__mlCancelAllRunsForTest(); }
    }
    const whole = await pageClickRun(false);
    assert.ok(whole.verifies.some((p) => p.verifyAt), `control: with no Stop the verify is sent (${JSON.stringify(whole.verifies)})`);
    const run = await pageClickRun(true);
    assert.ok(run.hit && run.resumed, "control: the Stop landed there");
    assert.deepEqual(run.verifies, [], `the verify was sent after the Stop: ${JSON.stringify(run.verifies)}`);
});

// --- 2. a new turn started right after the Stop: the stopped turn's pending send is refused, the new turn's goes through ---

test("after a Stop a new turn's same-kind send goes through while the stopped turn's pending send is refused", T, async () => {
    const call = { name: "locate", args: { description: "the report", strategy: "marks" } };
    const extra = { respond: SEES };
    const at = (w, st) => w === "frame" && st.includes("at sendTool");
    const whole = await workerCall(call, { extra });
    assert.ok(whole.questions.length > 0, `control: with no Stop the locate asks the page (${JSON.stringify(whole.questions)})`);
    const run = await workerCall(call, {
        extra, at,
        calls: [call, call],
        after: async (ctx) => {
            await until(() => !ctx.bg.context.__mlRunStateForTest().controllers.includes(ctx.hash));
            const firstTurn = ctx.questions.filter((q) => q.phase === 1).length;
            ctx.setPhase(2);
            assert.equal(await ctx.bg.context.__mlUserRunActionForTest(ctx.hash, "send", { text: "go on", surface: "hud" }), "turn");
            await until(() => ctx.questions.some((q) => q.phase === 2), 6000);
            await sleep(100);
            assert.ok(ctx.stoppedAsked, "control: the Stop was asked for");
            assert.equal(firstTurn, 0, `the stopped turn asked the page nothing: ${JSON.stringify(ctx.questions)}`);
            assert.ok(ctx.questions.some((q) => q.phase === 2), `the new turn's send asked the page: ${JSON.stringify(ctx.questions)}`);
        },
    });
    assert.ok(run.landed, "control: the Stop landed");
});

// --- 3. a click and a type stopped part way: no press after Stop, every press has its release, no further character ---

const PRESS = { mousePressed: "mouseReleased", keyDown: "keyUp", rawKeyDown: "keyUp" };
const unreleased = (list) => list.filter((e, i) => { const [t, k] = e.split(" "); return PRESS[t] && !list.slice(i + 1).includes(k === undefined ? PRESS[t] : `${PRESS[t]} ${k}`); });
const mouse = (run) => run.commands.filter((c) => c.method === "Input.dispatchMouseEvent").map((c) => c.type);
const keys = (run) => run.commands.filter((c) => /KeyEvent$/.test(c.method)).map((c) => `${c.type} ${c.key}`);

test("a debugger click stopped at its press: the press is released and no later press follows", T, async () => {
    const click = { name: "click", args: { selector: "canvas#board" } };
    const answer = { cdpClick: { x: 10, y: 20 } };
    const debug = (m, p) => aimAnswer(m, p, { x: 10, y: 20 });
    const whole = mouse(await workerCall(click, { answer, debug }));
    assert.deepEqual(whole, ["mouseMoved", "mousePressed", "mouseReleased"], "control: with no Stop the click's three events are sent");
    let n = 0;
    const at = (w, d, t) => w === "command" && d === "Input.dispatchMouseEvent" && ++n === 2;
    const run = await workerCall(click, { answer, at, debug });
    assert.ok(run.landed, "control: the Stop landed there");
    assert.deepEqual(mouse(run), ["mouseMoved", "mousePressed", "mouseReleased"], `events: ${JSON.stringify(mouse(run))}`);
    assert.deepEqual(unreleased(mouse(run)), [], "every press has its release");
    assert.deepEqual(run.commands.filter((c) => c.method === "Input.dispatchMouseEvent" && c.stopped && c.type === "mousePressed"), [], "no mouse press was sent after the Stop was asked for");
});

test("a debugger type stopped at its first key: every key pressed is released and no further character is sent", T, async () => {
    const type = { name: "type", args: { selector: "@focus", text: "hi" } };
    const answer = { cdpType: { text: "hi" } };
    const whole = keys(await workerCall(type, { answer }));
    const chars = (list) => list.filter((e, i, l) => e.startsWith("keyDown ") && i + 1 < l.length && l[i + 1] === `keyUp ${e.split(" ")[1]}`).map((e) => e.split(" ")[1]);
    assert.deepEqual(chars(whole), ["h", "i"], `control: with no Stop both characters are sent (${JSON.stringify(whole)})`);
    const run = await workerCall(type, { answer, at: (w, d) => w === "command" && d === "Input.dispatchKeyEvent" });
    assert.ok(run.landed, "control: the Stop landed there");
    const ks = keys(run);
    assert.deepEqual(unreleased(ks), [], `every key pressed has its release: ${JSON.stringify(ks)}`);
    assert.deepEqual(ks, whole.slice(0, ks.length), `only a whole prefix of the typing was sent: ${JSON.stringify(ks)}`);
    assert.ok(chars(ks).length < chars(whole).length, `no remaining characters were sent: ${JSON.stringify(ks)}`);
    assert.deepEqual(run.commands.filter((c) => /KeyEvent$/.test(c.method) && c.stopped && c.type !== "keyUp"), [], "no key down was sent after the Stop was asked for");
});

// --- 4. a detached task of the stopped turn still has its calls served ---

const ALLOW_OTHER = { id: "p-allow-other", scope: "global", consumer: "fetch", effect: "allow", source: "(c) => c.kind === \"fetch\" && c.url.startsWith(\"https://other.example/\")", label: "other.example reads", origin: "person", created: 1760000000000 };
const OTHER = "https://other.example/data.json";

test("after a Stop a detached python cell of that turn still has its policy-allowed fetch and read served", T, async () => {
    let release, releaseTurn, first, bgRef;
    const held = new Promise((r) => { release = r; });
    const turnGate = new Promise((r) => { releaseTurn = r; });
    const calls = [{ name: "python_exec", args: { code: "await long_job()", expect_ms: 30 } }];
    const r = await wireRun(async (wire, bg, msg) => {
        bgRef = bg;
        if (first) return;
        first = wire;
        void bg.send({ type: "PY_STARTED", cell: msg.cell, client: wire.client, startedAt: Date.now() }, { ...OFFSCREEN });
        await held;
    }, {
        calls, openTabs: [SITE], local: { ...LISTS, ml_policies_global: [ALLOW_OTHER] },
        beforeModel: async (n) => { if (n >= calls.length) await turnGate; },
        respond: (c) => (c.url.startsWith(`${OTHER}?n=`) ? new Response("{}", { status: 200, headers: { "content-type": "text/plain" } }) : undefined),
        bodies: { [OTHER]: '{"n":42}' },
    });
    const rowsOf = async () => ((await r.bg.send({ type: "TASK_LIST" }, { ...EXT })).data?.rows ?? []).filter((x) => x.owner?.run === r.hash);
    const pyRow = async () => (await rowsOf()).find((x) => x.kind === "python");
    const fetches = (url) => r.bg.calls.filter((c) => c.url === url).length;
    try {
        await until(async () => (await pyRow())?.status === "running");
        assert.ok(r.bg.context.__mlRunStateForTest().controllers.includes(r.hash), "control: the turn is live");
        void r.bg.send({ type: "CANCEL_RUN", payload: { runId: r.hash } }, { ...EXT });
        releaseTurn();
        await until(() => !r.bg.context.__mlRunStateForTest().controllers.includes(r.hash));
        const fetched = await wireCall(r.bg, first, "fetch", [`${OTHER}?n=4`]);
        assert.equal(fetched.error, undefined, JSON.stringify(fetched).slice(0, 200));
        assert.equal(fetches(`${OTHER}?n=4`), 1, "the request was made");
        assert.equal((await wireCall(r.bg, first, "range", [2])).error, undefined, "a read from the task is served");
        assert.equal((await pyRow()).status, "running", "and the task runs on");
    } finally { release(); await r.bg.context.__mlCancelAllRunsForTest(); }
});

// --- 5. a page-hosted loop's tool result can drive no debugger click ---

test("a page-hosted loop's tool result can drive no debugger click, while a directly made CDP_CLICK does", T, async () => {
    const SITE7 = { id: 7, windowId: 3, active: true, url: "https://site.example/page", title: "Site" };
    const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", cdp: true };
    const debuggerCalls = [];
    const bg = loadBackground({
        config, openTabs: [SITE7], local: LISTS,
        onDebuggerCommand: async (method, params) => { debuggerCalls.push([method, params?.type]); return undefined; },
        onFetch: async () => jsonResponse({}),
    });
    try {
        // The positive control: a CDP_CLICK that reaches the worker does drive the debugger.
        const answer = plain(await bg.send({ type: "CDP_CLICK", payload: { x: 10, y: 20, tabId: SITE7.id } }, {}));
        assert.deepEqual(answer, { ok: true });
        for (let i = 0; i < 20 && !debuggerCalls.some(([m]) => /^Input\./.test(m)); i++) await sleep(10);
        assert.deepEqual(debuggerCalls.filter(([m]) => m === "Input.dispatchMouseEvent").map(([, t]) => t), ["mouseMoved", "mousePressed", "mouseReleased"], "control: the harness sees the debugger call");
        debuggerCalls.length = 0;
        // A page-hosted loop whose tool returns a cdpClick envelope.
        const turns = [
            { content: "", tool_calls: [{ id: "c1", name: "reserved", arguments: {} }] },
            { content: "done", tool_calls: [] },
        ];
        const runtime = [];
        const returnShape = { result: "Clicked.", cdpClick: { x: 10, y: 20, verify: true } };
        const world = loadPageWorld({
            config: { pageApprovalAllowed: false },
            onRuntimeMessage: (m) => {
                runtime.push(m);
                if (m.type === "GET_CONFIG" || m.type === "MODEL_CAPS") return undefined;
                if (m.type === "CDP_CLICK") { void bg.send(m, { tab: { id: SITE7.id }, url: SITE7.url, origin: ORIGIN, frameId: 0 }); return { data: { ok: true } }; }
                const t = turns.shift() ?? { content: "done", tool_calls: [] };
                return { data: t };
            },
        });
        let toolRuns = 0, agentError;
        const reserved = world.ml.defineTool({ name: "reserved", requiresApproval: false, run: () => { toolRuns++; return returnShape; } });
        try {
            await world.ml.agent("x", { host: "page", tools: [reserved], vision: false, approve: () => true, signal: new AbortController().signal });
        } catch (e) { agentError = e; }
        // Counted yields: let any message the loop queued reach the worker.
        for (let i = 0; i < 50; i++) await sleep(0);
        assert.equal(agentError, undefined, `the page-hosted run settled without rejecting: ${agentError?.message ?? agentError}`);
        assert.equal(toolRuns, 1, "control: the page-hosted loop ran the tool once");
        assert.equal(turns.length, 0, "control: the page-hosted loop took both scripted turns");
        assert.equal(runtime.filter((m) => m.type === "CDP_CLICK").length, 0, `a page-hosted loop's tool result sends no CDP_CLICK (${JSON.stringify(runtime.map((m) => m.type))})`);
        assert.deepEqual(debuggerCalls.filter(([m]) => /^Input\./.test(m)), [], "a page-hosted loop's tool result reaches no debugger call");
    } finally { await bg.context.__mlCancelAllRunsForTest(); }
});

// --- 6. gate 7 (placement) under a Stop: the privacy refusal still comes first, and a stopped open is not made ---

test("gate 7: navigateFromNoTab under \"all tabs\" returns the fixed text even when the turn is stopped, and a stopped open under an uncovered switch opens no tab", T, async () => {
    const created = [], listeners = [];
    let stored = { all: true, tabs: [], urls: {}, pending: [] };
    const area = (name) => ({
        get: async (k) => (name === "local" ? { privacyMode: stored } : { privacyModeSession: true }),
        set: async () => {}, remove: async () => {},
    });
    const prev = globalThis.chrome;
    globalThis.chrome = {
        storage: { local: area("local"), session: area("session"), onChanged: { addListener: (f) => listeners.push(f) } },
        permissions: { contains: async () => true },
        tabs: {
            query: async () => [], get: async () => ({ status: "complete" }), create: async (o) => { created.push(o); return { id: 99 }; },
            onUpdated: { addListener() {}, removeListener() {} }, onRemoved: { addListener() {} }, onReplaced: { addListener() {} }, onCreated: { addListener() {} },
        },
        runtime: { getManifest: () => ({ version: "0" }), getURL: (p) => `chrome-extension://test/${p}`, onMessage: { addListener() {} } },
    };
    try {
        const P = await import("../src/sw/sw-privacy.ts");
        const { navigateFromNoTab } = await import("../src/sw/no-tab-nav.ts");
        const { TURN_STOPPED } = await import("../src/sw/sw-call-dispatch.ts");
        P.__resetPrivacyCopy?.();
        const ALL_TABS = await navigateFromNoTab("r1", "https://example.com/", () => true);
        assert.deepEqual(ALL_TABS, { result: P.PRIVACY_REFUSAL }, "under all tabs the fixed text is returned, not the stopped error");
        assert.equal(created.length, 0, "no tab was opened");
        // Positive control of the switch read: "this tab" does not cover this tabless call; with no Stop a tab is opened.
        stored = { all: false, tabs: [7], urls: {}, pending: [] };
        P.__resetPrivacyCopy?.();
        for (const f of listeners) f({ privacyMode: { newValue: stored } }, "local");
        await navigateFromNoTab("r1", "https://example.com/", () => false).catch(() => undefined);
        assert.equal(created.length, 1, "control: with no Stop and an uncovered switch, the tab is opened");
        P.__resetPrivacyCopy?.();
        for (const f of listeners) f({ privacyMode: { newValue: stored } }, "local");
        const stopped = await navigateFromNoTab("r1", "https://example.com/", () => true);
        assert.deepEqual(stopped, { result: `Error: ${TURN_STOPPED}.` }, "a stopped open returns the stopped error");
        assert.equal(created.length, 1, "a stopped open opens no tab");
    } finally { globalThis.chrome = prev; }
});
