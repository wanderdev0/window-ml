// rule-deck-chat.test.mjs — a several-rule proposal on the chat page, at phone width: the deck holds Accept back there as it
// does on the sidebar's step and the corner card (rule-card-view.test.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event });
const require = createRequire(import.meta.url);
const { h, render } = require("preact");
const { agentStart, agentStep } = require("./sidebar-helpers.js");

const { ChatStore } = await import("../src/chat/chat-store.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");
const { SESSION_CONTRACT_VERSION } = await import("../src/session/session-host.ts");

const HASH = "c0ffee13";
const SOURCE = '(c) => c.argv[0] === "git"';
const ticks = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0)); };
const HELD = "Already in this session, so nothing is added for this one.";
const rule = (effect, i) => ({ effect, source: SOURCE, note: `N${i}`, card: { effect, title: `Title ${i + 1}`, under: i ? [] : [HELD], rows: [{ label: "Program", value: "git", code: true }], matches: "M", label: { title: "L", text: "x" }, sentence: "s", sentenceOpen: false } });
const PROPOSAL = { type: "code", lang: "javascript", note: "N", text: "// three rules", adds: 2, rules: ["allow", "deny", "ask"].map(rule) };

function quietHost() {
    const subs = [];
    return {
        subs,
        status: (fn) => { fn({ state: "online" }); return () => {}; },
        runtimes: (fn) => { fn([{ id: "laptop", name: "Work laptop", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, grants: [{ scope: "control" }], capabilities: { chat: true } }]); return () => {}; },
        sessions: () => () => {},
        events: (id, listener) => { const s = { id, listener, off: false }; subs.push(s); return () => { s.off = true; }; },
        sent: [],
        send(c) { this.sent.push(c); return Promise.resolve({ ok: true }); },
    };
}

/** The phone's session pane over a run whose one step waits on the proposal. */
async function phone() {
    const { SessionPane } = await import("../src/chat/chat-app.tsx");
    sessionMap.clear();
    const host = quietHost(), store = new ChatStore(host, {}), key = `laptop:${HASH}`, id = { runtime: "laptop", hash: HASH };
    store.start();
    store.open(key);
    const events = [agentStart(HASH, "propose"), agentStep(HASH, 1, { seq: 1, pending: true, awaitingApproval: true, tool: "propose_policy", arguments: { rules: [] }, renderIn: PROPOSAL })];
    let cursor = 0;
    for (const event of events) host.subs[0].listener({ type: "event", v: SESSION_CONTRACT_VERSION, session: id, epoch: "e1", cursor: ++cursor, event });
    host.subs[0].listener({ type: "backfilled", session: id, epoch: "e1", cursor, truncated: false, from: 0 });
    await ticks();
    const root = document.createElement("div");
    document.body.appendChild(root);
    render(h(SessionPane, { store, sessionKey: key, narrow: true }), root);
    await ticks();
    const press = async (sel) => { const el = root.querySelector(sel); assert.ok(el, `no ${sel}: ${root.innerHTML.slice(0, 800)}`); el.click(); await ticks(); };
    const answers = () => host.sent.filter((c) => /approval/.test(c.type));
    return { root, press, answers, cleanup: () => { render(null, root); root.remove(); store.dispose(); } };
}

// --- the phone: several rules are a deck, and Accept waits until each card was shown ---

test("the phone: Accept does nothing until each card was shown, one already held included, and the line counts what is left", async () => {
    const p = await phone();
    try {
        const line = () => p.root.querySelector(".appr-wait")?.textContent, yes = () => p.root.querySelector(".appr-btn.yes");
        assert.equal(p.root.querySelectorAll(".rulec").length, 1);
        assert.equal(p.root.querySelectorAll(".rule-list .rule-line").length, 3);
        assert.ok(p.root.querySelector(".rulec button.rulec-switch"), "the code switch is in sight");
        for (const left of [2, 1]) {
            assert.equal(line(), `See every policy to accept. ${left} of 3 not seen yet.`);
            assert.equal(yes().getAttribute("aria-disabled"), "true");
            await p.press(".appr-btn.yes");
            assert.deepEqual(p.answers(), []);
            await p.press(".rule-deck-next");
        }
        assert.equal(line(), undefined);
        await p.press(".appr-btn.yes");
        assert.equal(p.answers().length, 1);
        assert.match(JSON.stringify(p.answers()[0]), /true|approve/);
    } finally { p.cleanup(); }
});

test("the phone: Deny answers at once", async () => {
    const p = await phone();
    try {
        await p.press(".appr-btn.no");
        assert.equal(p.answers().length, 1);
        assert.doesNotMatch(JSON.stringify(p.answers()[0]), /true/);
    } finally { p.cleanup(); }
});
