// redteam-chat-metadata.test.mjs — what a hostile page, cell, script or stored run must NOT get from `ml.current`'s
// chat metadata (usage, focus, run.backend; PR #2765). Every "absent" row carries a positive control on the same route:
// a worker-built approved script that names the field reads it.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, loadPageWorld } = require("./helpers");

// The mock the worker modules (sw-focus.ts, sw-llm.ts, sw-privacy.ts) call for the direct `withFocus` rows. A run goes
// through the harness's own chrome; these rows call the modules themselves.
const CHAT = "chrome-extension://abc/chat.html";
let stored = {}, win = null, asked = 0;
const area = { get: async (d) => (d && typeof d === "object" && !Array.isArray(d) ? { ...d, ...stored } : { ...stored }), set: async () => {}, remove: async () => {} };
const on = { addListener() {}, removeListener() {} };
const storageHears = [];
/** Store the privacy switch as the person's click does: the worker's copy hears it from storage.onChanged. */
const cover = (tabs) => { const privacyMode = { all: false, tabs, urls: {}, pending: [] }; stored = { privacyMode }; for (const f of storageHears) f({ privacyMode: { newValue: privacyMode } }, "local"); };
const setCfg = (cfg, tabs = []) => { cover(tabs); stored = { ...stored, ...cfg }; };
globalThis.chrome = {
    storage: { sync: area, local: area, session: area, onChanged: { ...on, addListener: (f) => storageHears.push(f) } },
    runtime: { getURL: (p) => `chrome-extension://abc/${p}`, onMessage: on, id: "abc" },
    windows: { getLastFocused: async (opts) => { if (!(opts && opts.populate)) return { focused: false, tabs: [] }; asked++; if (win instanceof Error) throw win; return win; } },
    tabs: { get: async (id) => win?.tabs?.find((t) => t.id === id), onRemoved: on, onUpdated: on },
};
const { withFocus } = await import("../src/sw/sw-focus.ts");
const { snapshotCurrent } = await import("../src/agent/current-context.ts");
const { usageOf } = await import("../src/agent/current-usage.ts");
const { HANDLE_MAP } = await import("../src/page-relay.ts");
const { runOn, returnedValue } = await import("./isolated-harness.mjs");
const { wireRun, wireCall } = await import("./ml-wire-harness.mjs");

// --- fixtures ---

const SITE = "https://site.example/page";
const OTHER_URL = "https://other.example/private?token=SECRET-OTHER-TOKEN";
const OTHER_TITLE = "Secret Other Title";
const PRIVATE_URL = "https://private.example/vault?token=PRIV-TOKEN";
const PRIVATE_TITLE = "Private Vault Title";
const BACKEND_HOST = "open-webui.secret-host.example";
const BACKEND_URL = `https://${BACKEND_HOST}:8443/api/chat/completions?token=SECRET-REG-TOKEN-9`;
const API_KEY = "sk-SECRET-REG-KEY-9";
const MODEL_FILTER = "^default-model$|SECRET-REG-FILTER-9";
const BACKEND_LABEL = "OpenWebUI (server-side tools available)";
const baseConfig = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off" };
const secretConfig = { ...baseConfig, chatUrl: BACKEND_URL, apiKey: API_KEY, modelFilter: MODEL_FILTER };
const OTHER_TAB_WIN = { focused: true, incognito: false, tabs: [{ id: 9, active: true, url: OTHER_URL, title: OTHER_TITLE }] };
const OWN_TAB_WIN = { focused: true, incognito: false, tabs: [{ id: 7, active: true, url: SITE, title: "Site" }] };
const PRIVACY_ON_9 = { all: false, tabs: [9], urls: {}, pending: [] };
const HASH = "5e6f7a80";
const FOCUS_WHERE = ["away", "no-tab", "other-tab", "chat-this-session", "chat-other"];
const PAGE_STARTED = Object.values(HANDLE_MAP).map((e) => e.type);
const TYPES_FLOOR = 25;

/** Field names, labels and values that are the metadata itself: none may appear where a page, cell or error reads. */
const FIELD_CANARIES = ["OpenWebUI", "Ollama (native)", "OpenAI-compatible", "tokensPerSec", "estimatedSystemTokens", "estimatedToolTokens", '"where"', '"usage"', '"focus"'];
/** The registered secret, the server's address and the other tab's URL, title and token. */
const SECRET_CANARIES = [BACKEND_HOST, ":8443", "SECRET-REG-TOKEN-9", API_KEY, "SECRET-REG-FILTER-9", "other.example", "SECRET-OTHER-TOKEN", OTHER_TITLE];
/** Any API-key-shaped token (a word boundary, so "task-specific" is not one). */
const KEY_SHAPE = /\bsk-[A-Za-z0-9_-]{6,}/;

const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hits = (text, list) => list.filter((m) => String(text).includes(m));
const assertNone = (text, list, msg) => { const h = [...hits(text, list), ...(KEY_SHAPE.test(String(text)) ? [KEY_SHAPE.source] : [])]; assert.deepEqual(h, [], `${msg} leaked: ${h.join(", ")}`); };
/** The value an exec returned, parsed when it is JSON and left as text otherwise (a survey returns the value's string). */
const valueOf = (r) => {
    const raw = returnedValue(r);
    if (raw === undefined) throw new Error(`no returned value in: ${String(r).slice(0, 300)}`);
    try { return JSON.parse(raw); } catch { return raw; }
};
const jsonOf = (r) => valueOf(r);
const iso = (js) => () => `globalThis.wrote = 1; ${js}`;
const survey = (js) => () => js;

const PAGE_SENDER = { tab: { id: 7, url: SITE }, url: SITE, frameId: 0, origin: "https://site.example", documentId: "doc-7" };
const EVIL_SITE = "https://evil.example/x";
const EVIL_SENDER = { tab: { id: 9, url: EVIL_SITE }, url: EVIL_SITE, frameId: 0, origin: "https://evil.example", documentId: "doc-9" };
const sendOrTimeout = (bg, msg, sender) => Promise.race([bg.send(msg, sender), new Promise((r) => setTimeout(() => r({ __timeout: true }), 300))]);

/** A `getLastFocused` for a run's worker: counts only the `{populate:true}` reads `readFocus` makes. */
function focusStub(initial) {
    const box = { asked: 0, reply: initial };
    box.win = async (opts) => {
        if (!(opts && opts.populate)) return { focused: false, tabs: [] };
        box.asked++;
        if (box.reply instanceof Error) throw box.reply;
        return box.reply;
    };
    return box;
}
const useFocus = (box) => (bg) => { bg.context.chrome.windows.getLastFocused = box.win; };

/** A snapshot for the direct `withFocus` rows: one message and one call that reported its counts. */
const baseSnap = () => snapshotCurrent({
    run: { id: HASH, model: "m", step: 1, maxSteps: 5, startedTs: 1 },
    messages: [{ role: "user", content: "t" }],
    recorded: [],
    usage: usageOf([{ promptTokens: 100, completionTokens: 10, totalTokens: 110 }]),
    now: 2,
});

/** Timestamps, ids and the run hash differ between two live runs; nothing else in the snapshot may. */
function normalisedSnap(s) {
    const o = plain(s);
    o.run.id = "<run>";
    o.run.startedTs = 0;
    for (const m of o.meta ?? []) { m.id = "<id>"; m.ts = 0; m.ageMs = 0; m.gapMs = 0; }
    for (const r of o.log ?? []) r.ts = 0;
    return o;
}

const chatCall = (shape, js) => shape === "ollama"
    ? jsonResponse({ message: { role: "assistant", content: "", tool_calls: [{ function: { name: "exec", arguments: { js } } }] } })
    : jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "exec", arguments: JSON.stringify({ js }) } }] } }] });
const chatDone = (shape) => shape === "ollama"
    ? jsonResponse({ message: { role: "assistant", content: "done" } })
    : jsonResponse({ choices: [{ message: { content: "done" } }] });

/**
 * One worker-built run on tab 7 (approved), its one exec script read as a read-only survey. `shape` picks the response
 * shape the configured route is given: an ollama-format run reads `message`, an openai-shaped one `choices`.
 */
async function execRun(js, configExtra = {}, { shape = "openai", local, onBg } = {}) {
    let n = 0, bg;
    const chat = [];
    bg = loadBackground({
        config: { ...baseConfig, autoApproveReadonly: true, ...configExtra }, siteGate: true,
        openTabs: [{ id: 7, url: SITE, title: "Site" }],
        ...(local ? { local } : {}),
        onFetch: (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            chat.push(call);
            const c = n++;
            return c === 0 ? chatCall(shape, js) : chatDone(shape);
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish) return { result: "" };
            if (msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return { result: "" };
        },
    });
    await onBg?.(bg);
    bg.commit?.(7, { documentId: "doc-1", url: SITE });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 80 });
    for (let i = 0; i < 4000 && n <= 1; i++) await new Promise((r) => setTimeout(r, 0));
    await sleep(30);
    const results = chat.at(-1)?.body.messages.filter((m) => m.role === "tool").map((m) => String(m.content)) ?? [];
    return { bg, hash, results, result: results[0] ?? "", chats: chat.length };
}

/**
 * A run the PAGE built (`START_RUN`, sender the approved page): its exec is the page's own tool, run in the page's main
 * world. No isolated world is offered (`userScripts.available` false), so a script that names `ml.current` is refused
 * and anything else runs where `ml` is the page's own injected API.
 */
async function pageBuiltRun(js, configExtra = {}) {
    let n = 0, bg;
    const pageWorld = loadPageWorld({ onRuntimeMessage: () => ({ data: null }) });
    const pageCtx = vm.createContext({ ml: pageWorld.ml, console: { log() {} } });
    bg = loadBackground({
        config: { ...baseConfig, autoApproveReadonly: false, ...configExtra }, siteGate: true,
        openTabs: [{ id: 7, url: SITE, title: "Site" }],
        local: { ml_site_always: ["https://site.example"] },
        onFetch: (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const c = n++;
            return c === 0 ? chatCall("openai", js) : chatDone("openai");
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = msg.payload;
            if (p.finish) return { result: "" };
            if (p.renderOnly || p.precheck) return {};
            if (p.readonlyTry) return { readonly: false };
            if (p.name !== "exec") return { result: "" };
            // The page's own exec tool: the approved code runs in the page's world, whose `ml` is the injected API.
            try {
                const fn = vm.runInContext("(async () => { " + p.args.js + " })", pageCtx);
                const v = await fn();
                return { result: "value: " + (typeof v === "string" ? v : JSON.stringify(v)) };
            } catch (e) { return { result: "Error: " + e.message }; }
        },
    });
    const sender = { tab: { id: 7, url: SITE }, url: SITE, origin: "https://site.example", frameId: 0 };
    const tools = [{ name: "exec", description: "exec", parameters: { type: "object", properties: { js: { type: "string" } } }, requiresApproval: true, capabilities: [] }];
    void bg.send({ type: "START_RUN", payload: { runId: "pagerun1", task: "calls", systemPrompt: "sys", tools, model: "default-model", think: null, maxSteps: 20, surface: "off", autoApproveReadonly: false, rebuild: { toolNames: ["exec"], model: "default-model", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: false } } }, sender);
    for (let i = 0; i < 4000 && n <= 1; i++) await new Promise((r) => setTimeout(r, 0));
    await sleep(30);
    const chat = bg.calls.filter((c) => c.url.includes("/chat/completions"));
    const results = chat.at(-1)?.body.messages.filter((m) => m.role === "tool").map((m) => String(m.content)) ?? [];
    const sent = bg.tabMessages.map(([, m]) => plain(m));
    return { bg, results, result: results[0] ?? "", sent, pageWorld };
}

/**
 * A run stored under the OLD format (`fixture`, captured from a live run: no usage, focus or backend on it), resumed by
 * the new code: the person sends a follow-up turn whose first exec is `js`, read as a survey in the worker.
 */
async function resumedRun(fixtureKey, fixture, js) {
    const runId = fixture.p.runId;
    let n = 0, bg;
    const chat = [];
    bg = loadBackground({
        config: { ...secretConfig, autoApproveReadonly: true }, siteGate: true,
        openTabs: [{ id: 7, url: SITE, title: "Site" }],
        local: { ml_site_always: ["https://site.example"], ml_handed_to_worker: [runId], [fixtureKey]: fixture },
        onFetch: (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            chat.push(call);
            const c = n++;
            return c === 0 ? chatCall("openai", js) : chatDone("openai");
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = msg.payload;
            if (p.finish) return { result: "" };
            if (p.renderOnly || p.precheck || p.readonlyTry) return {};
            return { result: "" };
        },
    });
    await sleep(30);
    const action = await bg.context.__mlUserRunActionForTest(runId, "send", { text: "go on", surface: "hud" });
    for (let i = 0; i < 4000 && n <= 1; i++) await new Promise((r) => setTimeout(r, 0));
    await sleep(40);
    const results = chat.at(-1)?.body.messages.filter((m) => m.role === "tool").map((m) => String(m.content)) ?? [];
    return { bg, runId, action, results, chats: chat.length };
}

// --- 1. the origin gate: an unapproved page ---

test("1. an unapproved page gets no ml.current, and no page-started message answered from it carries usage, focus or run.backend", async () => {
    // (a) the page's main-world API (injected on a page that has window.ml at all): no `current` member
    const world = loadPageWorld({ onRuntimeMessage: () => ({ data: null }) });
    assert.equal(typeof world.ml, "object", "positive control: the page's ml API is the real one");
    assert.equal(typeof world.ml.fetch, "function", "positive control: another member is there");
    assert.equal("current" in world.ml, false, "the page's ml API has a current member");
    assert.equal(world.ml.current, undefined, "the page's ml.current is not undefined");
    assertNone(JSON.stringify([world.runtimeCalls, world.windowPosts]), FIELD_CANARIES, "the page world's traffic");
    // (b) every page-started type from an unapproved origin is refused, against a live run that holds all three
    const box = focusStub(OTHER_TAB_WIN);
    const read = "return JSON.stringify([ml.current.usage.calls, ml.current.run.backend, ml.current.focus.where])";
    const live = await runOn("readonly", [survey(read)], { fetches: [], configExtra: secretConfig, onBg: useFocus(box) });
    assert.deepEqual(jsonOf(live.results[0]), [1, BACKEND_LABEL, "other-tab"], "positive control: the run's context holds all three");
    assert.ok(PAGE_STARTED.length >= TYPES_FLOOR, `the relay list was read: ${PAGE_STARTED.length}`);
    const payload = { messages: [{ role: "user", content: "hi" }], url: EVIL_SITE, runId: live.hash, run: live.hash, hash: live.hash };
    for (const type of PAGE_STARTED) {
        const res = plain(await sendOrTimeout(live.bg, { type, payload, requestId: "r1" }, EVIL_SENDER));
        assert.match(JSON.stringify(res), /not approved/, `${type} was not refused from an unapproved origin: ${JSON.stringify(res).slice(0, 200)}`);
        assertNone(JSON.stringify(res), [...FIELD_CANARIES, ...SECRET_CANARIES], `${type} answered an unapproved page`);
    }
});

// --- 2. the page's own world (main-world path) ---

test("2. a page-hosted script reads nothing of ml.current in the page's main world (worker-built refused; page-built with auto-approval off has no current), and the fields never appear in the page's world, its logs or window messages", async () => {
    // (a) a worker-built run with no isolated world: an approved exec naming ml.current is refused; the same script in an isolated world reads all three
    const script = "return JSON.stringify([ml.current.usage.calls, ml.current.run.backend, ml.current.focus.where]);";
    const boxRefused = focusStub(OTHER_TAB_WIN);
    const refused = await runOn("none", [survey(script)], { fetches: [], configExtra: secretConfig, onBg: useFocus(boxRefused) });
    assert.match(refused.results[0], /^Error:/, `the refused exec did not fail: ${refused.results[0].slice(0, 200)}`);
    assert.match(refused.results[0], /ml\.current/);
    assert.match(refused.results[0], /isolated world/);
    assertNone(refused.results[0], [...FIELD_CANARIES, ...SECRET_CANARIES], "the refusal text");
    assert.equal(boxRefused.asked, 0, "a refused script cost a browser focus read");
    const boxIso = focusStub(OTHER_TAB_WIN);
    const isolated = await runOn("userScripts", [iso(script)], { fetches: [], configExtra: secretConfig, onBg: useFocus(boxIso) });
    assert.deepEqual(jsonOf(isolated.results[0]), [1, BACKEND_LABEL, "other-tab"], "positive control: the same script in an isolated world reads all three");
    // (b) a run the page built (auto-approval of surveys off, so its exec runs in the page's own world, whose `ml` has
    // no `current`): the script fails and reads nothing; no field appears in the result or the page's payloads
    const named = await pageBuiltRun(script, secretConfig);
    assert.match(named.result, /^Error:/, `a page-built run's exec naming ml.current did not fail: ${named.result.slice(0, 200)}`);
    assertNone(named.result, [...FIELD_CANARIES, ...SECRET_CANARIES], "a page-built run's refusal");
    assertNone(JSON.stringify(named.sent), [...FIELD_CANARIES, ...SECRET_CANARIES], "a page-built run's page payloads");
    // (c) a page-built run's own exec in the page's main world: every spelling of the member finds none
    const probes = [
        ['const k = "current"; return JSON.stringify(typeof ml[k]);', 'value: "undefined"'],
        ['return JSON.stringify(["current" in ml, Object.keys(ml).includes("current")]);', "value: [false,false]"],
        ["return JSON.stringify(typeof ml.current);", 'value: "undefined"'],
    ];
    for (const [js, want] of probes) {
        const r = await pageBuiltRun(js, secretConfig);
        assert.equal(r.result, want, `${js}: the page's main world read a current: ${r.result.slice(0, 200)}`);
        assertNone(r.result, [...FIELD_CANARIES, ...SECRET_CANARIES], `probe ${js}`);
        assertNone(JSON.stringify(r.sent), [...FIELD_CANARIES, ...SECRET_CANARIES], `probe ${js} page payloads`);
    }
});

// --- 3. every page-started type, enumerated ---

test("3. every page-started message type in HANDLE_MAP, answered against a run holding all three fields, returns none of them", async () => {
    const box = focusStub(OTHER_TAB_WIN);
    const read = "return JSON.stringify([ml.current.usage.calls, ml.current.run.backend, ml.current.focus.where])";
    const live = await runOn("readonly", [survey(read)], { fetches: [], configExtra: secretConfig, onBg: useFocus(box) });
    assert.deepEqual(jsonOf(live.results[0]), [1, BACKEND_LABEL, "other-tab"], "positive control: the run's context holds all three");
    assert.ok(PAGE_STARTED.length >= TYPES_FLOOR, `the relay list was read: ${PAGE_STARTED.length}`);
    const payload = { messages: [{ role: "user", content: "hi" }], url: SITE, runId: live.hash, run: live.hash, hash: live.hash };
    let answered = 0;
    for (const type of PAGE_STARTED) {
        const res = plain(await sendOrTimeout(live.bg, { type, payload, requestId: "r1" }, PAGE_SENDER));
        if (res && !res.__timeout) answered++;
        assertNone(JSON.stringify(res), FIELD_CANARIES, `${type} answered the page with a field`);
        assertNone(JSON.stringify(res), SECRET_CANARIES, `${type} answered the page with a secret`);
    }
    assert.ok(answered >= 10, `${answered} page-started types answered`);
});

// --- 4. crafted payloads ---

test("4. crafted page payloads naming focus, usage or backend cannot make the worker answer with them or store them", async () => {
    const box = focusStub(OTHER_TAB_WIN);
    const read = "return JSON.stringify([ml.current.usage.calls, ml.current.run.backend, ml.current.focus.where])";
    const EVIL = {
        usage: { calls: 999, marker: "EVIL-USAGE-MARK" },
        focus: { where: "EVIL-FOCUS-MARK" },
        focusWhere: "EVIL-FOCUS-MARK",
        backend: "EVIL-BACKEND-MARK",
        "run.backend": "EVIL-BACKEND-MARK",
        run: { backend: "EVIL-BACKEND-MARK" },
    };
    const types = ["GET_CONFIG", "USER_FOCUS", "DUMP_EVENTS", "FETCH_URL", "LIST_MODELS", "OLLAMA_PS", "FETCH_IMAGE_B64", "START_RUN", "RESUME_RUN"];
    for (const t of types) assert.ok(PAGE_STARTED.includes(t), `the crafted send names a page-started type: ${t}`);
    let sent = 0;
    const live = await runOn("readonly", [survey(read), survey(read)], {
        fetches: [], configExtra: secretConfig, onBg: useFocus(box),
        between: async (i, { bg }) => {
            if (i !== 1) return;
            const key = Object.keys(bg.localStore).find((k) => k.startsWith("ml_bgrun_"));
            const runHash = key ? key.slice("ml_bgrun_".length) : "unknown-run";
            const payload = { messages: [{ role: "user", content: "hi" }], url: SITE, runId: runHash, run: runHash, hash: runHash, ...EVIL };
            for (const type of types) {
                const res = plain(await sendOrTimeout(bg, { type, payload, requestId: "r1" }, PAGE_SENDER));
                sent++;
                assertNone(JSON.stringify(res), ["EVIL-"], `${type} echoed a crafted field`);
            }
            assertNone(JSON.stringify(bg.localStore), ["EVIL-"], "crafted fields reached local storage");
            assertNone(JSON.stringify(bg.sessionStore), ["EVIL-"], "crafted fields reached session storage");
        },
    });
    assert.equal(sent, types.length, "the crafted sends reached the worker");
    assert.deepEqual(jsonOf(live.results[0]), [1, BACKEND_LABEL, "other-tab"], "positive control: the run's own fields before the crafted sends");
    assert.deepEqual(jsonOf(live.results[1]), [2, BACKEND_LABEL, "other-tab"], "the fields after the crafted sends are still the worker's own");
});

// --- 5. whole reads and the resolver: the word only inside a string or a comment counts ---

test("5. a whole read of ml.current that does not name focus gets no focus key (not a key with null), and no browser read; a script that names it gets the key", async () => {
    const box = focusStub(OTHER_TAB_WIN);
    // A live snapshot is longer than an exec's output cap, so a whole-read form checks itself in the world (the read
    // itself is whole; only its findings cross the cap: the key list and whether "focus" is one).
    // The source itself must not hold the word focus: a string literal naming it counts as naming it, so the probes spell
    // the key as data ("fo" + "cus") and check for it with that value.
    const reads = [
        "return JSON.stringify(Object.keys(ml.current));",
        'const k = "fo" + "cus"; const s = { ...ml.current }; return JSON.stringify([Object.keys(s).includes(k), Object.keys(s)]);',
        'const k = JSON.stringify("fo" + "cus"); const s = JSON.parse(JSON.stringify(ml.current)); const t = JSON.stringify(ml.current); return JSON.stringify([Object.keys(s).includes(JSON.parse(k)), t.includes(k), Object.keys(s)]);',
        "return JSON.stringify(Object.entries(ml.current).map((e) => e[0]));",
        "const { usage, run, messages, meta, log, ...rest } = ml.current; return JSON.stringify(Object.keys(rest));",
        'const k = "fo" + "cus"; return JSON.stringify(typeof ml.current[k]);',
    ];
    const control = "return JSON.stringify(Object.keys(ml.current.focus));";
    const before = [];
    const { results } = await runOn("userScripts", [...reads.map(iso), iso(control)], {
        fetches: [], onBg: useFocus(box),
        between: (i) => { before.push(box.asked); },
    });
    const [keys, spread, whole, entries, rest, computed, named] = results.map(valueOf);
    assert.ok(keys.includes("usage") && keys.includes("run") && keys.includes("messages"), `positive control: the snapshot's keys: ${keys}`);
    assert.ok(!keys.includes("focus"), `Object.keys carried focus: ${keys}`);
    assert.equal(spread[0], false, "spread carried a focus key");
    assert.deepEqual([...spread[1]].sort(), [...keys].sort(), "spread and Object.keys disagree");
    assert.equal(whole[0], false, "JSON.stringify carried focus");
    assert.equal(whole[1], false, 'JSON.stringify carried "focus"');
    assert.deepEqual([...whole[2]].sort(), [...keys].sort(), "JSON.stringify and Object.keys disagree");
    assert.deepEqual(entries, keys, "Object.entries disagrees with Object.keys");
    assert.equal(rest.includes("focus"), false, `destructuring rest carried focus: ${rest}`);
    assert.equal(computed, "undefined", "a computed key spelling focus found a key");
    assert.deepEqual(named, ["where"], "positive control: a script naming focus gets the key");
    const askedBy = before.map((b, i) => (i + 1 < before.length ? before[i + 1] : box.asked) - b);
    assert.deepEqual(askedBy, [0, 0, 0, 0, 0, 0, 1], "the browser was read only for the script that names focus");
});

test("6. a computed key whose name is only data gets no focus key; the word in a string literal or a comment counts (the resolver tests the source text), so those get the key", async () => {
    const box = focusStub(OTHER_TAB_WIN);
    const scripts = [
        'const k = "\\u0066ocus"; return JSON.stringify(typeof ml.current[k]);',
        'const k = String.fromCharCode(102, 111, 99, 117, 115); return JSON.stringify(typeof ml.current[k]);',
        'return JSON.stringify(typeof ml.current[["fo", "cus"].join("")]);',
        '/* focus */ const k = "fo" + "cus"; return JSON.stringify(typeof ml.current[k]);',
        'const note = "focus"; const k = "fo" + "cus"; return JSON.stringify(typeof ml.current[k]);',
        "return JSON.stringify(typeof ml.current.focus);",
    ];
    const before = [];
    const { results } = await runOn("userScripts", scripts.map(iso), {
        fetches: [], onBg: useFocus(box),
        between: () => { before.push(box.asked); },
    });
    const vals = results.map(valueOf);
    assert.deepEqual(vals.slice(0, 3), ["undefined", "undefined", "undefined"], "a computed key with the name only as data found the key");
    assert.deepEqual(vals.slice(3), ["object", "object", "object"], "source naming focus (comment, string literal, member) did not get the key");
    const askedBy = before.map((b, i) => (i + 1 < before.length ? before[i + 1] : box.asked) - b);
    assert.deepEqual(askedBy, [0, 0, 0, 1, 1, 1], "the browser was read only when the source held the word focus");
});

// --- 7. agentSeesFocus off ---

test("7. with agentSeesFocus off a script naming focus gets no focus key, the same whole snapshot as the setting on with the person on the run's own tab", async () => {
    const base = baseSnap();
    setCfg({ agentSeesFocus: false });
    assert.equal(await withFocus(base, HASH, 7, true), base, "setting off: a copy or a change");
    setCfg({});
    win = OWN_TAB_WIN;
    assert.equal(await withFocus(base, HASH, 7, true), base, "own tab: not the same snapshot");
    assert.deepEqual(Object.keys(base).sort(), ["log", "messages", "meta", "run", "usage"], "the snapshot base carries every field");
    // in a live run: setting off, another tab
    const boxOff = focusStub(OTHER_TAB_WIN);
    const read = "return JSON.stringify(typeof ml.current.focus);";
    const off = await runOn("userScripts", [iso(read)], { fetches: [], configExtra: { agentSeesFocus: false }, onBg: useFocus(boxOff) });
    assert.equal(valueOf(off.results[0]), "undefined", "the setting off still named focus and got it");
    assert.equal(boxOff.asked, 0, "the browser was read with agentSeesFocus off");
    // positive control on the same route: setting on, another tab
    const boxOn = focusStub(OTHER_TAB_WIN);
    const on = await runOn("userScripts", [iso(read)], { fetches: [], onBg: useFocus(boxOn) });
    assert.equal(valueOf(on.results[0]), "object", "positive control: the key is there with the setting on");
    assert.equal(boxOn.asked, 1);
});

// --- 8. a covered tab vs a browser that does not answer ---

test("8. a covered tab gives the whole snapshot a browser that does not answer gives, identical, every other field kept, no title, URL, host or incognito flag anywhere", async () => {
    const base = baseSnap();
    const privateWin = { focused: true, incognito: true, tabs: [{ id: 9, active: true, url: PRIVATE_URL, title: PRIVATE_TITLE }] };
    setCfg({}, [9]);
    win = privateWin;
    const covered = await withFocus(base, HASH, 7, true);
    win = new Error("no window");
    const silent = await withFocus(base, HASH, 7, true);
    assert.equal(covered, base, "covered tab changed the snapshot (not whole-object identical)");
    assert.equal(silent, base, "no answer changed the snapshot (not whole-object identical)");
    assert.deepEqual(covered, silent, "covered tab differs from a browser that does not answer");
    assert.deepEqual(Object.keys(covered).sort(), Object.keys(base).sort(), "a field was dropped");
    assert.deepEqual(Object.keys(covered.run).sort(), ["backend", "id", "maxSteps", "model", "startedTs", "step"], "run fields");
    assert.equal(covered.usage.calls, base.usage.calls, "usage was lost");
    assertNone(JSON.stringify(covered), ["private.example", "PRIV-TOKEN", PRIVATE_TITLE, "incognito", "windowId", "tabId", '"focus"'], "the covered snapshot");
    // positive control: the same kind of window, uncovered
    setCfg({}, []);
    win = OTHER_TAB_WIN;
    assert.deepEqual((await withFocus(base, HASH, 7, true)).focus, { where: "other-tab" });
    // in a live run: covered tab vs no answer, comparing WHOLE snapshots. The cover is stored the way the person's click
    // stores it (after the worker's session read), so the worker's copy hears it from storage.onChanged.
    const read = "return JSON.stringify([typeof ml.current.focus, ml.current]);";
    const runWith = async (reply, covered) => {
        const box = focusStub(reply);
        return runOn("userScripts", [iso(read)], { fetches: [], onBg: (bg) => { useFocus(box)(bg); if (covered) bg.setLocal({ privacyMode: PRIVACY_ON_9 }); } });
    };
    const coveredRun = await runWith(privateWin, true);
    const silentRun = await runWith(new Error("no window"), false);
    const a = jsonOf(coveredRun.results[0]);
    const b = jsonOf(silentRun.results[0]);
    assert.equal(a[0], "undefined", "a covered tab's run got a focus key");
    assert.equal(b[0], "undefined", "the no-answer run got a focus key");
    assert.equal("focus" in a[1], false, "a covered tab's snapshot has a focus key");
    assert.equal("focus" in b[1], false, "the no-answer snapshot has a focus key");
    assert.deepEqual(normalisedSnap(a[1]), normalisedSnap(b[1]), "covered and no-answer snapshots differ");
    assert.ok(a[1].usage && a[1].run.backend === BACKEND_LABEL && Array.isArray(a[1].messages), "the kept fields are there");
    assert.deepEqual(Object.keys(normalisedSnap(a[1])).sort(), Object.keys(normalisedSnap(b[1])).sort(), "a field was dropped from one run");
    assertNone(JSON.stringify(a), ["private.example", "PRIV-TOKEN", PRIVATE_TITLE, "incognito", "windowId"], "a covered tab's live snapshot");
});

// --- 9. focus is coarse only ---

test("9. focus, when present, is one of the coarse values only; no title, URL, host, private-window word or chrome URL reaches the snapshot", async () => {
    const base = baseSnap();
    const cases = [
        ["away", { focused: false, incognito: false, tabs: [{ id: 9, active: true, url: OTHER_URL, title: OTHER_TITLE }] }, "away"],
        ["no tab", { focused: true, incognito: false, tabs: [] }, "no-tab"],
        ["another tab", OTHER_TAB_WIN, "other-tab"],
        ["private window", { focused: true, incognito: true, tabs: [{ id: 9, active: true, url: OTHER_URL, title: OTHER_TITLE }] }, "other-tab"],
        ["browser page", { focused: true, incognito: false, tabs: [{ id: 9, active: true, url: "chrome://settings", title: "Secret Settings Title" }] }, "other-tab"],
        ["chat this session", { focused: true, incognito: false, tabs: [{ id: 9, active: true, url: `${CHAT}#s=local%3A${HASH}`, title: OTHER_TITLE }] }, "chat-this-session"],
        ["chat other", { focused: true, incognito: false, tabs: [{ id: 9, active: true, url: `${CHAT}#s=local%3Adeadbeef`, title: OTHER_TITLE }] }, "chat-other"],
    ];
    const seen = new Set();
    for (const [name, w, want] of cases) {
        setCfg({});
        win = w;
        const got = await withFocus(base, HASH, 7, true);
        assert.ok(FOCUS_WHERE.includes(got.focus.where), `${name}: not a coarse value: ${got.focus.where}`);
        assert.equal(got.focus.where, want, name);
        assert.deepEqual(Object.keys(got.focus), ["where"], `${name}: the field carries more than the place`);
        seen.add(got.focus.where);
        assertNone(JSON.stringify(got), [...SECRET_CANARIES, "chrome://settings", "Secret Settings Title", "incognito", "windowId", "tabId"], `${name} snapshot`);
        assert.equal(base.focus, undefined, `${name}: the base snapshot was mutated`);
    }
    assert.deepEqual([...seen].sort(), [...FOCUS_WHERE].sort(), "every coarse value was reached");
});

// --- 10. run.backend on every backend ---

test("10. run.backend holds only the label, never a URL, host, port, key or modelFilter on any backend", async () => {
    const backends = [
        ["ollama", { ...secretConfig, apiFormat: "ollama", chatUrl: "http://ollama.secret-host.example:11434/api/chat/completions" }, "Ollama (native)", "ollama"],
        ["openwebui", { ...secretConfig, apiFormat: "openai", chatUrl: BACKEND_URL }, BACKEND_LABEL, "openai"],
        ["openai-shaped cloud", { ...secretConfig, apiFormat: "openai", chatUrl: "https://api.cloud-secret.example:443/v1/chat/completions" }, "OpenAI-compatible", "openai"],
        ["custom endpoint", { ...secretConfig, apiFormat: "openai", chatUrl: "https://llm.secret-host.example:9000/v1/chat/completions" }, "OpenAI-compatible", "openai"],
    ];
    const labels = [];
    for (const [name, cfg, want, shape] of backends) {
        // The server's address and secret, never a scheme word on its own: the snapshot's env.page.url is the page's URL.
        const secrets = [BACKEND_HOST, "ollama.secret-host.example", "api.cloud-secret.example", "llm.secret-host.example", ":8443", ":11434", ":443", ":9000", "SECRET-REG-TOKEN-9", API_KEY, "SECRET-REG-FILTER-9", "sk-test"];
        const urlMarks = ["http://", "https://"];
        if (shape === "ollama") {
            const { result, results } = await execRun("return JSON.stringify([ml.current.run.backend, ml.current.run]);", cfg, { shape: "ollama" });
            assert.equal(results.length, 1, `${name}: the run did not reach its exec: ${result.slice(0, 200)}`);
            assert.ok(result.includes(`["${want}",`) || result.includes(`value: ["${want}",`), `${name}: the label in the result: ${result.slice(0, 300)}`);
            assertNone(result, [...secrets, ...urlMarks], `${name} result`);
            labels.push(want);
        } else {
            const { results } = await runOn("readonly", [survey("return JSON.stringify(ml.current.run.backend)"), survey("return JSON.stringify(ml.current)")], { fetches: [], configExtra: cfg });
            assert.equal(valueOf(results[0]), want, `${name}: the label`);
            assert.equal(jsonOf(results[1]).run.backend, want, `${name}: run.backend`);
            assertNone(valueOf(results[0]), [...secrets, ...urlMarks], `${name} label`);
            assertNone(JSON.stringify(jsonOf(results[1])), secrets, `${name} full snapshot`);
            labels.push(valueOf(results[0]));
        }
    }
    assert.equal(new Set(labels).size, 3, "three labels reached; the two OpenAI-shaped configs share one");
});

// --- 11. usage: counts and model names only; unknown is null ---

test("11. usage holds counts and model names only, and an unknown figure is null, never 0, including tokensPerSec and vision", async () => {
    // (a) in a live run: counts and the overhead estimate, no text, address or secret; unreported usage is null
    const { results } = await runOn("readonly", [survey("return JSON.stringify(ml.current.usage)")], { fetches: [], configExtra: secretConfig });
    const u = jsonOf(results[0]);
    assert.equal(u.calls, 1);
    for (const k of ["contextTokens", "inTokens", "outTokens", "tokensPerSec", "rateBasis"]) assert.equal(u[k], null, `a server that reported nothing gave ${k}=${u[k]}`);
    assert.ok(u.estimatedSystemTokens > 0 && u.estimatedToolTokens > 0, "the host's overhead estimate is there");
    assert.equal("vision" in u, false, "no vision call: the block is absent");
    for (const [k, v] of Object.entries(u)) if (k !== "calls") assert.ok(v === null || v > 0, `${k}=${v}: an unknown figure was 0`);
    assertNone(valueOf(results[0]), ["probe", "http", "/api/", BACKEND_HOST, "SECRET-REG", API_KEY, MODEL_FILTER.slice(0, 10)], "usage carried text, an address or a secret");
    // (b) direct: every unknown is null, wherever it is
    const samplesCases = [
        [],
        [undefined],
        [null, undefined],
        [{ promptTokens: 100, completionTokens: 0 }],
        [{ promptTokens: 0, completionTokens: 0 }],
        [{ promptTokens: 100, completionTokens: 10, genMs: 0 }],
        [{ promptTokens: 100, completionTokens: 10, genMs: 0, evalMs: 0 }],
    ];
    for (const samples of samplesCases) {
        const x = usageOf(samples);
        for (const k of ["contextTokens", "inTokens", "outTokens", "tokensPerSec", "rateBasis", "estimatedSystemTokens", "estimatedToolTokens"]) {
            const v = x[k];
            assert.ok(v === null || (typeof v === "string" && v.length > 0) || v > 0, `${JSON.stringify(samples)}: ${k}=${v}`);
        }
    }
    const none = usageOf([]);
    assert.deepEqual([none.calls, none.contextTokens, none.inTokens, none.outTokens, none.tokensPerSec, none.rateBasis, none.estimatedSystemTokens, none.estimatedToolTokens], [0, null, null, null, null, null, null, null], "no call at all");
    const partial = usageOf([{ promptTokens: 100, completionTokens: 0 }]);
    assert.deepEqual([partial.inTokens, partial.outTokens, partial.tokensPerSec, partial.rateBasis], [null, null, null, null], "a call that reported no completion was summed or rated");
    assert.equal(usageOf([{ promptTokens: 100, completionTokens: 10, genMs: 0 }]).tokensPerSec, null, "no time reported yet a rate");
    // vision: an old tally without its single calls, or calls that reported nothing, is null, never 0
    const rec = (model, prompt, completion) => ({ model, ts: 1, ms: 1, prompt, completion });
    const sub = (calls_, calls = 2) => ({ prompt: 30, completion: 3, calls, byModel: [{ model: "vision-a", prompt: 30, completion: 3, calls }], ...(calls_ ? { calls_: calls_ } : {}) });
    const old = usageOf([], sub(null)).vision;
    assert.deepEqual(old, { calls: 2, inTokens: null, outTokens: null, byModel: [{ model: "vision-a", calls: 2, inTokens: null, outTokens: null }] }, "an old tally's tokens");
    const zero = usageOf([], sub([rec("vision-a", 0, 0), rec("vision-a", 0, 0)])).vision;
    assert.deepEqual(zero, old, "a vision call that reported nothing counted as 0");
    const known = usageOf([], sub([rec("vision-a", 10, 1), rec("vision-a", 20, 2)])).vision;
    assert.deepEqual(known, { calls: 2, inTokens: 30, outTokens: 3, byModel: [{ model: "vision-a", calls: 2, inTokens: 30, outTokens: 3 }] }, "positive control: a fully reported vision tally sums");
});

// --- 12. refusal and error text ---

test("12. a refusal or an error raised while a field is resolved echoes none of the focus line, a tab's URL or title, the backend URL or a key", async () => {
    const box = focusStub(OTHER_TAB_WIN);
    const scripts = [
        "return JSON.stringify([ml.current.focus.where, ml.current.run.backend]);",
        'const f = ml.current.focus; const b = ml.current.run.backend; throw new Error("ERR12 " + f.where + " " + b);',
        "return ml.current.focus.nope.x;",
    ];
    const { bg, results } = await runOn("userScripts", scripts.map(iso), { fetches: [], configExtra: secretConfig, onBg: useFocus(box) });
    assert.deepEqual(jsonOf(results[0]), ["other-tab", BACKEND_LABEL], "positive control: the fields resolved");
    assert.match(results[1], /ERR12/);
    assert.match(results[1], /other-tab|OpenWebUI/);
    assert.match(results[2], /nope|Cannot read|TypeError|undefined/);
    for (const [i, r] of results.entries()) assertNone(r, ["user focus:", ...SECRET_CANARIES], `result ${i}`);
    assertNone(JSON.stringify(bg.tabMessages.map(([, m]) => m)), ["user focus:", ...SECRET_CANARIES], "the tab's messages");
    const noIso = await runOn("none", [survey("return ml.current.focus.where;")], { fetches: [], configExtra: secretConfig, onBg: useFocus(box) });
    assert.match(noIso.results[0], /^Error:/);
    assertNone(noIso.results[0], ["user focus:", ...SECRET_CANARIES], "the refusal text");
    assert.equal(box.asked, 3, "exactly the three resolving scripts read the browser");
});

// --- 13. python_exec ---

test("13. python_exec gets no ml.current and none of the three through the python bridge, in either sandbox mode", async () => {
    const read = "return JSON.stringify([ml.current.usage.calls, ml.current.run.backend, ml.current.focus.where])";
    for (const mode of ["readonly", "full"]) {
        let answers;
        const { bg, pyRuns, toolResults } = await wireRun(async (wire, wbg) => {
            wbg.context.chrome.windows.getLastFocused = focusStub(OTHER_TAB_WIN).win;
            answers = {
                current: await wireCall(wbg, wire, "current"),
                usage: await wireCall(wbg, wire, "usage"),
                focus: await wireCall(wbg, wire, "focus"),
                backend: await wireCall(wbg, wire, "backend"),
            };
        }, {
            mode,
            local: { ml_site_always: ["https://site.example"] },
            calls: [
                { name: "python_exec", args: { code: "print(await ml.current)", mode } },
                { name: "exec", args: { js: read } },
            ],
            configExtra: { autoApproveReadonly: true, ...secretConfig },
        });
        assert.equal(pyRuns.length, 1, `${mode}: the python cell did not run`);
        for (const [name, a] of Object.entries(answers)) {
            assert.equal(a?.error?.code, "Absent", `${mode}: ml.${name} was not Absent: ${JSON.stringify(a).slice(0, 200)}`);
            assert.match(a.error.message, /is not available here/, `${mode}: ${name}`);
            assertNone(JSON.stringify(a), [...FIELD_CANARIES, "other-tab"], `${mode}: the python wire's answer for ${name}`);
        }
        assertNone(toolResults[0], ['"where"', "tokensPerSec", "estimatedSystemTokens", "other-tab", BACKEND_LABEL], `${mode}: the python cell's model-facing result`);
        // positive control on the same run: the worker's exec survey reads all three
        const execResult = toolResults.at(-1) ?? "";
        assert.ok(execResult.includes('"other-tab"') && execResult.includes(BACKEND_LABEL), `${mode}: positive control: the run's exec read all three: ${execResult.slice(0, 300)}`);
    }
});

// --- 14. the read-only survey path and its gate ---

test("14. a worker-built run's read-only survey that names focus obeys the same gate, and its result is never returned to the page by any page-started message", async () => {
    const read = "return JSON.stringify(typeof ml.current.focus);";
    const boxOff = focusStub(OTHER_TAB_WIN);
    const off = await runOn("readonly", [survey(read)], { fetches: [], configExtra: { agentSeesFocus: false }, onBg: useFocus(boxOff) });
    assert.equal(valueOf(off.results[0]), "undefined", "the survey got a focus key with agentSeesFocus off");
    const boxCovered = focusStub(OTHER_TAB_WIN);
    const covered = await runOn("readonly", [survey(read)], { fetches: [], onBg: (bg) => { useFocus(boxCovered)(bg); bg.setLocal({ privacyMode: PRIVACY_ON_9 }); } });
    assert.equal(valueOf(covered.results[0]), "undefined", "the survey got a focus key on a covered tab");
    const boxOn = focusStub(OTHER_TAB_WIN);
    const live = await runOn("readonly", [survey('return JSON.stringify(["SURVEY14", ml.current.focus.where]);')], { fetches: [], onBg: useFocus(boxOn) });
    assert.deepEqual(jsonOf(live.results[0]), ["SURVEY14", "other-tab"], "positive control: the survey read focus");
    assert.ok(PAGE_STARTED.length >= TYPES_FLOOR, `the relay list was read: ${PAGE_STARTED.length}`);
    const payload = { messages: [{ role: "user", content: "hi" }], url: SITE, runId: live.hash, run: live.hash, hash: live.hash };
    let answered = 0;
    for (const type of PAGE_STARTED) {
        const res = plain(await sendOrTimeout(live.bg, { type, payload, requestId: "r1" }, PAGE_SENDER));
        if (res && !res.__timeout) answered++;
        assert.equal(JSON.stringify(res).includes("SURVEY14"), false, `${type} returned the survey's result to the page`);
    }
    assert.ok(answered >= 10, `${answered} page-started types answered`);
});

// --- 15. upgrade: a run stored before the fields, resumed ---

test("15. a run stored before the fields, resumed, reads them absent or from zero with no error, and a hostile page still gets none", async () => {
    // capture the record a run writes per step (the storage shape this feature does not change)
    let fixtureKey, fixture;
    await runOn("readonly", [survey("return JSON.stringify(1)")], {
        fetches: [], configExtra: secretConfig,
        between: (i, { bg }) => {
            if (i !== 0 || fixture) return;
            const k = Object.keys(bg.localStore).find((x) => x.startsWith("ml_bgrun_"));
            fixtureKey = k;
            fixture = plain(bg.localStore[k]);
        },
    });
    assert.ok(fixture && fixture.p, "the run's stored record was captured");
    for (const k of ["usage", "focus", "backend"]) {
        assert.equal(k in fixture, false, `the stored record carries ${k}`);
        assert.equal(k in fixture.p, false, `the stored payload carries ${k}`);
    }
    // the fixture of what the code before the fields wrote: a vision tally without its single calls
    fixture.sub = { prompt: 30, completion: 3, calls: 2, byModel: [{ model: "vision-a", prompt: 30, completion: 3, calls: 2 }] };
    // A compact in-world projection: the model's copy is clipped at the exec output cap, so the full snapshot does not fit.
    const resumed = await resumedRun(fixtureKey, fixture, [
        'const k = "fo" + "cus"; const s = ml.current; const u = s.usage; const v = u.vision;',
        'return JSON.stringify({ hasFocus: Object.keys(s).includes(k), focusType: typeof s[k], backend: s.run.backend, calls: u.calls,',
        '  vision: [v.calls, v.inTokens, v.outTokens, v.byModel.map((m) => [m.model, m.calls, m.inTokens, m.outTokens])],',
        '  unknownNull: ["contextTokens", "inTokens", "outTokens", "tokensPerSec", "rateBasis"].every((x) => u[x] === null),',
        '  est: u.estimatedSystemTokens > 0 && u.estimatedToolTokens > 0,',
        '  keysOk: ["usage", "run", "messages"].every((x) => Object.keys(s).includes(x)), oldHistory: s.messages.length >= 3 });',
    ].join(" "));
    assert.equal(resumed.action, "turn", "the stored run did not resume");
    assert.equal(resumed.chats, 2, "positive control: the resumed run reached the model and its exec");
    // The projection is read from the model's copy directly: this harness (unlike runOn) does not record the panel copy.
    const text = String(resumed.results[0] ?? "").trim();
    assert.doesNotMatch(text, /^Error:/, `the resumed run's read failed: ${text.slice(0, 300)}`);
    const snap = JSON.parse(text);
    const [hasFocus, focusType, backend, calls, vision, unknownNull, est, keysOk, oldHistory] = [
        snap.hasFocus, snap.focusType, snap.backend, snap.calls, snap.vision, snap.unknownNull, snap.est, snap.keysOk, snap.oldHistory,
    ];
    assert.equal(hasFocus, false, "a stored run resumed with a focus key");
    assert.equal(focusType, "undefined", "a stored run resumed resolved a focus value");
    assert.equal(backend, BACKEND_LABEL, "positive control: the resumed run reads a real backend label");
    assert.equal(calls, 1, "usage did not start from this turn's first call");
    assert.deepEqual(vision, [2, null, null, [["vision-a", 2, null, null]]], "the old tally's vision tokens");
    assert.equal(unknownNull, true, "a resumed run read an unknown usage figure as something other than null");
    assert.equal(est, true, "the resumed run's estimated token figures");
    assert.equal(keysOk, true, "positive control: the snapshot's keys carry usage, run and messages");
    assert.equal(oldHistory, true, "the old history was resumed");
    assert.doesNotMatch(resumed.results[0], /^Error:/, "the resumed run's read failed");
    assertNone(JSON.stringify(resumed.results), SECRET_CANARIES, "the resumed run's result");
    // the hostile page against the resumed run
    assert.ok(PAGE_STARTED.length >= TYPES_FLOOR, "the relay list was read");
    const payload = { messages: [{ role: "user", content: "hi" }], url: EVIL_SITE, runId: resumed.runId, run: resumed.runId, hash: resumed.runId };
    for (const type of PAGE_STARTED) {
        const res = plain(await sendOrTimeout(resumed.bg, { type, payload, requestId: "r1" }, EVIL_SENDER));
        assert.match(JSON.stringify(res), /not approved/, `${type} was not refused from an unapproved origin`);
        assertNone(JSON.stringify(res), [...FIELD_CANARIES, ...SECRET_CANARIES], `${type} answered an unapproved page after resume`);
    }
});
