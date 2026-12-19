// redteam-scrub-window.test.mjs — the red-team pass on the windowed scrub (clip-before-scrub, slice A: secret-registry
// `scrubClip`, sw-scrub `clipForModel` and the five worker clip sites): what a hostile page answer or a registered
// value that straddles a clip edge must NOT get past the worker's clip into the model's tool result, the person's
// key, the log's key or a render, at each site's own cap, at the read window's edges (W = 6,143), the longest form
// (6,144), a value split by a clip and the one-snapshot rule for `clipForModel`. The five site rows fail at the
// branch head (the sites still clip raw text); the geometry and `clipForModel` rows are green guards.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import {
    scrubClip, scrubClipEnds, registrySubs, valueForms, REGISTRY_FORM_MAX, REGISTRY_MAX_VALUE,
} from "../src/secret-registry.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { IDBFactory } = await import("fake-indexeddb");

// --- shared bits: generated values, leak and marker checks, the mock the sandboxed workers read ---

const SITE_URL = "https://site.example/page";
const SEC = "REG";
const ODD = "#$%&*()!~@^";
/** The worker's own clip caps: page answer and page context, worker/isolated/CDP exec, python_exec stdout and value. */
const N_PAGE = 12000;
const N_EXEC = 500;
const N_PY = 2000;
/** scrubClip's read window past (or before) the cut. */
const W = REGISTRY_FORM_MAX - 1;

/** A random value of ODD characters only: no filler, marker or note holds any of them, so a fragment is a leak. */
function oddValue(len = 28, salt = 0) {
    const bytes = randomBytes(len);
    return Array.from(bytes, (b, i) => ODD[(b + salt + i) % ODD.length]).join("");
}

/** A random alphanumeric body for a GitHub-token shape. */
function tokenBody(len = 36) {
    const A = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    return Array.from(randomBytes(len), (b) => A[b % A.length]).join("");
}

/** The storage.local the worker reads the registry from: one entry, as Settings would store it. */
const registryNamed = (value) => ({ ml_secret_registry: [{ name: SEC, value }] });

/** The registered forms `scrubClip` reads: each entry's value in every form it is written in. */
const reg = (...entries) => registrySubs(entries.map(([name, value]) => ({ name, value })));

/** Whether 4+ consecutive characters of `form` appear anywhere in `text`. */
function leaksForm(text, form, min = 4) {
    const t = String(text ?? "");
    if (!form || form.length < min) return false;
    if (t.includes(form)) return true;
    for (let i = 0; i + min <= form.length; i++) if (t.includes(form.slice(i, i + min))) return true;
    return false;
}

/** Whether a fragment of the value, or of its percent-encoded form, appears in `text`. */
function leaks(text, value, min = 4) {
    return leaksForm(text, value, min) || leaksForm(text, encodeURIComponent(value), min);
}

/** Whether every redaction marker in `text` is whole: none cut open by a clip edge. */
function markersIntact(text) {
    const t = String(text ?? "");
    const TOKEN = "a GitHub token";
    for (let i = 0; i < t.length; i++) {
        if (t.startsWith("REDACTED", i)) {
            if (t[i - 1] !== "[" || !/^REDACTED(?::[A-Z0-9_]{1,40})?\]/.test(t.slice(i))) return false;
        } else if (t.startsWith(TOKEN, i)) {
            if (t[i - 1] !== "[" || t[i + TOKEN.length] !== "]") return false;
        }
    }
    return true;
}

/** The model's tool-role messages in the last request it made. */
const toolTexts = (models) => (models.at(-1)?.body.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content ?? ""));

/** Everything but the model's own assistant turns (tool calls included, which may carry a literal) in every request. */
function nonAssistantText(models) {
    const out = [];
    for (const m of models) {
        for (const x of m.body.messages ?? []) if (x.role !== "assistant" && x.role !== "tool") out.push(String(x.content ?? ""));
    }
    return out.join("\n");
}

/** The step events' render descriptors for `tool`, as the page fan saw them. */
function renderOuts(bg, tool) {
    return bg.tabMessages.map((a) => a[1]).filter((m) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.tool === tool && m.event.renderOut).map((m) => m.event.renderOut);
}

/** A render's stdout and capture: no fragment, markers whole. */
function assertRenderClean(ros, value, label) {
    for (const ro of ros) {
        for (const field of ["stdout", "capture"]) {
            if (typeof ro[field] !== "string") continue;
            assert.ok(!leaks(ro[field], value), `${label}: render ${field} carries no fragment: ${JSON.stringify(ro[field].slice(400, 560))}`);
            assert.ok(markersIntact(ro[field]), `${label}: render ${field} markers whole: ${JSON.stringify(ro[field].slice(400, 560))}`);
        }
    }
}

/** A run's log records: none of their keys carries a fragment, each marker whole. */
function assertLogsClean(recs, value, label) {
    for (const rec of recs) {
        if (typeof rec.key !== "string") continue;
        assert.ok(!leaks(rec.key, value), `${label}: log ${rec.subsystem}/${rec.kind} key carries no fragment: ${JSON.stringify(rec.key.slice(-160))}`);
        assert.ok(markersIntact(rec.key), `${label}: log ${rec.subsystem}/${rec.kind} key markers whole`);
    }
}

// The node globals the worker modules read when imported directly (`clipForModel`, `cdpEval`): storage only, which
// the background runs never touch (they build their own in the vm).
const clipState = { registry: [], sync: {}, syncReads: 0, syncFails: false };
globalThis.chrome = {
    runtime: { id: "ext-id", lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => p },
    storage: {
        local: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {}, remove: async () => {} },
        sync: {
            get: async (d) => {
                clipState.syncReads++;
                if (clipState.syncFails) throw new Error("sync unreadable");
                return { ...(d ?? {}), ...clipState.sync };
            },
            set: async () => {},
        },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
};
const { _setRegistryForTest } = await import("../src/sw/sw-secret-registry.ts");
const { clipForModel } = await import("../src/sw/sw-scrub.ts");

// --- the worker runs the five clip sites sit behind ---

/** A background user run over `steps`, with a page that answers as `page` says and an adopted page context `info`. */
async function runSteps(steps, { page, info, local = {}, config = {}, cdp = false, onDebuggerCommand } = {}) {
    let n = 0, bg, hash;
    bg = loadBackground({
        siteGate: true, indexedDB: new IDBFactory(),
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off", ...(cdp ? { cdp } : {}), ...config },
        local: { ml_site_always: ["https://site.example"], ...local },
        openTabs: [{ id: 7, url: SITE_URL, title: "Site" }],
        ...(onDebuggerCommand ? { onDebuggerCommand } : {}),
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const step = steps[n++];
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${n}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: info ?? "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish) return { result: "" };
            if (msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return page ? page(msg.payload, bg, hash) : { result: "ok" };
        },
    });
    bg.commit?.(7, { documentId: "doc-1", url: SITE_URL });
    ({ hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 20 }));
    const ended = () => bg.tabMessages.map((a) => a[1]).find((m) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === hash)?.event;
    const cap = 4000 + steps.length * 40;
    for (let i = 0; i < cap && !ended(); i++) await new Promise((r) => setTimeout(r, 0));
    const models = bg.calls.filter((c) => c.url.includes("/chat/completions"));
    const logRecords = await bg.context.__mlRunLog.all();
    return { models, results: toolTexts(models), end: ended(), bg, hash, logRecords };
}

/** A page world for the isolated exec: the probe's console and a chrome.runtime bridge back into the worker. */
function worldCtx(extra = {}) {
    const ctx = vm.createContext({ console: { log() {}, info() {}, warn() {}, error() {}, debug() {} }, ...extra });
    vm.runInContext("globalThis.window = globalThis", ctx);
    return ctx;
}

/** A background user run forced onto the isolated path (approval card, a script naming `ml.current`). */
async function isoRun(js, { local = {}, config = {}, cdp = false, onDebuggerCommand } = {}) {
    let n = 0, bg;
    const worlds = new Map();
    const userScripts = {
        get available() { return true; },
        execute: async (inj) => {
            const ctx = worlds.get(inj.worldId) ?? worldCtx({ chrome: { runtime: { sendMessage: (m) => bg.emitUserScriptMessage(m, { tab: { id: 7 }, frameId: 0 }) } } });
            worlds.set(inj.worldId, ctx);
            const r = vm.runInContext(inj.js[0].code, ctx);
            return r && typeof r.then === "function" ? JSON.parse(JSON.stringify(await r)) : r;
        },
    };
    bg = loadBackground({
        siteGate: true, indexedDB: new IDBFactory(),
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: false, cdp, ...config },
        local: { ml_site_always: ["https://site.example"], ...local },
        openTabs: [{ id: 7, url: SITE_URL, title: "Site" }],
        userScripts,
        ...(onDebuggerCommand ? { onDebuggerCommand } : {}),
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const k = n++;
            if (k === 0) return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "exec", arguments: JSON.stringify({ js }) } }] } }] });
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish) return { result: "" };
            if (msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return { result: "FROM PAGE" };
        },
    });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud" });
    const ended = () => bg.tabMessages.map((a) => a[1]).find((m) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === hash)?.event;
    for (let i = 0; i < 3000 && (n < 2 || !ended()); i++) await new Promise((r) => setTimeout(r, 0));
    const models = bg.calls.filter((c) => c.url.includes("/chat/completions"));
    const logRecords = await bg.context.__mlRunLog.all();
    return { models, results: toolTexts(models), end: ended(), bg, hash, logRecords };
}

/** A background user run of one `python_exec` call whose worker answers with `pyResult`. */
async function pyRun(code, pyResult, { local = {} } = {}) {
    let turns = 0, last = null;
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApprovePython: true, autoApproveReadonly: false },
        local, siteGate: true, openTabs: [{ id: 3, windowId: 1, active: true, url: "https://site.example/report", title: "Report" }],
        onFetch: (c) => {
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            last = c.body.messages;
            return ++turns <= 1
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "python_exec", arguments: JSON.stringify({ code }) } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onPyRun: async (msg) => msg.type !== "PY_RUN" ? { ok: true, prewarm: "started" } : pyResult,
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            return msg.type === "RUN_TOOL_IN_PAGE" ? { result: "" } : undefined;
        },
    });
    await bg.context.__mlStartUserRunForTest(3, { task: "compute", surface: "hud" });
    for (let i = 0; i < 3000 && turns <= 1; i++) await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 20));
    const results = (last ?? []).filter((m) => m.role === "tool").map((m) => String(m.content ?? ""));
    const models = bg.calls.filter((c) => c.url.includes("/chat/completions"));
    const logRecords = await bg.context.__mlRunLog.all();
    return { results, models, bg, logRecords };
}

/** The javascript that logs `k` filler chars, the value, and `tail` filler chars, for the exec sites. */
const logCall = (k, valueLiteral, tail) => `console.log("a".repeat(${k}) + ${valueLiteral} + "b".repeat(${tail}))`;

// --- row 1a: page answer (capPageAnswer, N = 12,000) ---

test("site 1a page answer: a registered value or its percent-encoded form straddling the cut leaves no fragment in the model's tool result or the log's key", { timeout: 60000 }, async () => {
    const value = oddValue();
    const forms = [value, encodeURIComponent(value)];
    for (const form of forms) {
        const L = form.length;
        const offsets = [...new Set([N_PAGE - L - 1, N_PAGE - L, N_PAGE - L + 1, N_PAGE - Math.floor(L / 2), N_PAGE - 1, N_PAGE, N_PAGE + 1])];
        for (const k of offsets) {
            const raw = `${"a".repeat(k)}${form}${"b".repeat(60)}`;
            const r = await runSteps([{ name: "click", args: { selector: "#a" } }], { local: registryNamed(value), page: () => ({ result: raw }) });
            const [text] = r.results;
            assert.equal(r.results.length, 1, `k=${k}: one tool result`);
            assert.ok(!leaks(text, value), `k=${k} (${form === value ? "raw" : "encoded"}): model tool result carries no fragment: ${JSON.stringify(text.slice(Math.max(0, k - 20), k + 40))}`);
            assert.ok(markersIntact(text), `k=${k}: markers whole: ${JSON.stringify(text.slice(Math.max(0, k - 20), k + 40))}`);
            assertLogsClean(r.logRecords, value, `k=${k}`);
        }
    }
});

// --- row 1b: page context (capPageContext, N = 12,000) ---

test("site 1b page context (ADOPT_RUN_NOW pageInfo): a registered value or its percent-encoded form straddling the cut leaves no fragment in anything the model reads or the log's key", { timeout: 60000 }, async () => {
    const value = oddValue();
    for (const form of [value, encodeURIComponent(value)]) {
        const L = form.length;
        const offsets = [...new Set([N_PAGE - L - 1, N_PAGE - L, N_PAGE - L + 1, N_PAGE - Math.floor(L / 2), N_PAGE - 1, N_PAGE, N_PAGE + 1])];
        for (const k of offsets) {
            const info = `${"a".repeat(k)}${form}${"b".repeat(60)}`;
            const r = await runSteps([], { local: registryNamed(value), info });
            const text = nonAssistantText(r.models);
            assert.ok(text.includes("a".repeat(Math.min(k, 50))), `k=${k}: the page context reached the model`);
            assert.ok(!leaks(text, value), `k=${k} (${form === value ? "raw" : "encoded"}): model context carries no fragment: ${JSON.stringify(text.slice(Math.max(0, text.indexOf("a".repeat(50)) + k - 20), text.indexOf("a".repeat(50)) + k + 40))}`);
            assert.ok(markersIntact(text), `k=${k}: markers whole`);
            assertLogsClean(r.logRecords, value, `k=${k}`);
        }
    }
});

// --- row 2: read-only worker exec (formatReadonlyExec, N = 500) ---

test("site 2 read-only worker exec: a registered value straddling every offset around 500 leaves no fragment in the model's tool result or the render's stdout", { timeout: 90000 }, async () => {
    const value = oddValue();
    const L = value.length;
    const literal = JSON.stringify(value);
    for (let k = N_EXEC - L - 1; k <= N_EXEC + 1; k++) {
        const r = await runSteps([{ name: "exec", args: { js: logCall(k, literal, 20000) } }], { local: registryNamed(value) });
        const [text] = r.results;
        assert.equal(r.results.length, 1, `k=${k}: one tool result`);
        assert.ok(!leaks(text, value), `k=${k}: model tool result carries no fragment: ${JSON.stringify(text.slice(470, 560))}`);
        assert.ok(markersIntact(text), `k=${k}: model tool result markers whole: ${JSON.stringify(text.slice(470, 560))}`);
        const ros = renderOuts(r.bg, "exec");
        assert.ok(ros.length >= 1, `k=${k}: a render was emitted`);
        assertRenderClean(ros, value, `k=${k}`);
        assertLogsClean(r.logRecords, value, `k=${k}`);
    }
});

test("site 2 read-only worker exec: a GitHub token straddling 500 leaves no front in the model's tool result or the render", { timeout: 30000 }, async () => {
    const token = `ghp_${tokenBody(36)}`;
    const js = `console.log("a".repeat(${N_EXEC - 5}) + ${JSON.stringify(token)} + "." + "b".repeat(20000))`;
    const r = await runSteps([{ name: "exec", args: { js } }], { local: {} });
    const [text] = r.results;
    assert.ok(!leaksForm(text, token, 4), `model tool result carries no token front: ${JSON.stringify(text.slice(470, 560))}`);
    assert.ok(markersIntact(text), "model tool result markers whole");
    assertRenderClean(renderOuts(r.bg, "exec"), token, "token");
});

// --- row 3: isolated exec (sw-isolated-exec, N = 500) ---

test("site 3 isolated exec console: a registered value straddling 500 leaves no fragment in the model's tool result or the render's stdout", { timeout: 90000 }, async () => {
    const value = oddValue();
    const L = value.length;
    const literal = JSON.stringify(value);
    const offsets = [...new Set([N_EXEC - L - 1, N_EXEC - L, N_EXEC - L + 1, N_EXEC - Math.floor(L / 2), N_EXEC - 9, N_EXEC - 4, N_EXEC - 1, N_EXEC, N_EXEC + 1])];
    for (const k of offsets) {
        const js = `window.b = 1; ${logCall(k, literal, 13000)}; return ml.current.messages.length`;
        const r = await isoRun(js, { local: registryNamed(value) });
        const [text] = r.results;
        assert.equal(r.results.length, 1, `k=${k}: one tool result`);
        assert.ok(!leaks(text, value), `k=${k}: model tool result carries no fragment: ${JSON.stringify(text.slice(470, 560))}`);
        assert.ok(markersIntact(text), `k=${k}: model tool result markers whole: ${JSON.stringify(text.slice(470, 560))}`);
        const ros = renderOuts(r.bg, "exec");
        assert.ok(ros.length >= 1, `k=${k}: a render was emitted`);
        assertRenderClean(ros, value, `k=${k}`);
        assertLogsClean(r.logRecords, value, `k=${k}`);
    }
});

test("site 3 isolated exec returned value (guard): a value the return holds whole is masked, never shown in part", { timeout: 30000 }, async () => {
    const value = oddValue();
    const build = `[${[...value].map((c) => `String.fromCharCode(${c.charCodeAt(0)})`).join(",")}].join("")`;
    const js = `const n = ml.current.messages.length; window.b = 1; return "a".repeat(495) + ${build} + "b".repeat(20)`;
    const r = await isoRun(js, { local: registryNamed(value) });
    const [text] = r.results;
    assert.ok(!leaks(text, value), `returned value: no fragment: ${JSON.stringify(text.slice(-120))}`);
    assert.ok(markersIntact(text), "returned value: markers whole");
    assert.ok(text.includes(`[REDACTED:${SEC}]`), "the registered value is masked with its name");
    const ros = renderOuts(r.bg, "exec");
    assertRenderClean(ros, value, "returned value");
});

// --- row 4: CDP exec (cdpEval, N = 500, and the worker's CDP fallback) ---

test("site 4 cdpEval: a registered value straddling 500 leaves no fragment in `text`", { timeout: 60000 }, async () => {
    const value = oddValue();
    const { cdpEval, releaseDebugger } = await import("../src/sw/sw-cdp.ts");
    const listeners = new Set();
    const ctx = vm.createContext({ console: { log() {}, info() {}, warn() {}, error() {}, debug() {} }, setTimeout, Date });
    vm.runInContext("globalThis.window = globalThis", ctx);
    const fire = (params) => [...listeners].forEach((fn) => fn({ tabId: 7 }, "Runtime.bindingCalled", params));
    const had = { permissions: globalThis.chrome.permissions, webNavigation: globalThis.chrome.webNavigation, debugger: globalThis.chrome.debugger };
    globalThis.chrome.permissions = { contains: async () => true };
    globalThis.chrome.webNavigation = { getFrame: async () => ({ documentId: "doc-7", frameId: 0 }) };
    globalThis.chrome.debugger = {
        attach: async () => {}, detach: async () => {},
        onDetach: { addListener: () => {} },
        onEvent: { addListener: (fn) => listeners.add(fn), removeListener: (fn) => listeners.delete(fn) },
        sendCommand: async (_t, method, params = {}) => {
            if (method === "Runtime.addBinding") { ctx[params.name] = (p) => fire({ name: params.name, payload: String(p), executionContextId: 1 }); return {}; }
            if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F1" } } };
            if (method === "Runtime.enable") { [...listeners].forEach((fn) => fn({ tabId: 7 }, "Runtime.executionContextCreated", { context: { id: 1, auxData: { isDefault: true, frameId: "F1" } } })); return {}; }
            if (method !== "Runtime.evaluate") return {};
            try {
                const v = await vm.runInContext(params.expression, ctx);
                return { result: { value: v === undefined ? undefined : JSON.parse(JSON.stringify(v)) } };
            } catch (e) {
                return { exceptionDetails: { text: "Uncaught", executionContextId: 1, exception: { description: String(e?.stack ?? e) } } };
            }
        },
    };
    _setRegistryForTest([{ name: SEC, value }]);
    try {
        const L = value.length;
        const offsets = [...new Set([N_EXEC - L - 1, N_EXEC - L, N_EXEC - L + 1, N_EXEC - Math.floor(L / 2), N_EXEC - 9, N_EXEC - 4, N_EXEC - 1, N_EXEC, N_EXEC + 1])];
        for (const k of offsets) {
            const src = `console.log("a".repeat(${k}) + ${JSON.stringify(value)} + "b".repeat(200)); return 1`;
            const r = await cdpEval(7, "doc-7", src, () => {});
            assert.equal(r.ok, true, `k=${k}: cdpEval answered`);
            assert.ok(!leaks(r.text ?? "", value), `k=${k}: text carries no fragment: ${JSON.stringify(String(r.text ?? "").slice(470, 560))}`);
            assert.ok(markersIntact(r.text ?? ""), `k=${k}: text markers whole`);
        }
    } finally {
        releaseDebugger(7);
        _setRegistryForTest([]);
        globalThis.chrome.permissions = had.permissions;
        globalThis.chrome.webNavigation = had.webNavigation;
        globalThis.chrome.debugger = had.debugger;
    }
});

test("site 4 CDP fallback in the worker: a registered value straddling 500 in the page's console log leaves no fragment in the model's tool result or the render", { timeout: 60000 }, async () => {
    const value = oddValue();
    const L = value.length;
    const SCRIPT = `window.b = 1; console.log("from page"); return 1`;
    const offsets = [...new Set([N_EXEC - L - 1, N_EXEC - L, N_EXEC - L + 1, N_EXEC - Math.floor(L / 2), N_EXEC - 9, N_EXEC - 4, N_EXEC - 1, N_EXEC, N_EXEC + 1])];
    for (const k of offsets) {
        const logLine = `${"a".repeat(k)}${value}${"b".repeat(13000)}`;
        // the page answers the exec with a CSP refusal plus the source to run over CDP; the debugger echoes the wrapped log
        const onDebuggerCommand = async (method, params) => (method === "Runtime.evaluate" && /__mlWrapped/.test(params.expression)
            ? { result: { value: { __mlWrapped: true, v: "1", logs: [logLine], dropped: 0 } } }
            : undefined);
        let bg, hash, turns = 0;
        bg = loadBackground({
            siteGate: true, indexedDB: new IDBFactory(),
            config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: false, cdp: true },
            local: { ml_site_always: ["https://site.example"], ...registryNamed(value) },
            openTabs: [{ id: 7, url: SITE_URL, title: "Site" }],
            onDebuggerCommand,
            onFetch: async (call) => {
                if (!call.url.includes("/chat/completions")) return jsonResponse({});
                return turns++
                    ? jsonResponse({ choices: [{ message: { content: "done" } }] })
                    : jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "exec", arguments: JSON.stringify({ js: SCRIPT }) } }] } }] });
            },
            onTabMessage: async (_t, msg) => {
                if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
                if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
                if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
                if (msg.payload.finish) return { result: "" };
                if (msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
                if (msg.payload.name === "exec") return { result: "Error: this page blocks eval (CSP)", cdpExec: { source: SCRIPT } };
                return { result: "ok" };
            },
        });
        ({ hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud" }));
        const ended = () => bg.tabMessages.map((a) => a[1]).find((m) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === hash)?.event;
        for (let i = 0; i < 3000 && (turns < 2 || !ended()); i++) await new Promise((r) => setTimeout(r, 0));
        const models = bg.calls.filter((c) => c.url.includes("/chat/completions"));
        const results = toolTexts(models);
        assert.equal(results.length, 1, `k=${k}: one tool result`);
        assert.ok(!leaks(results[0], value), `k=${k}: model tool result carries no fragment: ${JSON.stringify(results[0].slice(470, 560))}`);
        assert.ok(markersIntact(results[0]), `k=${k}: model tool result markers whole`);
        const ros = renderOuts(bg, "exec");
        assert.ok(ros.length >= 1, `k=${k}: a render was emitted`);
        assertRenderClean(ros, value, `k=${k}`);
    }
});

// --- row 5: python_exec (python-tool, N = 2,000) ---

test("site 5 python_exec stdout: a registered value straddling 2,000 leaves no fragment in the model's tool result", { timeout: 60000 }, async () => {
    const value = oddValue();
    const L = value.length;
    const offsets = [...new Set([N_PY - L - 1, N_PY - L, N_PY - L + 1, N_PY - Math.floor(L / 2), N_PY - 9, N_PY - 4, N_PY - 1, N_PY, N_PY + 1])];
    for (const k of offsets) {
        const stdout = `${"a".repeat(k)}${value}${"b".repeat(60)}`;
        const r = await pyRun("print(1)", { ok: true, value: "ok", stdout }, { local: registryNamed(value) });
        const [text] = r.results;
        assert.equal(r.results.length, 1, `k=${k}: one tool result`);
        assert.ok(!leaks(text, value), `k=${k}: model tool result carries no fragment: ${JSON.stringify(text.slice(1960, 2060))}`);
        assert.ok(markersIntact(text), `k=${k}: model tool result markers whole`);
        assertLogsClean(r.logRecords, value, `k=${k}`);
    }
});

test("site 5 python_exec value: a registered value inside a JSON-stringified value straddling 2,000 leaves no fragment in the model's tool result", { timeout: 60000 }, async () => {
    const value = oddValue();
    const L = value.length;
    const offsets = [...new Set([N_PY - L - 1, N_PY - L, N_PY - L + 1, N_PY - Math.floor(L / 2), N_PY - 9, N_PY - 4, N_PY - 1, N_PY, N_PY + 1])];
    for (const k of offsets) {
        const inner = k - 6; // {"x":" is 6 chars, so the value starts at offset k of the JSON string
        assert.ok(inner >= 0, `k=${k}: non-negative inner`);
        const pyValue = { x: `${"a".repeat(inner)}${value}${"b".repeat(60)}` };
        const r = await pyRun("1", { ok: true, value: pyValue, stdout: "" }, { local: registryNamed(value) });
        const [text] = r.results;
        assert.equal(r.results.length, 1, `k=${k}: one tool result`);
        assert.ok(!leaks(text, value), `k=${k}: model tool result carries no fragment: ${JSON.stringify(text.slice(1960, 2060))}`);
        assert.ok(markersIntact(text), `k=${k}: model tool result markers whole`);
        assertLogsClean(r.logRecords, value, `k=${k}`);
    }
});

// --- row 7: the longest form (6,144) at the head cut ---

test("scrubClip head: the longest form (6,144 characters) starting at N-1, N-len and N is dropped whole or never enters kept text", () => {
    const value = "😀".repeat(REGISTRY_MAX_VALUE);
    const forms = valueForms(value);
    const longest = forms.reduce((a, b) => (b.length > a.length ? b : a));
    assert.equal(longest.length, REGISTRY_FORM_MAX, "the astral value's percent-encoded form is 12 x 512 = 6,144");
    const subs = reg(["AST", value]);
    const N = 12000, L = longest.length, MARK = "[REDACTED:AST]";
    const noLeak = (text) => forms.every((f) => !leaksForm(text, f, 4));

    // start N-1: ends at N + W, straddles the cut: dropped whole
    {
        const raw = `${"a".repeat(N - 1)}${longest}${"b".repeat(100)}`;
        const r = scrubClip(raw, N, "head", [], subs);
        assert.equal(r.text, "a".repeat(N - 1), "start N-1: dropped whole");
        assert.equal(r.to, N - 1, "start N-1: kept span ends before the form");
        assert.ok(r.text.length <= N && noLeak(r.text) && markersIntact(r.text));
        assert.equal(r.whole, raw.length);
    }
    // start N-L: ends at N, wholly before the cut: one whole marker
    {
        const raw = `${"a".repeat(N - L)}${longest}${"b".repeat(100)}`;
        const r = scrubClip(raw, N, "head", [], subs);
        assert.equal(r.text, `${"a".repeat(N - L)}${MARK}`, "start N-len: one whole marker");
        assert.equal(r.to, N);
        assert.ok(r.text.length <= N && noLeak(r.text) && markersIntact(r.text));
    }
    // start N: past the cut: never pulled in
    {
        const raw = `${"a".repeat(N)}${longest}${"b".repeat(100)}`;
        const r = scrubClip(raw, N, "head", [], subs);
        assert.equal(r.text, "a".repeat(N), "start N: nothing past the cut enters kept text");
        assert.equal(r.to, N);
        assert.ok(r.text.length <= N && noLeak(r.text) && markersIntact(r.text));
    }
});

// --- row 8: the head read edge (N+W-1, N+W, N+W+1) ---

test("scrubClip head: at the read edge (N+W-1, N+W, N+W+1) a value is never pulled into kept text by earlier markers that shortened the scrub", () => {
    const N = 200;
    const names = ["A0", "A1", "A2", "A3", "A4"];
    const vals = names.map((_, i) => oddValue(20, i + 1));
    const target = oddValue(20, 9);
    const subs = reg(...names.map((n, i) => [n, vals[i]]), ["TT", target]);
    const markers = names.map((n) => `[REDACTED:${n}]`).join("");
    const expected = `${markers}${"a".repeat(N - 100)}`;
    assert.ok(expected.length < N, "earlier markers leave room under N");
    for (const start of [N + W - 1, N + W, N + W + 1]) {
        const raw = `${vals.join("")}${"a".repeat(start - 100)}${target}${"b".repeat(50)}`;
        const r = scrubClip(raw, N, "head", [], subs);
        assert.equal(r.text, expected, `start=${start}: nothing past the cut is pulled into kept text`);
        assert.ok(r.to <= N, `start=${start}: kept raw span ends at or before the cut (${r.to})`);
        assert.deepEqual(r.read, [0, N + W], `start=${start}: the head reads N + W`);
        assert.ok(!leaks(r.text, target) && markersIntact(r.text));
    }
});

// --- row 9: the tail read edge and the lookbehind ---

test("scrubClip tail: the longest form at the tail read edge (M-N-W-1, M-N-W, M-N-W+1) is dropped whole, and a GitHub token starting before the tail cut is masked by the lookbehind", () => {
    const value = "😀".repeat(REGISTRY_MAX_VALUE);
    const forms = valueForms(value);
    const longest = forms.reduce((a, b) => (b.length > a.length ? b : a));
    const subs = reg(["AST", value]);
    const N = 500, L = longest.length, M = 30000, lo = M - N - W, D = M - N;
    for (const start of [lo - 1, lo, lo + 1]) {
        const raw = `${"a".repeat(start)}${longest}${"b".repeat(M - start - L)}`;
        const r = scrubClip(raw, N, "tail", [], subs);
        assert.deepEqual(r.read, [lo, M], `start=${start}: the tail reads W before the cut`);
        assert.ok(/^b*$/.test(r.text), `start=${start}: only filler, no fragment: ${JSON.stringify(r.text.slice(0, 40))}`);
        assert.ok(r.text.length <= N, `start=${start}: at most N`);
        assert.ok(markersIntact(r.text) && forms.every((f) => !leaksForm(r.text, f, 4)), `start=${start}: no form fragment`);
        assert.ok(r.from >= D, `start=${start}: the kept span starts at or after the cut (${r.from})`);
        assert.equal(r.whole, M);
    }
    // a token whose prefix starts 10 before the tail cut: the lookbehind sees it whole and drops it
    {
        const token = `ghp_${tokenBody(36)}`;
        const start = D - 10;
        const raw = `${".".repeat(start)}${token}${".".repeat(M - start - token.length)}`;
        const r = scrubClip(raw, N, "tail", [], []);
        assert.equal(r.text, ".".repeat(N - 30), "the token is dropped whole, not shown in part");
        assert.equal(r.from, D + 30, "the kept span starts at the token's end");
        assert.ok(!leaksForm(r.text, token, 4) && markersIntact(r.text));
    }
    // a token whose prefix starts before the read window itself: no trace in the kept text
    {
        const token = `ghp_${tokenBody(36)}`;
        const start = lo - 5;
        const raw = `${".".repeat(start)}${token}${".".repeat(M - start - token.length)}`;
        const r = scrubClip(raw, N, "tail", [], []);
        assert.equal(r.text, ".".repeat(N), "the kept text is only the last N fillers");
        assert.ok(!leaksForm(r.text, token, 4) && markersIntact(r.text));
    }
});

// --- row 10: a value split by a clip (head or tail, raw cut or shifted by an earlier marker, raw or encoded form) ---

test("a value or its percent-encoded form split by a clip (start < D < end) is dropped whole: no prefix, no suffix, no marker", () => {
    const V = oddValue(28, 3);
    const enc = encodeURIComponent(V);
    const subs = reg(["SEC", V]);
    const N = 200;

    // head, raw cut inside the form
    for (const form of [V, enc]) {
        const k = N - Math.floor(form.length / 2);
        const raw = `${"a".repeat(k)}${form}${"b".repeat(300)}`;
        const r = scrubClip(raw, N, "head", [], subs);
        assert.equal(r.text, "a".repeat(k), `head ${form === V ? "raw" : "encoded"}: dropped whole`);
        assert.equal(r.to, k, "head: kept span ends at the form's start");
        assert.ok(!leaks(r.text, V) && markersIntact(r.text));
    }

    // head, the scrubbed cut shifted by an earlier marker shorter than its value: a value past the raw cut is not pulled in
    {
        const V2 = oddValue(28, 5);
        const MARK1 = "[REDACTED:S1]";
        const shift = V.length - MARK1.length;
        assert.ok(shift > 10, "the earlier marker shortens the scrub");
        const k2 = N + shift - 10; // a naive scrubbed-text cut would land inside V2
        const raw = `${V}${"a".repeat(k2 - V.length)}${V2}${"b".repeat(300)}`;
        const r = scrubClip(raw, N, "head", [], reg(["S1", V], ["S2", V2]));
        assert.equal(r.text, `${MARK1}${"a".repeat(N - V.length)}`, "head shifted: nothing past the raw cut is pulled in");
        assert.equal(r.to, N, "head shifted: the raw span is [0, N)");
        assert.ok(!leaks(r.text, V2) && markersIntact(r.text));
    }

    // tail, cut inside the form
    for (const form of [V, enc]) {
        const after = N - Math.floor(form.length / 2);
        const raw = `${"b".repeat(300)}${form}${"a".repeat(after)}`;
        const r = scrubClip(raw, N, "tail", [], subs);
        assert.ok(/^a*$/.test(r.text), `tail ${form === V ? "raw" : "encoded"}: only filler, no prefix or suffix: ${JSON.stringify(r.text.slice(0, 40))}`);
        assert.ok(r.text.length <= N && !leaks(r.text, V) && markersIntact(r.text));
    }

    // tail, a value that ends exactly at the cut: excluded whole, no marker
    {
        const M = 2000;
        const raw = `${"b".repeat(M - N - V.length)}${V}${"d".repeat(N)}`;
        const r = scrubClip(raw, N, "tail", [], subs);
        assert.equal(r.text, "d".repeat(N), "tail: the value ending at the cut is excluded whole");
        assert.equal(r.from, M - N);
        assert.ok(!leaks(r.text, V) && markersIntact(r.text));
    }

    // both ends at once: a value split at the head cut and one split at the tail cut
    {
        const big = 2 * REGISTRY_FORM_MAX + 500;
        const raw = `${"a".repeat(190)}${V}${"b".repeat(big)}${V}${"c".repeat(190)}`;
        const r = scrubClipEnds(raw, 200, 200, [], subs);
        assert.ok("head" in r && "tail" in r, "two far ends: head and tail, not whole");
        assert.equal(r.head.text, "a".repeat(190), "head: the split value is dropped whole");
        assert.equal(r.tail.text, "c".repeat(190), "tail: the split value is dropped whole");
        assert.ok(!leaks(r.head.text, V) && markersIntact(r.head.text));
        assert.ok(!leaks(r.tail.text, V) && markersIntact(r.tail.text));
    }
});

// --- row 11: clipForModel, one snapshot for the model's text and the person's key ---

test("clipForModel: a registered value straddling the cut is masked in the model's text and the key; a config secret stays in the key only", async () => {
    const VALUE = oddValue(28, 2);
    // The key's body is alphanumeric, disjoint from ODD: the person's key keeps the config's key by design, so a 4-gram
    // shared with VALUE would read as a leak of VALUE.
    const CONFIG_KEY = `sk-${tokenBody(24)}`;
    _setRegistryForTest([{ name: SEC, value: VALUE }]);
    clipState.sync = { chatUrl: "http://host.example/api/chat/completions", apiKey: CONFIG_KEY };
    for (const side of ["head", "tail"]) {
        for (const k of [40, 60, 71, 80, 90, 99, 100, 101]) {
            const raw = side === "head" ? `${"a".repeat(k)}${VALUE}${"b".repeat(400)}` : `${"b".repeat(400)}${VALUE}${"a".repeat(k)}`;
            const r = await clipForModel(raw, 100, side);
            assert.ok(!leaks(r.text, VALUE), `${side} k=${k}: model text carries no fragment of the registered value: ${JSON.stringify(r.text.slice(40, 80))}`);
            assert.ok(!leaks(r.key, VALUE), `${side} k=${k}: key carries no fragment of the registered value: ${JSON.stringify(r.key.slice(40, 80))}`);
            assert.ok(markersIntact(r.text) && markersIntact(r.key), `${side} k=${k}: markers whole`);
            assert.ok(r.text.length <= 100 && r.key.length <= 100, `${side} k=${k}: at most N`);
            assert.equal(r.whole, raw.length);
        }
    }
    // the config's key: never in the model's text, kept in the key; the registered value in the key masked with its name
    {
        const raw = `key ${CONFIG_KEY} then ${VALUE} ${"b".repeat(500)}`;
        const r = await clipForModel(raw, 150, "head");
        assert.ok(!r.text.includes(CONFIG_KEY), `the model never reads the config's key: ${JSON.stringify(r.text)}`);
        assert.ok(!leaks(r.text, VALUE) && r.text.includes(`[REDACTED:${SEC}]`), `the model's text masks the value: ${JSON.stringify(r.text)}`);
        assert.ok(r.key.includes(CONFIG_KEY), `the person's key keeps the backend's own secret: ${JSON.stringify(r.key)}`);
        assert.ok(!leaks(r.key, VALUE) && r.key.includes(`[REDACTED:${SEC}]`), `the key masks the registered value: ${JSON.stringify(r.key)}`);
        assert.ok(r.key.length <= 150 && r.text.length <= 150);
    }
});

test("clipForModel: one config read per call, for both ends; a read that fails gives the failure sentence and the key still masks the registered value", async () => {
    const VALUE = oddValue(28, 6);
    // Alphanumeric, disjoint from ODD, for the same reason as the row above.
    const CONFIG_KEY = `sk-${tokenBody(24)}`;
    _setRegistryForTest([{ name: SEC, value: VALUE }]);
    clipState.sync = { chatUrl: "http://host.example/api/chat/completions", apiKey: CONFIG_KEY };
    const raw = `key ${CONFIG_KEY} then ${VALUE} ${"b".repeat(500)}`;
    for (const side of ["head", "tail"]) {
        const before = clipState.syncReads;
        await clipForModel(raw, 120, side);
        assert.equal(clipState.syncReads - before, 1, `${side}: one config read per call, got ${clipState.syncReads - before}`);
    }
    clipState.syncFails = true;
    try {
        const r = await clipForModel(raw, 100, "head");
        assert.equal(r.text, "Error: the tool failed (its message could not be checked).", "a failing config read gives the failure sentence");
        assert.ok(r.changed, "the failure sentence is a change");
        assert.ok(!leaks(r.key, VALUE) && r.key.includes(`[REDACTED:${SEC}]`), `the key still masks the registered value: ${JSON.stringify(r.key)}`);
        assert.ok(r.key.length <= 100);
    } finally {
        clipState.syncFails = false;
    }
});
