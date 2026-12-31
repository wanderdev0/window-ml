// task-ask-deck.test.js — the deck a waiting task ask is answered on (src/sidebar/transcript/task-ask-deck.tsx): one
// card at a time at the bottom of a run, a count, previous/next, a hold on the buttons after the front changes under the
// person, and a foot line for a card that left without an answer from here (docs/spec/ASYNC_CALLS.md, "The card"; slice
// 2b-B). The pure rules are tests/task-ask-deck-rules.test.mjs. No product caller raises a task ask until the wiring PR,
// so these rows feed the events by hand. The sidebar world has no fake clock: the hold and expiry rows wait real time.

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
const HOLD = 450;   // past the deck's 400 ms hold
const T0 = Date.now();
/** An ask id: "a" and 24 hex digits. */
const aid = (n) => `a${String(n).padStart(24, "0")}`;
// seq 7, step 3 and localStep 2 for every task: the card answers under seq, and shows localStep.
const task = (n, over = {}) => ({ id: `t${n}`, step: 3, localStep: 2, seq: 7, detachedAt: T0 - 60_000, ...over });
/** Ask `n`, task `n`, raised in order of `n`, expiring `mins` minutes out (default: later for a larger n). */
const ask = (n, over = {}) => ({ id: aid(n), kind: "sh", facts: FACTS, state: "pending", raisedAt: T0 + n, task: task(n), expiresAt: Date.now() + (100 + n * 50) * 1000, ...over });
const taskAsk = (hash, a) => ({ kind: "agent-task-ask", id: hash, ts: Date.now(), save: true, session: { hash, turn: 0 }, ask: a });

/** A run whose step 3 (seq 7, the turn's step 2) detached a Python cell, and whose turn has ended; its row open.
 *  `asks` may be a function, called once the world is loaded, so an expiresAt it computes is measured from then. */
async function detached(hash, asks = []) {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(hash, "count the lines"));
    await w.dispatch(agentStep(hash, 3, { seq: 7, localStep: 2, tool: "python_exec", arguments: { code: "await ml.sh.run(['git', 'status'])" }, result: "detached: running as task t1", approval: "sandbox" }));
    await w.dispatch(agentResult(hash, "started it", 3));
    for (const a of typeof asks === "function" ? asks() : asks) await w.dispatch(taskAsk(hash, a));
    w.shadow.querySelector(".row").click();
    await w.tick();
    return w;
}
/** Raises ask 1 on a card whose clock stands at `h`:`m` today, local time: detached a minute before, due 150 s after. */
async function askedAt(hash, h, m) {
    const w = await detached(hash);
    const at = new Date(T0).setHours(h, m, 0, 0);
    w.window.Date.now = () => at;
    await w.dispatch(taskAsk(hash, ask(1, { raisedAt: at, task: task(1, { detachedAt: at - 60_000 }), expiresAt: at + 150_000 })));
    await settle(w);
    return { w, at };
}
const settle = async (w) => { await w.tick(); await w.tick(); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** Polls the world until `pred` holds, up to `ms`: the deck redraws on its own timer, and a fixed wait races it on a slow runner. */
async function until(w, pred, what, ms = 4000) {
    const end = Date.now() + ms;
    for (;;) {
        await settle(w);
        if (pred()) return;
        if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
        await wait(20);
    }
}
/** Waits past the hold and until the deck has redrawn its answers as live. */
const untilUnheld = async (w) => { await wait(HOLD); await until(w, () => held(w).every((b) => b.getAttribute("aria-disabled") === null), "the hold to end"); };
const deck = (w) => w.shadow.querySelector(".task-ask-deck");
const cards = (w) => [...w.shadow.querySelectorAll(".task-ask-deck .task-ask-card")];
const shown = (w) => w.shadow.querySelector(".task-ask-deck .task-ask-card");
const shownId = (w) => shown(w)?.getAttribute("data-ask-id");
const count = (w) => w.shadow.querySelector(".task-ask-deck-count")?.textContent.trim();
const live = (w) => w.shadow.querySelector(".task-ask-deck-live")?.textContent.trim();
const foot = (w) => w.shadow.querySelector(".task-ask-deck-foot")?.textContent.trim();
const btn = (w, which) => shown(w).querySelector(which === "yes" ? ".appr-btn.yes" : which === "no" ? ".appr-btn.no" : ".task-ask-rest");
const posts = (w) => { const p = []; w.window.postMessage = (d) => p.push(d); return () => p.filter((m) => m.__mlSidebarApp === "approval"); };
const ev = (w, type, init, Ctor = "MouseEvent") => new w.window[Ctor](type, { bubbles: true, cancelable: true, ...init });
/** A pointer press on a button: pointerdown, then a click that has a pointer's detail. */
const press = async (w, el) => { el.dispatchEvent(ev(w, "pointerdown", { detail: 1 })); el.dispatchEvent(ev(w, "click", { detail: 1 })); await settle(w); };
/** Just the click half, with a pointer's detail, on whatever is under the pointer now. */
const clickOnly = async (w, el) => { el.dispatchEvent(ev(w, "click", { detail: 1 })); await settle(w); };
const next = async (w) => { w.shadow.querySelector(".task-ask-deck-next").click(); await settle(w); };
const key = async (w, k) => { deck(w).dispatchEvent(ev(w, "keydown", { key: k }, "KeyboardEvent")); await settle(w); };
const wheel = async (w, deltaX, deltaY = 0) => { deck(w).dispatchEvent(ev(w, "wheel", { deltaX, deltaY }, "WheelEvent")); await settle(w); };
const held = (w) => [".appr-btn.yes", ".appr-btn.no", ".task-ask-rest"].map((s) => shown(w).querySelector(s));

// --- the deck's shape ---

test("a waiting task ask draws one deck after the run's last step: region, no count and no arrows at one card, one card with its lines and three buttons", async () => {
    const { w } = await askedAt("tdk1", 12, 0);   // midday: on the real clock a due time past midnight carries its date
    const d = deck(w);
    assert.ok(d, "no .task-ask-deck");
    assert.equal(d.getAttribute("role"), "region");
    assert.equal(d.getAttribute("aria-label"), "Calls from earlier cells waiting for you");
    sameNodeLoose(w.shadow.querySelector(".task-ask-deck-count"), null);
    sameNodeLoose(w.shadow.querySelector(".task-ask-deck-prev"), null);
    sameNodeLoose(w.shadow.querySelector(".task-ask-deck-next"), null);
    assert.equal(cards(w).length, 1);
    const steps = [...w.shadow.querySelectorAll(".astep.tool")];
    assert.ok(steps.length && steps.every((st) => st.compareDocumentPosition(d) & 4), "after every step");
    const c = shown(w);
    assert.equal(c.getAttribute("data-ask-id"), aid(1));
    assert.equal(c.querySelector(".appr-ask").textContent.trim(), "An earlier cell is asking for approval");
    assert.match(c.querySelector(".task-ask-sub").textContent, /Detached from step 2 at 11:59\. It kept running and has reached a call that needs you\./);
    assert.ok(c.querySelector(".task-ask-sub a.task-ask-step-link"), "the step link");
    assert.match(c.querySelector(".task-ask-left").textContent, /^\d+ (min|s) left$/);
    assert.match(c.querySelector(".task-ask-expiry").textContent, /If no one answers by 12:02, this call does not run\./);
    assert.match(c.textContent, /git --no-pager status/, "the call's facts");
    assert.equal(btn(w, "yes").textContent.trim(), "Approve");
    assert.equal(btn(w, "no").textContent.trim(), "Deny");
    assert.equal(btn(w, "rest").textContent.trim(), "Deny the rest of step 2's cell");
    assert.equal(foot(w) || "", "", "no foot line");
});

test("a card due past midnight names the due time with its date, and the time it detached, on the day it is read, without one", async () => {
    const { w, at } = await askedAt("tdk1m", 23, 59);
    const due = new Date(at + 150_000);
    const day = [due.getFullYear(), due.getMonth() + 1, due.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
    assert.match(shown(w).querySelector(".task-ask-sub").textContent, /Detached from step 2 at 23:58\. It/);
    assert.equal(shown(w).querySelector(".task-ask-expiry").textContent.trim(), `If no one answers by ${day} 00:01, this call does not run.`);
});

// --- answering ---

test("Approve, Deny and Deny the rest each post one approval under task.seq and the ask id; only rest carries rest: true; the card leaves at once", async () => {
    for (const [which, decision, rest] of [["yes", true, undefined], ["no", false, undefined], ["rest", false, true]]) {
        const w = await detached(`tdk2${which}`, [ask(1)]);
        const sent = posts(w);
        await untilUnheld(w);
        await press(w, btn(w, which));
        const all = sent();
        assert.equal(all.length, 1, `${which}: exactly one post`);
        const [m] = all;
        assert.deepEqual([m.hash, m.seq, m.decision, m.ask, m.rest], [`tdk2${which}`, 7, decision, aid(1), rest]);
        assert.notEqual(m.seq, 3, "never the step");
        assert.notEqual(m.seq, 2, "never the turn's step");
        sameNodeLoose(w.shadow.querySelector(`.task-ask-card[data-ask-id="${aid(1)}"]`), null, "the card left at once");
    }
});

// --- order and navigation ---

/** Three tasks raised 1, 2, 3 whose expiries are 300 s, 100 s and 200 s out: the least time left is ask 2. */
const three = () => [ask(1, { expiresAt: Date.now() + 300_000 }), ask(2, { expiresAt: Date.now() + 100_000 }), ask(3, { expiresAt: Date.now() + 200_000 })];

test("three tasks' asks: the card shown has the least time left, 1 of 3, next and prev move and update the count, ends are disabled", async () => {
    const w = await detached("tdk3", three());
    assert.equal(cards(w).length, 1, "one card in the DOM");
    assert.equal(shownId(w), aid(2));
    assert.equal(count(w), "1 of 3");
    const prev = () => w.shadow.querySelector(".task-ask-deck-prev");
    const nxt = () => w.shadow.querySelector(".task-ask-deck-next");
    assert.equal(prev().disabled, true);
    assert.equal(nxt().disabled, false);
    await next(w);
    assert.equal(count(w), "2 of 3");
    assert.equal(shownId(w), aid(1), "behind the front: raise order");
    assert.equal(prev().disabled, false);
    await next(w);
    assert.equal(count(w), "3 of 3");
    assert.equal(shownId(w), aid(3));
    assert.equal(nxt().disabled, true);
    prev().click();
    await settle(w);
    assert.equal(count(w), "2 of 3");
    assert.equal(shownId(w), aid(1));
});

test("an arrival with less time left changes nothing under the person: same card node, m grows, the live region says so, focus stays", async () => {
    const w = await detached("tdk4", three());
    const before = shown(w);
    const d = deck(w);
    d.focus();
    sameNodeLoose(w.window.document.activeElement, d, "the deck took focus for the test");
    await w.dispatch(taskAsk("tdk4", ask(4, { expiresAt: Date.now() + 50_000 })));
    await settle(w);
    sameNodeLoose(shown(w), before, "the same element");
    assert.equal(shownId(w), aid(2));
    assert.equal(count(w), "1 of 4");
    assert.equal(live(w), "Another call is waiting for you: 4 in all.");
    sameNodeLoose(w.window.document.activeElement, d, "focus did not move");
    const b = btn(w, "yes");
    b.focus();
    await w.dispatch(taskAsk("tdk4", ask(5)));
    await settle(w);
    sameNodeLoose(w.window.document.activeElement, b);
    assert.equal(count(w), "1 of 5");
});

test("ArrowRight and ArrowLeft on the deck move one card; a horizontal wheel moves one per gesture; a mostly vertical wheel does not move", async () => {
    const w = await detached("tdk5", three());
    await key(w, "ArrowRight");
    assert.equal(count(w), "2 of 3");
    await key(w, "ArrowLeft");
    assert.equal(count(w), "1 of 3");
    await wheel(w, 60);
    assert.equal(count(w), "2 of 3");
    await wheel(w, 60);
    assert.equal(count(w), "2 of 3", "a second wheel event within 300 ms does not move again");
    await wait(350);
    await wheel(w, 60, 200);
    assert.equal(count(w), "2 of 3", "|deltaY| > |deltaX| does not move");
    await wheel(w, -60);
    assert.equal(count(w), "1 of 3", "negative is previous");
});

// --- the hold ---

test("after the shown card is answered, the next card's buttons are held for 400 ms: a click inside posts nothing, one after posts once", async () => {
    const w = await detached("tdk6", [ask(1), ask(2)]);
    await untilUnheld(w);
    const sent = posts(w);
    await press(w, btn(w, "yes"));
    assert.equal(sent().length, 1);
    assert.equal(shownId(w), aid(2));
    for (const b of held(w)) {
        assert.equal(b.getAttribute("aria-disabled"), "true");
        assert.ok(b.classList.contains("held"));
    }
    await press(w, btn(w, "yes"));
    assert.equal(sent().length, 1, "a click inside the hold posts nothing");
    await untilUnheld(w);
    for (const b of held(w)) {
        assert.equal(b.getAttribute("aria-disabled"), null);
        assert.ok(!b.classList.contains("held"));
    }
    await press(w, btn(w, "yes"));
    assert.equal(sent().length, 2, "exactly once");
    assert.equal(sent()[1].ask, aid(2));
});

test("a move the person makes starts no hold: after next, the buttons are live and a press posts at once", async () => {
    const w = await detached("tdk7", [ask(1), ask(2)]);
    const sent = posts(w);
    await next(w);
    assert.equal(shownId(w), aid(2));
    for (const b of held(w)) assert.equal(b.getAttribute("aria-disabled"), null);
    await press(w, btn(w, "yes"));
    assert.deepEqual(sent().map((m) => m.ask), [aid(2)]);
});

test("the first card of a new deck is held like any other: a press inside the hold posts nothing, one after it posts once", async () => {
    const w = await detached("tdk8", [ask(1)]);
    const sent = posts(w);
    for (const b of held(w)) assert.equal(b.getAttribute("aria-disabled"), "true");
    await press(w, btn(w, "yes"));
    assert.equal(sent().length, 0);
    await untilUnheld(w);
    await press(w, btn(w, "yes"));
    assert.equal(sent().length, 1);
});

test("a press begun on card A, with A settled and another task's ask arriving before the click, posts nothing", async () => {
    const w = await detached("tdk9", [ask(1), ask(2)]);
    await untilUnheld(w);
    const sent = posts(w);
    const a = btn(w, "yes");
    a.dispatchEvent(ev(w, "pointerdown", { detail: 1 }));
    await w.dispatch(taskAsk("tdk9", ask(1, { state: "timeout", answeredAt: Date.now() })));
    await w.dispatch(taskAsk("tdk9", ask(3)));
    await settle(w);
    assert.notEqual(shownId(w), aid(1));
    await untilUnheld(w);   // past the hold, so only the pointerdown's card can refuse
    await clickOnly(w, btn(w, "yes"));
    assert.equal(sent().length, 0, "no other task's card answers under the pressed button");
});

test("a press begun on card B after the person moved to it, with B settled by a timeout before the click, posts nothing", async () => {
    const w = await detached("tdk10", [ask(1), ask(2), ask(3)]);
    const sent = posts(w);
    await next(w);
    const idB = shownId(w);
    btn(w, "yes").dispatchEvent(ev(w, "pointerdown", { detail: 1 }));
    const bAsk = [ask(1), ask(2), ask(3)].find((a) => a.id === idB);
    await w.dispatch(taskAsk("tdk10", { ...bAsk, state: "timeout", answeredAt: Date.now() }));
    await settle(w);
    assert.notEqual(shownId(w), idB);
    await untilUnheld(w);
    await clickOnly(w, btn(w, "yes"));
    assert.equal(sent().length, 0);
});

test("a keyboard click (detail 0, no pointerdown) on the shown card's Approve posts one approval under task.seq and its ask id", async () => {
    const w = await detached("tdk17", [ask(1)]);
    await untilUnheld(w);
    const sent = posts(w);
    btn(w, "yes").dispatchEvent(ev(w, "click", { detail: 0 }));
    await settle(w);
    assert.deepEqual(sent().map((m) => [m.hash, m.seq, m.decision, m.ask]), [["tdk17", 7, true, aid(1)]]);
});

// --- expiry ---

test("at the shown card's expiresAt its buttons and time left go, the expiry line stays, and the worker's timeout leaves the foot line", async () => {
    const w = await detached("tdk11", () => [ask(1, { expiresAt: Date.now() + 250 }), ask(2)]);
    assert.ok(btn(w, "yes"));
    assert.ok(shown(w).querySelector(".task-ask-left"));
    await until(w, () => shown(w).querySelectorAll(".appr-btn").length === 0, "the expired card's answers to go");
    const c = shown(w);
    assert.equal(c.getAttribute("data-ask-id"), aid(1), "the card stays until the worker settles it");
    assert.equal(c.querySelectorAll(".appr-btn").length, 0);
    sameNodeLoose(c.querySelector(".task-ask-left"), null);
    assert.ok(c.querySelector(".task-ask-expiry"));
    assert.equal(foot(w) || "", "", "no foot line yet");
    await w.dispatch(taskAsk("tdk11", ask(1, { state: "timeout", answeredAt: Date.now() })));
    await settle(w);
    sameNodeLoose(w.shadow.querySelector(`.task-ask-card[data-ask-id="${aid(1)}"]`), null);
    assert.equal(foot(w), "Step 2's cell stopped waiting: no one answered in time: denied.");
});

// The draw and its effect read the clock apart. This row moves the world's clock past the card's expiresAt between the
// two (when the draw commits, before the effect runs), so the deck must judge the card by the clock its draw read: by the effect's
// later clock the card would look closed already and arm nothing, and its buttons would stay for good. The clock then
// stands still, so a card that keeps redrawing (a wake read as open forever) shows as a burst of timers.
test("a card drawn open whose expiresAt passes before the draw's effect runs loses its answers, and the deck then stops redrawing", async () => {
    const w = await detached("tdkw1");
    let clock = Date.now();
    const due = clock + 60_000;
    w.window.Date.now = () => clock;
    // The moment the draw commits the card's answers (a mutation, before the effect's frame), the clock passes expiresAt.
    let moved = false;
    const mo = new w.window.MutationObserver(() => { if (!moved && w.shadow.querySelector(".task-ask-deck .appr-btn.yes")) { moved = true; clock = due + 5; } });
    mo.observe(w.shadow.body || w.shadow, { childList: true, subtree: true });
    await w.dispatch(taskAsk("tdkw1", ask(1, { expiresAt: due })));
    await until(w, () => moved, "the draw of the card's answers", 2000);
    mo.disconnect();
    await until(w, () => shown(w) && shown(w).querySelectorAll(".appr-btn").length === 0, "the expired card's answers to go", 2000);
    assert.equal(shownId(w), aid(1), "the card stays until the worker settles it");
    const st = w.window.setTimeout;
    // Count by delay, not by number: a redraw loop arms 0 ms timers as fast as the runner turns, which a loaded runner
    // makes few, while the correct deck arms at most the one 0 ms wake at the jump past due.
    const delays = [];
    w.window.setTimeout = (...a) => { delays.push(Number(a[1]) || 0); return st.apply(w.window, a); };
    await wait(250);
    w.window.setTimeout = st;
    const zero = delays.filter((d) => d <= 0).length;
    assert.ok(zero <= 1, `the deck kept redrawing a closed card: ${zero} zero-delay timers in 250 ms (delays ${JSON.stringify(delays.slice(0, 12))})`);
});

test("time left never reads negative or 0 s while the answer buttons are present, right up to expiresAt", async () => {
    const w = await detached("tdk12", () => [ask(1, { expiresAt: Date.now() + 350 })]);
    let sawButtons = 0;
    const end = Date.now() + 600;
    while (Date.now() < end) {
        const c = shown(w);
        if (c && c.querySelector(".appr-btn.yes")) {
            sawButtons++;
            const left = c.querySelector(".task-ask-left")?.textContent.trim();
            assert.match(left || "", /^[1-9]\d* (s|min) left$/, `buttons present, time left was ${JSON.stringify(left)}`);
        }
        await wait(8);
    }
    assert.ok(sawButtons > 3, "sampled the live card");
    sameNodeLoose(btn(w, "yes"), null, "the buttons are gone after expiresAt");
});

// --- the foot ---

test("a card answered here leaves no foot line; one a policy settled leaves its settled line", async () => {
    const w = await detached("tdk13", [ask(1), ask(2), ask(3)]);
    await untilUnheld(w);
    await press(w, btn(w, "yes"));
    await w.dispatch(taskAsk("tdk13", ask(1, { state: "allowed", answeredAt: Date.now() })));
    await settle(w);
    assert.equal(foot(w) || "", "", "answered from this surface: no line");
    await w.dispatch(taskAsk("tdk13", ask(2, { state: "allowed", by: { policy: "x" }, answeredAt: Date.now() })));
    await settle(w);
    assert.equal(foot(w), "Step 2's cell stopped waiting: answered by a policy: the policy \"x\" allows it.");
});

// --- one card per task ---

test("a task's second ask takes its card when the first settles: a new ask id in the same place, m unchanged, buttons held", async () => {
    const first = ask(1, { expiresAt: Date.now() + 100_000 });
    const second = ask(11, { task: task(1), raisedAt: T0 + 20, expiresAt: Date.now() + 200_000 });
    const w = await detached("tdk14", [first, second, ask(2, { expiresAt: Date.now() + 300_000 })]);
    assert.equal(cards(w).length, 1, "one card for the task");
    assert.equal(shownId(w), aid(1));
    assert.equal(count(w), "1 of 2");
    await w.dispatch(taskAsk("tdk14", { ...first, state: "timeout", answeredAt: Date.now() }));
    await settle(w);
    assert.equal(shownId(w), aid(11), "the task's next ask");
    assert.equal(count(w), "1 of 2");
    for (const b of held(w)) assert.equal(b.getAttribute("aria-disabled"), "true");
});

// --- reload ---

test("a fresh world fed the same events shows the same card and the same i of m", async () => {
    const asks = three();
    const a = await detached("tdk15", asks);
    const b = await detached("tdk15", asks);
    assert.equal(shownId(a), aid(2));
    assert.equal(shownId(b), shownId(a));
    assert.equal(count(b), count(a));
    assert.equal(count(b), "1 of 3");
});

// --- no deck ---

test("a settled, a born-refused, a malformed-id and a no-task.seq ask draw no deck", async () => {
    const { seq: _drop, ...noSeq } = task(1);
    const cases = {
        settled: ask(1, { state: "allowed", answeredAt: Date.now() }),
        refused: ask(1, { state: "denied", refused: "rest", note: "refused", answeredAt: Date.now() }),
        malformed: ask(1, { id: "not-an-ask-id" }),
        noseq: ask(1, { task: noSeq }),
    };
    for (const [name, a] of Object.entries(cases)) {
        const w = await detached(`tdk16${name}`, [a]);
        sameNodeLoose(deck(w), null, `${name}: no .task-ask-deck`);
    }
});

// --- a policy's name on the card ---

test("a task ask whose why line carries a policy id draws the policy's name as a button", async () => {
    const why = { line: 'Asking because the policy "No git" asks about calls like this.', detail: "d", cause: "ask-policy", policy: "No git", policyId: "p1" };
    const w = await detached("tdkpol", [ask(1, { why })]);
    assert.equal(shown(w).querySelector("button.policy-name")?.textContent, "No git");
});

// --- the count, only at two or more cards ---

test("two cards: 1 of 2 with prev and next in the deck's head, prev disabled, real buttons, count not hidden, has-head set", async () => {
    const w = await detached("tdk20", [ask(1), ask(2)]);
    const nav = deck(w).querySelector(".task-ask-deck-head");
    assert.ok(nav, "no .task-ask-deck-head inside the deck");
    assert.ok(deck(w).classList.contains("has-head"), "the deck carries has-head");
    assert.equal(count(w), "1 of 2");
    const c = w.shadow.querySelector(".task-ask-deck-count");
    const prev = w.shadow.querySelector(".task-ask-deck-prev");
    const nxt = w.shadow.querySelector(".task-ask-deck-next");
    for (const el of [c, prev, nxt]) assert.ok(el && nav.contains(el), "inside the head");
    assert.equal(prev.disabled, true);
    assert.equal(nxt.disabled, false);
    assert.equal(prev.getAttribute("aria-label"), "Previous call waiting");
    assert.equal(nxt.getAttribute("aria-label"), "Next call waiting");
    for (const b of [prev, nxt]) {
        assert.equal(b.tagName, "BUTTON");
        assert.notEqual(b.getAttribute("tabindex"), "-1");
    }
    assert.equal(c.getAttribute("aria-hidden"), null);
});

test("a second task's ask at one card keeps the same card node and draws the count in the deck's head", async () => {
    const w = await detached("tdk21", [ask(1)]);
    const before = shown(w);
    const id = shownId(w);
    assert.equal(count(w), undefined, "no count at one card");
    assert.ok(!deck(w).classList.contains("has-head"), "no has-head at one card");
    await w.dispatch(taskAsk("tdk21", ask(2)));
    await settle(w);
    sameNodeLoose(shown(w), before, "the same element");
    assert.equal(shownId(w), id);
    assert.equal(count(w), "1 of 2");
    assert.equal(deck(w).querySelector(".task-ask-deck-head .task-ask-deck-count")?.textContent.trim(), "1 of 2");
});

test("answering one of two cards leaves one card with no count and no arrows", async () => {
    const w = await detached("tdk22", [ask(1), ask(2)]);
    assert.equal(count(w), "1 of 2");
    await untilUnheld(w);
    const id = shownId(w);
    const answered = [ask(1), ask(2)].find((a) => a.id === id);
    await press(w, btn(w, "yes"));
    await w.dispatch(taskAsk("tdk22", { ...answered, state: "allowed", answeredAt: Date.now() }));
    await settle(w);
    assert.equal(cards(w).length, 1);
    assert.notEqual(shownId(w), id);
    sameNodeLoose(w.shadow.querySelector(".task-ask-deck-count"), null);
    sameNodeLoose(w.shadow.querySelector(".task-ask-deck-prev"), null);
    sameNodeLoose(w.shadow.querySelector(".task-ask-deck-next"), null);
});

test("the deck's head is drawn from two cards on: none at one card, one at three", async () => {
    const one = await detached("tdk23", [ask(1)]);
    assert.ok(deck(one), "the deck is drawn");
    sameNodeLoose(one.shadow.querySelector(".task-ask-deck-head"), null, "m = 1");
    const three_ = await detached("tdk24", three());
    assert.equal(count(three_), "1 of 3");
    assert.ok(three_.shadow.querySelector(".task-ask-deck-head"), "m = 3");
});

test("at one card ArrowRight, ArrowLeft and a horizontal wheel throw nothing and the card stays", async () => {
    const w = await detached("tdk25", [ask(1)]);
    const before = shown(w);
    await key(w, "ArrowRight");
    await key(w, "ArrowLeft");
    await wheel(w, 60);
    await wait(350);
    await wheel(w, -60);
    sameNodeLoose(shown(w), before);
    assert.equal(shownId(w), aid(1));
    assert.equal(cards(w).length, 1);
});

// --- the cell's code on the card ---

// The excerpt draws through `CodeBlock`, the path the step's In block takes: its rows are `.cline` (text in `.lcode`, number in
// `.lno`) and its mark is `.site-box` (src/sidebar/code-block.tsx `boxLineHtml`, drawn by `CodeBlock`'s `pause`).
const CALL1 = "ml.sh.run(['git', 'status'])";
const CALL2 = "ml.sh.run(['git', 'log'])";
const CELL = ["import os", "a = 1", "b = 2", `r = await ${CALL1}`, "c = 3", "d = 4", `s = await ${CALL2}`, "print(r, s)"].join("\n");
/** The span of `needle`'s first occurrence on 1-based `line` of `code`. */
const spanIn = (code, line, needle) => { const col = code.split("\n")[line - 1].indexOf(needle); return { line, col, endLine: line, endCol: col + needle.length }; };
/** A run whose step 3 detached a cell holding `code` (its In block drawing `drawn`, which defaults to the same text), with `asks` raised. */
async function detachedCode(hash, code, asks, drawn = code) {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(hash, "count the lines"));
    await w.dispatch(agentStep(hash, 3, { seq: 7, localStep: 2, tool: "python_exec", arguments: { code }, renderIn: { type: "python-in", mode: "script", code: drawn }, result: "detached: running as task t1", approval: "sandbox" }));
    await w.dispatch(agentResult(hash, "started it", 3));
    for (const a of asks) await w.dispatch(taskAsk(hash, a));
    w.shadow.querySelector(".row").click();
    await w.tick();
    return w;
}
const excerpt = (w) => shown(w)?.querySelector(".task-ask-excerpt") ?? null;
const exLines = (w) => [...excerpt(w).querySelectorAll(".cline .lcode")].map((e) => e.textContent.replace(/^ $/, ""));
const exNumbers = (w) => [...excerpt(w).querySelectorAll(".cline .lno")].map((e) => e.textContent.trim());
const exMark = (w) => [...excerpt(w).querySelectorAll(".site-box")].map((e) => e.textContent).join("");
const toggle = (w) => [...shown(w).querySelectorAll("button")].find((b) => /^(Show|Hide) the whole cell$/.test(b.textContent.trim()));
const withSite = (n, site, over = {}) => ask(n, { site, ...over });

test("an ask with a site on line 4 draws the excerpt of lines 2 to 6 numbered as the cell numbers them, the mark around exactly the call", async () => {
    const w = await detachedCode("tde1", CELL, [withSite(1, spanIn(CELL, 4, CALL1))]);
    assert.ok(excerpt(w), "no .task-ask-excerpt");
    assert.deepEqual(exLines(w), CELL.split("\n").slice(1, 6));
    assert.deepEqual(exNumbers(w), ["2", "3", "4", "5", "6"]);
    assert.equal(exMark(w), CALL1);
    assert.equal(toggle(w)?.textContent.trim(), "Show the whole cell");
});

test("Show the whole cell draws every line and Hide the whole cell goes back to the excerpt", async () => {
    const w = await detachedCode("tde2", CELL, [withSite(1, spanIn(CELL, 4, CALL1))]);
    await clickOnly(w, toggle(w));
    assert.deepEqual(exLines(w), CELL.split("\n"));
    assert.deepEqual(exNumbers(w), ["1", "2", "3", "4", "5", "6", "7", "8"]);
    assert.equal(exMark(w), CALL1, "still marked");
    assert.equal(toggle(w).textContent.trim(), "Hide the whole cell");
    await clickOnly(w, toggle(w));
    assert.deepEqual(exLines(w), CELL.split("\n").slice(1, 6));
    assert.equal(toggle(w).textContent.trim(), "Show the whole cell");
});

test("an ask with no site draws no excerpt and no toggle, and its facts as before", async () => {
    const w = await detachedCode("tde3", CELL, [ask(1)]);
    sameNodeLoose(excerpt(w), null);
    sameNodeLoose(toggle(w), undefined);
    assert.match(shown(w).textContent, /git --no-pager status/);
    assert.equal(btn(w, "yes").textContent.trim(), "Approve");
});

test("a stale site (a line past the stored code) draws no excerpt and no toggle", async () => {
    const w = await detachedCode("tde4", CELL, [withSite(1, { line: 40, col: 0, endLine: 40, endCol: 5 })]);
    sameNodeLoose(excerpt(w), null);
    sameNodeLoose(toggle(w), undefined);
});

test("when the copy the step draws is not the length of the code the offsets are into, the site is dropped: no excerpt, no mark, no toggle", async () => {
    const w = await detachedCode("tde5", CELL, [withSite(1, spanIn(CELL, 4, CALL1))], CELL + "\n");
    sameNodeLoose(excerpt(w), null);
    sameNodeLoose(toggle(w), undefined);
    sameNodeLoose(w.shadow.querySelector(".task-ask-deck .site-box"), null);
    assert.equal(btn(w, "yes").textContent.trim(), "Approve", "the card still answers");
});

test("a step that is not a python_exec cell gives its ask no excerpt, whatever `code` its arguments carry", async () => {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart("tde6", "count the lines"));
    await w.dispatch(agentStep("tde6", 3, { seq: 7, localStep: 2, tool: "exec", arguments: { code: CELL }, result: "detached: running as task t1", approval: "sandbox" }));
    await w.dispatch(agentResult("tde6", "started it", 3));
    await w.dispatch(taskAsk("tde6", withSite(1, spanIn(CELL, 4, CALL1))));
    w.shadow.querySelector(".row").click();
    await w.tick();
    sameNodeLoose(excerpt(w), null);
    sameNodeLoose(toggle(w), undefined);
});

test("two tasks detached from one step: each card's excerpt marks its own span", async () => {
    const w = await detachedCode("tde7", CELL, [
        withSite(1, spanIn(CELL, 4, CALL1), { expiresAt: Date.now() + 100_000 }),
        withSite(2, spanIn(CELL, 7, CALL2), { expiresAt: Date.now() + 200_000 }),
    ]);
    assert.equal(shownId(w), aid(1), "the least time left first");
    assert.equal(exMark(w), CALL1);
    await next(w);
    assert.equal(shownId(w), aid(2));
    assert.equal(exMark(w), CALL2);
    assert.deepEqual(exLines(w), CELL.split("\n").slice(4, 8));
});

test("a cell line holding markup is drawn as text in the excerpt: no element made of it, the text there literally", async () => {
    const evil = `x = "<img src=x onerror=alert(1)>"`;
    const code = ["import os", evil, "b = 2", `r = await ${CALL1}`, "c = 3", "d = 4"].join("\n");
    const w = await detachedCode("tde8", code, [withSite(1, spanIn(code, 4, CALL1))]);
    assert.ok(excerpt(w));
    sameNodeLoose(excerpt(w).querySelector("img"), null, "no img inside the excerpt");
    assert.ok(exLines(w).includes(evil), "the line's text is there literally");
    sameNodeLoose(w.shadow.querySelector(".task-ask-deck img"), null);
});

test("a call line past 240 characters is cut in the excerpt with the call still boxed, and the whole cell shows it whole", async () => {
    const long = "v = " + "9".repeat(400) + `; r = await ${CALL1}; ` + "8".repeat(100);
    const code = ["a = 1", long, "b = 2"].join("\n");
    const w = await detachedCode("tde9", code, [withSite(1, spanIn(code, 2, CALL1))]);
    const drawn = exLines(w)[1];
    assert.ok(drawn.length <= 240 && drawn.startsWith("…"), "the line is cut");
    assert.equal(exMark(w), CALL1, "the mark is on the call in the cut line");
    await clickOnly(w, toggle(w));
    assert.equal(exLines(w)[1], long, "the whole cell shows the line whole");
    assert.equal(exMark(w), CALL1);
});

test("a call that opens past 240 on a long line and closes on the next is boxed through the first row's last drawn character", async () => {
    const head = "v = " + "9".repeat(400) + "; r = await ";
    const code = ["a = 1", head + "ml.sh.run(['git',", "    'status'])", "b = 2"].join("\n");
    const site = { line: 2, col: head.length, endLine: 3, endCol: "    'status'])".length };
    const w = await detachedCode("tde12", code, [withSite(1, site)]);
    const rows = [...excerpt(w).querySelectorAll(".cline")];
    const drawn = rows[1].querySelector(".lcode").textContent;
    assert.ok(drawn.length <= 240 && drawn.startsWith("…"), "the call's first line is cut at its start");
    assert.ok(drawn.endsWith("ml.sh.run(['git',"), drawn);
    const box1 = [...rows[1].querySelectorAll(".site-box")].map((e) => e.textContent).join("");
    assert.equal(box1, "ml.sh.run(['git',", "the box runs through the row's last drawn character");
    assert.equal([...rows[2].querySelectorAll(".site-box")].map((e) => e.textContent).join(""), "'status'])");
});

// --- the excerpt is coloured as the whole cell is, whatever was cut or opened above it ---

/** What a drawn row's text is, token by token: the highlight classes it sits in (the call's box left out), adjacent pieces of one class joined. */
function tokens(lcode) {
    const out = [];
    const walk = (node, cls) => {
        for (const c of node.childNodes) {
            if (c.nodeType === 3) {
                const key = cls.join(" ");
                if (out.length && out[out.length - 1].cls === key) out[out.length - 1].text += c.textContent; else out.push({ cls: key, text: c.textContent });
            } else walk(c, [...cls, ...[...c.classList].filter((x) => x.startsWith("hljs-"))]);
        }
    };
    walk(lcode, []);
    return out;
}
const rowTokens = (w) => [...excerpt(w).querySelectorAll(".cline .lcode")].map(tokens);

test("a long string line cut with an ellipsis does not change how the lines after it are coloured: they match the whole cell's", async () => {
    const code = ["x = 1", "y = 2", "import os", `note = '${"long note ".repeat(30)}'`, `r = await ${CALL1}`, "print(r.stdout)", "done = True"].join("\n");
    const w = await detachedCode("tde10", code, [withSite(1, spanIn(code, 5, CALL1))]);
    const cut = rowTokens(w);
    assert.equal(exLines(w).length, 5, "lines 3 to 7");
    assert.ok(exLines(w)[1].endsWith("…"), "the string line is cut");
    await clickOnly(w, toggle(w));
    const whole = rowTokens(w);
    for (const k of [2, 3, 4]) assert.deepEqual(cut[k], whole[k + 2], `cell line ${k + 3}`);
    assert.ok(cut[2].some((t) => t.text === "await" && /hljs-keyword/.test(t.cls)), "await is a keyword");
    assert.ok(!cut[3].some((t) => /hljs-string/.test(t.cls)), "print(r.stdout) is not inside a string");
});

test("a string opened above the excerpt's first line and closed inside it is coloured as the whole cell colours it", async () => {
    const code = ["a = 1", 'doc = """open', "middle", "still in it", 'closes here"""', `r = await ${CALL1}`, "print(r)", "z = 1"].join("\n");
    const w = await detachedCode("tde11", code, [withSite(1, spanIn(code, 6, CALL1))]);
    assert.deepEqual(exLines(w), code.split("\n").slice(3, 8), "lines 4 to 8");
    const cut = rowTokens(w);
    await clickOnly(w, toggle(w));
    const whole = rowTokens(w);
    cut.forEach((t, k) => assert.deepEqual(t, whole[k + 3], `cell line ${k + 4}`));
    assert.ok(cut[0].every((t) => /hljs-string/.test(t.cls)), "the line inside the string is a string");
    assert.ok(cut[2].some((t) => t.text === "await" && /hljs-keyword/.test(t.cls)));
});

test("a cut with < and & at its boundary draws every character whole, the box on the call alone", async () => {
    for (const [i, pre] of ["", "p"].entries()) {
        const code = ["a = 1", `${pre}x = "${"&<".repeat(200)}"; r = await ${CALL1}`, "b = 2"].join("\n");
        const w = await detachedCode(`tde12${i}`, code, [withSite(1, spanIn(code, 2, CALL1))]);
        const drawn = exLines(w)[1];
        assert.ok(drawn.startsWith("…") && drawn.length <= 240);
        assert.equal(exMark(w), CALL1, `pre=${JSON.stringify(pre)}`);
        assert.match(drawn, /^…[&<"]*[p"x = ]*[&<]*/, "the characters are the cell's own");
        assert.equal(excerpt(w).querySelectorAll(".lcode")[1].innerHTML.replace(/<[^>]*>/g, "").replace(/&(lt|amp|gt|quot|#x27|#39);/g, "").includes("&"), false, "no entity was split");
        sameNodeLoose(excerpt(w).querySelector("img, script"), null);
    }
});

test("the whole-cell state belongs to its card: expand on the first ask's card, move to the next, and that card is collapsed", async () => {
    const w = await detachedCode("tde13", CELL, [
        withSite(1, spanIn(CELL, 4, CALL1), { expiresAt: Date.now() + 100_000 }),
        withSite(2, spanIn(CELL, 7, CALL2), { expiresAt: Date.now() + 200_000 }),
    ]);
    await clickOnly(w, toggle(w));
    assert.equal(exLines(w).length, 8);
    await next(w);
    assert.equal(shownId(w), aid(2));
    assert.equal(toggle(w).textContent.trim(), "Show the whole cell");
    assert.deepEqual(exLines(w), CELL.split("\n").slice(4, 8));
});

// --- the call's site, marked on the step that started the cell ---

const PYCELL = "import asyncio\nawait ml.sh.run(['one'])\nawait ml.sh.run(['two'])";
const lineSite = (line) => ({ line, col: 6, endLine: line, endCol: 24 });
/** `detached` with the cell rendered as python code and its step's row open. */
async function cellWorld(hash, asks) {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(hash, "run it"));
    await w.dispatch(agentStep(hash, 3, { seq: 7, localStep: 2, tool: "python_exec", arguments: { code: PYCELL }, renderIn: { type: "python-in", mode: "script", code: PYCELL }, result: "detached: running as task t1", approval: "sandbox" }));
    await w.dispatch(agentResult(hash, "started it", 3));
    for (const a of asks()) await w.dispatch(taskAsk(hash, a));
    w.shadow.querySelector(".row").click();
    await w.tick();
    w.shadow.querySelector(".astep.tool .astep-head").click();
    await settle(w);
    return w;
}
const inCode = (w, sel) => [...w.shadow.querySelectorAll(`.astep.tool .r-py-in ${sel}`)];
const hotText = (w) => inCode(w, ".site-box.is-hot").map((e) => e.textContent).join("");

test("a waiting task ask marks its call on the origin step, the card's hover and focus light it, and answering takes it", async () => {
    const w = await cellWorld("tdkm1", () => [ask(1, { site: lineSite(2) })]);
    assert.equal(inCode(w, ".site-box").map((e) => e.textContent).join(""), "ml.sh.run(['one'])");
    assert.equal(inCode(w, ".cline-pause-arrow").length, 1);
    assert.equal(inCode(w, ".pause-badge").length, 0, "one card: no number");
    shown(w).dispatchEvent(ev(w, "pointerenter", {}, "Event"));
    await settle(w);
    assert.equal(hotText(w), "ml.sh.run(['one'])");
    shown(w).dispatchEvent(ev(w, "pointerleave", {}, "Event"));
    await settle(w);
    assert.equal(hotText(w), "");
    btn(w, "no").dispatchEvent(ev(w, "focusin", {}, "FocusEvent"));
    await settle(w);
    assert.equal(hotText(w), "ml.sh.run(['one'])");
    await untilUnheld(w);
    await press(w, btn(w, "yes"));
    assert.equal(inCode(w, ".site-box").length, 0, "answered here: the mark is gone");
    assert.equal(inCode(w, ".cline-paused").length, 0);
});

test("two tasks' marks are numbered as the deck counts them, as outlines, and follow it when the shown card leaves", async () => {
    const w = await cellWorld("tdkm2", () => [ask(1, { site: lineSite(2) }), ask(2, { site: lineSite(3), expiresAt: Date.now() + 50_000 })]);
    const badges = () => inCode(w, ".pause-badge.task").map((b) => b.textContent);
    assert.deepEqual(badges(), ["2", "1"]);
    assert.equal(count(w), "1 of 2");
    await next(w);
    assert.deepEqual(badges(), ["2", "1"], "a move does not renumber");
    await w.dispatch(taskAsk("tdkm2", ask(1, { state: "allowed", answeredAt: Date.now(), site: lineSite(2) })));
    await settle(w);
    assert.equal(inCode(w, ".pause-badge").length, 0);
    assert.equal(inCode(w, ".site-box").map((e) => e.textContent).join(""), "ml.sh.run(['two'])");
});

test("a mark goes when its ask expires with no event, though its card is not the one shown", async () => {
    const w = await cellWorld("tdkm3", () => [ask(1, { site: lineSite(2), expiresAt: Date.now() + 100_000 }), ask(2, { site: lineSite(3), expiresAt: Date.now() + 2500, raisedAt: T0 + 2 })]);
    await next(w);   // the shown card is ask 1's: the deck's own clock does not run for ask 2
    assert.equal(shownId(w), aid(1));
    assert.equal(inCode(w, ".cline-paused").length, 2);
    await until(w, () => inCode(w, ".cline-paused").length === 1, "the expired ask's mark to go", 6000);
    assert.equal(inCode(w, ".site-box").map((e) => e.textContent).join(""), "ml.sh.run(['one'])");
});
