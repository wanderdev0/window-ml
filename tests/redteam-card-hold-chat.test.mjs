// redteam-card-hold-chat.test.mjs — the card hold on the chat page's session pane (src/chat/chat-app.tsx), which draws
// the same approval rows through the shared transcript views: a deck's first card and a step's approval card must ignore
// a press inside DECK_INPUT_HOLD_MS from appearing, and answer once after it. The sidebar app's rows (the surface the
// DevTools panel's iframe mounts too) run in redteam-card-hold.test.js. What jsdom cannot draw — real layout, a real
// following scroll and a trusted wheel, touch or key — belongs to browser rows.
//
// guards: on the chat page, a deck's first card and a step's approval card are held on appearing (aria-disabled and
// .held), nothing reaches the host as an approval.answer inside the hold — a pointer press, a keyboard press, or a
// press begun inside the hold and lifted after it — and one press after the hold sends one approval.answer naming the
// right ask or step.
import { test } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";
import { sameNodeLoose } from "./same-node.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, ShadowRoot: dom.window.ShadowRoot, Node: dom.window.Node, Event: dom.window.Event, requestAnimationFrame: dom.window.requestAnimationFrame, cancelAnimationFrame: dom.window.cancelAnimationFrame });
const require = createRequire(import.meta.url);
const { h, render } = require("preact");
const { agentStart, agentStep, agentResult } = require("./sidebar-helpers.js");

const { ChatStore } = await import("../src/chat/chat-store.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");
const { installServices } = await import("../src/sidebar/services.ts");
const { hostServices } = await import("../src/chat/host-services.ts");
const { SESSION_CONTRACT_VERSION } = await import("../src/session/session-host.ts");

let n = 0;
/** A hash of its own per case: the deck and the decided-step sets outlive one drawn pane. */
const fresh = () => `c0ffee${String(++n).padStart(2, "0")}`;
const ID = "a0123456789abcdef01234567";
const FACTS = {
    argv: ["git", "--no-pager", "status"], program: { path: "/usr/bin/git", inRoot: false }, cwd: { path: "/w/proj", inRoot: true },
    env: { set: [], free: true }, secrets: [], paths: [], repo: { root: "/w/proj", reasons: [] }, repoConfigRunsCode: false,
    effects: "unknown", described: false, why: ["the program's version was not reported"], runner: false, mode: "host", sandboxed: false, placement: "host-plain",
};
const T0 = Date.now();
const taskAskEvent = (hash, ask) => ({ kind: "agent-task-ask", id: hash, ts: Date.now(), save: true, session: { hash, turn: 0 }, ask });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ticks = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0)); };
/** The page's clock: stopped, every hold keeps the time it has left however slowly the row runs. Timers go on. */
const realNow = Date.now;
const stopClock = () => { const at = realNow(); Date.now = () => at; };
const startClock = () => { Date.now = realNow; };
async function until(is, what, ms = 4000) {
    const end = performance.now() + ms;
    for (;;) {
        await ticks();
        if (is()) return;
        if (performance.now() > end) assert.fail(`timed out waiting for ${what}`);
        await wait(15);
    }
}
const ev = (type, init, Ctor = "MouseEvent") => new dom.window[Ctor](type, { bubbles: true, cancelable: true, ...init });
const press = (el, detail = 1) => { el.dispatchEvent(ev("pointerdown", { detail })); el.dispatchEvent(ev("click", { detail })); };
const clickOnly = (el, detail = 1) => { el.dispatchEvent(ev("click", { detail })); };
const isHeld = (b) => b.getAttribute("aria-disabled") === "true" && b.classList.contains("held");
const isLive = (b) => b.getAttribute("aria-disabled") === null && !b.classList.contains("held");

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

/** The chat page's session pane over a run fed the given events. The clock stands still from its first draw until `startClock`. */
async function phone(events, HASH) {
    const { SessionPane } = await import("../src/chat/chat-app.tsx");
    sessionMap.clear();
    const host = quietHost(), store = new ChatStore(host, {}), key = `laptop:${HASH}`, id = { runtime: "laptop", hash: HASH };
    installServices(hostServices(store, { kind: "web", prefs: { get: () => undefined, set() {} }, openImage() {}, saveFile() {}, copyText: async () => true }));
    store.start();
    store.open(key);
    let cursor = 0;
    for (const event of events) host.subs[0].listener({ type: "event", v: SESSION_CONTRACT_VERSION, session: id, epoch: "e1", cursor: ++cursor, event });
    host.subs[0].listener({ type: "backfilled", session: id, epoch: "e1", cursor, truncated: false, from: 0 });
    await ticks();
    const root = document.createElement("div");
    document.body.appendChild(root);
    stopClock();
    render(h(SessionPane, { store, sessionKey: key, narrow: true }), root);
    await ticks();
    const answers = () => host.sent.filter((c) => c.type === "approval.answer");
    return { root, answers, cleanup: () => { startClock(); render(null, root); root.remove(); store.dispose(); } };
}

// guards: on the chat page a deck's first card is held on appearing; a pointer press, a keyboard press and a press begun inside the hold all send nothing, and one press after the hold sends one approval.answer naming the ask.
test("guards: the chat page holds a deck's first card — Approve and Deny inside the hold send nothing, a press begun inside the hold send nothing lifted after it, and one press after the hold answers the ask once", async () => {
    for (const mode of ["yes", "no", "key", "begun"] ) {
        const HASH = fresh();
        const ask = { id: ID, kind: "sh", facts: FACTS, state: "pending", raisedAt: T0 + 1, task: { id: "t1", step: 3, localStep: 2, seq: 7, detachedAt: T0 - 60_000 }, expiresAt: Date.now() + 200_000 };
        const p = await phone([
            agentStart(HASH, "count the lines"),
            agentStep(HASH, 3, { seq: 7, localStep: 2, tool: "python_exec", arguments: { code: "await ml.sh.run(['git', 'status'])" }, result: "detached: running as task t1", approval: "sandbox" }),
            agentResult(HASH, "started it", 3),
            taskAskEvent(HASH, ask),
        ], HASH);
        try {
            const card = () => p.root.querySelector(".task-ask-deck .task-ask-card");
            const sel = mode === "no" ? ".appr-btn.no" : ".appr-btn.yes";
            await until(() => card()?.querySelector(sel), "the deck's first card");
            const b = card().querySelector(sel);
            const all = [...card().querySelectorAll(".appr-btn:not(.appr-deny-more)")];
            assert.equal(all.length, 2, `${mode}: the chat page draws Approve and Deny alone`);
            sameNodeLoose(card().querySelector(".task-ask-rest"), null, `${mode}: no deny-the-rest on the chat page`);
            assert.ok(isHeld(b), `${mode}: held on appearing`);
            if (mode === "key") { clickOnly(b, 0); await ticks(); }
            else if (mode === "begun") {
                b.dispatchEvent(ev("pointerdown", { detail: 1 }));
                startClock();
                await until(() => { const c = card().querySelector(sel); return c && isLive(c); }, "the deck card's answers to go live");
                clickOnly(card().querySelector(sel));
                await ticks();
            } else { press(b); await ticks(); }
            assert.deepEqual(p.answers(), [], `${mode}: nothing reaches the host inside the hold`);
            startClock();
            await until(() => { const c = card().querySelector(sel); return c && isLive(c); }, `${mode}: the deck card's answers to go live`);
            press(card().querySelector(sel));
            await until(() => p.answers().length === 1, `${mode}: the answer to reach the host`);
            const [msg] = p.answers();
            assert.equal(msg.ask, ID, `${mode}: names the ask`);
            assert.equal(msg.decision, mode === "no" ? "deny" : "approve");
        } finally { p.cleanup(); }
    }
});

// guards: on the chat page a step's approval card is held on appearing; a pointer press, a keyboard press and a press begun inside the hold send nothing, and one press after the hold sends one approval.answer naming the step.
test("guards: the chat page holds a step's approval card — Approve and Deny inside the hold send nothing, a press begun inside the hold sends nothing lifted after it, and one press after the hold answers the step once", async () => {
    for (const mode of ["yes", "no", "key", "begun"]) {
        const HASH = fresh();
        const p = await phone([
            agentStart(HASH, "do the thing"),
            agentStep(HASH, 1, { seq: 1, pending: true, awaitingApproval: true, tool: "click", arguments: { selector: "#go" } }),
        ], HASH);
        try {
            const card = () => p.root.querySelector(".astep-approve:not(.ask)");
            const sel = mode === "no" ? ".appr-btn.no:not(.appr-deny-more)" : ".appr-btn.yes";
            await until(() => card()?.querySelector(sel), "the step's approval card");
            const b = card().querySelector(sel);
            assert.ok(isHeld(b), `${mode}: held on appearing`);
            if (mode === "key") { clickOnly(b, 0); await ticks(); }
            else if (mode === "begun") {
                b.dispatchEvent(ev("pointerdown", { detail: 1 }));
                startClock();
                await until(() => { const c = card().querySelector(sel); return c && isLive(c); }, "the step card's answers to go live");
                clickOnly(card().querySelector(sel));
                await ticks();
            } else { press(b); await ticks(); }
            assert.deepEqual(p.answers(), [], `${mode}: nothing reaches the host inside the hold`);
            startClock();
            await until(() => { const c = card().querySelector(sel); return c && isLive(c); }, `${mode}: the step card's answers to go live`);
            press(card().querySelector(sel));
            await until(() => p.answers().length === 1, `${mode}: the answer to reach the host`);
            const [msg] = p.answers();
            assert.equal(msg.seq, 1, `${mode}: names the step`);
            assert.equal(msg.decision, mode === "no" ? "deny" : "approve");
        } finally { p.cleanup(); }
    }
});

// guards: on the chat page a step's overlaid approval already moved by the view (its rect changed between frames) restarts the hold.
test("guards: on the chat page a step card older than the hold whose buttons moved without the person's scroll restarts its hold from the move", async () => {
    const HASH = fresh();
    const p = await phone([
        agentStart(HASH, "do the thing"),
        agentStep(HASH, 1, { seq: 1, pending: true, awaitingApproval: true, tool: "click", arguments: { selector: "#go" } }),
    ], HASH);
    let dy = 0;
    const proto = dom.window.HTMLElement.prototype;
    const box = (x, y) => ({ x, y, left: x, top: y, right: x + 80, bottom: y + 32, width: 80, height: 32, toJSON() { return this; } });
    proto.getBoundingClientRect = function () {
        if (this.classList && this.classList.contains("appr-btn")) return box(100, 500 + dy);
        return box(0, 0);
    };
    try {
        const card = () => p.root.querySelector(".astep-approve:not(.ask)");
        const yes = () => card()?.querySelector(".appr-btn.yes");
        await until(() => yes(), "the step's approval card");
        startClock();
        await until(() => isLive(yes()), "the answers to go live");
        stopClock();
        dy = 40;
        await until(() => isHeld(yes()), "the hold to restart after the move", 2000);
        press(yes());
        await ticks();
        assert.deepEqual(p.answers(), [], "a press inside the restarted hold sends nothing");
        startClock();
        await until(() => isLive(yes()), "the answers to go live again");
        press(yes());
        await until(() => p.answers().length === 1, "the answer to reach the host");
        assert.equal(p.answers()[0].seq, 1);
    } finally { proto.getBoundingClientRect = () => box(0, 0); p.cleanup(); }
});
