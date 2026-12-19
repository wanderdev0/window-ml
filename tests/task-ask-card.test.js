// task-ask-card.test.js — a detached cell's ask on the panel (src/sidebar/transcript/task-ask-card.tsx): a card at the
// bottom of the run's transcript while it waits, answered under task.seq; its settled line and the counted lines of calls
// refused without a card on the step that detached the cell (docs/spec/ASYNC_CALLS.md, "The card"; slice 2b). No product
// caller raises a task ask until the wiring PR, so these rows feed the events by hand. The worker's half is
// tests/task-ask-*.test.mjs; the answer's way to the worker, tests/background.test.js.

const { test, after } = require("node:test");
const assert = require("node:assert");
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep, agentResult, sidebarCss, cssRule } = require("./sidebar-helpers");

after(closeSidebarWorlds);

const ID = "a0123456789abcdef01234567";
const ID2 = "a1123456789abcdef01234567";
const FACTS = {
    argv: ["git", "--no-pager", "status"], program: { path: "/usr/bin/git", inRoot: false }, cwd: { path: "/w/proj", inRoot: true },
    env: { set: [], free: true }, secrets: [], paths: [], repo: { root: "/w/proj", reasons: [] }, repoConfigRunsCode: false,
    effects: "unknown", described: false, why: ["the program's version was not reported"], runner: false, mode: "host", sandboxed: true, placement: "host-sandbox",
};
// seq, step and localStep all differ: the card answers under seq, reveals step, and shows localStep.
const task = (over = {}) => ({ id: "t1", step: 3, localStep: 2, seq: 7, detachedAt: Date.now() - 60_000, ...over });
const ask = (over = {}) => ({ id: ID, kind: "sh", facts: FACTS, state: "pending", raisedAt: Date.now(), task: task(), expiresAt: Date.now() + 300_000, ...over });
const taskAsk = (hash, a) => ({ kind: "agent-task-ask", id: hash, ts: Date.now(), save: true, session: { hash, turn: 0 }, ask: a });

/** A run whose step 3 (seq 7, the turn's step 2) detached a Python cell, and whose turn has ended: a task ask outlives it. */
async function detached(hash, asks = []) {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(hash, "count the lines"));
    await w.dispatch(agentStep(hash, 3, { seq: 7, localStep: 2, tool: "python_exec", arguments: { code: "await ml.sh.run(['git', 'status'])" }, result: "detached: running as task t1", approval: "sandbox" }));
    await w.dispatch(agentResult(hash, "started it", 3));
    for (const a of asks) await w.dispatch(taskAsk(hash, a));
    w.shadow.querySelector(".row").click();
    await w.tick();
    return w;
}
// The command's copy button is part of the facts; "no buttons" means no answer.
const cards = (w) => [...w.shadow.querySelectorAll(".task-ask-card:not(.leaving)")];
const posts = (w) => { const p = []; w.window.postMessage = (d) => p.push(d); return () => p.filter((m) => m.__mlSidebarApp === "approval"); };

// --- the card at the bottom of the transcript ---

test("a waiting task ask is a card below the run's last step: the spec's header and subline, the call's facts, its expiry, three buttons", async () => {
    const w = await detached("tac1", [ask()]);
    const [card] = cards(w);
    assert.ok(card, "the card rendered");
    const steps = [...w.shadow.querySelectorAll(".astep.tool")];
    assert.ok(steps.length && steps.every((st) => st.compareDocumentPosition(card) & 4), "it sits after every step, at the bottom");
    const text = card.textContent;
    assert.match(text, /An earlier cell is asking for approval/);
    assert.match(text, /Detached from step 2 at \d\d:\d\d\. It kept running and has reached a call that needs you\./, "the per-turn step, not the cumulative one or the seq");
    assert.match(text, /git --no-pager status/, "the call's facts, as the attached card draws them");
    assert.match(text, /If no one answers by \d\d:\d\d, this call does not run\./);
    assert.ok(card.querySelector(".appr-btn.yes") && card.querySelector(".appr-btn.no") && card.querySelector(".task-ask-rest"), "Approve, Deny and Deny the rest");
    assert.equal(card.querySelector(".task-ask-rest").textContent.trim(), "Deny the rest");
});

test("Approve answers under task.seq with the ask's id, carries no rest, and the card goes at once", async () => {
    const w = await detached("tac2", [ask()]);
    const sent = posts(w);
    cards(w)[0].querySelector(".appr-btn.yes").click();
    await w.tick();
    const [m] = sent();
    assert.deepEqual([m.hash, m.seq, m.decision, m.ask, m.persist], ["tac2", 7, true, ID, false]);
    assert.equal(m.rest, undefined);
    assert.equal(cards(w).length, 0, "decided here, so not drawn again while the worker answers");
});

test("Deny answers false under task.seq with no rest", async () => {
    const w = await detached("tac3", [ask()]);
    const sent = posts(w);
    cards(w)[0].querySelector(".appr-btn.no").click();
    await w.tick();
    const [m] = sent();
    assert.deepEqual([m.seq, m.decision, m.ask, m.rest], [7, false, ID, undefined]);
});

test("Deny the rest sends exactly a deny with rest: true, under task.seq and the ask's id", async () => {
    const w = await detached("tac4", [ask()]);
    const sent = posts(w);
    cards(w)[0].querySelector(".task-ask-rest").click();
    await w.tick();
    const [m] = sent();
    assert.deepEqual([m.hash, m.seq, m.decision, m.ask, m.rest], ["tac4", 7, false, ID, true]);
    assert.equal(sent().length, 1);
});

test("a task ask with no task.seq is drawn with no buttons and answers nothing: the step number never stands in for it", async () => {
    const { seq: _drop, ...noSeq } = task();
    const w = await detached("tac5", [ask({ task: noSeq })]);
    const sent = posts(w);
    const [card] = cards(w);
    assert.ok(card, "still drawn, so the person sees what waits");
    assert.equal(card.querySelectorAll(".appr-btn").length, 0);
    card.click();
    await w.tick();
    assert.equal(sent().length, 0);
});

test("an ask with a malformed id is drawn with no buttons", async () => {
    const w = await detached("tac6", [ask({ id: "not-an-ask-id" })]);
    assert.equal(cards(w)[0].querySelectorAll(".appr-btn").length, 0);
});

// --- several at once ---

test("two tasks' cards stack in raise order; the second's arrival keeps the first's node, and answering one leaves the other", async () => {
    const w = await detached("tac7", [ask()]);
    const first = cards(w)[0];
    await w.dispatch(taskAsk("tac7", ask({ id: ID2, task: task({ id: "t2", step: 5, localStep: 4, seq: 9 }), facts: { ...FACTS, argv: ["git", "log"] } })));
    await w.tick();
    const both = cards(w);
    assert.equal(both.length, 2);
    assert.equal(both[0], first, "the first card is the same node: nothing above or around it was rebuilt");
    assert.match(both[1].textContent, /git log/);
    const sent = posts(w);
    both[1].querySelector(".appr-btn.yes").click();
    await w.tick();
    assert.deepEqual([sent()[0].seq, sent()[0].ask], [9, ID2]);
    assert.deepEqual(cards(w), [first], "the other task's card is still asking");
    assert.ok(first.querySelector(".appr-btn.yes"));
});

test("the slide-in never takes focus", async () => {
    const w = await detached("tac8");
    const before = w.window.document.activeElement;
    await w.dispatch(taskAsk("tac8", ask()));
    await w.tick();
    assert.ok(cards(w)[0]);
    assert.equal(w.window.document.activeElement, before);
    assert.equal(cards(w)[0].querySelector("[autofocus]"), null);
});

test("the slide-in animates only transform and opacity, so nothing around it is laid out again", () => {
    const css = sidebarCss();
    const m = /@keyframes\s+task-ask-in\s*\{([\s\S]*?)\n\}/.exec(css);
    assert.ok(m, "the card's own keyframes");
    const props = [...m[1].matchAll(/([a-z-]+)\s*:/g)].map((x) => x[1]);
    assert.ok(props.length, "it animates something");
    assert.deepEqual([...new Set(props)].filter((p) => p !== "transform" && p !== "opacity"), []);
    assert.match(cssRule(".task-ask-card") || "", /animation:[^;]*task-ask-in/);
});

// --- when it can no longer be answered here ---

test("past its expiry the card keeps its place and its expiry line, with no buttons, and states no outcome the worker has not written", async () => {
    const w = await detached("tac9", [ask({ raisedAt: Date.now() - 400_000, expiresAt: Date.now() - 100_000 })]);
    const [card] = cards(w);
    assert.ok(card);
    assert.equal(card.querySelectorAll(".appr-btn").length, 0);
    assert.match(card.textContent, /If no one answers by \d\d:\d\d, this call does not run\./);
    assert.doesNotMatch(card.textContent, /No one answered in time|can no longer be answered|Denied/);
});

test("the card's own timer takes the buttons away at expiresAt", async () => {
    const w = await detached("tac10", [ask({ expiresAt: Date.now() + 150 })]);
    assert.ok(cards(w)[0].querySelector(".appr-btn.yes"), "before expiry it can be answered");
    await new Promise((r) => setTimeout(r, 400));
    await w.tick();
    assert.equal(cards(w)[0].querySelectorAll(".appr-btn").length, 0);
});

test("a far expiresAt is not taken as already past", async () => {
    const w = await detached("tac11", [ask({ expiresAt: Date.now() + 2 ** 33 })]);
    await new Promise((r) => setTimeout(r, 100));
    await w.tick();
    assert.ok(cards(w)[0].querySelector(".appr-btn.yes"));
});

// --- settled: the worker's line, on the step that detached the cell ---

/** The step element for step `n`, by its own number in the head. */
const stepEl = (w) => [...w.shadow.querySelectorAll(".astep.tool")].find((el) => /python/.test(el.textContent));

test("a settled task ask leaves the bottom and reads its line on the step that detached the cell", async () => {
    const w = await detached("tac12", [ask()]);
    await w.dispatch(taskAsk("tac12", ask({ state: "denied", rest: true, answeredAt: Date.now() })));
    await w.tick();
    assert.equal(cards(w).length, 0);
    const line = stepEl(w).querySelector(".task-ask-line");
    assert.ok(line, "the line is on the step");
    assert.equal(line.textContent.trim(), "You denied this cell's remaining asks. Calls your policies allow were not affected.");
});

test("each settle the worker writes reads its spec line on the step", async () => {
    const cases = [
        [{ state: "allowed" }, "Approved."],
        [{ state: "denied" }, "Denied."],
        [{ state: "timeout" }, "No one answered in time: denied."],
        [{ state: "allowed", by: { policy: "git is fine" } }, "Answered by a policy: the policy \"git is fine\" allows it."],
        [{ state: "ended", taskEnd: "page-left" }, "The cell ended before you answered: it was stopped when the run left the page it was using."],
        [{ state: "ended", taskEnd: "ask-lost" }, "The extension restarted while this waited, and the question was lost. The cell kept running; this call was refused."],
        [{ state: "ended", taskEnd: "something-new" }, "Ended."],
    ];
    let i = 0;
    for (const [over, want] of cases) {
        const hash = `tac13${i++}`;
        const w = await detached(hash, [ask({ answeredAt: Date.now(), ...over })]);
        assert.equal(cards(w).length, 0, `${want}: no card`);
        assert.equal(stepEl(w).querySelector(".task-ask-line")?.textContent.trim(), want);
        assert.equal(stepEl(w).querySelectorAll(".task-ask-line button").length, 0);
    }
});

test("a policy label is drawn as text, never as markup", async () => {
    const w = await detached("tac14", [ask({ state: "denied", by: { policy: "**bold** <b>x</b>" }, answeredAt: Date.now() })]);
    const line = stepEl(w).querySelector(".task-ask-line");
    assert.match(line.textContent, /\*\*bold\*\* <b>x<\/b>/);
    assert.equal(line.querySelector("b, strong"), null);
});

// --- calls refused without a card ---

test("calls refused without a card draw no card and one counted line per cause on the step, updated in place", async () => {
    const r = (i, cause) => ask({ id: `a${String(i).padStart(2, "0")}23456789abcdef01234567`.slice(0, 25), state: "denied", refused: cause, note: "refused" });
    const w = await detached("tac15", [r(1, "rest"), r(2, "rest")]);
    assert.equal(cards(w).length, 0);
    const lines = () => [...stepEl(w).querySelectorAll(".task-ask-refused")].map((el) => el.textContent.trim());
    assert.deepEqual(lines(), ["2 later calls from this cell were refused without asking you, because you denied its remaining asks."]);
    await w.dispatch(taskAsk("tac15", r(3, "rest")));
    await w.tick();
    assert.deepEqual(lines(), ["3 later calls from this cell were refused without asking you, because you denied its remaining asks."], "one line, its count updated");
});
