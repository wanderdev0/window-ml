// redteam-page-tool-harness.mjs — shared fixtures for the slice D red-team rows (page-offered tools under
// ml.dynamicTools["@page"], docs/spec/FUNCTION_SURFACE.md).
//
// Drives the model's side through isolated execs only (the one place a run reaches page tools: the isolated wrapper's
// `ml.dynamicTools`), the page's side through its own `ml.defineTool` + `ml.offerTools` in the page realm, and the
// worker through the real background over the offer-tools harness. Nothing here names an internal message type, map or
// field of slice D: every observation is a sentence, a page call log, a run-log record, a request body or an export.

import vm from "node:vm";
import {
    world, offer, gen, plain, until, flush, sleep, SITE, OTHER, SITE_ORIGIN, OTHER_ORIGIN,
    fullTool, shellOn, hudOn,
} from "./offer-tools-harness.mjs";

export const T = { timeout: 60000 };
const QUIET = { log() {}, info() {}, warn() {}, error() {}, debug() {} };

/** An isolated exec step for a run's script. */
export const execIso = (js) => ({ name: "exec", args: { js, world: "isolated" } });
/** The script's returned value as the exec reports it (a string as it is, anything else parsed). */
export const parsed = (v) => { try { return JSON.parse(v); } catch { return v; } };
/** The exec's answer text: its returned value, the isolated-world note after it dropped. */
export const answerOf = (text) => parsed(String(text ?? "").split("\n\n(Ran in an isolated world")[0]);

/**
 * A world with an isolated world standing in for a user-script world (a vm context per worldId) and nested asks
 * auto-answered with `decide(ask, ev)` (true/false; "hold" leaves it pending). `asks` records every ask seen in the
 * step events, and `lastEvent(runId, seq)` reads the latest step event (its asks carry their outcome once settled).
 * @param opts passed to `world`, plus `decide` and `docIdOf(tabId)` (the document the exec's messages claim)
 */
export function isoWorld({ decide = () => true, docIdOf, backgroundOpts = {}, onToolCall, ...opts } = {}) {
    const worlds = new Map();
    const debugEvents = [];
    const asks = [];
    const decided = new Set();
    let w;
    const userScripts = {
        available: true,
        execute: async (inj) => {
            const tabId = inj.target?.tabId ?? 7;
            const page = w.state.pages.get(tabId);
            const url = w.urlOfTab(tabId);
            const origin = new URL(url).origin;
            const documentId = docIdOf ? docIdOf(tabId) : (page?.docId ?? `doc-${tabId}`);
            let ctx = worlds.get(inj.worldId);
            if (!ctx) {
                ctx = vm.createContext({
                    console: QUIET,
                    setTimeout, clearTimeout, queueMicrotask,
                    chrome: { runtime: { sendMessage: (m) => w.bg.emitUserScriptMessage(m, { tab: { id: tabId, url }, url, origin, frameId: 0, documentId }) } },
                });
                vm.runInContext("globalThis.window = globalThis", ctx);
                worlds.set(inj.worldId, ctx);
            }
            const r = vm.runInContext(inj.js[0].code, ctx);
            return r && typeof r.then === "function" ? JSON.parse(JSON.stringify(await r ?? null)) : r;
        },
    };
    const onDebug = async (tabId, msg) => {
        const ev = msg.event;
        if (!ev) return;
        debugEvents.push(plain(msg));
        for (const a of ev.asks ?? []) {
            if (a.state !== "pending") continue;
            if (!asks.some((x) => x.id === a.id)) {
                const rec = { id: a.id, kind: a.kind, facts: plain(a.facts ?? null), runId: ev.id, seq: ev.seq, state: "pending" };
                asks.push(rec);
                if (decided.has(a.id)) continue;
                decided.add(a.id);
                const d = await decide(rec, plain(ev));
                if (d === true || d === false) {
                    const r = plain(await w.bg.send({ type: "SET_APPROVAL", payload: { runId: ev.id, seq: ev.seq, ask: a.id, decision: d } }, shellOn(tabId, w.urlOfTab(tabId))));
                    rec.decision = d;
                    rec.answer = r;
                }
            }
        }
        if (opts.onDebug) await opts.onDebug(tabId, msg);
    };
    // An offered page-tool call goes to the page's own content script (which relays it to its main world) as a real one does.
    const relayToolCall = async (tabId, msg) => {
        if (onToolCall) { const own = await onToolCall(tabId, msg); if (own !== undefined) return own; }
        const p = plain(msg.payload ?? {});
        if (p.offered === true) {
            const page = w.state.pages.get(tabId);
            if (!page) return { error: "the tab has no page" };
            try { return plain(await page.fireRuntimeMessage(plain(msg), {})); } catch (e) { return { error: String(e?.message ?? e) }; }
        }
        return undefined;
    };
    w = world({ ...opts, backgroundOpts: { ...backgroundOpts, userScripts }, onDebug, onToolCall: relayToolCall });
    w.asks = asks;
    w.debugEvents = debugEvents;
    w.userScripts = userScripts;
    w.isoContexts = worlds;
    w.lastEvent = (runId, seq) => {
        for (let i = debugEvents.length - 1; i >= 0; i--) {
            const ev = debugEvents[i].event;
            if (ev && ev.id === runId && ev.seq === seq) return ev;
        }
        return null;
    };
    w.askState = (id) => {
        for (let i = debugEvents.length - 1; i >= 0; i--) {
            const a = (debugEvents[i].event?.asks ?? []).find((x) => x.id === id);
            if (a) return plain(a);
        }
        return null;
    };
    /** Wait for a recorded ask's outcome to appear on a later step event. */
    w.askSettled = async (id, ms = 4000) => {
        await until(() => !!w.askState(id)?.outcome, ms);
        return w.askState(id);
    };
    /** Release `n` held model calls and wait for each next model call (the run is held again on it). */
    w.advance = async (n = 1, ms = 8000) => {
        for (let i = 0; i < n; i++) {
            const c0 = w.chatCount();
            w.state.gates.splice(0).forEach((f) => f());
            await until(() => w.chatCount() > c0, ms);
        }
    };
    return w;
}

/**
 * Offer tools WITH handlers in the page's own realm (ml.defineTool + ml.offerTools). Each def: `{ name, description?,
 * summary?, parameters?, capabilities?, body? }`; `body` is JS source for the run's body after the harness pushes the
 * call to `globalThis.__ptCalls`, e.g. `return "ok";`.
 * @returns what ml.offerTools answered
 */
export async function offerInPage(page, defs) {
    const tools = defs.map((d) => `window.ml.defineTool({
    name: ${JSON.stringify(d.name)},
    description: ${JSON.stringify(d.description ?? "")},
    ${d.summary !== undefined ? `summary: ${JSON.stringify(d.summary)},` : ""}
    parameters: ${JSON.stringify(d.parameters ?? { type: "object", properties: {} })},
    capabilities: ${JSON.stringify(d.capabilities ?? [])},
    run: async (args) => {
        globalThis.__ptCalls = globalThis.__ptCalls || [];
        globalThis.__ptCalls.push({ name: ${JSON.stringify(d.name)}, args: args === undefined ? null : JSON.parse(JSON.stringify(args)) });
        ${d.body ?? 'return "ok";'}
    },
})`);
    const src = `(async () => {
        globalThis.__ptCalls = globalThis.__ptCalls || [];
        const tools = [${tools.join(",\n")}];
        return await window.ml.offerTools(tools);
    })()`;
    const r = page.pageRun(src);
    return plain(r && typeof r.then === "function" ? await r : r);
}

/** What the page's offered handlers were called with, in order. */
export const ptCalls = (page) => plain(page.context.__ptCalls ?? []);

/** Every tool message the model received, from the run's last request body. */
export function toolMessages(w) {
    const body = w.state.bodies.at(-1);
    return (body?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
}

/**
 * Start a person run on `tabId`, wait for it to end, and return its hash and the tool messages the model read.
 * @param opts `tabId`, `extra` (run extras), `ms` (wait bound)
 */
export async function runToEnd(w, { tabId = 7, extra = {}, ms = 8000 } = {}) {
    const n0 = w.chatCount();
    const { hash } = await w.bg.context.__mlStartUserRunForTest(tabId, { task: "plot the fares", surface: "hud", maxSteps: 12, ...extra }, { keep: true });
    await until(() => w.ended(hash), ms);
    await flush(12);
    return { hash, ended: w.ended(hash), results: toolMessages(w), started: w.chatCount() > n0 };
}

/** A script that returns `JSON.stringify` of what `body` builds (an async arrow body in the isolated wrapper). */
export const jsonScript = (body) => `(async () => { ${body} })()`;

/**
 * Offer plain descriptor objects (no `ml.defineTool`, so any name the offer check admits) through the page's own
 * `ml.offerTools`. Resolves `{ ok: true, value }` or `{ ok: false, message }`; never throws.
 * @param page the page world
 * @param tools the plain tool objects
 */
export async function offerRawInPage(page, tools) {
    const src = `(async () => await window.ml.offerTools(${JSON.stringify(tools)}))()`;
    try {
        const r = page.pageRun(src);
        const value = r && typeof r.then === "function" ? await r : r;
        return { ok: true, value: plain(value) };
    } catch (e) {
        return { ok: false, message: String(e?.message ?? e) };
    }
}

/**
 * An isolated script returning JSON of the results of `exprs` (an object of name → JS source expression): each
 * expression is awaited in order and recorded as `{ ok: value }` or `{ err: true, code, message }`.
 * @param exprs name → expression source
 */
export function probeScript(exprs) {
    const lines = Object.entries(exprs).map(([k, e]) => {
        const key = JSON.stringify(k);
        return `try { const v = await (${e}); out[${key}] = { ok: v === undefined ? null : JSON.parse(JSON.stringify(v)) }; } catch (e) { out[${key}] = { err: true, code: e && e.code !== undefined ? String(e.code) : null, message: e && e.message !== undefined ? String(e.message) : String(e) }; }`;
    });
    return `(async () => { const out = {}; ${lines.join("\n")} return JSON.stringify(out); })()`;
}

/** Whether a probeScript() record is an error. */
export const isErr = (v) => !!(v && typeof v === "object" && v.err === true);
/** The value or error message of a probeScript() record. */
export const msgOf = (v) => (v && typeof v === "object" && ("err" in v || "ok" in v) ? (v.err ? v.message : v.ok) : v);
/** The exec's answer from a run's tool result: still the raw text, as toolMessages carries it. */
export const answerAt = (w, i = -1) => answerOf(toolMessages(w).at(i) ?? "");

/** Every message the content script sends towards the main world on a page world, from now on. */
export function capturePageMessages(page) {
    const seen = [];
    page.fromContent((e) => seen.push(plain(e?.data)));
    return seen;
}

/** A global policy record for the worker's store (`ml_policies_global`). */
export function policyRec({ effect, source, label, consumer = "page", id = `pol-${gen(8)}` }) {
    return { id, scope: "global", consumer, effect, source, label, origin: "person", created: 1760000000000 };
}

/** A top-level (page's world) exec step, for the model's calls that run in the page itself. */
export const execPage = (js, extra = {}) => ({ name: "exec", args: { js, ...extra } });
/** An isolated exec step with extra arguments (e.g. `expect_ms`). */
export const execIsoArgs = (js, extra = {}) => ({ name: "exec", args: { js, world: "isolated", ...extra } });

export * from "./offer-tools-harness.mjs";
