// chat-view-embed.test.mjs — the chat page draws a `| view:` embed through the sidebar's own answer path
// (src/sidebar/transcript/answer-render.tsx), so the step's `viewCopy` and `viewCopyChars` reach it as they reach the
// panel: a fetched JSON body draws its view, one past the panel's copy says it is too large. The class and the
// fallbacks are in redteam-view-provenance.test.mjs and sidebar-view-embed.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event });
const require = createRequire(import.meta.url);
const { h, render } = require("preact");
const { agentStart, agentStep, agentResult } = require("./sidebar-helpers.js");

const { ChatStore } = await import("../src/chat/chat-store.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");
const { SESSION_CONTRACT_VERSION } = await import("../src/session/session-host.ts");
const { viewId } = await import("../src/view/view-id.ts");
const { viewTooLargeToDraw } = await import("../src/view/view-embed.ts");

const HASH = "c0ffee12";
const OUT = "abcdef5";
const TPL = "({ data }) => <List>{data.hotels.map(h => <Li key={h.name}>{h.name} {h.price}</Li>)}</List>";
const VALUE = { hotels: [{ name: "Ambra", price: 89 }, { name: "Borgo", price: 120 }] };
const BODY = JSON.stringify(VALUE, null, 2);
const tick = () => new Promise((r) => setTimeout(r, 0));
const ticks = async () => { for (let i = 0; i < 12; i++) await tick(); };

function quietHost() {
    const subs = [];
    return {
        subs,
        status: (fn) => { fn({ state: "online" }); return () => {}; },
        runtimes: (fn) => { fn([{ id: "laptop", name: "Work laptop", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, grants: [{ scope: "control" }], capabilities: { chat: true } }]); return () => {}; },
        sessions: () => () => {},
        events: (id, listener) => { const s = { id, listener, off: false }; subs.push(s); return () => { s.off = true; }; },
        send: async () => ({ ok: false, error: { code: "unsupported", message: "no" } }),
    };
}

/** The chat page's session pane over a run whose seq-1 step is a fetch_url with `fields`, a compile at seq 2, and an answer embedding the view. */
async function chatAnswer(fields) {
    const { SessionPane } = await import("../src/chat/chat-app.tsx");
    sessionMap.clear();
    const handle = `@tool:${OUT}`;
    const rec = { view: viewId({ runHash: HASH, seq: 2, n: 0 }, TPL, handle), template: TPL, handle, n: 0 };
    const events = [
        agentStart(HASH, "hotels"),
        { ...agentStep(HASH, 1, { seq: 1, tool: "fetch_url", token: OUT, ...fields }), save: false },
        { ...agentStep(HASH, 2, { seq: 2, tool: "compile_view", result: "compiled", views: [rec] }), save: false },
        agentResult(HASH, `![h](@tool:${OUT} | view:${rec.view.slice(6)})`, 2),
    ];
    const host = quietHost();
    const store = new ChatStore(host, {});
    store.start();
    const key = `laptop:${HASH}`;
    const id = { runtime: "laptop", hash: HASH };
    store.open(key);
    const listener = host.subs[0].listener;
    let cursor = 0;
    for (const ev of events) listener({ type: "event", v: SESSION_CONTRACT_VERSION, session: id, epoch: "e1", cursor: ++cursor, event: ev });
    listener({ type: "backfilled", session: id, epoch: "e1", cursor, truncated: false, from: 0 });
    await ticks();
    const root = document.createElement("div");
    document.body.appendChild(root);
    render(h(SessionPane, { store, sessionKey: key, narrow: false }), root);
    await ticks();
    const a = [...root.querySelectorAll(".answer-rendered")].at(-1);
    assert.ok(a, `the chat page draws the answer: ${root.innerHTML.slice(0, 500)}`);
    return { rec, a, cleanup: () => { render(null, root); root.remove(); store.dispose(); } };
}

// --- the chat page draws a fetched JSON body's view from the step's viewCopy ---

test("the chat page draws a view over a fetch_url step from its viewCopy, leaves VERBATIM; a viewCopyChars step says it is too large; a step saved before both falls back", async () => {
    const result = `Fetched https://data.example/hotels.json — HTTP 200, type: json.\n\n${BODY}`;
    const drawn = await chatAnswer({ result, textKind: "json", viewCopy: BODY });
    try {
        assert.ok(drawn.a.querySelector(".view-drawn"), `drawn: ${drawn.a.innerHTML.slice(0, 400)}`);
        assert.deepEqual([...drawn.a.querySelectorAll(".view-drawn .view-v")].map((e) => e.textContent), ["Ambra", "89", "Borgo", "120"]);
        assert.equal(drawn.a.querySelectorAll(".view-drawn .view-c").length, 0);
    } finally { drawn.cleanup(); }
    const big = await chatAnswer({ result, textKind: "json", viewCopyChars: 39690 });
    try {
        assert.ok(!big.a.querySelector(".view-drawn"));
        assert.equal(big.a.querySelector(".view-fallback").textContent, viewTooLargeToDraw(big.rec.view.slice(6), 39690));
    } finally { big.cleanup(); }
    const old = await chatAnswer({ result });
    try {
        assert.ok(!old.a.querySelector(".view-drawn"));
        assert.equal(old.a.querySelector(".view-fallback").textContent, `this output's saved copy is not one whole JSON value, so view ${old.rec.view} is shown as plain output`);
    } finally { old.cleanup(); }
});
