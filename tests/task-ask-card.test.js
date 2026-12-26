// task-ask-card.test.js — a detached cell's ask on the panel (src/sidebar/transcript/task-ask-card.tsx): its settled line
// and the counted lines of calls refused without a card on the step that detached the cell (docs/spec/ASYNC_CALLS.md,
// "The card"; slice 2b-A). The card a waiting ask is answered on (the deck) is 2b-B. No product caller raises a task ask
// until the wiring PR, so these rows feed the events by hand. The worker's half is
// tests/task-ask-*.test.mjs; the answer's way to the worker, tests/background.test.js.

const { test, after } = require("node:test");
const assert = require("node:assert");
const { sameNodeLoose } = require("./same-node.mjs");
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep, agentResult } = require("./sidebar-helpers");

after(closeSidebarWorlds);

const ID = "a0123456789abcdef01234567";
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
    stepEl(w).querySelector(".astep-head").click();
    await w.tick();
    return w;
}

// --- settled: the worker's line, on the step that detached the cell ---

/** The step element for step `n`, by its own number in the head. */
const stepEl = (w) => [...w.shadow.querySelectorAll(".astep.tool")].find((el) => /python/.test(el.textContent));

test("a waiting task ask draws no line on its step; settled, it reads its line on the step that detached the cell", async () => {
    const w = await detached("tac12", [ask()]);
    sameNodeLoose(stepEl(w).querySelector(".task-ask-line"), null, "no line while it waits");
    await w.dispatch(taskAsk("tac12", ask({ state: "denied", rest: true, answeredAt: Date.now() })));
    await w.tick();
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
        assert.equal(stepEl(w).querySelector(".task-ask-line")?.textContent.trim(), want);
        assert.equal(stepEl(w).querySelectorAll(".task-ask-line button").length, 0);
    }
});

test("a policy label is drawn as text, never as markup", async () => {
    const w = await detached("tac14", [ask({ state: "denied", by: { policy: "**bold** <b>x</b>" }, answeredAt: Date.now() })]);
    const line = stepEl(w).querySelector(".task-ask-line");
    assert.match(line.textContent, /\*\*bold\*\* <b>x<\/b>/);
    sameNodeLoose(line.querySelector("b, strong"), null);
});

// --- calls refused without a card ---

test("calls refused without a card draw one counted line per cause on the step, updated in place", async () => {
    const r = (i, cause) => ask({ id: `a${String(i).padStart(2, "0")}23456789abcdef01234567`.slice(0, 25), state: "denied", refused: cause, note: "refused" });
    const w = await detached("tac15", [r(1, "rest"), r(2, "rest")]);
    const lines = () => [...stepEl(w).querySelectorAll(".task-ask-refused")].map((el) => el.textContent.trim());
    assert.deepEqual(lines(), ["2 later calls from this cell were refused without asking you, because you denied its remaining asks."]);
    await w.dispatch(taskAsk("tac15", r(3, "rest")));
    await w.tick();
    assert.deepEqual(lines(), ["3 later calls from this cell were refused without asking you, because you denied its remaining asks."], "one line, its count updated");
});
