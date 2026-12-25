// redteam-python-inside-level.test.mjs — RED TEAM: a cell tried INSIDE the read-only dialect (no card, tried before the
// gate) at the moment its site loses the agent level or its turn is stopped. What the site and its page must NOT get:
//   1. A cell handed on BEFORE the loss, while the sandbox was still answering whether it can judge the dialect, is not
//      sent, runs nowhere, and leaves no task: the loss holds for the calls dispatched by then.
//   2. A cell of a STOPPED turn, stopped in that same wait, is not sent and leaves no task.
//   3. A cell of a LATER turn handed on after the loss (the site may still use window.ml) IS the later turn's call: it
//      detaches or queues as a task, keeps running, and its row names that turn's step; the pre-loss task stays cancelled.
//
// Built worker in node:vm (tests/ml-wire-harness.mjs `wireRun`), as tests/revoke-ends-tasks.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { wireRun, plain, OFFSCREEN, SITE, APPROVED_RUN_ID } from "./ml-wire-harness.mjs";

const T = { timeout: 60000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 5000) => { const t0 = Date.now(); while (!(await f())) { if (Date.now() - t0 > ms) throw new Error("timed out waiting"); await sleep(10); } return true; };
const ORIGIN = new URL(SITE.url).origin;
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const approval = () => ({ runId: APPROVED_RUN_ID, tabId: SITE.id, origin: ORIGIN, scope: "agent", budget: 8, pageTurns: { allowed: 4, used: 0 }, bound: { budget: 8, gated: [], tools: {} }, ts: Date.now() });
const LISTS = () => ({ ml_site_schema: 2, ml_site_always: [ORIGIN], ml_site_agents: { [ORIGIN]: "always" } });
const dropLevel = (bg) => bg.send({ type: "SITE_ACCESS", payload: { edit: { op: "agents", origin: ORIGIN, level: "off" } } }, { ...EXT });
const rowsOf = async (run) => ((await run.bg.send({ type: "TASK_LIST" }, { ...EXT })).data?.rows ?? []).filter((x) => x.owner?.run === run.hash);
const pyRow = async (run) => (await rowsOf(run)).find((x) => x.kind === "python");
const cancelsSent = (run) => run.bg.runtimeSent.filter((m) => m.type === "PY_CANCEL").length;
const end = async (run) => { run.release(); await run.bg.context.__mlCancelAllRunsForTest(); };
const INSIDE = (ms) => ({ name: "python_exec", args: { code: "await long_job()", expect_ms: ms } });
function stepClock() { const c = { t: Date.now(), now: () => c.t, step: () => { c.t += 1000; } }; return c; }
const modelCalls = (run) => run.asked.length;

/** A worker-built run of a site's agent: its python_exec cells run inside the dialect when `inside`, else outside. */
async function levelRun(o = {}) {
    let release, releaseLater;
    const held = new Promise((r) => { release = r; });
    const later = new Promise((r) => { releaseLater = r; });
    let first, bgRef, startedLate = false, dropped = false;
    const events = [];
    const hashRef = o.hashRef ?? { v: undefined };
    const calls = o.script ?? [INSIDE(30)];
    const r = await wireRun(async (wire, bg, msg) => {
        bgRef = bg;
        if (first) {
            if (o.everyCell) { void bg.send({ type: "PY_STARTED", cell: msg.cell, client: wire.client, startedAt: Date.now() }, { ...OFFSCREEN }); await later; }
            return;
        }
        first = wire;
        void bg.send({ type: "PY_STARTED", cell: msg.cell, client: wire.client, startedAt: Date.now() }, { ...OFFSCREEN });
        startedLate = true;
        await held;
    }, {
        stopped: () => startedLate || dropped || !!o.stopped?.(),
        calls, ...(o.inside ? { cellsInside: o.inside } : {}), openTabs: [SITE],
        ...(o.person ? {} : { approveRun: approval() }),
        local: LISTS(), configExtra: { shellEnabled: true, shellRoots: ["/w/proj"] },
        beforeModel: async (n, bg) => { if (n === 0 && o.clock) vm.runInContext("(now) => { Date.now = now; }", bg.context)(o.clock.now); await o.beforeModel?.(n, bg, first); },
        onEvent: (e) => { events.push(e); hashRef.v ??= e?.id; },
    });
    return {
        ...r, events, hashRef, get first() { return first; },
        release: () => { release(); releaseLater(); }, releaseFirst: () => release(), releaseLater: () => releaseLater(),
        turnLive: () => r.bg.context.__mlRunStateForTest().controllers.includes(r.hash),
    };
}
const followUp = async (run) => {
    const n = run.asked.length;
    await run.bg.context.__mlUserRunActionForTest(run.hash, "send", { text: "status?", surface: "hud" });
    await until(() => run.asked.length > n && !run.turnLive());
    await sleep(50);
};
const toolTexts = (run) => (run.asked.at(-1) ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));

// --- a call handed on before the loss does not run ---

test("RED TEAM dialect dispatch: the agent level lost while the sandbox answers its readiness probe: a cell already handed on is not sent, runs nowhere, and leaves no task", T, async () => {
    let fired = false, resumed = false;
    const run = await levelRun({
        stopped: () => resumed,
        inside: async (bg) => {
            fired = true;
            await dropLevel(bg);
            await until(() => !bg.context.__mlRunStateForTest().controllers.length);
            resumed = true;
        },
    });
    try {
        assert.ok(fired && resumed, "control: the loss landed in the wait, and the probe went on");
        await sleep(200);
        assert.equal(run.bg.pyInsideRuns.filter((m) => m.code === "pass").length, 1, "control: the cell was being tried inside");
        assert.equal(run.bg.pyInsideRuns.filter((m) => m.code !== "pass").length, 0, "the cell was not sent inside");
        assert.equal(run.bg.pyRuns.filter((m) => m.type === "PY_RUN").length, 0, "nor sent outside");
        assert.equal((await rowsOf(run)).length, 0, "no task");
        const told = JSON.stringify(toolTexts(run));
        assert.ok(!told.includes("cell ran") && !told.includes("await long_job"), `the model was handed a result for a cell that never ran: ${told}`);
        assert.equal(modelCalls(run), 1, "no later model call was made for it");
    } finally { await end(run); }
});

test("RED TEAM dialect dispatch: the turn's Stop while the sandbox answers its readiness probe: the cell is not sent and leaves no task", T, async () => {
    let fired = false, resumed = false, hashAtStop = null;
    const hashRef = { v: undefined };
    const run = await levelRun({
        hashRef, stopped: () => resumed,
        inside: async (bg) => {
            fired = true;
            hashAtStop = hashRef.v;
            assert.ok(hashAtStop, "control: the run is known at the wait");
            void bg.send({ type: "CANCEL_RUN", payload: { runId: hashAtStop } }, { ...EXT });
            await sleep(150);
            resumed = true;
        },
    });
    try {
        assert.ok(fired && resumed, "control: the Stop landed in the wait, and the probe went on");
        await sleep(200);
        assert.equal(run.bg.pyInsideRuns.filter((m) => m.code === "pass").length, 1, "control: the cell was being tried inside");
        assert.equal(run.bg.pyInsideRuns.filter((m) => m.code !== "pass").length, 0, "the stopped turn's cell was not sent inside");
        assert.equal(run.bg.pyRuns.filter((m) => m.type === "PY_RUN").length, 0, "nor sent outside");
        assert.equal((await rowsOf(run)).length, 0, "no task");
        await sleep(100);
        const told = JSON.stringify(toolTexts(run));
        assert.ok(!told.includes("cell ran"), `the model was handed a result for a cell that never ran: ${told}`);
        const inside = plain(await run.bg.context.__mlRunLog.all()).filter((e) => e.run === run.hash && e.kind === "python-inside");
        assert.equal(inside.length, 0, "the run log names no cell run inside the dialect");
    } finally { await end(run); }
});

test("RED TEAM dialect dispatch: control — with no Stop, the same cell inside the dialect is sent once and the run log names it inside", T, async () => {
    const run = await levelRun({ inside: async () => {} });
    try {
        await until(() => run.bg.pyInsideRuns.some((m) => m.code !== "pass"));
        await until(async () => plain(await run.bg.context.__mlRunLog.all()).some((e) => e.run === run.hash && e.kind === "python-inside"));
        assert.equal(run.bg.pyRuns.filter((m) => m.type === "PY_RUN").length, 0, "control: no cell ran outside");
        const rows = plain(await run.bg.context.__mlRunLog.all()).filter((e) => e.run === run.hash && e.kind === "python-inside");
        assert.equal(rows.length, 1, "control: one inside record");
    } finally { await end(run); }
});

// --- a later turn's call is the later turn's ---

for (const queued of [false, true]) {
    test(`RED TEAM dialect dispatch: the agent level lost, a cell inside the dialect of a later turn ${queued ? "queues behind the cancelled one and keeps running" : "detaches and keeps running"}, and its row names that turn's step`, T, async () => {
        const script = [INSIDE(30)], clock = stepClock();
        const run = await levelRun({ script, everyCell: true, clock, inside: async () => {} });
        try {
            await until(() => !run.turnLive());
            assert.equal(run.bg.pyInsideRuns.filter((m) => m.code !== "pass").length, 1, "control: the first cell ran inside");
            assert.equal(run.bg.pyRuns.filter((m) => m.type === "PY_RUN").length, 0, "control: no cell ran outside");
            const firstId = (await pyRow(run)).id;
            clock.step();
            await dropLevel(run.bg);
            await until(async () => (await pyRow(run)).status === "cancelled");
            if (!queued) run.releaseFirst();
            await sleep(100);
            clock.step();
            script.push(INSIDE(30), INSIDE(30));
            const real = run.bg.context.setTimeout;
            run.bg.context.setTimeout = (f, ms, ...a) => real(f, ms === 15_000 ? 100 : ms, ...a);
            await followUp(run);
            const second = async () => (await rowsOf(run)).find((x) => x.kind === "python" && x.id !== firstId);
            await until(second);
            await sleep(200);
            const row = await second();
            assert.equal(row.status, "running", JSON.stringify(row));
            assert.equal(row.queuedBehind, queued ? firstId : undefined, "control: queued or not");
            assert.equal(cancelsSent(run), 1, "the pre-loss task alone was cancelled");
            const seqs = run.events.filter((e) => e.kind === "agent-step" && e.tool === "python_exec").map((e) => e.seq);
            assert.equal(row.owner.step, seqs.at(-1), "the step it was detached from");
            assert.ok(row.owner.step > seqs[0], "control: not the first turn's step");
        } finally { await end(run); }
    });
}
