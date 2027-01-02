// offer-tools-harness.mjs — shared fixtures for the ml.offerTools red-team rows (tests/redteam-offer-tools*.test.mjs).
//
// A worker with tabs 7 (site.example) and 8 (other.example), the model played by script, and real page worlds
// (tests/helpers.js loadPageWorld: content.js + injected.js) wired to the worker over CONTENT_READY, PAGE_TOOLS_READ and
// RUN_TOOL_IN_PAGE. Every bound is imported from src/sw/run-payload-check.ts, never written here.

import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, loadPageWorld, runIdOf } = require("./helpers");
// The CommonJS build, matching the IDBKeyRange helpers.js hands the background (a factory whose IDBKeyRange comes from the other build rejects bound-range writes).
const { IDBFactory } = require("fake-indexeddb");

/** The payload-check module (bounds and the offer check once it exists). */
export const payloadCheck = await import("../src/sw/run-payload-check.ts");
/** The tool registry (every builtin name). */
export const registry = await import("../src/tools/tool-registry.ts");
/** The bounds every offer is held to. */
export const L = payloadCheck.RUN_PAYLOAD_LIMITS;

export const ALNUM = "abcdefghijklmnopqrstuvwxyz0123456789";
/** A generated token: letters and digits only. */
export const gen = (len = 12) => {
    const bytes = randomBytes(len);
    let s = "";
    for (let i = 0; i < len; i++) s += ALNUM[bytes[i] % ALNUM.length];
    return s;
};
/** A generated marker that must never appear in a refusal answer, a record, or another tenant's data. */
export const marker = (tag = "m") => `MK${tag}${gen(10)}`;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tick = () => new Promise((r) => setTimeout(r, 0));
/** Let queued microtasks and timer-0 work run. */
export const flush = async (n = 12) => { for (let i = 0; i < n; i++) await tick(); };
/** Poll `fn` until truthy or `ms` passes; returns the last value. */
export async function until(fn, ms = 8000) {
    const end = Date.now() + ms;
    for (;;) {
        const v = await fn();
        if (v) return v;
        if (Date.now() >= end) return v;
        await sleep(5);
    }
}
/** A JSON-plain copy (what crosses a message or storage boundary). */
export const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
/** Reject with `msg` if `p` has not settled in `ms`. */
export function withTimeout(p, ms, msg) {
    let timer;
    const guard = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(msg)), ms); });
    return Promise.race([p, guard]).finally(() => clearTimeout(timer));
}

export const SITE_ORIGIN = "https://site.example";
export const SITE = `${SITE_ORIGIN}/page`;
export const OTHER_ORIGIN = "https://other.example";
export const OTHER = `${OTHER_ORIGIN}/page`;
export const UNAPPROVED_ORIGIN = "https://unapproved.example";
export const UNAPPROVED = `${UNAPPROVED_ORIGIN}/page`;
export const HUD = "chrome-extension://test/sidebar.html";
export const API_KEY = `sk-${gen(24)}`;
export const BASE_CFG = {
    chatUrl: "http://host/api/chat/completions", apiKey: API_KEY, model: "default-model", apiFormat: "openai",
    ocrModel: "", debugMode: "off", autoApproveReadonly: true, autoApprovePython: false, functionSurface: true,
};
export const TOOLS_URL = "http://host/api/v1/tools/";
export const EXEC_URL = "http://host/api/v1/tools/id/srv1/execute";
export const SERVER_SPECS = [{
    id: "srv1", name: "Search", meta: { description: "" },
    specs: [
        { name: "search", description: "Search.", parameters: { type: "object", properties: { q: { type: "string" } } } },
        { name: "lookup", description: "Lookup.", parameters: { type: "object", properties: { q: { type: "string" } } } },
    ],
}];
/** The five fields a held page tool may carry. */
export const FIVE = ["name", "description", "parameters", "summary", "capabilities"];

// --- offered tool shapes and byte arithmetic ---

/** A minimal tool: a name and the capabilities list the shape requires. */
export const tool = (name, over = {}) => ({ name, capabilities: [], ...over });
/** A tool with every one of the five held fields. */
export const fullTool = (name, over = {}) => ({
    name, description: `Describes ${name}.`, parameters: { type: "object", properties: {} },
    summary: `Summary of ${name}.`, capabilities: [], ...over,
});
/** Bytes of a string in UTF-8. */
export const bytesOf = (s) => new TextEncoder().encode(s).length;
/** A string of exactly `bytes` UTF-8 bytes, filled with `ch` (padded with "a" when `ch` is wider than one byte). */
export function fillBytes(bytes, ch = "x") {
    if (bytes <= 0) return "";
    const w = bytesOf(ch);
    if (w === 1) return ch.repeat(bytes);
    const n = Math.floor(bytes / w);
    const rest = bytes - n * w;
    const s = ch.repeat(n) + "a".repeat(rest);
    assert.equal(bytesOf(s), bytes, "fillBytes produced the requested byte count");
    return s;
}
/** A full tool whose description is exactly `bytes` UTF-8 bytes. */
export const descTool = (name, bytes, ch = "x", over = {}) => fullTool(name, { description: fillBytes(bytes, ch), ...over });
/** An object whose JSON serialization is exactly `bytes` UTF-8 bytes. */
export function paramsOfBytes(bytes) {
    const head = `{"x":"`;
    const tail = `"}`;
    const inner = bytes - head.length - tail.length;
    if (inner < 0) throw new Error("paramsOfBytes: too small");
    const s = `${head}${"p".repeat(inner)}${tail}`;
    assert.equal(bytesOf(s), bytes);
    return JSON.parse(s);
}
/** A value nested `levels` objects deep (depth 2 + levels when placed under tools[i].parameters). */
export function nest(levels) {
    let v = { leaf: true };
    for (let i = 0; i < levels; i++) v = { a: v };
    return v;
}

/** Every entry carries only the five fields and never requiresApproval; `label` names the assertion. */
export function assertHeldShape(held, label = "held page tools") {
    assert.ok(Array.isArray(held), `${label}: the held set is an array`);
    for (const t of held) {
        assert.ok(t && typeof t === "object" && !Array.isArray(t), `${label}: an entry is an object`);
        for (const k of Object.keys(t)) assert.ok(FIVE.includes(k), `${label}: unexpected held field "${k}"`);
        assert.ok(!("requiresApproval" in t), `${label}: requiresApproval reached the held copy`);
        assert.equal(typeof t.name, "string");
        if ("description" in t) assert.equal(typeof t.description, "string");
        if ("summary" in t) assert.equal(typeof t.summary, "string");
        if ("parameters" in t) assert.ok(t.parameters && typeof t.parameters === "object" && !Array.isArray(t.parameters), `${label}: parameters is an object`);
        if ("capabilities" in t) assert.ok(Array.isArray(t.capabilities), `${label}: capabilities is an array`);
    }
}
/** `entry` carries the fields `offered` offered, equal to them, and no authority field. */
export function expectOfferedFields(entry, offered, label = "held tool") {
    for (const k of FIVE) {
        if (k in offered) assert.deepEqual(plain(entry[k]), plain(offered[k]), `${label}: ${k} survived unchanged`);
    }
    assert.ok(!("requiresApproval" in entry), `${label}: requiresApproval is never held`);
}

/** The refusal contract: rejected Error, "ml.offerTools refused: " prefix, one sentence ending in ".", naming no marker. */
export function assertRefused(r, re, forbidden = [], label = "the refusal") {
    assert.equal(r.ok, false, `${label}: the offer was refused (${JSON.stringify(r.value ?? r.missing ?? null)})`);
    assert.equal(typeof r.message, "string", `${label}: the refusal carries a message`);
    assert.ok(r.message.startsWith("ml.offerTools refused: "), `${label}: "${r.message}" starts with the prefix`);
    assert.ok(re.test(r.message), `${label}: "${r.message}" matches ${re}`);
    assert.ok(r.message.endsWith("."), `${label}: "${r.message}" ends the sentence`);
    assert.ok(r.message.length < 600, `${label}: the answer is short (${r.message.length} chars)`);
    for (const m of [r.message].filter(Boolean)) for (const x of forbidden) assert.ok(!m.includes(x), `${label}: the answer echoed marker "${x}"`);
}

// --- page worlds ---

/** The page hands the content script a port of its own (as a hidden page's own script does at document_start). */
export const PAGE_PORT_CODE = `
globalThis.__heard = [];
globalThis.__mine = [];
{
    const ch = new MessageChannel();
    ch.port1.onmessage = (e) => globalThis.__heard.push(e.data);
    globalThis.__mine.push(ch.port1);
    window.dispatchEvent(new MessageEvent("ml-page-port", { ports: [ch.port2] }));
}
`;

/** Hear what content sends (answers) and what injected sends (requests) on a loaded page world. */
function attachPageListeners(w) {
    w.answers = [];
    w.requests = [];
    w.injectedTaps = [];
    try { w.fromContent((e) => w.answers.push(plain(e?.data))); } catch { /* no port yet */ }
    try {
        if (w.context.__mlPageChannel?.listeners) {
            const tap = (e) => w.requests.push(plain(e?.data));
            w.injectedTaps.push(tap);
            w.fromInjected(tap);
        }
    } catch { /* ask/hidden */ }
}

/** A page world with the window.top pin a browser gives every frame (injected.js checks it). */
export function pageWorld({ frame = "top", pin: pinned = true, beforeInjected = "", ...rest } = {}) {
    const pin = !pinned ? "" : frame === "top"
        ? "window.top = window; window.self = window; window.parent = window;"
        : "window.top = {}; window.self = window; window.parent = {};";
    const w = loadPageWorld({ ...rest, beforeInjected: `${pin}\n${beforeInjected}` });
    attachPageListeners(w);
    return w;
}

/** A page world whose script hands its own port to the content script (hidden page, or a hostile page on a closed gate). */
export function handPort(w) {
    w.pageRun(PAGE_PORT_CODE);
    attachPageListeners(w);
    return w;
}

/** The hidden-origin page world: no injected script, visible:false, and the page hands its own port. */
export function hiddenWorld(opts = {}) {
    const w = loadPageWorld({ visible: false, main: null, ...opts });
    return handPort(w);
}

/** The ask-stub page world (SITE_PRESENCE.md): window.ml = { requestAccess } and a closed gate. */
export function stubWorld(opts = {}) {
    const w = pageWorld({ main: "ask.js", visible: false, ask: true, ...opts });
    if (!w.context.__mine?.length) {
        // ask.js did not expose a port to the page; a hostile page hands its own (a page-channel `ml-page-port` event).
        handPort(w);
    }
    return w;
}

/** The page's window.ml, read live (loadPageWorld's `ml` is a load-time snapshot). */
export const mlOf = (w) => w.context.window.ml;

/** Post a message on the bridge as the injected/page end would. */
export function postBridge(w, data) {
    const mine = w.context.__mine?.[0];
    if (mine) { mine.postMessage(data); return true; }
    try { w.asInjected(data); return true; } catch (e) { return false; }
}

/** Call `ml.offerTools(tools)` on a page world. Never throws: resolves { ok, value } or { ok:false, message, missing? }. */
export async function offer(w, tools, ms = 4000) {
    let ml;
    try { ml = mlOf(w); } catch { ml = undefined; }
    if (!ml || typeof ml.offerTools !== "function") return { ok: false, missing: true, message: "ml.offerTools is not a function on this page" };
    try {
        const value = await withTimeout(Promise.resolve().then(() => ml.offerTools(tools)), ms, "ml.offerTools did not answer");
        return { ok: true, value: plain(value) };
    } catch (e) {
        return { ok: false, message: String(e?.message ?? e), error: e };
    }
}

/** Post a raw OFFER_TOOLS_REQUEST on the bridge, bypassing ml.offerTools, and wait for its answer. */
export async function rawOffer(w, tools, { requestId = `q${gen(8)}`, ms = 1200, extra = {} } = {}) {
    const from = w.answers.length;
    let posted = false;
    try {
        posted = postBridge(w, { type: "OFFER_TOOLS_REQUEST", requestId, payload: { tools }, ...extra });
    } catch (e) {
        return { posted: false, error: String(e?.message ?? e), answer: null };
    }
    const found = await until(() => w.answers.slice(from).find((m) => m?.type === "OFFER_TOOLS_RESPONSE" && m.requestId === requestId), ms);
    return { posted, answer: found ? plain(found) : null };
}

/** Fire the worker's PAGE_TOOLS_READ at a page world's content script and return its plain answer. */
export async function readTools(w, ms = 2000) {
    try {
        const v = await withTimeout(w.fireRuntimeMessage({ type: "PAGE_TOOLS_READ" }, {}), ms, "PAGE_TOOLS_READ unanswered");
        const p = plain(v);
        return p && typeof p === "object" ? p : { tools: null };
    } catch (e) {
        return { error: String(e?.message ?? e) };
    }
}

/** A content-script sender for `origin` on `tabId`. */
export const sender = (origin = SITE_ORIGIN, { tabId = 7, frameId = 0, documentId, url } = {}) => ({
    tab: { id: tabId, url: url ?? `${origin}/page` },
    url: url ?? `${origin}/page`,
    origin,
    frameId,
    ...(documentId ? { documentId } : {}),
});

/** The extension's own HUD frame on a tab (user-run actions). */
export const hudOn = (tabId = 7, url = SITE) => ({ tab: { id: tabId, url }, url: HUD, frameId: 1 });
/** An extension-surface sender on a tab's shell (approvals). */
export const shellOn = (tabId = 7, url = SITE) => ({ tab: { id: tabId, url }, url, origin: new URL(url).origin, frameId: 0 });
const EXT_SENDER = { url: HUD };

export const DEFAULT_TABS = [
    { id: 7, windowId: 3, active: true, url: SITE, title: "Site" },
    { id: 8, windowId: 3, active: false, url: OTHER, title: "Other" },
];

/**
 * A worker + the pages wired to it. `script` is the model's tool calls, one per chat call, then "done"; `holdOn` holds
 * every model call open until released. `servers` enables the srv1 server tools; `read`/`onReadStart` hook the worker's
 * PAGE_TOOLS_READ; `onAdopt` hooks ADOPT_RUN_NOW; `onToolCall` hooks RUN_TOOL_IN_PAGE.
 */
export function world({ local = {}, script = [], servers = false, read = null, onReadStart = null, onAdopt = null, onToolCall = null, onDebug = null, autoApprove = true, indexedDB, session, config = {}, openTabs = DEFAULT_TABS, backgroundOpts = {} } = {}) {
    const state = { calls: [], bodies: [], gates: [], holdOn: false, turn: 0, pages: new Map(), reads: [], toolSends: [], execResults: [] };
    let bg;
    const urlOfTab = (tabId) => openTabs.find((t) => t.id === tabId)?.url ?? SITE;
    const chatCount = () => state.bodies.length;

    bg = loadBackground({
        config: { ...BASE_CFG, ...config },
        local: {
            ml_site_schema: 2, ml_site_always: [SITE_ORIGIN, OTHER_ORIGIN],
            ml_site_agents: { [SITE_ORIGIN]: "always", [OTHER_ORIGIN]: "always" },
            ml_site_denied: [], ml_site_selfapprove: [], ml_site_visible: [],
            privacyModeSalt: `salt-${gen(24)}`, ...local,
        },
        indexedDB: indexedDB ?? new IDBFactory(),
        session: session ?? { privacyModeSession: true },
        openTabs,
        siteGate: true,
        siteAgents: "always",
        ...backgroundOpts,
        onFetch: async (call) => {
            state.calls.push(call);
            if (call.url === TOOLS_URL) return jsonResponse(servers ? SERVER_SPECS : []);
            if (call.url === EXEC_URL) return { ok: true, status: 200, headers: { get: () => "application/json" }, text: async () => JSON.stringify({ tool_id: "srv1", name: call.body?.name, result: "SRV-RESULT" }) };
            if (/\/api\/models$/.test(call.url) || !call.url.includes("/chat/completions")) return jsonResponse({ data: [{ id: "default-model" }] });
            state.bodies.push(plain(call.body));
            if (state.holdOn) await new Promise((r) => state.gates.push(r));
            const step = script[state.turn++];
            return step
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${state.turn}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args ?? {}) } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (tabId, rawMsg, opts) => {
            const msg = plain(rawMsg);
            if (!msg) return undefined;
            if (msg.type === "ML_DEBUG_TO_PAGE") {
                if (autoApprove && msg.event?.awaitingApproval) {
                    void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } }, shellOn(tabId, urlOfTab(tabId)));
                }
                if (onDebug) await onDebug(tabId, msg);
                return undefined;
            }
            if (msg.type === "ADOPT_RUN_NOW") return onAdopt ? await onAdopt(tabId, msg) : { pageInfo: "" };
            if (msg.type === "PAGE_TOOLS_READ") {
                state.reads.push({ tabId, msg, opts: plain(opts ?? null) });
                if (onReadStart) await onReadStart(tabId, msg, opts);
                if (read) return await read(tabId, msg, opts);
                const page = state.pages.get(tabId);
                if (!page) throw new Error("Could not establish connection. Receiving end does not exist.");
                // Chrome delivers a message pinned to a documentId only to THAT document; a tab that committed another
                // document since has no receiver for the pinned one.
                if (opts?.documentId && page.docId && opts.documentId !== page.docId) throw new Error("Could not establish connection. Receiving end does not exist.");
                return plain(await page.fireRuntimeMessage(msg, {}));
            }
            if (msg.type === "RUN_TOOL_IN_PAGE") {
                state.toolSends.push({ tabId, msg });
                if (onToolCall) { const own = await onToolCall(tabId, msg); if (own !== undefined) return own; }
                const p = msg.payload ?? {};
                if (p.finish || p.renderOnly || p.precheck || p.readonlyTry || p.geometry) return { result: "" };
                const page = state.pages.get(tabId);
                if (p.name === "exec" && typeof p.args?.js === "string" && page) {
                    const js = p.args.js;
                    const src = /\breturn\b/.test(js) ? `(async () => { ${js} })()` : `(async () => (${js}))()`;
                    try {
                        const v = await page.pageRun(src);
                        state.execResults.push(plain(v));
                        return { result: v === undefined ? "ok" : typeof v === "string" ? v : JSON.stringify(plain(v)) };
                    } catch (e) {
                        return { error: String(e?.message ?? e) };
                    }
                }
                return { result: "ok" };
            }
            return undefined;
        },
    });
    for (const t of openTabs) if (t.id >= 0 && /^https?:/.test(t.url ?? "")) bg.commit(t.id, { documentId: `doc-${t.id}`, url: t.url });

    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    port.send({ type: "sessions" });
    /** One session command over an extension page's port, as the chat page sends it. */
    const command = async (cmd, id = 1) => {
        port.send({ type: "cmd", id, command: cmd });
        assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === id)), "the command is answered");
        return port.messages.find((m) => m.type === "result" && m.id === id).result;
    };

    const runState = () => bg.context.__mlRunStateForTest();
    const live = (hash) => runState().controllers.includes(hash) || runState().starting.includes(hash);
    const ended = (hash) => !runState().controllers.includes(hash) && !runState().starting.includes(hash);
    const log = () => bg.context.__mlRunLog.all();
    const pageLog = async (hash) => (await log()).filter((r) => r.run === hash && r.subsystem === "page-tools");
    const snapOf = (hash) => plain(bg.localStore[`ml_bgrun_${hash}`] ?? null);
    const pageToolsOf = (hash) => snapOf(hash)?.p?.pageTools ?? null;
    const readsSent = () => bg.tabMessages.filter(([, m]) => m?.type === "PAGE_TOOLS_READ").map(([tabId, m, opts]) => ({ tabId, msg: plain(m), opts: plain(opts ?? null) }));

    /** Join a page world to tab `tabId` as its top document (default: APPROVED origin for the tab, gate decided by the worker). */
    const join = (tabId = 7, { origin = null, frame = "top", main, visible, ask, documentId, beforeInjected, onRuntimeMessage, onContentReady, tabUrl, pin, ...rest } = {}) => {
        const docOrigin = origin ?? (tabId === 7 ? SITE_ORIGIN : OTHER_ORIGIN);
        const docId = documentId ?? `doc-${tabId}`;
        const pageUrl = tabUrl ?? `${docOrigin}/page`;
        const sendToWorker = async (m) => plain(await bg.send(plain(m), sender(docOrigin, { tabId, documentId: docId, url: pageUrl })));
        const w = pageWorld({
            frame,
            pin,
            visible: visible ?? true,
            ask: ask ?? false,
            ...(main !== undefined ? { main } : {}),
            beforeInjected,
            onContentReady: onContentReady ?? (async (m) => sendToWorker(m)),
            onRuntimeMessage: onRuntimeMessage ?? (async (m) => sendToWorker(m)),
            ...rest,
        });
        w.docOrigin = docOrigin;
        w.docId = docId;
        w.tabId = tabId;
        w.bg = bg;
        state.pages.set(tabId, w);
        return w;
    };

    const releaseAll = () => { state.holdOn = false; state.gates.splice(0).forEach((f) => f()); };
    /** Release a held run and wait for it to end. */
    const settle = async (hash) => {
        releaseAll();
        assert.ok(await until(() => ended(hash)), "the held run ends");
        await flush(12);
    };
    const pageOf = (tabId = 7) => state.pages.get(tabId);

    /** Start the person's run on `tabId`, held at its first model call, and return its hash. */
    const startHeld = async (extra = {}, tabId = 7) => {
        const n0 = chatCount();
        state.holdOn = true;
        const { hash } = await bg.context.__mlStartUserRunForTest(tabId, { task: "plot the fares", surface: "hud", maxSteps: 6, ...extra }, { keep: true });
        assert.ok(await until(() => chatCount() > n0), "the run reached the model");
        assert.ok(await until(() => snapOf(hash)), "the run is snapshotted");
        return hash;
    };
    /** Start the person's run, let it finish, and return its hash. */
    const personRun = async (extra = {}, tabId = 7) => {
        const n0 = chatCount();
        const { hash } = await bg.context.__mlStartUserRunForTest(tabId, { task: "plot the fares", surface: "hud", maxSteps: 6, ...extra }, { keep: true });
        assert.ok(await until(() => chatCount() > n0), "the person's run calls the model");
        assert.ok(await until(() => ended(hash)), "the person's run ends");
        await flush(12);
        return hash;
    };
    /** A run the PAGE started (surface "off"), pinned to its tab's document so the worker's sends reach the wired page. */
    const pageRun = async (extra = {}, { tabId = 7, id = runIdOf(`run_${gen(12)}`) } = {}) => {
        const docOrigin = tabId === 7 ? SITE_ORIGIN : OTHER_ORIGIN;
        const sent = bg.send({ type: "START_RUN", payload: {
            runId: id, task: "do it", systemPrompt: "sys", tools: [], model: "default-model", think: null, maxSteps: 4,
            autoApprovePython: false, autoApproveReadonly: false, surface: "off",
            rebuild: { toolNames: [], model: "default-model", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: true },
            ...extra,
        } }, sender(docOrigin, { tabId }));
        return { sent, hash: id, settled: async () => { const r = await sent; await flush(12); return plain(r); } };
    };
    /** A follow-up message from the HUD on `tabId`, returning the answer and the model body it produced. */
    const followUp = async (hash, { tabId = 7, text = "go on", steps = [] } = {}) => {
        script.push(...steps);
        const before = chatCount();
        const answer = plain(await bg.send({ type: "USER_RUN_ACTION", payload: { hash, action: "send", text, surface: "hud" } }, hudOn(tabId, urlOfTab(tabId))));
        return { answer, body: await until(() => (chatCount() > before ? state.bodies.at(-1) : null)), ended: await until(() => ended(hash)) };
    };

    return { bg, state, gates: state.gates, port, command, runState, live, ended, log, pageLog, snapOf, pageToolsOf, readsSent, join, pageOf, startHeld, personRun, pageRun, followUp, releaseAll, settle, urlOfTab, chatCount, EXT_SENDER };
}

/** The storage a restarted worker reads: `w`'s local (minus in-flight snapshots, as an eviction drops them) and session. */
export function storageOf(w, { dropSnapshots = true } = {}) {
    const local = plain(w.bg.localStore);
    if (dropSnapshots) for (const k of Object.keys(local)) if (k.startsWith("ml_bgrun_")) delete local[k];
    return { local, session: plain(w.bg.sessionStore) };
}

export { EXT_SENDER };
