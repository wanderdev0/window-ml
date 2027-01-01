// chat-pane-helpers.mjs — the chat page's session pane at phone width over one waiting step, in jsdom. Importing it sets
// the jsdom globals preact draws into.

import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, ShadowRoot: dom.window.ShadowRoot, Node: dom.window.Node, Event: dom.window.Event });
const require = createRequire(import.meta.url);
const { h, render } = require("preact");
const { agentStart, agentStep, untilUnheld } = require("./sidebar-helpers.js");

const { ChatStore } = await import("../src/chat/chat-store.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");
const { installServices } = await import("../src/sidebar/services.ts");
const { hostServices } = await import("../src/chat/host-services.ts");
const { SESSION_CONTRACT_VERSION } = await import("../src/session/session-host.ts");

/** Let the store and the drawing run. */
export const ticks = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0)); };
/** Wait, a counted number of turns, for what an effect after the drawing writes: a card is noted as shown once it is drawn. */
export const settled = async (is) => { for (let i = 0; i < 500 && !is(); i++) await new Promise((r) => setTimeout(r, 1)); };

function quietHost() {
    const subs = [];
    return {
        subs,
        status: (fn) => { fn({ state: "online" }); return () => {}; },
        runtimes: (fn) => { fn([{ id: "laptop", name: "Work laptop", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, grants: ["view", "drive", "approve"].map((scope) => ({ scope })), capabilities: { chat: true } }]); return () => {}; },
        sessions: () => () => {},
        events: (id, listener) => { const s = { id, listener, off: false }; subs.push(s); return () => { s.off = true; }; },
        sent: [],
        send(c) { this.sent.push(c); return Promise.resolve(/approval/.test(c.type) ? { ok: true, data: {} } : { ok: false, error: { code: "unsupported", message: "not in this host" } }); },
    };
}

/**
 * The pane over a run whose one step waits for approval.
 * @param hash the run's hash
 * @param step the waiting step's fields
 * @returns the pane's root, a press, the approval answers sent, and a cleanup
 */
export async function chatPane(hash, step) {
    const { SessionPane } = await import("../src/chat/chat-app.tsx");
    sessionMap.clear();
    const host = quietHost(), store = new ChatStore(host, {}), key = `laptop:${hash}`, id = { runtime: "laptop", hash };
    installServices(hostServices(store, { kind: "web", prefs: { get: () => undefined, set() {} }, openImage() {}, saveFile() {}, copyText: async () => true }));
    store.start();
    store.open(key);
    const events = [agentStart(hash, "propose"), agentStep(hash, 1, { seq: 1, pending: true, awaitingApproval: true, ...step })];
    let cursor = 0;
    for (const event of events) host.subs[0].listener({ type: "event", v: SESSION_CONTRACT_VERSION, session: id, epoch: "e1", cursor: ++cursor, event });
    host.subs[0].listener({ type: "backfilled", session: id, epoch: "e1", cursor, truncated: false, from: 0 });
    await ticks();
    const root = document.createElement("div");
    document.body.appendChild(root);
    render(h(SessionPane, { store, sessionKey: key, narrow: true }), root);
    await ticks();
    await untilUnheld(root);
    const press = async (sel) => { const el = root.querySelector(sel); assert.ok(el, `no ${sel}: ${root.innerHTML.slice(0, 800)}`); el.click(); await ticks(); };
    const answers = () => host.sent.filter((c) => /approval/.test(c.type));
    return { root, press, answers, cleanup: () => { render(null, root); root.remove(); store.dispose(); } };
}
