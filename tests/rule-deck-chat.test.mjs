// rule-deck-chat.test.mjs — a several-rule proposal on the chat page, at phone width: the deck holds Accept back there as it
// does on the sidebar's step and the corner card (rule-card-view.test.mjs).
import { test } from "node:test";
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

const HASH = "c0ffee13";
const SOURCE = '(c) => c.argv[0] === "git"';
const ticks = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0)); };
/** Wait, a counted number of turns, for what an effect after the drawing writes: a card is noted as shown once it is drawn. */
const settled = async (is) => { for (let i = 0; i < 500 && !is(); i++) await new Promise((r) => setTimeout(r, 1)); };
const HELD = "Already in this session, so nothing is added for this one.";
const rule = (effect, i) => ({ effect, source: SOURCE, note: `N${i}`, card: { effect, title: `Title ${i + 1}`, under: i ? [] : [HELD], rows: [{ label: "Program", value: "git", code: true }], matches: "M", label: { title: "L", text: "x" }, sentence: "s", sentenceOpen: false } });
const PROPOSAL = { type: "code", lang: "javascript", note: "N", text: "// three rules", adds: 2, rules: ["allow", "deny", "ask"].map(rule) };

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

/** The phone's session pane over a run whose one step waits on the proposal. */
async function phone(renderIn = PROPOSAL, args = { rules: [] }, tool = "propose_policy") {
    const { SessionPane } = await import("../src/chat/chat-app.tsx");
    sessionMap.clear();
    const host = quietHost(), store = new ChatStore(host, {}), key = `laptop:${HASH}`, id = { runtime: "laptop", hash: HASH };
    installServices(hostServices(store, { kind: "web", prefs: { get: () => undefined, set() {} }, openImage() {}, saveFile() {}, copyText: async () => true }));
    store.start();
    store.open(key);
    const events = [agentStart(HASH, "propose"), agentStep(HASH, 1, { seq: 1, pending: true, awaitingApproval: true, tool, arguments: args ?? undefined, renderIn })];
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

// --- the phone: several rules are a deck, and Accept waits until each card was shown ---

test("the phone: Accept does nothing until each card was shown, one already held included, and the line counts what is left", async () => {
    const p = await phone();
    try {
        const line = () => p.root.querySelector(".appr-wait")?.textContent, yes = () => p.root.querySelector(".appr-btn.yes");
        assert.equal(p.root.querySelectorAll(".rulec").length, 1);
        assert.equal(p.root.querySelectorAll(".rule-list .rule-line").length, 3);
        assert.ok(p.root.querySelector(".rulec button.rulec-switch"), "the code switch is in sight");
        for (const left of [2, 1]) {
            const want = `See every policy to accept. ${left} of 3 not seen yet.`;
            await settled(() => line() === want);
            assert.equal(line(), want);
            assert.equal(yes().getAttribute("aria-disabled"), "true");
            await p.press(".appr-btn.yes");
            assert.deepEqual(p.answers(), []);
            await p.press(".rule-deck-next");
        }
        await settled(() => line() === undefined);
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

// --- the phone: the model's own text ---

test("the phone shows the model's own text from the step's arguments, and without them the stored rule alone", async () => {
    const one = { type: "code", lang: "javascript", note: "N", text: SOURCE, card: { ...rule("allow", 1).card, written: 0 } }, when = "(c) => c.argv[0] == 'git' // mine";
    for (const [args, want] of [[{ rules: [{ when }] }, when], [null, undefined]]) {
        const p = await phone(one, args);
        try {
            await p.press(".rulec button.rulec-switch");
            assert.ok(p.root.querySelector(".rulec-code").textContent.includes(SOURCE));
            assert.equal(p.root.querySelectorAll(".rulec-which button").length, want ? 2 : 0);
            if (want) await p.press(".rulec-which .tt:last-child button");
            assert.equal(p.root.querySelector(".rulec-written pre")?.textContent, want);
            assert.equal(/as the model wrote it/i.test(p.root.querySelector(".rulec").textContent), !!want);
        } finally { p.cleanup(); }
    }
});

// --- a place that cannot keep what was shown draws every rule at once ---

test("a proposal drawn with no step draws every rule at once and no deck; with one, a deck of one card", async () => {
    const { CodeRender } = await import("../src/sidebar/transcript/render-panel.tsx");
    const drawn = (props) => { const root = document.createElement("div"); render(h(CodeRender, { d: PROPOSAL, ...props }), root); const out = [!!root.querySelector(".rule-deck"), [...root.querySelectorAll(".rulec-title")].map((n) => n.textContent)]; render(null, root); return out; };
    assert.deepEqual(drawn({}), [false, ["Title 1", "Title 2", "Title 3"]]);
    assert.deepEqual(drawn({ gate: "none:1" }), [true, ["Title 1"]], "the control: with a step it is a deck");
});

// --- the phone: a waiting click stored before `page` states its arguments, in the calm view ---

test("the phone's calm row: an old stored click states its selector, and the stored words are the page's", async () => {
    const { focusMode } = await import("../src/sidebar/store.ts");
    focusMode.value = true;
    const p = await phone({ type: "action", verb: "Click", kind: "button", target: "Delete account", selector: "#danger" }, { selector: "#danger" }, "click");
    try {
        const sentence = p.root.querySelector(".action-sentence").cloneNode(true);
        sentence.querySelector(".action-page")?.remove();
        assert.equal(sentence.textContent, "Agent wants to click #danger.");
        assert.equal(p.root.querySelector(".action-page").textContent, "The page calls it: button “Delete account”.");
    } finally { p.cleanup(); focusMode.value = false; }
});
