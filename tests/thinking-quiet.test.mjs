// thinking-quiet.test.mjs — Calm view's finished log leaves thinking blocks out (thinking-quiet.tsx): which turns keep
// theirs, that nothing empty or uncounted is left behind, and that the detailed view, the panel's own focus mode and
// the exports are untouched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";
import { sameNode } from "./same-node.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true, url: "https://extension.test/" });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event, Blob: dom.window.Blob });
const require = createRequire(import.meta.url);
const { h, render } = require("preact");
const { agentStart, agentStep, agentResult, chatStart, chatResult } = require("./sidebar-helpers.js");

const { quietThinking, thinkingQuiet, thoughtJustLeft, THOUGHT_HANDOFF_MS } = await import("../src/sidebar/transcript/thinking-quiet.tsx");
const { foldStreaks } = await import("../src/sidebar/transcript/step-streak.tsx");
const { ChatStore } = await import("../src/chat/chat-store.ts");
const { sessionMap, showThinking, focusMode, groupAllTools } = await import("../src/sidebar/store.ts");
const { SESSION_CONTRACT_VERSION } = await import("../src/session/session-host.ts");
const { installViewPrefs, setCalm, setShowThinking } = await import("../src/chat/view-mode.tsx");
const { installServices } = await import("../src/sidebar/services.ts");
const { hostServices } = await import("../src/chat/host-services.ts");
const { webPlatform } = await import("../src/chat/platform.ts");
const { serializeSession, sessionToHtml } = await import("../src/sidebar/export/export.ts");
const { serializeSessionJson } = await import("../src/sidebar/export/export-json.ts");

const tick = () => new Promise((r) => setTimeout(r, 0));
const ticks = async () => { for (let i = 0; i < 12; i++) await tick(); };
/** Wait until the page draws something, however slow the machine; a live stream also waits out a fold that just ran. */
const until = async (what, holds) => {
    for (const end = Date.now() + 10_000; !holds();) {
        assert.ok(Date.now() < end, `never came: ${what}`);
        await new Promise((r) => setTimeout(r, 5));
    }
};

// --- every shape of turn, against every way a stretch can end ---

/** The turn shapes a run can hold, each as a maker over its step number. */
const SHAPES = {
    thinking: (s) => ({ reasoning: "why", tools: [] }),
    "thinking+prose": (s) => ({ reasoning: "why", thought: "said", tools: [] }),
    "thinking+call": (s) => ({ reasoning: "why", tools: [{ step: s, seq: s, tool: "exec" }] }),
    call: (s) => ({ tools: [{ step: s, seq: s, tool: "exec" }] }),
    prose: () => ({ thought: "said", tools: [] }),
    "thinking+prose+call": (s) => ({ reasoning: "why", thought: "said", tools: [{ step: s, seq: s, tool: "exec" }] }),
    "thinking+never": () => ({ reasoning: "why", neverStarted: ["exec"], tools: [] }),
};
const ENDS = {
    "a reply": { ends: (n) => [{ atStep: n, read: true }], live: false, unread: false },
    "no reply to read": { ends: (n) => [{ atStep: n, read: false }], live: false, unread: true },
    "over, never answered": { ends: () => [], live: false, unread: true },
    "still going": { ends: () => [], live: true, unread: false },
};
const seqs = (len) => len === 0 ? [[]] : seqs(len - 1).flatMap((s) => Object.keys(SHAPES).map((k) => [...s, k]));

test("every run of up to three turns: nothing empty is drawn, calls and prose are kept, and thinking stays only where a stretch ended on it", () => {
    let checked = 0;
    for (const len of [1, 2, 3]) for (const kinds of seqs(len)) for (const [endName, end] of Object.entries(ENDS)) {
        const groups = kinds.map((k, i) => ({ step: i + 1, localStep: i + 1, ...SHAPES[k](i + 1) }));
        const at = `${kinds.join(", ")} then ${endName}`;
        const { drawn, hidden } = quietThinking(groups, { ends: end.ends(len), live: end.live });
        // The turns a stretch ENDS on: thinking-only, walked back from the last.
        const trailing = new Set();
        if (end.unread) for (let i = len - 1; i >= 0 && kinds[i] === "thinking"; i--) trailing.add(i + 1);
        for (const t of drawn) {
            assert.ok(t.thought || t.tools.length || t.neverStarted?.length || (t.reasoning && trailing.has(t.step)), `${at}: an empty turn is drawn`);
            assert.equal(!!t.reasoning, trailing.has(t.step), `${at}: thinking drawn at step ${t.step}`);
        }
        const said = (list) => list.flatMap((t) => [t.thought ? `p${t.step}` : "", ...t.tools.map((c) => `c${c.seq}`), t.neverStarted ? `n${t.step}` : ""]).filter(Boolean);
        assert.deepEqual(said(drawn), said(groups), `${at}: something other than thinking was lost`);
        assert.deepEqual(hidden.map((t) => t.step), groups.filter((t) => t.reasoning && !trailing.has(t.step)).map((t) => t.step), at);
        // Grouped, both ways: no group holds a member with nothing to show, and its calls are the calls there.
        for (const all of [true, false]) for (const item of foldStreaks(drawn, { all, live: end.live })) {
            if (!("kind" in item)) continue;
            for (const t of item.turns) assert.ok(t.tools.length || trailing.has(t.step), `${at}: a group member with no call (all=${all})`);
            assert.ok(item.turns.reduce((n, t) => n + t.tools.length, 0) >= 2, `${at}: a group of fewer than two calls`);
        }
        checked++;
    }
    assert.equal(checked, (7 + 49 + 343) * 4);
});

test("a follow-up's stretches are judged one at a time: only the unread one keeps its ending", () => {
    const t = (step) => ({ step, localStep: step, reasoning: "why", tools: [] });
    const { drawn } = quietThinking([t(1), t(2), t(3)], { ends: [{ atStep: 1, read: true }, { atStep: 2, read: false }, { atStep: 3, read: true }], live: false });
    assert.deepEqual(drawn.map((x) => x.step), [2]);
    // A second answer at the same step (a follow-up stopped before its first turn) owns no turn.
    assert.deepEqual(quietThinking([t(1)], { ends: [{ atStep: 1, read: true }, { atStep: 1, read: false }], live: false }).drawn, []);
});

// --- which surfaces ask ---

test("only a quiet reading view with the setting off leaves thinking out; the panel's focus mode never does", () => {
    assert.equal(showThinking.value, true, "a surface that installs no preference draws thinking");
    focusMode.value = true;
    assert.equal(thinkingQuiet(), false, "the DevTools panel's focus button");
    showThinking.value = false;
    assert.equal(thinkingQuiet(), true);
    focusMode.value = false;
    assert.equal(thinkingQuiet(), false, "the detailed view");
    showThinking.value = true;
});

// --- the chat page, drawn ---

/** `running`: the key of a session the runtime reports as still going, which is what draws a live stream. */
function quietHost(running) {
    const subs = [];
    return {
        subs,
        status: (fn) => { fn({ state: "online" }); return () => {}; },
        runtimes: (fn) => { fn([{ id: "laptop", name: "Work laptop", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, grants: [{ scope: "control" }], capabilities: { chat: true } }]); return () => {}; },
        sessions: (fn) => { if (running) fn({ type: "upsert", session: { id: running, kind: "agent", status: "running", createdTs: Date.now(), lastTs: Date.now(), pendingApprovals: 0, saved: false, task: "read the fares" } }); return () => {}; },
        events: (id, listener) => { const s = { id, listener }; subs.push(s); return () => {}; },
        send: async () => ({ ok: false, error: { code: "unsupported", message: "no" } }),
    };
}

/** The chat page's session pane over `events`, with a way to send more, and what it draws. */
async function page(events, { hash = "c0ffee12", running = false } = {}) {
    const { SessionPane } = await import("../src/chat/chat-app.tsx");
    sessionMap.clear();
    const host = quietHost(running ? { runtime: "laptop", hash } : null);
    const store = new ChatStore(host, {});
    store.start();
    installServices(hostServices(store, webPlatform));   // what the transcript asks whether a run is still going
    const key = `laptop:${hash}`, id = { runtime: "laptop", hash };
    store.open(key);
    let cursor = 0;
    const send = async (ev) => { host.subs[0].listener({ type: "event", v: SESSION_CONTRACT_VERSION, session: id, epoch: "e1", cursor: ++cursor, event: ev }); await ticks(); };
    for (const ev of events) await send(ev);
    host.subs[0].listener({ type: "backfilled", session: id, epoch: "e1", cursor, truncated: false, from: 0 });
    await ticks();
    const root = document.createElement("div");
    document.body.appendChild(root);
    render(h(SessionPane, { store, sessionKey: key, narrow: false }), root);
    await ticks();
    return { root, send, thoughts: () => root.querySelectorAll(".athought, details.thinking").length, cleanup: () => { render(null, root); root.remove(); store.dispose(); } };
}

const prefs = (seed = {}) => { const m = new Map(Object.entries(seed)); return { get: (k) => m.get(k), set: (k, v) => m.set(k, v) }; };

const HASH = "c0ffee12";
const RUN = [
    agentStart(HASH, "read the fares"),
    agentStep(HASH, 1, { reasoning: "Survey the page first." }),
    agentStep(HASH, 1, { seq: 1, tool: "exec", arguments: { code: "1" }, result: "ok" }),
    agentStep(HASH, 2, { reasoning: "Then the second card." }),
    agentStep(HASH, 2, { seq: 2, tool: "exec", arguments: { code: "2" }, result: "ok" }),
    agentStep(HASH, 3, { reasoning: "Enough to answer: the basic fare is the cheapest of the three, without a bag, and the page says so twice." }),
    agentResult(HASH, "The basic fare.", 3),
];

test("a finished run in Calm view draws no thinking and no empty turn; the setting, the detailed view and a toggle back take effect at once", async () => {
    installViewPrefs(prefs());
    groupAllTools.value = true;
    const p = await page(RUN);
    try {
        assert.equal(p.thoughts(), 0);
        for (const t of p.root.querySelectorAll(".aturn")) assert.ok(t.querySelector(".astep, .aturn-prose"), `an empty turn: ${t.outerHTML}`);
        assert.equal(p.root.querySelector(".astreak-n").textContent, "× 2");
        setShowThinking(true); await ticks();
        p.root.querySelector(".astreak-head").click(); await ticks();
        assert.equal(p.thoughts(), 3, "two inside the group, one lifted out before the answer");
        setShowThinking(false); await ticks();
        assert.equal(p.thoughts(), 0);
        setCalm(false); await ticks();
        assert.equal(p.thoughts(), 3, "the detailed view");
        setCalm(true); await ticks();
        assert.equal(p.thoughts(), 0);
        sameNode(p.root.querySelector(".thought-leaving"), null, "nothing was on screen live, so nothing folds away");
    } finally { p.cleanup(); }
});

test("a live thinking line shows, and is folded away when its turn lands", async () => {
    installViewPrefs(prefs());
    const p = await page([agentStart(HASH, "read the fares")], { running: true });
    try {
        await p.send({ kind: "agent-stream", id: HASH, ts: Date.now(), save: false, session: { hash: HASH, turn: 1 }, step: 1, localStep: 1, reasoning: "Looking at the cards" });
        await until("the live line, which is the progress indicator", () => p.root.querySelector(".athinking.live"));
        await p.send(agentStep(HASH, 1, { reasoning: "Looking at the cards." }));
        await until("the live line gone", () => !p.root.querySelector(".athinking.live"));
        // No Web Animations here, so the fold ends before it is painted, as under reduced motion.
        assert.equal(p.thoughts(), 0);
        sameNode(p.root.querySelector(".thought-leaving"), null);
        assert.equal(thoughtJustLeft(`laptop:${HASH}`, 1), true);
        assert.equal(thoughtJustLeft(`laptop:${HASH}`, 1, Date.now() + THOUGHT_HANDOFF_MS), false, "a later visit folds nothing");
    } finally { p.cleanup(); }
});

test("a run stopped, failed or cut off on a thought keeps it, so the reply is not blank", async () => {
    installViewPrefs(prefs());
    for (const [name, end] of [
        ["cancelled", { ...agentResult(HASH, "Cancelled by the caller.", 1), cancelled: true }],
        ["failed", { ...agentResult(HASH, "", 1), error: "the model server went away" }],
        ["an empty answer", agentResult(HASH, "", 1)],
        ["the step cap", agentResult(HASH, "Stopped at the 1-step cap without finishing.", 1, true)],
    ]) {
        const p = await page([agentStart(HASH, "read"), agentStep(HASH, 1, { reasoning: "Half a thought" }), end]);
        try { assert.equal(p.thoughts(), 1, name); }
        finally { p.cleanup(); }
    }
});

test("a chat turn: thinking goes once there is a reply, stays when there is none, and the setting draws it", async () => {
    installViewPrefs(prefs());
    for (const [content, quiet] of [["The basic fare.", 0], ["", 1]]) {
        const p = await page([chatStart(HASH, 0, "which?"), chatResult(HASH, 0, content, { reasoning: "Compare them." })]);
        try {
            assert.equal(p.thoughts(), quiet, `content ${JSON.stringify(content)}`);
            setShowThinking(true); await ticks();
            assert.equal(p.thoughts(), 1);
            setShowThinking(false);
        } finally { p.cleanup(); }
    }
});

test("a streaming chat reply keeps its thinking line while it is written", async () => {
    installViewPrefs(prefs());
    const p = await page([chatStart(HASH, 0, "which?"), { kind: "chat-stream", id: `${HASH}-0`, ts: Date.now(), save: false, session: { hash: HASH, turn: 0 }, reasoning: "Compare them." }]);
    try {
        assert.equal(p.thoughts(), 1);
        await p.send({ kind: "chat-stream", id: `${HASH}-0`, ts: Date.now(), save: false, session: { hash: HASH, turn: 0 }, reasoning: "Compare them.", content: "The basic" });
        assert.equal(p.thoughts(), 1);
        await p.send(chatResult(HASH, 0, "The basic fare.", { reasoning: "Compare them." }));
        assert.equal(p.thoughts(), 0);
    } finally { p.cleanup(); }
});

// --- a chat reply's finished thinking folds once ---

/** Give every `.thought-leaving` block an animation that runs until `end()`: jsdom has none, so the fold would be over
 *  before it is drawn. `mounts()` counts the blocks that have been put on the page. */
function holdFolds() {
    const proto = dom.window.Element.prototype, ends = [];
    let mounted = 0, time = 0;
    proto.getAnimations = function () {
        if (!this.classList.contains("thought-leaving")) return [];
        mounted++;
        const finished = new Promise((r) => ends.push(r));
        // A time that moves at every read, so the stall check never takes the held fold for a stopped one.
        return [{ playState: "running", get currentTime() { return ++time; }, effect: { getComputedTiming: () => ({ endTime: 500 }) }, finished }];
    };
    return { mounts: () => mounted, end: async () => { for (const e of ends.splice(0)) e(); await ticks(); }, restore: () => { delete proto.getAnimations; } };
}

/** A chat page whose one reply streamed with thinking and has just settled, its fold held open. */
async function settledReply() {
    const p = await page([chatStart(HASH, 0, "which?"), { kind: "chat-stream", id: `${HASH}-0`, ts: Date.now(), save: false, session: { hash: HASH, turn: 0 }, reasoning: "Compare them." }]);
    assert.equal(p.thoughts(), 1, "the thinking is on screen while the reply is written");
    await p.send(chatResult(HASH, 0, "The basic fare.", { reasoning: "Compare them." }));
    return p;
}

const leaving = (p) => p.root.querySelector(".thought-leaving");
/** Fold the reply away and bring it back with its own chevron. */
async function collapseAndExpand(p) {
    const chevron = () => p.root.querySelector(".msg.asst .who-toggle");
    chevron().click();
    await until("the reply collapsed", () => p.root.querySelector(".asst-body.folded"));
    chevron().click();
    await until("the reply expanded", () => !p.root.querySelector(".asst-body.folded"));
    await ticks();
}

test("a settled chat reply folds its thinking away, and collapsing and expanding it afterwards does not play it again", async () => {
    installViewPrefs(prefs());
    const folds = holdFolds();
    let p;
    try {
        p = await settledReply();
        assert.ok(leaving(p)?.querySelector("details.thinking"), "the thinking is drawn on its way out");
        assert.equal(folds.mounts(), 1);
        await folds.end();
        await until("the block folded away", () => !leaving(p));
        assert.equal(p.thoughts(), 0);
        await collapseAndExpand(p);
        sameNode(leaving(p), null);
        assert.equal(folds.mounts(), 1, "drawn once");
        assert.equal(p.thoughts(), 0);
    } finally { p?.cleanup(); folds.restore(); }
});

test("a reply collapsed, or Calm view switched off, in the middle of the fold does not play it again", async () => {
    for (const [name, interrupt] of [
        ["collapsed and expanded", collapseAndExpand],
        ["Calm view off and on", async (p) => {
            setCalm(false);
            await until("the detailed view draws the thinking", () => p.thoughts() === 1 && !leaving(p));
            setCalm(true);
            await until("Calm view leaves it out", () => p.thoughts() === 0 || leaving(p));
        }],
    ]) {
        installViewPrefs(prefs());
        const folds = holdFolds();
        let p;
        try {
            p = await settledReply();
            assert.ok(leaving(p), `${name}: the fold is under way`);
            await interrupt(p);
            sameNode(leaving(p), null, name);
            assert.equal(folds.mounts(), 1, `${name}: drawn once`);
            assert.equal(p.thoughts(), 0, name);
        } finally { p?.cleanup(); folds.restore(); }
    }
});

test("a reply that settles while it is collapsed draws no fold when it is expanded", async () => {
    installViewPrefs(prefs());
    const folds = holdFolds();
    let p;
    try {
        p = await page([chatStart(HASH, 0, "which?"), { kind: "chat-stream", id: `${HASH}-0`, ts: Date.now(), save: false, session: { hash: HASH, turn: 0 }, reasoning: "Compare them.", content: "The basic" }]);
        assert.equal(p.thoughts(), 1, "the thinking is on screen while the reply is written");
        p.root.querySelector(".msg.asst .who-toggle").click();
        await until("the reply collapsed", () => p.root.querySelector(".asst-body.folded") && p.thoughts() === 0);
        await p.send(chatResult(HASH, 0, "The basic fare.", { reasoning: "Compare them." }));
        p.root.querySelector(".msg.asst .who-toggle").click();
        await until("the settled reply expanded", () => !p.root.querySelector(".asst-body.folded") && /The basic fare\./.test(p.root.textContent));
        await ticks();
        sameNode(leaving(p), null);
        assert.equal(folds.mounts(), 0, "never drawn");
        assert.equal(p.thoughts(), 0);
    } finally { p?.cleanup(); folds.restore(); }
});

// --- a chat's tool steps, a stored choice, and a run continued past its cap ---

test("a chat's tool step draws no thinking in Calm view, and draws it with the setting on", async () => {
    installViewPrefs(prefs());
    const p = await page([
        chatStart(HASH, 0, "which?"),
        agentStep(HASH, 1, { turn: `${HASH}-0`, seq: 1, tool: "read_pages", reasoning: "Page three holds the fares.", arguments: { file: "a.pdf", pages: "3" }, result: "the fares" }),
        chatResult(HASH, 0, "The basic fare."),
    ]);
    try {
        assert.ok(p.root.querySelector(".chat-tools .astep"), "the tool step is drawn");
        assert.equal(p.thoughts(), 0);
        setShowThinking(true);
        await until("the step's thinking", () => p.root.querySelector(".chat-tools .athought"));
        assert.equal(p.thoughts(), 1);
    } finally { p.cleanup(); }
});

test("the choice to show thinking is stored: the next load of the same preferences still draws it", async () => {
    const stored = prefs();
    installViewPrefs(stored);
    assert.equal(showThinking.value, false, "off before anyone chose");
    setShowThinking(true);
    showThinking.value = false;   // what a new load holds before it reads this device's preferences
    installViewPrefs(stored);
    const p = await page(RUN);
    try {
        assert.equal(showThinking.value, true);
        assert.ok(p.thoughts() > 0, "finished thinking is drawn");
    } finally { p.cleanup(); }
});

test("a stretch that ended on a thought at the step cap and was continued leaves that thought out", async () => {
    installViewPrefs(prefs());
    const p = await page([
        agentStart(HASH, "read the fares"),
        agentStep(HASH, 1, { seq: 1, tool: "exec", arguments: { code: "1" }, result: "ok" }),
        agentStep(HASH, 2, { reasoning: "Half a thought at the cap." }),
        agentResult(HASH, "Stopped at the 2-step cap without finishing.", 2, true),
        agentStep(HASH, 3, { seq: 2, tool: "exec", arguments: { code: "2" }, result: "ok" }),
        { ...agentResult(HASH, "The basic fare.", 3), ts: Date.now() + 200 },
    ]);
    try {
        assert.ok(p.root.querySelector(".cap-divider"), "the run went past its cap");
        assert.equal(p.thoughts(), 0);
        setShowThinking(true);
        await until("the thought, which the run does hold", () => p.thoughts() === 1);
    } finally { p.cleanup(); }
});

// --- the session and the exports keep all of it ---

test("the exports say the same with the thinking left out as with it drawn", async () => {
    installViewPrefs(prefs());
    const p = await page(RUN);
    try {
        const s = [...sessionMap.values()][0];
        assert.equal(thinkingQuiet(), true);
        const quiet = { md: serializeSession(s).md, html: sessionToHtml(s, "t"), json: serializeSessionJson(s) };
        showThinking.value = true;
        const full = { md: serializeSession(s).md, html: sessionToHtml(s, "t"), json: serializeSessionJson(s) };
        const stamped = (x) => x.replace(/Exported[^\n<]*/g, "");
        assert.equal(stamped(quiet.md), stamped(full.md));
        assert.equal(stamped(quiet.html), stamped(full.html));
        for (const words of ["Survey the page first.", "Enough to answer"]) for (const [kind, text] of Object.entries(quiet)) assert.ok(text.includes(words), `${kind}: ${words}`);
    } finally { p.cleanup(); }
});
