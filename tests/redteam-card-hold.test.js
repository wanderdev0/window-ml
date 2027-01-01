// redteam-card-hold.test.js — what an approval card's answers must refuse: a press is answered only when it began on
// that card, and not for DECK_INPUT_HOLD_MS after the card appears or is moved by anything but the person's own move or
// their own scroll (docs/spec/ASYNC_CALLS.md, "The hold"). Covers the deck's first card, a step's approval card, an ask
// inside a running step, and every answer of the shared row, in the sidebar's app (the same app the DevTools panel's
// iframe mounts). The chat page runs in redteam-card-hold-chat.test.mjs.
//
// guards: the pure hold rules (answer-hold.ts) are driven with explicit clocks and places: a move past the tolerance
// restarts the hold from the move, a slow drift under the tolerance a frame restarts when it passes it cumulatively,
// the person's own scroll carries the anchor and neither starts nor shortens a hold, a code scroll or a scroll after
// growth is not the person's, and a press begun inside a hold or before a move begins nothing.
// pin: in the sidebar app: the deck's first card, a step card on appearing and after moving, every shared-row answer
// (Keep, Always, Always allow, Dismiss, End run, Go back, the Deny-with-message chevron, Deny the rest), an ask card
// on appearing, a second ask arriving, the page ask, a files-edit ask card (a model's delete of an attached file) on
// appearing, moving and with a window closed over it, touch presses, the same-press guard, and a press that began on
// another card.

const { test, after } = require("node:test");
const assert = require("node:assert");
const { sameNodeLoose } = require("./same-node.mjs");
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep, agentResult } = require("./sidebar-helpers");

after(closeSidebarWorlds);

const FACTS = {
    argv: ["git", "--no-pager", "status"], program: { path: "/usr/bin/git", inRoot: false }, cwd: { path: "/w/proj", inRoot: true },
    env: { set: [], free: true }, secrets: [], paths: [], repo: { root: "/w/proj", reasons: [] }, repoConfigRunsCode: false,
    effects: "unknown", described: false, why: ["the program's version was not reported"], runner: false, mode: "host", sandboxed: true, placement: "host-sandbox",
};
const REVEALS_WHY = { line: "Asking because ps shows other processes.", detail: "d", cause: "reveals", program: "ps" };
const PS_FACTS = { ...FACTS, argv: ["ps", "-ef"], effects: [], described: true, why: [], reveals: { what: "processes", program: "ps", allowed: false } };
const T0 = Date.now();
const aid = (n) => `a${String(n).padStart(24, "0")}`;
const ID = aid(1);
const task = (n, over = {}) => ({ id: `t${n}`, step: 3, localStep: 2, seq: 7, detachedAt: T0 - 60_000, ...over });
const ask = (n, over = {}) => ({ id: aid(n), kind: "sh", facts: FACTS, state: "pending", raisedAt: T0 + n, task: task(n), expiresAt: Date.now() + (100 + n * 50) * 1000, ...over });
const taskAsk = (hash, a) => ({ kind: "agent-task-ask", id: hash, ts: Date.now(), save: true, session: { hash, turn: 0 }, ask: a });
const stepAsk = (over = {}) => ({ id: ID, kind: "sh", facts: FACTS, state: "pending", raisedAt: 1000, ...over });
const pageAsk = (over = {}) => ({ id: ID, kind: "page", state: "pending", raisedAt: 1000, facts: { origin: "https://shop.example", tool: "add_item", builtinName: false, args: { sku: "A-100", nested: { a: 1 } }, secrets: [] }, ...over });
const FILES_FACTS = { op: "delete", path: "attached/f1/2026-12-quarterly-report.xlsx", exists: true, size: 2483200, attachedAt: "2026-12-14T09:12:00Z", referenced: true };
const filesAsk = (over = {}) => ({ id: ID, kind: "files-edit", facts: FILES_FACTS, state: "pending", raisedAt: 1000, ...over });
const filesCard = (w) => askCards(w).find((c) => /2026-12-quarterly-report\.xlsx/.test(c.textContent));

const settle = async (w) => { await w.tick(); await w.tick(); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(w, pred, what, ms = 5000) {
    const end = Date.now() + ms;
    for (;;) {
        await settle(w);
        if (pred()) return;
        if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
        await wait(20);
    }
}
const ev = (w, type, init, Ctor = "MouseEvent") => new w.window[Ctor](type, { bubbles: true, cancelable: true, ...init });
const touch = (w, el) => {
    const e = new w.window.PointerEvent("pointerdown", { bubbles: true, cancelable: true, detail: 1, pointerType: "touch" });
    el.dispatchEvent(e);
};
/** A pointer press on a button: pointerdown, then a click that has a pointer's detail. */
const press = async (w, el) => { el.dispatchEvent(ev(w, "pointerdown", { detail: 1 })); el.dispatchEvent(ev(w, "click", { detail: 1 })); await settle(w); };
const touchPress = async (w, el) => { touch(w, el); el.dispatchEvent(ev(w, "click", { detail: 1 })); await settle(w); };
const clickOnly = async (w, el) => { el.dispatchEvent(ev(w, "click", { detail: 1 })); await settle(w); };
const keyClick = async (w, el) => { el.dispatchEvent(ev(w, "click", { detail: 0 })); await settle(w); };
const posts = (w) => { const p = []; w.window.postMessage = (d) => p.push(d); return () => p.filter((m) => m.__mlSidebarApp === "approval"); };

// The deck's DOM (src/sidebar/transcript/task-ask-deck.tsx).
const deck = (w) => w.shadow.querySelector(".task-ask-deck");
const shown = (w) => w.shadow.querySelector(".task-ask-deck .task-ask-card");
const shownId = (w) => shown(w)?.getAttribute("data-ask-id");
const btn = (w, which) => shown(w).querySelector(which === "yes" ? ".appr-btn.yes" : which === "no" ? ".appr-btn.no" : ".task-ask-rest");
const held = (w) => [".appr-btn.yes", ".appr-btn.no", ".task-ask-rest"].map((s) => shown(w).querySelector(s));

// The step's own approval card (agent-detail.tsx ToolStep) and the cards of an ask inside a running step (ask-card.tsx).
const stepCard = (w) => w.shadow.querySelector(".astep-approve:not(.ask)");
const askCards = (w) => [...w.shadow.querySelectorAll(".astep-approve.ask:not(.leaving)")];
const answers = (card) => [...card.querySelectorAll(".appr-btn")];
const isHeld = (b) => b.getAttribute("aria-disabled") === "true" && b.classList.contains("held");
const isLive = (b) => b.getAttribute("aria-disabled") === null && !b.classList.contains("held");
/** A card lookup returns an element (one card) or a list (cards found by type); the first one is the card. */
const one = (c) => (Array.isArray(c) ? c[0] : c);
const untilLive = (w, cardFn, what = "the card's answers to go live") => until(w, () => {
    const c = one(cardFn(w));
    return c && answers(c).length > 0 && answers(c).every(isLive);
}, what);
const untilRestarted = (w, cardFn, what = "the hold to restart") => until(w, () => {
    const c = one(cardFn(w));
    return c && answers(c).some(isHeld);
}, what, 2000);

/** A run whose step 3 (seq 7) detached a Python cell and ended its turn; its row open, no ask yet. */
async function detachedWorld(hash) {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(hash, "count the lines"));
    await w.dispatch(agentStep(hash, 3, { seq: 7, localStep: 2, tool: "python_exec", arguments: { code: "await ml.sh.run(['git', 'status'])" }, result: "detached: running as task t1", approval: "sandbox" }));
    await w.dispatch(agentResult(hash, "started it", 3));
    w.shadow.querySelector(".row").click();
    await settle(w);
    return w;
}
/** A live run with an awaiting step, its row open. */
async function stepWorld(hash, step) {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(hash, "do the thing"));
    if (step) await w.dispatch(step);
    w.shadow.querySelector(".row").click();
    await settle(w);
    return w;
}
const awaitingStep = (hash, seq = 1, over = {}) => agentStep(hash, seq, { seq, pending: true, awaitingApproval: true, tool: "click", arguments: { selector: "#go" }, ...over });
/** A running step (its own gate already approved) carrying asks, as tests/sidebar-asks.test.js draws them. */
const runningStep = (hash, asks, over = {}) => agentStep(hash, 1, { seq: 1, pending: true, awaitingApproval: false, approval: "user", tool: "exec", arguments: { js: "await ml.sh.run(['git', 'status'])" }, asks, ...over });
/** A live run: an earlier detached step (seq 7) and an awaiting step (seq 2). */
async function liveRunWithBoth(hash) {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(hash, "work"));
    await w.dispatch(agentStep(hash, 1, { seq: 7, localStep: 2, tool: "python_exec", arguments: { code: "await ml.sh.run(['git', 'status'])" }, result: "detached: running as task t1", approval: "sandbox" }));
    await w.dispatch(awaitingStep(hash, 2, { tool: "click", arguments: { selector: "#go" } }));
    w.shadow.querySelector(".row").click();
    await settle(w);
    return w;
}

/**
 * Stubs every answer button's place in the world: the drawn hold reads getBoundingClientRect on each `.appr-btn` once
 * per frame. A button with no explicit place stands at (100, 500); `move(row, dy)` moves all of a card's buttons.
 */
function rects(w) {
    const proto = w.window.HTMLElement.prototype;
    const box = (x, y) => ({ x, y, left: x, top: y, right: x + 80, bottom: y + 32, width: 80, height: 32, toJSON() { return this; } });
    proto.getBoundingClientRect = function () {
        if (this.__rect) return box(this.__rect.x, this.__rect.y);
        if (this.classList && this.classList.contains("appr-btn")) return box(100, 500);
        return box(0, 0);
    };
    return { move: (row, dy) => { for (const b of row.querySelectorAll(".appr-btn")) b.__rect = { x: 100, y: 500 + dy }; } };
}

// --- the pure hold rules (src/sidebar/transcript/answer-hold.ts) ---

const P = (pairs, scrolled = 0, height = 0) => ({ at: new Map(pairs.map(([b, x, y]) => [b, { x, y }])), scrolled, height });
const holdLib = async () => {
    const mod = await import("../src/sidebar/transcript/answer-hold.ts");
    const deckMod = await import("../src/task-ask-deck.ts");
    return { answerHold: mod.answerHold, TOL: mod.HOLD_TOLERANCE_PX, HOLD: deckMod.DECK_INPUT_HOLD_MS };
};

// guards: a deck card and a step card older than the hold, moved without the person's scroll, restart the hold counted from the move; Approve and Deny inside it answer nothing and after it one press answers.
test("guards: a card older than the hold that moves without the person's scroll restarts the hold from the move; Approve and Deny inside it answer nothing, and one press after it answers", async () => {
    const { answerHold, TOL, HOLD } = await holdLib();
    for (const [who, b] of [["Approve", "yes"], ["Deny", "no"]]) {
        let restarts = 0;
        const h = answerHold(1000, false, () => restarts++);
        const still = P([[b, 10, 500], ["other", 220, 500]]);
        const moved = P([[b, 10, 500 + TOL + 1], ["other", 220, 500 + TOL + 1]]);
        h.sample(still, 1010); h.sample(still, 1026);
        assert.equal(h.left(1500), 0, `${who}: live before the move`);
        h.sample(moved, 1600); h.sample(moved, 1616);
        assert.equal(restarts, 1, `${who}: the move restarted the hold`);
        assert.equal(h.left(1616), HOLD, `${who}: the hold counts from the move`);
        h.down(b, 1650);
        assert.equal(h.accepts(b, 1, moved, 1650), false, `${who}: a press inside the hold answers nothing`);
        assert.equal(h.accepts(b, 0, moved, 1616 + HOLD - 1), false, `${who}: a key inside the hold answers nothing`);
        h.down(b, 1616 + HOLD);
        assert.equal(h.accepts(b, 1, moved, 1616 + HOLD), true, `${who}: one press after the hold answers`);
    }
});

// pin: one sample off the place followed by the place back restarts nothing; in that gap a click that lands on the moved button is refused.
test("pin: one sample off the place followed by the place back restarts nothing, and a click on the moved button in that gap answers nothing", async () => {
    const { answerHold, TOL } = await holdLib();
    let restarts = 0;
    const h = answerHold(1000, false, () => restarts++);
    const still = P([["yes", 0, 0]]), moved = P([["yes", 0, TOL + 1]]);
    h.sample(still, 1010); h.sample(still, 1026);
    assert.equal(h.left(1500), 0);
    h.sample(moved, 1500);
    assert.equal(restarts, 0, "one sample off is not yet a move");
    h.down("yes", 1501);
    assert.equal(h.accepts("yes", 1, moved, 1501), false, "the click reads the place itself and refuses");
    h.sample(still, 1516);
    assert.equal(restarts, 0, "the place back restarts nothing");
    h.down("yes", 1600);
    assert.equal(h.accepts("yes", 1, still, 1600), true, "a press on the still card answers");
});

// guards: a slow drift under the tolerance a frame accumulates and restarts the hold once past it; exact tolerance and jitter within it restart nothing.
test("guards: a slow drift under the tolerance a frame restarts the hold once the button stands past the tolerance from its place at the last restart; frame-to-frame jitter within it and exactly the tolerance restart nothing", async () => {
    const { answerHold, TOL, HOLD } = await holdLib();
    let restarts = 0, at = 1200;
    const h = answerHold(1000, false, () => restarts++);
    h.sample(P([["yes", 0, 0]]), 1010); h.sample(P([["yes", 0, 0]]), 1026);
    assert.equal(h.left(1500), 0);
    for (const [frames, want] of [[0.4, 0], [0.8, 0], [1.2, 0], [1.6, 1]]) {
        at += 16;
        h.sample(P([["yes", 0, TOL * frames]]), at);
        assert.equal(restarts, want, `at ${frames} x the tolerance (under it a frame)`);
    }
    assert.equal(h.left(at), HOLD, "the hold counts from the restart");
    const moved = P([["yes", 0, TOL * 1.6]]);
    h.down("yes", at + 100);
    assert.equal(h.accepts("yes", 1, moved, at + 100), false, "a press inside the hold counted from the restart answers nothing");
    // each frame jumps by more than the tolerance from the frame before, but never stands more than it from the anchor
    let j = 0;
    const g = answerHold(1000, false, () => j++);
    g.sample(P([["yes", 0, 0]]), 1010); g.sample(P([["yes", 0, 0]]), 1026);
    for (let i = 0; i < 12; i++) g.sample(P([["yes", 0, i % 2 ? 0 : TOL * 0.8]]), 1500 + i * 16);
    assert.equal(j, 0, "a frame-to-frame change within the tolerance of the anchor restarts nothing");
    g.down("yes", 1800);
    assert.equal(g.accepts("yes", 1, P([["yes", 0, 0]]), 1800), true);
    // exactly the tolerance is within it; a hair past it restarts
    let k = 0;
    const e = answerHold(1000, false, () => k++);
    e.sample(P([["yes", 0, 0]]), 1010); e.sample(P([["yes", 0, 0]]), 1026);
    e.sample(P([["yes", 0, TOL]]), 1500); e.sample(P([["yes", 0, TOL]]), 1516);
    assert.equal(k, 0, "at the tolerance is within it");
    e.sample(P([["yes", 0, TOL + 0.01]]), 1600); e.sample(P([["yes", 0, TOL + 0.01]]), 1616);
    assert.equal(k, 1, "a hair past the tolerance restarts the hold");
});

// guards: the person's own scroll carries the anchor; a move without their gesture, or a scroll after the content grew within the hold, restarts it.
test("guards: the person's own scroll starts no hold and carries the anchor along; a scroll the person did not make and a scroll after growth within the hold restart it when the buttons moved", async () => {
    const { answerHold, HOLD } = await holdLib();
    let s = 0;
    const h = answerHold(1000, false, () => s++);
    const scrolled = (n) => P([["yes", 100, 500 - n], ["no", 220, 500 - n]], n, 900);
    h.sample(scrolled(0), 1010); h.sample(scrolled(0), 1026);
    assert.equal(h.left(1500), 0);
    h.gesture(1500);
    h.sample(scrolled(120), 1510);
    assert.equal(s, 0, "the person's own scroll restarts nothing");
    assert.equal(h.left(1510), 0);
    h.down("yes", 1520);
    assert.equal(h.accepts("yes", 1, scrolled(120), 1520), true, "a press after the person's own scroll answers at once");
    h.sample(scrolled(260), 1560);
    assert.equal(s, 0, "each frame of the person's scroll renews it");
    // no gesture: the scroll is code's (scrollTop set, scrollIntoView, an untrusted event), the buttons moved
    h.sample(scrolled(400), 1800);
    assert.equal(s, 0, "one sample off the anchor is not yet a move");
    h.sample(scrolled(540), 1820);
    assert.equal(s, 1, "a move without the person's gesture restarts the hold");
    assert.equal(h.left(1820), HOLD);
    // content grown within the hold: the scroll may be the view following the growth, so the move counts
    let g = 0;
    const k = answerHold(1000, false, () => g++);
    k.sample(P([["yes", 100, 500]], 0, 900), 1010); k.sample(P([["yes", 100, 500]], 0, 900), 1026);
    k.gesture(1500);
    k.sample(P([["yes", 100, 460]], 40, 940), 1510);
    k.sample(P([["yes", 100, 420]], 80, 940), 1526);
    assert.equal(g, 1, "a height change within the hold: the scroll is not taken for the person's and the move restarts the hold");
});

// guards: a hold already running is neither shortened nor cleared by the person's own scroll.
test("guards: the person's own scroll neither shortens nor clears a hold already running", async () => {
    const { answerHold, HOLD } = await holdLib();
    const h = answerHold(1000, false, () => {});
    const movedByScroll = P([["yes", 100, 440]], 60, 900);
    h.sample(P([["yes", 100, 500]], 0, 900), 1010);
    h.gesture(1050);
    h.sample(movedByScroll, 1060);
    assert.equal(h.left(1060), HOLD - 60, "still the hold from the card appearing");
    assert.equal(h.accepts("yes", 0, movedByScroll, 1060 + HOLD - 61), false, "inside the hold");
    h.down("yes", 1300);
    assert.equal(h.accepts("yes", 1, movedByScroll, 1300), false, "a press inside the hold is refused though the person scrolled");
    h.down("yes", 1400);
    assert.equal(h.accepts("yes", 1, movedByScroll, 1400), true, "live at the hold's own end, no later");
});

// pin: a card the person moved to is live at once, and what its arrival still moves without a pause belongs to that move.
test("pin: a card the person moved to is live at once, and a slide still settling from that move starts no hold; once it stands still a later move starts the hold", async () => {
    const { answerHold, TOL, HOLD } = await holdLib();
    let s = 0;
    const h = answerHold(1000, true, () => s++);
    assert.equal(h.left(1000), 0);
    h.down("yes", 1000);
    assert.equal(h.accepts("yes", 1, P([["yes", 0, 0]]), 1000), true, "live at once for the person's own move");
    h.sample(P([["yes", 0, 30]]), 1016);
    h.sample(P([["yes", 0, 60]]), 1032);
    h.sample(P([["yes", 0, 80]]), 1048);
    assert.equal(s, 0, "no hold while the card arrives");
    h.sample(P([["yes", 0, 80]]), 1064);
    h.sample(P([["yes", 0, 80]]), 1080);
    assert.equal(h.left(1200), 0);
    h.sample(P([["yes", 0, 80 + TOL + 2]]), 1600);
    h.sample(P([["yes", 0, 80 + TOL + 2]]), 1616);
    assert.equal(s, 1, "a move after it stood still starts the hold");
    assert.equal(h.left(1616), HOLD);
});

// guards: a press is judged by when and where it began — inside a hold, or before a move, it begins nothing.
test("guards: a press begun inside the hold begins nothing though its click lands after the hold ends; a press begun before the card moved answers nothing on the moved card", async () => {
    const { answerHold, TOL, HOLD } = await holdLib();
    const still = P([["yes", 0, 0]]);
    let s = 0;
    const h = answerHold(1000, false, () => s++);
    h.sample(still, 1010); h.sample(still, 1026);
    h.down("yes", 1050);
    assert.equal(h.accepts("yes", 1, still, 1500), false, "the press began inside the hold");
    h.down("yes", 1550);
    assert.equal(h.accepts("yes", 1, still, 1550), true, "a press begun after the hold answers");
    const moved = P([["yes", 0, TOL + 1]]);
    h.sample(moved, 1600); h.sample(moved, 1616);
    assert.equal(s, 1);
    h.down("yes", 1610);
    assert.equal(h.accepts("yes", 1, moved, 1616 + HOLD), false, "the press began before the card moved");
    h.down("yes", 1616 + HOLD + 10);
    assert.equal(h.accepts("yes", 1, moved, 1616 + HOLD + 10), true, "a press begun after the move's hold answers");
});

// --- the deck's first card (sidebar app) ---

// guards: a deck's first card is held like any other — Approve, Deny and Deny-the-rest answer nothing inside the hold and once after it.
test("guards: a deck's first card ignores Approve, Deny and Deny-the-rest inside the hold from appearing, and one press after it answers once", async () => {
    for (const which of ["yes", "no", "rest"]) {
        const hash = `rchd1${which}`;
        const w = await detachedWorld(hash);
        const sent = posts(w);
        await w.dispatch(taskAsk(hash, ask(1)));
        await settle(w);
        assert.ok(shown(w), `${which}: the first card drew`);
        for (const b of held(w)) { assert.equal(b.getAttribute("aria-disabled"), "true", `${which}: every answer is held on appearing`); assert.ok(b.classList.contains("held")); }
        await press(w, btn(w, which));
        assert.equal(sent().length, 0, `${which}: a press inside the hold posts nothing`);
        await untilLive(w, shown);
        await press(w, btn(w, which));
        const all = sent();
        assert.equal(all.length, 1, `${which}: one press after the hold posts once`);
        assert.equal(all[0].ask, aid(1));
        assert.equal(all[0].decision, which === "yes");
        assert.equal(all[0].rest, which === "rest" ? true : undefined);
    }
});

// guards: a keyboard press on a deck card inside the hold answers nothing.
test("guards: a keyboard press on a deck card inside the hold answers nothing; after the hold it answers once", async () => {
    const w = await detachedWorld("rchd2");
    const sent = posts(w);
    await w.dispatch(taskAsk("rchd2", ask(1)));
    await settle(w);
    await keyClick(w, btn(w, "yes"));
    assert.equal(sent().length, 0, "a key inside the hold posts nothing");
    await untilLive(w, shown);
    await keyClick(w, btn(w, "yes"));
    assert.equal(sent().length, 1);
});

// guards: a press begun inside the hold begins nothing, though its click lands after the hold ends.
test("guards: a deck card's press begun inside the hold answers nothing, though its click lands after the hold ends", async () => {
    const w = await detachedWorld("rchd3");
    const sent = posts(w);
    await w.dispatch(taskAsk("rchd3", ask(1)));
    await settle(w);
    const yes = btn(w, "yes");
    yes.dispatchEvent(ev(w, "pointerdown", { detail: 1 }));
    await untilLive(w, shown);
    await clickOnly(w, yes);
    assert.equal(sent().length, 0, "the press began inside the hold");
    await press(w, btn(w, "yes"));
    assert.equal(sent().length, 1, "a fresh press after the hold answers");
});

// pin: the person's own move out of a held deck card lands on a card live at once.
test("pin: a person's move out of a held deck card (next, arrow key, horizontal wheel) lands on a card that is live at once", async () => {
    for (const how of ["next", "key", "wheel"]) {
        const hash = `rchd4${how}`;
        const w = await detachedWorld(hash);
        const sent = posts(w);
        await w.dispatch(taskAsk(hash, ask(1)));
        await w.dispatch(taskAsk(hash, ask(2)));
        await settle(w);
        assert.equal(shownId(w), aid(1));
        assert.equal(btn(w, "yes").getAttribute("aria-disabled"), "true", `${how}: the first card is held`);
        if (how === "next") w.shadow.querySelector(".task-ask-deck-next").click();
        else if (how === "key") deck(w).dispatchEvent(ev(w, "keydown", { key: "ArrowRight" }, "KeyboardEvent"));
        else deck(w).dispatchEvent(ev(w, "wheel", { deltaX: 60, deltaY: 0 }, "WheelEvent"));
        await settle(w);
        assert.equal(shownId(w), aid(2), `${how}: moved to the second card`);
        for (const b of held(w)) assert.equal(b.getAttribute("aria-disabled"), null, `${how}: live at once`);
        await press(w, btn(w, "yes"));
        assert.deepEqual(sent().map((m) => m.ask), [aid(2)]);
    }
});

// pin: the first card is held; when it leaves inside that hold the next card shown is held from the swap, not from the deck's age.
test("pin: a deck's first card is held from appearing, and the next card shown when it leaves inside that hold is held from the swap", async () => {
    const w = await detachedWorld("rchd8");
    const sent = posts(w);
    await w.dispatch(taskAsk("rchd8", ask(1, { expiresAt: Date.now() + 150_000 })));
    await w.dispatch(taskAsk("rchd8", ask(2)));
    await settle(w);
    assert.equal(shownId(w), aid(1), "the card with less time left is shown first");
    for (const b of held(w)) assert.equal(b.getAttribute("aria-disabled"), "true", "the first card is held");
    await w.dispatch(taskAsk("rchd8", ask(1, { state: "timeout", answeredAt: Date.now() })));
    await settle(w);
    assert.equal(shownId(w), aid(2), "the card left and the next is shown");
    for (const b of held(w)) assert.equal(b.getAttribute("aria-disabled"), "true", "held from the swap");
    await press(w, btn(w, "yes"));
    assert.equal(sent().length, 0);
    await untilLive(w, shown);
    await press(w, btn(w, "no"));
    assert.deepEqual(sent().map((m) => [m.ask, m.decision]), [[aid(2), false]]);
});

// guards: an untrusted wheel or scroll event is not the person's scroll: a moved card restarts its hold.
test("guards: an untrusted wheel, an untrusted scroll key and a bare scroll event are not the person's scroll: a moved deck card's hold restarts", async () => {
    for (const how of ["wheel", "key", "scroll"]) {
        const hash = `rchd5${how}`;
        const w = await detachedWorld(hash);
        const r = rects(w);
        const sent = posts(w);
        await w.dispatch(taskAsk(hash, ask(1)));
        await settle(w);
        await untilLive(w, shown);
        r.move(shown(w).querySelector(".appr-row"), 40);
        if (how === "wheel") w.window.dispatchEvent(ev(w, "wheel", { deltaY: 40 }, "WheelEvent"));
        else if (how === "key") w.window.dispatchEvent(ev(w, "keydown", { key: "PageDown" }, "KeyboardEvent"));
        else w.window.dispatchEvent(ev(w, "scroll", {}));
        await untilRestarted(w, shown, `${how}: the hold to restart after the move`);
        await press(w, btn(w, "yes"));
        assert.equal(sent().length, 0, `${how}: a press inside the restarted hold posts nothing`);
        await untilLive(w, shown);
        await press(w, btn(w, "yes"));
        assert.equal(sent().length, 1, `${how}: one press after the restarted hold answers`);
    }
});

// guards: a deck card older than the hold, moved without the person's scroll, restarts its hold from the move — Approve and Deny.
test("guards: a deck card older than the hold that moves without the person's scroll restarts its hold from the move; Approve and Deny inside it answer nothing", async () => {
    for (const which of ["yes", "no"]) {
        const hash = `rchd6${which}`;
        const w = await detachedWorld(hash);
        const r = rects(w);
        const sent = posts(w);
        await w.dispatch(taskAsk(hash, ask(1)));
        await settle(w);
        await untilLive(w, shown);
        r.move(shown(w).querySelector(".appr-row"), 40);
        await untilRestarted(w, shown, `${which}: the hold to restart after the move`);
        await press(w, btn(w, which));
        assert.equal(sent().length, 0, `${which}: a press inside the hold counted from the move posts nothing`);
        await untilLive(w, shown);
        await press(w, btn(w, which));
        assert.deepEqual(sent().map((m) => [m.ask, m.decision]), [[aid(1), which === "yes"]], `${which}: one press after the hold answers once`);
    }
});

// --- the step's approval card and the shared answer row (sidebar app) ---

// guards: a step's approval card ignores Approve, Deny and the Deny-with-message chevron inside the hold from appearing, and answers once after it.
test("guards: a step's approval card ignores Approve, Deny and Deny-with-a-message inside the hold from appearing, and answers once after it", async () => {
    for (const which of ["yes", "no", "more"]) {
        const hash = `rchs1${which}`;
        const w = await loadSidebarWorld();
        const sent = posts(w);
        await w.dispatch(agentStart(hash, "do the thing"));
        await w.dispatch(awaitingStep(hash));
        w.shadow.querySelector(".row").click();
        await settle(w);
        const card = stepCard(w);
        assert.ok(card, `${which}: the step card drew`);
        const sel = which === "yes" ? ".appr-btn.yes" : which === "no" ? ".appr-btn.no:not(.appr-deny-more)" : ".appr-btn.no.appr-deny-more";
        const b = card.querySelector(sel);
        assert.ok(b, `${which}: the answer is drawn`);
        assert.ok(isHeld(b), `${which}: held on appearing`);
        await press(w, b);
        assert.equal(sent().length, 0, `${which}: a press inside the hold posts nothing`);
        if (which === "more") sameNodeLoose(w.shadow.querySelector(".chat-dialog .appr-say"), null, "the deny-with-message dialog did not open inside the hold");
        await untilLive(w, stepCard);
        await press(w, stepCard(w).querySelector(sel));
        if (which === "more") {
            assert.ok(w.shadow.querySelector(".chat-dialog .appr-say"), "the dialog opens after the hold");
            assert.equal(sent().length, 0, "opening the note posts no approval");
        } else {
            const all = sent();
            assert.equal(all.length, 1, `${which}: one press after the hold posts once`);
            assert.deepEqual([all[0].hash, all[0].seq, all[0].decision], [hash, 1, which === "yes"]);
        }
    }
});

// guards: a keyboard press on a step card inside the hold answers nothing.
test("guards: a keyboard press on a step card inside the hold answers nothing; after the hold it answers once", async () => {
    const w = await stepWorld("rchs2", awaitingStep("rchs2"));
    const sent = posts(w);
    await keyClick(w, stepCard(w).querySelector(".appr-btn.yes"));
    assert.equal(sent().length, 0, "a key inside the hold posts nothing");
    await untilLive(w, stepCard);
    await keyClick(w, stepCard(w).querySelector(".appr-btn.yes"));
    assert.equal(sent().length, 1);
});

// guards: a press begun on a step card's answer inside the hold begins nothing though its click lands after the hold ends.
test("guards: a step card's press begun inside the hold answers nothing, though its click lands after the hold ends", async () => {
    const w = await stepWorld("rchs3", awaitingStep("rchs3"));
    const sent = posts(w);
    const yes = stepCard(w).querySelector(".appr-btn.yes");
    yes.dispatchEvent(ev(w, "pointerdown", { detail: 1 }));
    await untilLive(w, stepCard);
    await clickOnly(w, yes);
    assert.equal(sent().length, 0, "the press began inside the hold");
    await press(w, stepCard(w).querySelector(".appr-btn.yes"));
    assert.equal(sent().length, 1, "a fresh press after the hold answers");
});

// guards: every answer of the shared row is held and guarded in its own card — Keep, Always, Always allow <program>, Dismiss, End run and Go back.
test("guards: every answer of the shared row is held on appearing and answers once after the hold: Keep, Always, Always allow, Dismiss, End run, Go back", async () => {
    const PACKAGES = { type: "packages", ecosystem: "pypi", request: { name: "attrs" }, verdict: { ok: false, reason: "not-on-index", at: "attrs" } };
    const FILES_RULE = { type: "files-rule", effect: "hide", title: "t", reason: "r", rule: "*.env", before: [], paths: [".env"], after: [], always: true };
    const shapes = [
        { name: "Keep", sel: ".appr-btn.yes.remember:not(.appr-always)", card: stepCard,
            setup: (hash) => awaitingStep(hash, 1, { tool: "exec", arguments: { js: 'await ml.fetch("https://x.test/a.json")' }, grants: [{ kind: "fetch-url", urls: ["https://x.test/a.json"] }] }),
            check: (all, hash) => { assert.equal(all.length, 1); assert.deepEqual([all[0].hash, all[0].seq, all[0].decision, all[0].persist], [hash, 1, true, true]); } },
        { name: "Always", sel: ".appr-btn.yes.remember.appr-always", card: stepCard,
            setup: (hash) => awaitingStep(hash, 1, { tool: "propose_files_rule", arguments: { rule: "*.env" }, renderIn: FILES_RULE }),
            check: (all, hash) => { assert.equal(all.length, 1); assert.deepEqual([all[0].hash, all[0].seq, all[0].decision, all[0].persist], [hash, 1, true, true]); } },
        { name: "Always allow", sel: ".appr-btn.appr-always", card: askCards, world: { sync: { shellRevealsAllow: ["lsof"] } },
            setup: (hash) => runningStep(hash, [stepAsk({ facts: PS_FACTS, why: REVEALS_WHY })]),
            inside: (w, hash) => assert.deepEqual(w.syncStore.shellRevealsAllow, ["lsof"], "the list is not written inside the hold"),
            check: (all, hash) => { assert.equal(all.length, 1); assert.deepEqual([all[0].hash, all[0].seq, all[0].decision, all[0].ask], [hash, 1, true, ID]); } },
        { name: "Dismiss", sel: ".appr-btn.no.pkg-dismiss", card: stepCard,
            setup: (hash) => awaitingStep(hash, 1, { tool: "python_install", arguments: { name: "attrs" }, renderIn: PACKAGES }),
            check: (all, hash) => { assert.equal(all.length, 1); assert.deepEqual([all[0].hash, all[0].seq, all[0].decision], [hash, 1, false]); } },
        { name: "End run", sel: null, pick: "End run", card: askCards,
            setup: (hash) => runningStep(hash, [stepAsk({ kind: "arrival-denied", facts: { url: "https://b.example/" } })]),
            check: (all, hash) => { assert.equal(all.length, 1); assert.deepEqual([all[0].hash, all[0].seq, all[0].decision, all[0].ask], [hash, 1, false, ID]); } },
        { name: "Go back", sel: null, pick: "Go back", card: askCards,
            setup: (hash) => runningStep(hash, [stepAsk({ kind: "arrival-denied", facts: { url: "https://b.example/" } })]),
            check: (all, hash) => { assert.equal(all.length, 1); assert.deepEqual([all[0].hash, all[0].seq, all[0].decision, all[0].ask], [hash, 1, true, ID]); } },
    ];
    for (const s of shapes) {
        const hash = `rchs4${s.name.replace(/\s+/g, "")}`;
        const w = await loadSidebarWorld(s.world ?? {});
        const sent = posts(w);
        await w.dispatch(agentStart(hash, "do the thing"));
        await w.dispatch(s.setup(hash));
        w.shadow.querySelector(".row").click();
        await settle(w);
        const pick = (w2) => {
            const c = one(s.card(w2));
            if (!c) return null;
            return s.sel ? c.querySelector(s.sel) : [...c.querySelectorAll(".appr-btn")].find((b) => b.textContent.trim() === s.pick);
        };
        const b = pick(w);
        assert.ok(b, `${s.name}: the answer is drawn`);
        assert.ok(isHeld(b), `${s.name}: held on appearing`);
        await press(w, b);
        assert.equal(sent().length, 0, `${s.name}: a press inside the hold posts nothing`);
        s.inside?.(w, hash);
        await untilLive(w, s.card);
        await press(w, pick(w));
        s.check(sent(), hash);
    }
});

// guards: a press begun on a step card's answer answers nothing once that card is gone and another step's card stands there.
test("guards: a press begun on one step's Approve answers nothing on the next step's Approve that replaced it, and between answers of the same card a press answers only the button it began on", async () => {
    const hash = "rchs5";
    const w = await loadSidebarWorld();
    const sent = posts(w);
    await w.dispatch(agentStart(hash, "work"));
    await w.dispatch(awaitingStep(hash, 1));
    w.shadow.querySelector(".row").click();
    await settle(w);
    await untilLive(w, stepCard);
    stepCard(w).querySelector(".appr-btn.yes").dispatchEvent(ev(w, "pointerdown", { detail: 1 }));
    await w.dispatch(agentStep(hash, 1, { seq: 1, pending: false, awaitingApproval: false, approval: "user", result: "ok" }));
    await w.dispatch(awaitingStep(hash, 2, { tool: "exec", arguments: { js: "1" } }));
    await settle(w);
    await untilLive(w, stepCard);
    await clickOnly(w, stepCard(w).querySelector(".appr-btn.yes"));
    assert.equal(sent().length, 0, "the press began on the earlier card's button");
    await press(w, stepCard(w).querySelector(".appr-btn.yes"));
    assert.deepEqual(sent().map((m) => [m.seq, m.decision]), [[2, true]], "a fresh press answers the card that is here");

    // two answers of one card: the press began on one, the click lands on the other
    const h2 = "rchs5b";
    const w2 = await loadSidebarWorld();
    const sent2 = posts(w2);
    await w2.dispatch(agentStart(h2, "work"));
    await w2.dispatch(awaitingStep(h2, 1, { tool: "exec", arguments: { js: 'await ml.fetch("https://x.test/a.json")' }, grants: [{ kind: "fetch-url", urls: ["https://x.test/a.json"] }] }));
    w2.shadow.querySelector(".row").click();
    await settle(w2);
    await untilLive(w2, stepCard);
    const keep = () => stepCard(w2).querySelector(".appr-btn.yes.remember:not(.appr-always)");
    const approve = () => stepCard(w2).querySelector(".appr-btn.yes:not(.remember)");
    keep().dispatchEvent(ev(w2, "pointerdown", { detail: 1 }));
    await clickOnly(w2, approve());
    assert.equal(sent2().length, 0, "pointerdown on Keep, click on Approve: nothing");
    approve().dispatchEvent(ev(w2, "pointerdown", { detail: 1 }));
    await clickOnly(w2, keep());
    assert.equal(sent2().length, 0, "pointerdown on Approve, click on Keep: nothing");
    await press(w2, approve());
    assert.deepEqual(sent2().map((m) => [m.seq, m.decision, m.persist]), [[1, true, false]]);
});

// guards: a pointer click on a card's answer whose pointerdown was on another card's answer answers nothing on either.
test("guards: a pointer click whose pointerdown was on another card's answer answers nothing — deck to step and step to deck", async () => {
    // pointerdown on the step's Approve, then the deck arrives; the click lands on the deck's Approve
    const h1 = "rchs6a";
    const w = await liveRunWithBoth(h1);
    const sent = posts(w);
    await untilLive(w, stepCard);
    stepCard(w).querySelector(".appr-btn.yes").dispatchEvent(ev(w, "pointerdown", { detail: 1 }));
    await w.dispatch(taskAsk(h1, ask(1)));
    await settle(w);
    await untilLive(w, shown);
    await clickOnly(w, btn(w, "yes"));
    assert.equal(sent().length, 0, "the click began on the step's card, not the deck's button");
    await press(w, btn(w, "yes"));
    assert.deepEqual(sent().map((m) => [m.hash, m.seq, m.ask]), [[h1, 7, aid(1)]]);

    // pointerdown on the deck's Approve, then the click lands on the step's Approve
    const h2 = "rchs6b";
    const w2 = await liveRunWithBoth(h2);
    const sent2 = posts(w2);
    await w2.dispatch(taskAsk(h2, ask(1)));
    await settle(w2);
    await untilLive(w2, stepCard);
    await untilLive(w2, shown);
    btn(w2, "yes").dispatchEvent(ev(w2, "pointerdown", { detail: 1 }));
    await clickOnly(w2, stepCard(w2).querySelector(".appr-btn.yes"));
    assert.equal(sent2().length, 0, "the click began on the deck's card, not the step's button");
    await press(w2, stepCard(w2).querySelector(".appr-btn.yes"));
    assert.deepEqual(sent2().map((m) => [m.hash, m.seq]), [[h2, 2]]);
});

// guards: a step card older than the hold, moved without the person's scroll, restarts its hold from the move — Approve and Deny.
test("guards: a step card older than the hold that moves without the person's scroll restarts its hold from the move; Approve and Deny inside it answer nothing", async () => {
    for (const which of ["yes", "no"]) {
        const hash = `rchs8${which}`;
        const w = await stepWorld(hash, awaitingStep(hash));
        const r = rects(w);
        const sent = posts(w);
        await untilLive(w, stepCard);
        r.move(stepCard(w).querySelector(".appr-row"), 40);
        await untilRestarted(w, stepCard, `${which}: the hold to restart after the move`);
        const pick = () => stepCard(w).querySelector(which === "yes" ? ".appr-btn.yes" : ".appr-btn.no:not(.appr-deny-more)");
        await press(w, pick());
        assert.equal(sent().length, 0, `${which}: a press inside the hold counted from the move posts nothing`);
        await untilLive(w, stepCard);
        await press(w, pick());
        assert.deepEqual(sent().map((m) => [m.hash, m.seq, m.decision]), [[hash, 1, which === "yes"]], `${which}: one press after the hold answers once`);
    }
});

// guards: an untrusted wheel or bare scroll is not the person's scroll: a moved step card restarts its hold.
test("guards: an untrusted wheel and a bare scroll event are not the person's scroll: a moved step card's hold restarts", async () => {
    for (const how of ["wheel", "scroll"]) {
        const hash = `rchs7${how}`;
        const w = await loadSidebarWorld();
        const r = rects(w);
        await w.dispatch(agentStart(hash, "do the thing"));
        await w.dispatch(awaitingStep(hash));
        w.shadow.querySelector(".row").click();
        await settle(w);
        const sent = posts(w);
        await untilLive(w, stepCard);
        r.move(stepCard(w).querySelector(".appr-row"), 40);
        if (how === "wheel") w.window.dispatchEvent(ev(w, "wheel", { deltaY: 40 }, "WheelEvent"));
        else w.window.dispatchEvent(ev(w, "scroll", {}));
        await untilRestarted(w, stepCard, `${how}: the hold to restart after the move`);
        await press(w, stepCard(w).querySelector(".appr-btn.yes"));
        assert.equal(sent().length, 0, `${how}: a press inside the restarted hold posts nothing`);
        await untilLive(w, stepCard);
        await press(w, stepCard(w).querySelector(".appr-btn.yes"));
        assert.equal(sent().length, 1);
    }
});

// --- an ask inside a running step, the second ask, and the page ask (sidebar app) ---

// guards: an ask card inside a running step is held on appearing — Approve and Deny answer nothing inside it and once after.
test("guards: an ask card inside a running step ignores Approve and Deny inside the hold from appearing, and answers once after it", async () => {
    for (const which of ["yes", "no"]) {
        const hash = `rcha1${which}`;
        const w = await stepWorld(hash, runningStep(hash, [stepAsk()]));
        const sent = posts(w);
        const card = () => askCards(w)[0];
        const b = card()?.querySelector(which === "yes" ? ".appr-btn.yes" : ".appr-btn.no:not(.appr-deny-more)");
        assert.ok(b, `${which}: the ask's answer is drawn`);
        assert.ok(isHeld(b), `${which}: held on appearing`);
        await press(w, b);
        assert.equal(sent().length, 0, `${which}: a press inside the hold posts nothing`);
        await untilLive(w, card);
        await press(w, card().querySelector(which === "yes" ? ".appr-btn.yes" : ".appr-btn.no:not(.appr-deny-more)"));
        assert.deepEqual(sent().map((m) => [m.hash, m.seq, m.decision, m.ask]), [[hash, 1, which === "yes", ID]]);
    }
});

// guards: a second ask arriving while the step runs is held from it appearing, and one press after the hold answers the right ask id.
test("guards: a second ask arriving while the step runs is held from it appearing, and one press after the hold answers the right ask id", async () => {
    const hash = "rcha2";
    const first = stepAsk();
    const second = stepAsk({ id: aid(2), facts: { ...FACTS, argv: ["git", "log", "--oneline"] } });
    const w = await stepWorld(hash, runningStep(hash, [first]));
    const sent = posts(w);
    await untilLive(w, (w2) => askCards(w2)[0], "the first ask's answers to go live");
    await w.dispatch(runningStep(hash, [first, second]));
    await settle(w);
    const card2 = () => askCards(w).find((c) => /git log --oneline/.test(c.textContent));
    const b2 = card2()?.querySelector(".appr-btn.yes");
    assert.ok(b2, "the second ask's card drew");
    assert.ok(isHeld(b2), "held from it appearing");
    await press(w, b2);
    assert.equal(sent().length, 0, "a press inside its hold posts nothing");
    await until(w, () => { const c = card2(); return c && answers(c).every(isLive); }, "the second ask's answers to go live");
    await press(w, card2().querySelector(".appr-btn.yes"));
    assert.deepEqual(sent().map((m) => [m.ask, m.decision]), [[aid(2), true]]);
});

// guards: a page ask card is held on appearing, and its same-press guard still refuses a press begun before the layout moved.
test("guards: a page ask card is held on appearing, and a press begun before the layout moved answers nothing once the hold is over", async () => {
    const hash = "rcha3";
    const w = await stepWorld(hash, runningStep(hash, [pageAsk()], { tool: "add_item" }));
    const sent = posts(w);
    const card = () => askCards(w)[0];
    const approve = () => card().querySelector(".appr-btn.yes");
    assert.ok(approve(), "the page ask's Approve is drawn");
    assert.ok(isHeld(approve()), "held on appearing");
    await press(w, approve());
    assert.equal(sent().length, 0, "a press inside the hold posts nothing");
    await untilLive(w, card);
    approve().dispatchEvent(ev(w, "pointerdown", { detail: 1 }));
    card().querySelector(".page-ask-view").click();
    await until(w, () => card().querySelector(".page-ask-args .jt-node"), "the tree to draw");
    await clickOnly(w, approve());
    assert.equal(sent().length, 0, "the press began before the layout moved");
    // the guard's layout move put the card into a hold of its own; once its answers are live a fresh press answers once
    await untilLive(w, card);
    await press(w, approve());
    assert.deepEqual(sent().map((m) => [m.hash, m.ask, m.decision]), [[hash, ID, true]]);
});

// --- a files-edit ask card (a model's delete of an attached file; src/session/files-edit-ask.ts) (sidebar app) ---

// guards: a files-edit ask card inside a running step is held on appearing: Approve, Deny and the Deny-with-a-message chevron answer nothing inside the hold, and one press after it answers once with its ask id.
test("guards: a files-edit ask card inside a running step ignores Approve, Deny and the Deny-with-a-message chevron inside the hold from appearing, and answers once after it", async () => {
    for (const which of ["yes", "no", "more"]) {
        const hash = `rcfe1${which}`;
        const w = await stepWorld(hash, runningStep(hash, [filesAsk()]));
        const sent = posts(w);
        const sel = which === "yes" ? ".appr-btn.yes" : which === "no" ? ".appr-btn.no:not(.appr-deny-more)" : ".appr-btn.no.appr-deny-more";
        const c = filesCard(w);
        assert.ok(c, `${which}: the files-edit ask card drew`);
        assert.ok(/delete/.test(c.textContent), `${which}: the card says what the step wants to do`);
        const b = c.querySelector(sel);
        assert.ok(b, `${which}: the answer is drawn`);
        assert.ok(isHeld(b), `${which}: held on appearing`);
        await press(w, b);
        assert.equal(sent().length, 0, `${which}: a press inside the hold posts nothing`);
        if (which === "more") sameNodeLoose(w.shadow.querySelector(".chat-dialog .appr-say"), null, "the deny-with-message dialog did not open inside the hold");
        await untilLive(w, filesCard);
        await press(w, filesCard(w).querySelector(sel));
        if (which === "more") {
            assert.ok(w.shadow.querySelector(".chat-dialog .appr-say"), "the dialog opens after the hold");
            assert.equal(sent().length, 0, "opening the note posts no approval");
        } else {
            const all = sent();
            assert.equal(all.length, 1, `${which}: one press after the hold posts once`);
            assert.deepEqual([all[0].hash, all[0].seq, all[0].decision, all[0].ask], [hash, 1, which === "yes", ID]);
        }
    }
});

// guards: a keyboard press on a files-edit ask card inside the hold answers nothing; after the hold it answers once.
test("guards: a keyboard press on a files-edit ask card inside the hold answers nothing; after the hold it answers once", async () => {
    const hash = "rcfe2";
    const w = await stepWorld(hash, runningStep(hash, [filesAsk()]));
    const sent = posts(w);
    assert.ok(filesCard(w), "control: the files-edit ask card drew");
    await keyClick(w, filesCard(w).querySelector(".appr-btn.yes"));
    assert.equal(sent().length, 0, "a key inside the hold posts nothing");
    await untilLive(w, filesCard);
    await keyClick(w, filesCard(w).querySelector(".appr-btn.yes"));
    assert.deepEqual(sent().map((m) => [m.hash, m.seq, m.decision, m.ask]), [[hash, 1, true, ID]]);
});

// guards: a press begun on a files-edit ask card's answer inside the hold begins nothing though its click lands after the hold ends.
test("guards: a files-edit ask card's press begun inside the hold answers nothing, though its click lands after the hold ends", async () => {
    const hash = "rcfe3";
    const w = await stepWorld(hash, runningStep(hash, [filesAsk()]));
    const sent = posts(w);
    const yes = filesCard(w)?.querySelector(".appr-btn.yes");
    assert.ok(yes, "control: the files-edit ask card's Approve is drawn");
    yes.dispatchEvent(ev(w, "pointerdown", { detail: 1 }));
    await untilLive(w, filesCard);
    await clickOnly(w, yes);
    assert.equal(sent().length, 0, "the press began inside the hold");
    await press(w, filesCard(w).querySelector(".appr-btn.yes"));
    assert.equal(sent().length, 1, "a fresh press after the hold answers");
});

// guards: a files-edit ask card older than the hold that moves without the person's scroll restarts its hold from the move; Approve and Deny inside it answer nothing and one press after answers once.
test("guards: a files-edit ask card older than the hold that moves without the person's scroll restarts its hold from the move; Approve and Deny inside it answer nothing and one press after answers once", async () => {
    for (const which of ["yes", "no"]) {
        const hash = `rcfe4${which}`;
        const w = await stepWorld(hash, runningStep(hash, [filesAsk()]));
        const r = rects(w);
        const sent = posts(w);
        assert.ok(filesCard(w), `${which}: the files-edit ask card drew`);
        await untilLive(w, filesCard);
        r.move(filesCard(w).querySelector(".appr-row"), 40);
        await untilRestarted(w, filesCard, `${which}: the hold to restart after the move`);
        const pick = () => filesCard(w).querySelector(which === "yes" ? ".appr-btn.yes" : ".appr-btn.no:not(.appr-deny-more)");
        await press(w, pick());
        assert.equal(sent().length, 0, `${which}: a press inside the hold counted from the move posts nothing`);
        await untilLive(w, filesCard);
        await press(w, pick());
        assert.deepEqual(sent().map((m) => [m.hash, m.seq, m.decision, m.ask]), [[hash, 1, which === "yes", ID]], `${which}: one press after the hold answers once`);
    }
});

// guards: a window lying over a files-edit ask card's answers takes no press while it is up, and its close starts the hold: a press right after answers nothing and one press after the hold answers once.
test("guards: the dialog over a files-edit ask card takes no press while it is up, and its close starts the hold: a press right after answers nothing and one press after the hold answers once", async () => {
    const hash = "rcfe5";
    const w = await stepWorld(hash, runningStep(hash, [filesAsk()]));
    const boxOf = (x, y, wd, h) => ({ x, y, left: x, top: y, right: x + wd, bottom: y + h, width: wd, height: h, toJSON() { return this; } });
    w.window.HTMLElement.prototype.getBoundingClientRect = function () {
        if (this.classList && this.classList.contains("chat-dialog-back")) return boxOf(0, 0, 800, 900);
        if (this.classList && this.classList.contains("appr-btn")) return boxOf(100, 500, 80, 32);
        return boxOf(0, 0, 0, 0);
    };
    const sent = posts(w);
    assert.ok(filesCard(w), "control: the files-edit ask card drew");
    await untilLive(w, filesCard);
    filesCard(w).querySelector(".appr-info").click();
    await settle(w);
    const back = w.shadow.querySelector(".chat-dialog-back");
    assert.ok(back, "control: the window opened");
    await press(w, filesCard(w).querySelector(".appr-btn.yes"));
    assert.equal(sent().length, 0, "a press while the window lies over the card's answers posted an approval");
    [...back.querySelectorAll("button")].at(-1).click();
    await settle(w);
    sameNodeLoose(w.shadow.querySelector(".chat-dialog-back"), null, "control: the window closed");
    await press(w, filesCard(w).querySelector(".appr-btn.yes"));
    assert.equal(sent().length, 0, "a press right after the window closed was answered: the hold did not start");
    await untilLive(w, filesCard);
    await press(w, filesCard(w).querySelector(".appr-btn.yes"));
    assert.deepEqual(sent().map((m) => [m.hash, m.seq, m.decision, m.ask]), [[hash, 1, true, ID]], "one press after the hold answers once");
});

// guards: a touch press inside the hold and a touch press begun inside it and lifted after are refused on a files-edit ask card.
test("guards: a touch press inside the hold and a touch press begun inside it and lifted after are refused on a files-edit ask card", async () => {
    for (const lifted of [false, true]) {
        const hash = `rcht2files${lifted ? "b" : "a"}`;
        const w = await stepWorld(hash, runningStep(hash, [filesAsk()]));
        const sent = posts(w);
        const b = filesCard(w)?.querySelector(".appr-btn.yes");
        assert.ok(b, "control: the files-edit ask card's Approve is drawn");
        assert.ok(isHeld(b), "held on appearing");
        touch(w, b);
        if (!lifted) {
            b.dispatchEvent(ev(w, "click", { detail: 1 }));
            await settle(w);
            assert.equal(sent().length, 0, "a touch press inside the hold posts nothing");
        } else {
            await untilLive(w, filesCard);
            await clickOnly(w, b);
            assert.equal(sent().length, 0, "the touch began inside the hold and posts nothing lifted after it");
        }
        await untilLive(w, filesCard);
        await press(w, filesCard(w).querySelector(".appr-btn.yes"));
        assert.deepEqual(sent().map((m) => [m.hash, m.seq, m.decision, m.ask]), [[hash, 1, true, ID]], "a press after the hold answers once");
    }
});

// --- touch presses (pointerType "touch") ---

// guards: a touch press inside the hold answers nothing, and one begun inside the hold and lifted after it answers nothing, on the deck, the step card and an ask card.
test("guards: a touch press inside the hold and a touch press begun inside it and lifted after are refused on the deck's first card, a step card and an ask card", async () => {
    const cases = [
        { name: "deck", hash: "rcht1deck", open: async (hash) => { const w = await detachedWorld(hash); await w.dispatch(taskAsk(hash, ask(1))); await settle(w); return w; },
          card: shown, pick: (w) => btn(w, "yes") },
        { name: "step", hash: "rcht1step", open: (hash) => stepWorld(hash, awaitingStep(hash)), card: stepCard, pick: (w) => stepCard(w).querySelector(".appr-btn.yes") },
        { name: "ask", hash: "rcht1ask", open: (hash) => stepWorld(hash, runningStep(hash, [stepAsk()])), card: (w) => askCards(w)[0], pick: (w) => askCards(w)[0].querySelector(".appr-btn.yes") },
    ];
    for (const c of cases) {
        for (const lifted of [false, true]) {
            const w = await c.open(c.hash + (lifted ? "b" : "a"));
            const sent = posts(w);
            const b = c.pick(w);
            assert.ok(b, `${c.name}: the answer is drawn`);
            assert.ok(isHeld(b), `${c.name}: held on appearing`);
            touch(w, b);
            if (!lifted) {
                b.dispatchEvent(ev(w, "click", { detail: 1 }));
                await settle(w);
                assert.equal(sent().length, 0, `${c.name}: a touch press inside the hold posts nothing`);
            } else {
                await untilLive(w, c.card);
                await clickOnly(w, b);
                assert.equal(sent().length, 0, `${c.name}: the touch began inside the hold and posts nothing lifted after it`);
            }
            await untilLive(w, c.card);
            await press(w, c.pick(w));
            assert.equal(sent().length, 1, `${c.name}: a press after the hold answers once`);
        }
    }
});
