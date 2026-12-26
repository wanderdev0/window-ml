// revoke-ends-tasks.test.mjs — a site that loses the agent level, or window.ml, and what that does to the detached tasks of
// the runs it started and to those tasks' waiting asks (docs/spec/ASYNC_CALLS.md; src/sw/sw-start-approval.ts `dropRevoked`).
//
// A site that may still USE window.ml but lost the agent level has each of its runs' detached tasks cancelled and their
// waiting asks settled, during a turn and between turns, in the person's Stop's way (status `cancelled`, one line, no turn
// started) with the words of the lost level. A site that lost `use` entirely is handled by the hand-over (nav-handover.ts)
// and its run's tasks and asks are the person's, untouched. A run the person started has no site to lose.
//
// The loss holds for the calls dispatched by then (one still attached ends as it detaches), not for a later turn's, and
// for a worker started later (the run's stored start approval names the site). A stopped turn's call does not start.
//
// The built worker in node:vm (tests/ml-wire-harness.mjs `wireRun`), as tests/task-ask-detached-run.test.mjs builds a
// detached python cell. The helpers are copied, not imported: node:test cannot import one test file from another without
// running its tests twice.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import vm from "node:vm";
import { wireRun, wireCall, plain, OFFSCREEN, SITE, APPROVED_RUN_ID } from "./ml-wire-harness.mjs";
import { fakeNativeHost } from "./fake-native-host.mjs";
import { CANCELLED_NO_LEVEL } from "../src/agent-start.ts";
import { LEVEL_LOST } from "../src/sw/sw-tasks.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { IDBFactory } = require("fake-indexeddb");

const T = { timeout: 60000 };
const ON = { shellEnabled: true, shellRoots: ["/w/proj"] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 5000) => { const t0 = Date.now(); while (!(await f())) { if (Date.now() - t0 > ms) throw new Error("timed out waiting"); await sleep(10); } return true; };
/** How many timer rounds a counted absence waits; its control shows the unwanted thing comes in far fewer. */
const ROUNDS = 100;
/** Let timer rounds pass until `f` holds, `max` at most: how many passed. */
const rounds = async (f = () => false, max = ROUNDS) => { let n = 0; while (!f() && n < max) { await sleep(0); n++; } return n; };
const OTHER = "https://other.example/data.json";
const OTHER2 = "https://other.example/two.json";
const ORIGIN = new URL(SITE.url).origin;
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const POPUP = { url: "chrome-extension://test/popup.html" };

// --- the run, and what the person does to its site ---

/** The start approval a site-started run carries (the run's id is fixed to `APPROVED_RUN_ID`). */
const approval = () => ({ runId: APPROVED_RUN_ID, tabId: SITE.id, origin: ORIGIN, scope: "agent", budget: 8, pageTurns: { allowed: 4, used: 0 }, bound: { budget: 8, gated: [], tools: {} }, ts: Date.now() });
/** The site lists of a site approved at the agent level. */
const LISTS = () => ({ ml_site_schema: 2, ml_site_always: [ORIGIN], ml_site_agents: { [ORIGIN]: "always" } });

/**
 * A worker-built run whose first python_exec cell detaches and stays open. By default the run is one the SITE started
 * (a start approval, the site approved at the agent level) and its turn ends with "done": the cell is a task between turns.
 * @param o `person`: the person started it (no start approval); `hold`: keep the turn live until `releaseTurn()`;
 *   `everyCell`: later python cells start and stay open as the first does (`releaseFirst` lets only the first one answer); `host`: the process host in place of the plain fake; `clock` ({@link stepClock}): the worker's time, moved by the row; `attached`: return as soon as the cell runs, its turn waiting on it; `stopped()`: `wireRun`'s; `dropBefore`: drop the agent level before the cell starts (so before its detach); `dropOnMove`: drop it as the first task ask appears (the detach's move of a step ask); `early`: URLs the cell fetches before its lease detaches (each raises a step ask that moves to the task);
 *   `first` the model's calls before the cell; `later` after it; `idb`: keep the session so a second worker can read it;
 *   `inside`: the sandbox runs its cells inside the dialect (a function: `wireRun`'s `cellsInside`); `beforeModel(n, bg, first)`; `holdGates`; `config`; `local`; `script`: the model's calls in place of the python cell's, with `onDebuggerCommand` (an exec the debugger holds)
 * @returns the run, the first cell's wire, `release` for the cell, `releaseTurn`, and every event its tab was sent
 */
async function levelRun(o = {}) {
    let release;
    const held = new Promise((r) => { release = r; });
    let releaseTurn;
    const turnGate = new Promise((r) => { releaseTurn = r; });
    let releaseLater;
    const later = new Promise((r) => { releaseLater = r; });
    let first, bgRef, dropped = false, startedLate = false;
    const events = [];
    const early = [];
    const calls = o.script ?? [...(o.first ?? []), { name: "python_exec", args: { code: "await long_job()", expect_ms: 30 } }, ...(o.later ?? [])];
    const r = await wireRun(async (wire, bg, msg) => {
        bgRef = bg;
        if (first) {
            if (o.everyCell) { void bg.send({ type: "PY_STARTED", cell: msg.cell, client: wire.client, startedAt: Date.now() }, { ...OFFSCREEN }); await later; }
            return;
        }
        first = wire;
        for (const u of o.early ?? []) early.push(wireCall(bg, wire, "fetch", [u]));
        if ((o.early ?? []).length) await until(() => events.some((e) => e.kind === "agent-step" && (e.asks ?? []).some((a) => a.state === "pending")));
        if (o.dropBefore) { await dropLevel(bg); await sleep(100); }
        void bg.send({ type: "PY_STARTED", cell: msg.cell, client: wire.client, startedAt: Date.now() }, { ...OFFSCREEN });
        startedLate = !!o.dropBefore;
        await held;
    }, {
        stopped: () => startedLate || dropped || (!!o.attached && !!first) || !!o.stopped?.(),
        calls, ...(o.inside ? { cellsInside: o.inside } : {}), openTabs: o.tabs ?? [SITE], ...(o.holdGates ? { holdGates: o.holdGates } : {}),
        ...(o.person ? {} : { approveRun: approval() }),
        local: { ...LISTS(), ...(o.local ?? {}) },
        ...(o.idb ? { idb: o.idb, keep: true } : {}),
        respond: (c) => (c.url.startsWith(`${OTHER}?n=`) ? new Response("{}", { status: 200, headers: { "content-type": "text/plain" } }) : undefined),
        bodies: { [OTHER]: '{"n":42}', [OTHER2]: '{"n":2}', [SITE.url]: "the report" },
        configExtra: { ...ON, ...(o.config ?? {}) },
        onNative: (o.host ?? fakeNativeHost()).onNative, ...(o.onDebuggerCommand ? { onDebuggerCommand: o.onDebuggerCommand } : {}),
        beforeModel: async (n, bg) => { if (n === 0 && o.clock) vm.runInContext("(now) => { Date.now = now; }", bg.context)(o.clock.now); if (o.hold && n >= calls.length) await turnGate; await o.beforeModel?.(n, bg, first); },
        onEvent: (e) => {
            events.push(e);
            // The revoke starts as the move lands: the task's copy of the ask is the first thing it can find.
            if (o.dropOnMove && !dropped && e.kind === "agent-task-ask" && e.ask.state === "pending") { dropped = true; void dropLevel(bgRef); }
        },
    });
    return {
        ...r, calls, early, events, get first() { return first; },
        release: () => { release(); releaseTurn(); releaseLater(); }, releaseTurn, releaseFirst: () => release(),
        turnLive: () => r.bg.context.__mlRunStateForTest().controllers.includes(r.hash),
        gates: () => r.bg.context.__mlRunStateForTest().pendingApprovals,
        taskAsks: () => events.filter((e) => e.kind === "agent-task-ask"),
    };
}

const askStates = (run) => { const m = new Map(); for (const e of run.taskAsks()) m.set(e.ask.id, e.ask.state); return m; };
const pendingTaskAsks = (run) => [...askStates(run)].filter(([, s]) => s === "pending").map(([id]) => id);
const lastAsk = (run, id) => run.taskAsks().filter((e) => e.ask.id === id).at(-1)?.ask;
const rowsOf = async (run) => ((await run.bg.send({ type: "TASK_LIST" }, { ...EXT })).data?.rows ?? []).filter((x) => x.owner?.run === run.hash);
const pyRow = async (run) => (await rowsOf(run)).find((x) => x.kind === "python");
const runLog = async (run, f) => (await run.bg.context.__mlRunLog.all()).filter((e) => e.run === run.hash && f(e)).map(plain);
const cancelsSent = (run) => run.bg.runtimeSent.filter((m) => m.type === "PY_CANCEL").length;
const end = async (run) => { run.release(); await run.bg.context.__mlCancelAllRunsForTest(); };

/** The person takes the agent level away from the site (the site stays approved to use window.ml). */
const dropLevel = (bg) => bg.send({ type: "SITE_ACCESS", payload: { edit: { op: "agents", origin: ORIGIN, level: "off" } } }, { ...EXT });
/** The person takes window.ml away from the site altogether. */
const dropUse = (bg) => bg.send({ type: "SITE_ACCESS", payload: { origin: ORIGIN, edit: { op: "revoke", origin: ORIGIN } } }, { ...POPUP });
/** The person approves the site again. */
const restoreUse = (bg) => bg.send({ type: "SITE_ACCESS", payload: { origin: ORIGIN, edit: { op: "allow", origin: ORIGIN, scope: "always" } } }, { ...POPUP });

/** Watch the run's session channel as the chat page does: its task asks, and an answer keyed on the task's seq. */
function sessionChannel(bg, hash) {
    const port = bg.connect("ml-sessions", { url: EXT.url });
    port.send({ type: "sessions" });
    port.send({ type: "events", sub: 1, hash });
    let id = 7000;
    const asks = () => port.messages.map((m) => (m.type === "stream" && m.message?.type === "event" ? m.message.event : null)).filter((e) => e?.kind === "agent-task-ask").map((e) => e.ask);
    const answer = async (a, decision) => {
        const n = ++id;
        port.send({ type: "cmd", id: n, command: { type: "approval.answer", session: { runtime: "local", hash }, seq: a.task.seq, ask: a.id, decision } });
        await until(() => port.messages.some((m) => m.type === "result" && m.id === n));
        return port.messages.find((m) => m.type === "result" && m.id === n).result;
    };
    return { asks, answer, pending: () => asks().filter((a) => a.state === "pending" && !asks().some((b) => b.id === a.id && b.state !== "pending")) };
}


/** The model's calls so far that carry `[task <id> cancelled ...]` lines, counted in the LAST call's messages. */
const linesIn = (run, id) => (run.asked.at(-1) ?? []).filter((m) => typeof m.content === "string" && m.content.startsWith(`[task ${id} cancelled`)).map((m) => m.content);
/** The line the model reads when a task is ended for a lost level: the person's Stop's line, with the level's words. */
const LINE_RE = (id) => new RegExp(`^\\[task ${id} cancelled after \\d+ s: ${LEVEL_LOST.replace(/[.]/g, "\\.")}\\]$`);
/** The person's next message on the run, and the wait for its turn to end. */
async function followUp(run) {
    const n = run.asked.length;
    await run.bg.context.__mlUserRunActionForTest(run.hash, "send", { text: "status?", surface: "hud" });
    await until(() => run.asked.length > n && !run.turnLive());
    await sleep(50);
}
/** A task ask the cell raised from its task, pending. */
async function askFromCell(run, url = OTHER) {
    const call = wireCall(run.bg, run.first, "fetch", [url]);
    await until(() => pendingTaskAsks(run).length === 1);
    const id = pendingTaskAsks(run)[0];
    return { call, id, ask: lastAsk(run, id) };
}
/** The person's Allow of an ask, as the card sends it. */
const allow = (run, ask) => void run.bg.send({ type: "SET_APPROVAL", payload: { runId: run.hash, seq: ask.task.seq, ask: ask.id, decision: true } }, { ...EXT });
const fetches = (run, url = OTHER) => run.bg.calls.filter((c) => c.url === url).length;
const PAGE = { tab: { id: SITE.id, url: SITE.url }, url: SITE.url, origin: ORIGIN, frameId: 0, documentId: "doc-site" };

// --- L1, L2: a lost agent level settles a waiting task ask, during a turn and between turns ---

for (const when of ["during a turn", "between turns"]) {
    test(`${when}: a site that loses the agent level has its run's waiting task ask settled cancelled with the no-level note, and a later Allow runs nothing`, T, async () => {
        const mid = when === "during a turn";
        const run = await levelRun({ hold: mid });
        try {
            if (!mid) await until(() => !run.turnLive());
            else assert.ok(run.turnLive(), "control: a turn is running");
            const { call, id, ask } = await askFromCell(run);
            assert.equal(run.gates(), 1, "control: the task's ask is a gate");
            const r = await dropLevel(run.bg);
            assert.ok(r.data, JSON.stringify(r));
            await until(() => pendingTaskAsks(run).length === 0);
            const settled = lastAsk(run, id);
            assert.equal(settled.state, "cancelled");
            assert.equal(settled.note, CANCELLED_NO_LEVEL, "the note is the no-level text");
            assert.equal(run.gates(), 0, "no gate left");
            const res = await call;
            assert.equal(res.error?.code, "Denied", JSON.stringify(res));
            assert.ok(res.error.message.includes(CANCELLED_NO_LEVEL), res.error.message);
            // The person's Allow, on the card as it was shown and on the session channel.
            allow(run, ask);
            const ch = sessionChannel(run.bg, run.hash);
            const viaChannel = await ch.answer(ask, "approve");
            assert.notEqual(viaChannel.data?.resolved, true, JSON.stringify(viaChannel));
            await sleep(100);
            assert.equal(fetches(run), 0, "the allow ran nothing");
            assert.equal(askStates(run).get(id), "cancelled", "and the ask stays cancelled");
        } finally { await end(run); }
    });
}

// --- L3: a lost agent level cancels the run's detached python task, during a turn and between turns ---

for (const when of ["during a turn", "between turns"]) {
    test(`${when}: a site that loses the agent level has its run's running python task cancelled like the person's Stop: one line, no turn started`, T, async () => {
        const mid = when === "during a turn";
        const run = await levelRun({ hold: mid });
        try {
            if (!mid) await until(() => !run.turnLive());
            const id = (await pyRow(run)).id;
            assert.equal((await pyRow(run)).status, "running", "control: the task runs");
            const calls0 = run.asked.length;
            await dropLevel(run.bg);
            await until(async () => (await pyRow(run)).status !== "running");
            assert.equal((await pyRow(run)).status, "cancelled");
            assert.equal(cancelsSent(run), 1, "one PY_CANCEL");
            const recs = await runLog(run, (e) => e.subsystem === "task" && e.kind === "cancelled");
            assert.deepEqual(recs.map((e) => [e.reason, e.detail.id, e.detail.confirmed]), [["level-lost", id, true]], "one record, with the level's reason");
            await sleep(300);
            if (!mid) assert.equal(run.asked.length, calls0, "between turns no turn started");
            else run.releaseTurn();
            await sleep(100);
            // The line reaches the model once, at the person's next message, whichever way the task ended.
            await followUp(run);
            const lines = linesIn(run, id);
            assert.equal(lines.length, 1, JSON.stringify(lines));
            assert.match(lines[0], LINE_RE(id));
            assert.equal(LEVEL_LOST, "this site may no longer start agents.", "the words are the level's");
        } finally { await end(run); }
    });
}

// --- L4: a detached exec task under a lost level ends once, the turn's end and the revoke racing ---
// An exec task is turn-bound: the turn's end cancels it. The revoke aborts the turn AND cancels the run's tasks, so two
// ends reach one task; it must end once, with one record and one line.

/** A run whose model calls `exec`, the debugger holding the script so it detaches; the turn then stays live until released. */
async function execRun() {
    const held = [];
    const run = await levelRun({
        hold: true, config: { cdp: true, autoApproveReadonly: false },
        script: [{ name: "exec", args: { js: "return await ml.sh.run([\"ls\"])", expect_ms: 30 } }],
        onDebuggerCommand: (method, params) => {
            // The script itself (an isolated world's started marker) is held; the worker's answers to the world are not.
            if (method === "Runtime.evaluate" && String(params?.expression ?? "").includes("__mlIsoStarted")) return new Promise((res) => held.push(res));
            if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "frame-1" } } };
            if (method === "Page.createIsolatedWorld") return { executionContextId: 11 };
            return undefined;
        },
    });
    run.freeScript = () => { for (const r of held) r(undefined); };
    return run;
}

test("a detached exec task under a lost agent level, the turn's end and the revoke racing, ends once: one task end, one record, one line", T, async () => {
    const run = await execRun();
    try {
        await until(async () => (await rowsOf(run)).some((x) => x.kind === "exec" && x.status === "running"));
        const id = (await rowsOf(run)).find((x) => x.kind === "exec").id;
        assert.ok(run.turnLive(), "control: the turn is live");
        await dropLevel(run.bg);
        run.releaseTurn();   // the turn's own end arrives while the revoke's cancel is settling
        await until(async () => (await rowsOf(run)).find((x) => x.id === id).status !== "running");
        await sleep(300);
        run.freeScript();
        await sleep(100);
        assert.equal((await rowsOf(run)).find((x) => x.id === id).status, "cancelled");
        const ends = await runLog(run, (e) => e.subsystem === "task" && ["cancelled", "orphaned", "done", "failed"].includes(e.kind) && e.detail?.id === id);
        assert.equal(ends.length, 1, `one record of the task's end (${JSON.stringify(ends.map((e) => [e.kind, e.reason]))})`);
        const cancels = await runLog(run, (e) => e.subsystem === "exec" && e.kind === "cancelled");
        assert.equal(cancels.length, 1, `the exec's script was cancelled once (${JSON.stringify(cancels)})`);
        await followUp(run);
        const lines = linesIn(run, id);
        assert.ok(lines.length <= 1, `at most one line (${JSON.stringify(lines)})`);
        const all = run.asked.flat().filter((m) => typeof m.content === "string" && m.content.startsWith(`[task ${id} `));
        assert.equal(new Set(all.map((m) => m.content)).size, 1, `one distinct line for the task (${JSON.stringify(all.map((m) => m.content))})`);
    } finally { await end(run); }
});

// --- L5, L6, L7: what a lost `use` and a person's own run leave alone ---
// A site revoked whole is handed to the worker (nav-handover.ts): the run, its tasks and their asks are the person's now.

/** A run with a running python task and a task ask waiting, between turns. */
async function waitingRun(o = {}) {
    const run = await levelRun(o);
    await until(() => !run.turnLive());
    const w = await askFromCell(run);
    return { run, ...w };
}
/** Every property the task and its ask had stay as they were: running, pending, not cancelled, nothing ran. */
async function assertUntouched(run, ask, why) {
    assert.equal((await pyRow(run)).status, "running", `${why}: the task still runs`);
    assert.deepEqual(pendingTaskAsks(run), [ask.id], `${why}: the ask still waits`);
    assert.equal(cancelsSent(run), 0, `${why}: nothing was cancelled`);
    assert.equal((await runLog(run, (e) => e.kind === "cancelled" && e.reason === "level-lost")).length, 0, `${why}: no level-lost record`);
    assert.equal(fetches(run), 0, `${why}: the call has not run`);
}

test("L5: a site that loses window.ml between turns leaves its run's python task running and its task ask waiting, and the person's Allow still runs the call", T, async () => {
    const { run, call, ask } = await waitingRun();
    try {
        const r = await dropUse(run.bg);
        assert.ok(r.data, JSON.stringify(r));
        await sleep(300);
        await assertUntouched(run, ask, "after the revoke");
        const ch = sessionChannel(run.bg, run.hash);
        const res = await ch.answer(ask, "approve");
        assert.equal(res.data?.resolved, true, JSON.stringify(res));
        const out = await call;
        assert.equal(out.error, undefined, JSON.stringify(out));
        assert.equal(fetches(run), 1, "the call ran once");
        assert.equal((await pyRow(run)).status, "running", "the task runs on");
    } finally { await end(run); }
});

test("L6: window.ml lost and then restored: the site's RESUME_RUN is still refused and the run's tasks and ask are untouched", T, async () => {
    const { run, ask } = await waitingRun();
    try {
        const before = plain(await run.bg.send({ type: "RESUME_RUN", payload: { runId: run.hash, task: "mine" } }, { ...PAGE }));
        await dropUse(run.bg);
        await sleep(100);
        await restoreUse(run.bg);
        await sleep(300);
        const asked = run.asked.length;
        const r = plain(await Promise.race([run.bg.send({ type: "RESUME_RUN", payload: { runId: run.hash, task: "mine again" } }, { ...PAGE }), sleep(2000).then(() => "no answer")]));
        assert.match(String(r?.error), /^Refused/, `the page's resume is refused: ${JSON.stringify(r)} (before the revoke: ${JSON.stringify(before)})`);
        await sleep(200);
        assert.equal(run.asked.length, asked, "no model call was made for the page");
        await assertUntouched(run, ask, "after the revoke and the restore");
    } finally { await end(run); }
});

test("L7: a run the person started keeps its tasks and its asks through both revokes: the agent level lost, then window.ml lost", T, async () => {
    const { run, ask } = await waitingRun({ person: true });
    try {
        await dropLevel(run.bg);
        await sleep(300);
        await assertUntouched(run, ask, "after the level was lost");
        await dropUse(run.bg);
        await sleep(300);
        await assertUntouched(run, ask, "after window.ml was lost");
    } finally { await end(run); }
});

// --- (a) a lost level racing the detach's move of a step ask ---
// A step ask still waiting when its cell detaches moves to the task's asks under the same id (detached-ask-moves.test.mjs).
// The revoke lands before, at, or after the move: the ask settles once, in one place, and never runs the call.

test("a lost agent level starting as the detach's move lands settles the moved ask exactly once, in one place, and cancels the task", T, async () => {
    const run = await levelRun({ early: [OTHER], dropOnMove: true });
    try {
        const ids = [...new Set(run.events.filter((e) => e.kind === "agent-step").flatMap((e) => e.asks ?? []).filter((a) => a.kind === "fetch").map((a) => a.id))];
        assert.equal(ids.length, 1, "control: the early call raised one step ask");
        const [id] = ids;
        const copies = () => [...run.events.filter((e) => e.kind === "agent-step").flatMap((e) => (e.asks ?? []).filter((a) => a.id === id)), ...run.taskAsks().map((e) => e.ask).filter((a) => a.id === id)];
        await until(() => copies().some((a) => a.state === "cancelled"));
        await sleep(400);
        const states = copies().map((a) => a.state);
        assert.equal(states.filter((s) => s === "cancelled").length, 1, `one cancelled copy (${JSON.stringify(states)})`);
        assert.equal(states.filter((s) => s === "moved").length >= 1, true, `control: the ask did move first (${JSON.stringify(states)})`);
        assert.ok(!states.includes("allowed") && !states.includes("denied"), JSON.stringify(states));
        assert.equal(run.gates(), 0, "no gate left");
        assert.equal(pendingTaskAsks(run).length, 0, "no task ask waits");
        const out = await run.early[0];
        assert.equal(out.error?.code, "Denied", JSON.stringify(out));
        assert.equal(fetches(run), 0, "the call never ran");
        assert.equal((await pyRow(run)).status, "cancelled", "the task is cancelled");
        const a = copies().find((x) => x.task);
        allow(run, a);
        await sleep(100);
        assert.equal(fetches(run), 0, "an Allow after it ran nothing");
        assert.equal((await runLog(run, (e) => e.subsystem === "consent" && e.kind === "task-ask" && e.reason === "cancelled")).length, 1, "one record of the ask's settle");
    } finally { await end(run); }
});

test("a lost agent level just before the detach closes the step's ask gate once and refuses the call: no Allow runs it", T, async () => {
    const run = await levelRun({ early: [OTHER], dropBefore: true });
    try {
        const out = await run.early[0];
        assert.equal(out.error?.code, "Denied", JSON.stringify(out));
        await sleep(300);
        assert.equal(run.gates(), 0, "no gate left");
        const ask = run.events.filter((e) => e.kind === "agent-step").flatMap((e) => e.asks ?? []).find((a) => a.kind === "fetch");
        void run.bg.send({ type: "SET_APPROVAL", payload: { runId: run.hash, seq: run.events.find((e) => e.kind === "agent-step" && (e.asks ?? []).length).seq, ask: ask.id, decision: true } }, { ...EXT });
        await sleep(100);
        assert.equal(fetches(run), 0, "the call never ran");
        assert.deepEqual(pendingTaskAsks(run), [], "the ask did not move to a task after the level was lost");
    } finally { await end(run); }
});

// The turn is stopped with the level, and a stopped turn's cell never becomes a task: it is interrupted while attached.
// Its wire serves nothing in the meantime.
for (const policy of [false, true]) {
    test(`a lost agent level just before the detach leaves no running task behind, and a call from that cell ${policy ? "that a policy would allow" : "that would need a card"} is refused`, T, async () => {
        const run = await levelRun({ dropBefore: true, ...(policy ? { local: { ml_policies_global: [ALLOW_OTHER] } } : {}) });
        try {
            await until(() => cancelsSent(run) > 0);
            await sleep(200);   // past the lease: nothing detaches
            assert.equal((await rowsOf(run)).length, 0, "no task row");
            const after = await wireCall(run.bg, run.first, "fetch", [`${OTHER}?n=2`]);
            assert.equal(after.error?.code, "Denied", JSON.stringify(after).slice(0, 200));
            await sleep(100);
            assert.equal(fetches(run, `${OTHER}?n=2`), 0, "it reached no network");
            assert.deepEqual(pendingTaskAsks(run), [], "and raised no card");
            run.release();   // the interrupted cell answers
            await until(() => !run.turnLive());
            await sleep(100);
            assert.equal((await rowsOf(run)).length, 0, "no task row ever appeared");
            assert.equal((await runLog(run, (e) => e.subsystem === "task")).length, 0, "and no task record");
        } finally { await end(run); }
    });
}

// --- the time of the loss: which calls end as they detach ---
// The worker stamps each call as it hands it to its tool; an `ml.sh` call made in a cell has the cell's stamp. The worker's
// clock here is the row's, so "before", "at" and "after" the loss are what the row says and no run's speed.

/** A worker clock the row moves by hand. */
function stepClock() {
    const c = { t: Date.now(), now: () => c.t, step: () => { c.t += 1000; } };
    return c;
}
/** A process host whose program ends only when it is cancelled. */
function openHost() {
    const host = fakeNativeHost();
    const inner = host.onNative;
    const done = [];
    host.onNative = (name, e) => {
        const recv = inner(name, { send: (m) => { if (m?.event === "done") done.push(m); else e.send(m); }, close: e.close });
        return recv && ((m) => {
            if (m.call !== "cancel") return recv(m);
            host.calls.push(m);
            e.send({ seq: m.seq, value: { signalled: true } });
            for (const x of done.splice(0)) e.send({ ...x, cancelled: true, ok: false, code: null, signal: "SIGTERM" });
        });
    };
    return host;
}
const shChild = (run, expectMs) => wireCall(run.bg, run.first, "sh.run", [["ls"], { expectMs }]);
const childRow = async (run) => (await rowsOf(run)).find((x) => x.kind !== "python");
const hostCount = (host, call) => host.names().filter((n) => n === call).length;
/**
 * A site-started run whose cell is a task, with an `ml.sh` call of that cell running attached, and the turn then ended as
 * any turn ends: the call's abort is that turn's, so nothing aborted it. `ml.sh` is offered only while a turn runs, so
 * the call starts before the turn ends.
 */
async function attachedChild(expectMs) {
    const clock = stepClock();
    const host = openHost();
    const run = await levelRun({ clock, host, hold: true });
    await until(async () => (await pyRow(run))?.status === "running");
    const call = shChild(run, expectMs);
    await until(() => host.names().includes("start"));
    run.releaseTurn();
    await until(() => !run.turnLive());
    return { clock, host, run, call };
}
/** The attached call passes its lease after the loss: it ends at once, cancelled for the lost level. */
async function assertChildStopped(run, host, call) {
    assert.equal(await childRow(run), undefined, "control: still attached after the loss");
    const out = await call;
    assert.match(JSON.stringify(out), /Detached/, "it passed its lease");
    await until(async () => (await childRow(run))?.status !== "running");
    const row = await childRow(run);
    assert.equal(row.status, "cancelled", JSON.stringify(row));
    assert.equal(hostCount(host, "cancel"), 1, "the program was cancelled once");
    // (A second record, `dropped`, is the cancelled program's own late answer.)
    const recs = await runLog(run, (e) => e.subsystem === "task" && ["cancelled", "orphaned"].includes(e.kind) && e.detail?.id === row.id);
    assert.deepEqual(recs.map((e) => [e.kind, e.reason]), [["cancelled", "level-lost"]]);
}

test("an ml.sh call of a cell dispatched before the loss, still attached at it, does not run on as a task", T, async () => {
    const { clock, host, run, call } = await attachedChild(1000);
    try {
        clock.step();
        await dropLevel(run.bg);
        await until(async () => (await pyRow(run)).status === "cancelled");
        await assertChildStopped(run, host, call);
    } finally { await end(run); }
});

test("an ml.sh call from a cancelled cell that starts after the loss is refused: nothing reaches the host", T, async () => {
    const clock = stepClock();
    const host = openHost();
    const run = await levelRun({ clock, host });
    try {
        await until(() => !run.turnLive());
        clock.step();
        await dropLevel(run.bg);
        await until(async () => (await pyRow(run)).status === "cancelled");
        const out = await shChild(run, 30);
        assert.equal(out.error?.code, "Denied", JSON.stringify(out));
        assert.match(out.error.message, /the run is not running here/);
        await sleep(200);
        assert.equal(hostCount(host, "spawn") + hostCount(host, "start"), 0, "nothing reached the host");
        assert.equal(await childRow(run), undefined, "and no task");
    } finally { await end(run); }
});

test("the person begins a new turn before the attached ml.sh call would detach: it is still stopped", T, async () => {
    const { clock, host, run, call } = await attachedChild(2500);
    try {
        clock.step();
        await dropLevel(run.bg);
        await until(async () => (await pyRow(run)).status === "cancelled");
        clock.step();
        await followUp(run);
        await assertChildStopped(run, host, call);
    } finally { await end(run); }
});

test("a loss at the very time the call was dispatched stops it", T, async () => {
    const { host, run, call } = await attachedChild(1000);   // the clock never moves: the stamp and the loss are one time
    try {
        await dropLevel(run.bg);
        await until(async () => (await pyRow(run)).status === "cancelled");
        await assertChildStopped(run, host, call);
    } finally { await end(run); }
});

// The run here was built by the worker, as one handed to it is, and holds a site's start approval.
for (const back of [false, true]) {
    test(back ? "the level lost and given back: a new call detaches and runs, with no clearing step" : "a worker-held run whose site lost the level: a python cell of the person's later turn detaches and keeps running", T, async () => {
        const cell = { name: "python_exec", args: { code: "await long_job()", expect_ms: 30 } };
        const script = [cell];
        const clock = stepClock();
        const run = await levelRun({ script, everyCell: true, clock });
        try {
            await until(() => !run.turnLive());
            const firstId = (await pyRow(run)).id;
            clock.step();
            await dropLevel(run.bg);
            await until(async () => (await pyRow(run)).status === "cancelled");
            run.releaseFirst();   // the interrupted cell answers, which frees the run's Python
            await sleep(100);
            if (back) await run.bg.send({ type: "SITE_ACCESS", payload: { edit: { op: "agents", origin: ORIGIN, level: "always" } } }, { ...EXT });
            clock.step();
            script.push(cell, cell);   // the model's third call is the cell again, then "done"
            await followUp(run);
            const second = async () => (await rowsOf(run)).find((x) => x.kind === "python" && x.id !== firstId);
            await until(second);
            await sleep(200);
            assert.equal((await second()).status, "running", "the new task runs");
            assert.equal(cancelsSent(run), 1, "only the first cell was cancelled");
        } finally { await end(run); }
    });
}

// The same for a cell the sandbox runs INSIDE the read-only dialect: it is tried before the gate, with no card.
const INSIDE = (ms) => ({ name: "python_exec", args: { code: "await long_job()", expect_ms: ms } });
for (const queued of [false, true]) {
    test(`the level lost: a cell inside the dialect, of the person's later turn, ${queued ? "queues behind the cancelled one and is not stopped" : "detaches and keeps running"}, and its row names its step`, T, async () => {
        const script = [INSIDE(30)], clock = stepClock();
        const run = await levelRun({ script, everyCell: true, clock, inside: true });
        try {
            await until(() => !run.turnLive());
            const firstId = (await pyRow(run)).id;
            assert.equal(run.bg.pyInsideRuns.filter((m) => m.code !== "pass").length, 1, "control: it ran inside");
            assert.equal(run.bg.pyRuns.filter((m) => m.type === "PY_RUN").length, 0, "control: no cell ran outside");
            clock.step();
            await dropLevel(run.bg);
            await until(async () => (await pyRow(run)).status === "cancelled");
            if (!queued) run.releaseFirst();   // the interrupted cell answers, which frees the run's Python
            await sleep(100);
            clock.step();
            script.push(INSIDE(30), INSIDE(30));
            // A cell waits 15 s for the run's Python before it is a task: that one timer is cut short.
            const real = run.bg.context.setTimeout;
            run.bg.context.setTimeout = (f, ms, ...a) => real(f, ms === 15_000 ? 100 : ms, ...a);
            await followUp(run);
            const second = async () => (await rowsOf(run)).find((x) => x.kind === "python" && x.id !== firstId);
            await until(second);
            await sleep(200);
            const row = await second();
            assert.equal(row.status, "running", JSON.stringify(row));
            assert.equal(row.queuedBehind, queued ? firstId : undefined, "control: queued or not");
            assert.equal(cancelsSent(run), 1, "only the first cell was cancelled");
            const seqs = run.events.filter((e) => e.kind === "agent-step" && e.tool === "python_exec").map((e) => e.seq);
            assert.equal(row.owner.step, seqs.at(-1), "the step it was detached from");
            assert.ok(row.owner.step > seqs[0], "control: not the first turn's step");
        } finally { await end(run); }
    });
}

test("the level lost while a cell inside the dialect is attached: it is interrupted and leaves no task", T, async () => {
    const run = await levelRun({ dropBefore: true, inside: true });
    try {
        await until(() => cancelsSent(run) > 0);
        await sleep(200);   // past the lease: nothing detaches
        assert.equal(run.bg.pyInsideRuns.filter((m) => m.code !== "pass").length, 1, "control: it ran inside");
        run.release();
        await until(() => !run.turnLive());
        await sleep(100);
        assert.equal((await rowsOf(run)).length, 0, "no task row");
    } finally { await end(run); }
});

test("a loss that lands before a cell inside the dialect is handed on: the cell is not sent and leaves no task", T, async () => {
    let fired = false, resumed = false;
    const run = await levelRun({
        stopped: () => resumed,
        // The first cell waits for the sandbox to say it can judge the dialect: the loss lands in that wait.
        inside: async (bg) => {
            fired = true;
            await dropLevel(bg);
            await until(() => !bg.context.__mlRunStateForTest().controllers.length);
            resumed = true;
        },
    });
    try {
        assert.ok(fired && resumed, "control: the loss landed there, and the held probe went on");
        await sleep(200);
        assert.equal(run.bg.pyInsideRuns.filter((m) => m.code === "pass").length, 1, "control: the cell was being tried inside");
        assert.equal(run.bg.pyInsideRuns.filter((m) => m.code !== "pass").length, 0, "no cell was sent");
        assert.equal(run.bg.pyRuns.filter((m) => m.type === "PY_RUN").length, 0, "none ran outside either");
        assert.equal((await rowsOf(run)).length, 0, "no task");
    } finally { await end(run); }
});

test("a loss that lands while the turn's call waits to be dispatched: the call neither runs nor becomes a task", T, async () => {
    let fired = false, resumed = false;
    const run = await levelRun({
        config: { autoApprovePython: false }, stopped: () => resumed,
        beforeModel: (n, bg) => {
            if (n !== 0) return;
            // The last read of the approval, after the person allowed the cell and before the loop hands it on.
            stopAt(bg.context.chrome.storage.session, "get", (stack) => stack.includes("pythonRunBridged"), async () => {
                fired = true;
                await dropLevel(bg);
                await until(() => !bg.sessionStore.ml_start_approved?.[APPROVED_RUN_ID] || bg.sessionStore.ml_start_approved[APPROVED_RUN_ID].scope === "always");
                await sleep(50);
                resumed = true;
            });
        },
    });
    try {
        assert.ok(fired && resumed, "control: the loss landed there, and the held read went on");
        await sleep(200);
        assert.equal(run.bg.pyRuns.filter((m) => m.type === "PY_RUN").length, 0, "no cell was sent");
        assert.equal((await rowsOf(run)).length, 0, "no task");
    } finally { await end(run); }
});

// --- a stopped turn's call does not start ---
// The person's Stop lands during an await between the call's dispatch and its start. The Stop is not waited for: its
// answer may wait for the very call that is held, so the held call goes on after a moment, and each row asserts it did.
const STOP_LANDS_MS = 150;

/**
 * Run `stop` as the first call of `obj[key]` that `matches` begins, and let that call go on once it is done.
 * @param matches given the caller's stack and the call's arguments
 */
function stopAt(obj, key, matches, stop) {
    const real = obj[key];
    let hit = false;
    obj[key] = (...args) => {
        if (hit || !matches(String(new Error().stack), args)) return real.apply(obj, args);
        hit = true;
        return stop().then(() => real.apply(obj, args));
    };
}
/**
 * A person's run whose model makes one call.
 * @param call the model's call
 * @param o `hook(bg, stop)`: place the Stop before the model's first answer; `cell`, `config`, and `wire` (more `wireRun` options)
 * @returns the run and whether the Stop was sent
 */
async function stoppedRun(call, o) {
    let bg, hash, sent = false;
    let resumed = false;
    const stop = async () => { sent = true; void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, { ...EXT }); await sleep(STOP_LANDS_MS); resumed = true; };
    const r = await wireRun(o.cell ? (wire, b) => o.cell(wire, b) : async () => {}, {
        stopped: () => resumed,
        calls: [call], openTabs: [SITE], local: LISTS(), configExtra: { ...ON, ...(o.config ?? {}) }, bodies: { [OTHER]: "{}" },
        onEvent: (e) => { hash ??= e?.id; },
        beforeModel: (n, b) => { if (n === 0) { bg = b; o.hook?.(b, stop); } },
        ...(o.wire?.(stop) ?? {}),
    });
    await sleep(400);
    return { ...r, sent: () => sent && resumed };
}
const noTask = async (run) => assert.equal((await rowsOf(run)).length, 0, "and no task");

test("Stop between a python_exec call's dispatch and its send: no PY_RUN is sent", T, async () => {
    const run = await stoppedRun({ name: "python_exec", args: { code: "print(1)", expect_ms: 30 } }, {
        hook: (bg, stop) => stopAt(bg.context.chrome.storage.session, "get", (stack) => stack.includes("untrusted"), stop),
    });
    try {
        assert.ok(run.sent(), "control: the Stop landed there");
        assert.equal(run.bg.pyRuns.filter((m) => m.type === "PY_RUN").length, 0, "no cell was sent");
        await noTask(run);
    } finally { await run.bg.context.__mlCancelAllRunsForTest(); }
});

/** A wait of at most `n` turns of the event loop, which throws with `why`. */
const bounded = (p, why, n = 2000) => Promise.race([p, (async () => { for (let i = 0; i < n; i++) await sleep(1); throw new Error(why); })()]);

/**
 * A run whose model makes one exec call, held at the last command before its script (the isolated world's making). No timer
 * decides an order: the lease's own timer is taken out of the worker and fired by the row.
 * @param order `attached`, the lease never runs out; `task`, it runs out at the hold and the hold goes on once the tab's
 *   debugger is armed, which the detach does; `late`, it runs out after `act` and before the hold ends
 * @param stop when the Stop is sent: a count of microtasks after the hold ends, `held` (inside the hold, which ends once its abort landed),
 *   `sent` (in the step the script is sent), or null for none
 * @param act what the row does inside the hold, given `{ bg, hash }`
 * @param answer what the script's evaluate answers (default nothing)
 * @returns the run, with `seen`: the scripts sent, how many had been sent when the Stop's abort landed (null: none did)
 */
async function heldExec(order, stop = null, act, answer) {
    const LEASE = 7_777;
    const seen = { scripts: [], atAbort: null, held: false };
    const abort = AbortController.prototype.abort;
    let bg, hash, landed, go, armed, lease, clock, realNow, realTimeout;
    const abortLands = new Promise((r) => { landed = r; });
    const arm = new Promise((r) => { armed = r; });
    let ended;
    const holdEnds = new Promise((r) => { ended = r; });
    // The exec takes its binding away as the last thing it does, whether or not it sent a script: from then on it sends none.
    let left; const over = new Promise((r) => { left = r; });
    // The model's next answer, which would end the turn, waits until the Stop has landed or the script was sent.
    const placed = new Promise((r) => { go = r; });
    const send = () => {
        AbortController.prototype.abort = function (...a) { abort.apply(this, a); if (seen.atAbort === null) { seen.atAbort = seen.scripts.length; landed(); go(); } };
        void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, { ...EXT });
    };
    const runOut = () => { assert.ok(lease, "the lease set its timer"); const now = realNow; clock.now = () => now() + LEASE; const f = lease; lease = undefined; f(); };
    try {
        const run = await wireRun(async () => {}, {
            stopped: () => seen.atAbort !== null,
            calls: [{ name: "exec", args: { js: "return await ml.sh.run([\"ls\"])", expect_ms: LEASE } }],
            openTabs: [SITE], local: LISTS(), configExtra: { ...ON, autoApproveReadonly: false }, bodies: { [OTHER]: "{}" },
            onEvent: (e) => { hash ??= e?.id; },
            beforeModel: async (n, b) => {
                if (!bg) {
                    bg = b;
                    clock = vm.runInContext("Date", b.context); realNow = clock.now; realTimeout = b.context.setTimeout;
                    b.context.setTimeout = (f, ms, ...a) => { if (ms > LEASE - 200 && ms <= LEASE) { lease = f; return 0; } return realTimeout(f, ms, ...a); };
                }
                if (n > 0) await placed;
            },
            onDebuggerCommand: (method, params) => {
                if (method === "Runtime.evaluate" && String(params?.expression ?? "").includes("__mlIsoStarted")) { seen.scripts.push(params); if (stop === "sent") send(); else if (stop === null) go(); return answer; }
                if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "frame-1" } } };
                if (method === "Debugger.setBreakpointsActive") armed();
                if (method === "Runtime.removeBinding" && seen.held && String(params?.name).startsWith("__mlIso")) left();
                if (method !== "Page.createIsolatedWorld") return undefined;
                return (async () => {
                    seen.held = true;
                    if (order === "task") { runOut(); await bounded(arm, "the call never became a task"); }
                    if (stop === "held") { send(); await bounded(abortLands, "the Stop's abort never landed"); }
                    await act?.({ bg, hash });
                    if (order === "late") { runOut(); for (let i = 0; i < 50; i++) await sleep(0); }
                    if (typeof stop === "number") void (async () => { for (let i = 0; i < stop; i++) await Promise.resolve(); send(); })();
                    ended();
                    return { executionContextId: 11 };
                })();
            },
        });
        assert.ok(seen.held, "the call never reached the making of its isolated world");
        if (stop !== null) await bounded(abortLands, "the Stop's abort never landed");
        else await bounded(act ? holdEnds : placed, act ? "the hold never ended" : "the script was never sent");
        go();
        await bounded(over, "the exec call never ended");
        await sleep(100);   // what its end sets off: the task's row, and a send to the page if there were one
        return Object.assign(run, { seen });
    } finally { AbortController.prototype.abort = abort; if (bg) { clock.now = realNow; bg.context.setTimeout = realTimeout; } }
}
const execToPage = (run) => run.bg.tabMessages.filter((a) => a[1]?.type === "RUN_TOOL_IN_PAGE" && a[1].payload?.name === "exec" && !a[1].payload.precheck && !a[1].payload.renderOnly && !a[1].payload.geometry).length;
const execRow = async (run) => (await rowsOf(run)).find((x) => x.kind === "exec");

for (const order of ["attached", "task"]) {
    const what = order === "task" ? "the call a task by then" : "the call still attached";
    for (const stop of ["held", 0, 1, 2, 4, 8]) test(`Stop between an exec call's dispatch and its script, ${what}: nothing is sent to the tab (${stop === "held" ? "inside the hold" : `${stop} microtasks on`})`, T, async () => {
        const run = await heldExec(order, stop);
        try {
            assert.equal(run.seen.atAbort, 0, "control: the Stop landed before any script");
            assert.equal(run.seen.scripts.length, 0, "the script was not evaluated");
            assert.equal(execToPage(run), 0, "nor sent to the page");
            if (order === "attached") await noTask(run);
            else {
                assert.ok(await execRow(run), "control: the call was a task");
                await bounded(until(async () => (await execRow(run)).status !== "running"), "the stopped task never ended");
                assert.equal((await execRow(run)).status, "cancelled", "and its row says it was stopped");
            }
        } finally { await run.bg.context.__mlCancelAllRunsForTest(); }
    });

    test(`control: with no Stop, the held exec call's script is sent once, ${what}`, T, async () => {
        const run = await heldExec(order);
        try { assert.equal(run.seen.scripts.length, 1); assert.equal(!!(await execRow(run)), order === "task"); } finally { await run.bg.context.__mlCancelAllRunsForTest(); }
    });

    test(`a Stop in the step an exec call's script is sent takes nothing back and sends nothing twice, ${what}`, T, async () => {
        const run = await heldExec(order, "sent");
        try { assert.equal(run.seen.atAbort, 1); assert.equal(run.seen.scripts.length, 1); assert.equal(execToPage(run), 0); } finally { await run.bg.context.__mlCancelAllRunsForTest(); }
    });
}

test("a script that returned in the step the Stop of its turn landed is recorded done, not cancelled", T, async () => {
    const run = await heldExec("task", "sent", undefined, { result: { value: { __mlWrapped: true, v: "the answer", logs: [] } } });
    try {
        await bounded(until(async () => (await execRow(run)).status !== "running"), "the task never ended");
        assert.equal(run.seen.atAbort, 1);
        assert.equal((await execRow(run)).status, "done");
    } finally { await run.bg.context.__mlCancelAllRunsForTest(); }
});

test("a Stop before an exec call's lease runs out: the lease makes no task of it and its script is not sent", T, async () => {
    const run = await heldExec("late", "held");
    try { assert.equal(run.seen.atAbort, 0); assert.equal(run.seen.scripts.length, 0); assert.equal(execToPage(run), 0); await noTask(run); } finally { await run.bg.context.__mlCancelAllRunsForTest(); }
});

test("control: with no Stop, that lease running out makes it a task and its script is sent once", T, async () => {
    const run = await heldExec("late");
    try { assert.equal(run.seen.scripts.length, 1); assert.ok(await execRow(run)); } finally { await run.bg.context.__mlCancelAllRunsForTest(); }
});

test("an exec task the person cancels before its script is sent sends none, with no Stop of its turn", T, async () => {
    const run = await heldExec("task", null, async ({ bg, hash }) => {
        const row = async () => (await bg.send({ type: "TASK_LIST" }, { ...EXT })).data.rows.find((x) => x.owner.run === hash && x.kind === "exec");
        await bounded(until(async () => !!(await row())), "the call never became a task");
        await bg.send({ type: "TASK_CANCEL", payload: { session: `local:${hash}`, run: hash, id: (await row()).id } }, { ...EXT });
        await bounded(until(async () => (await row()).status !== "running"), "the cancelled task never ended");
    });
    try { assert.equal(run.seen.atAbort, null, "control: no Stop"); assert.equal(run.seen.scripts.length, 0); assert.equal(execToPage(run), 0); } finally { await run.bg.context.__mlCancelAllRunsForTest(); }
});

test("Stop between an exec call's dispatch and its lease, while its route is decided: nothing is sent to the tab", T, async () => {
    const debuggerCalls = [];
    const run = await stoppedRun({ name: "exec", args: { js: "return await ml.sh.run([\"ls\"])", expect_ms: 30 } }, {
        config: { autoApproveReadonly: false },
        hook: (bg, stop) => stopAt(bg.context.chrome.tabs, "get", (stack) => stack.includes("execRoute") && stack.includes("againIfHandedOver"), stop),
        wire: () => ({ onDebuggerCommand: (method) => { debuggerCalls.push(method); return undefined; } }),
    });
    try {
        assert.ok(run.sent(), "control: the Stop landed there");
        assert.deepEqual(debuggerCalls, [], "nothing was sent through the debugger");
        assert.equal(run.bg.tabMessages.filter((a) => a[1]?.type === "RUN_TOOL_IN_PAGE" && a[1].payload?.name === "exec" && !a[1].payload.precheck && !a[1].payload.renderOnly && !a[1].payload.geometry).length, 0, "nor to the page");
        await noTask(run);
    } finally { await run.bg.context.__mlCancelAllRunsForTest(); }
});

test("Stop between a fetch_url call's dispatch and its request: no request leaves", T, async () => {
    const run = await stoppedRun({ name: "fetch_url", args: { url: OTHER, expect_ms: 30 } }, {
        hook: (bg, stop) => stopAt(bg.context.chrome.storage.sync, "get", (stack) => stack.includes("runLocalTool") && stack.includes("cutSnapshot"), stop),
        wire: () => ({ local: { ...LISTS(), ml_policies_global: [ALLOW_OTHER] } }),
    });
    try {
        assert.ok(run.sent(), "control: the Stop landed there");
        assert.equal(fetches(run), 0, "no request left");
        await noTask(run);
    } finally { await run.bg.context.__mlCancelAllRunsForTest(); }
});

// `nth`: which spawn the Stop lands on. The first reads the facts the call is judged by; the second, made for a program no
// manifest describes, reads its operands after the person's Allow and right before the start.
for (const [when, nth] of [["while the program's facts are read", 1], ["while its operands are read, after the person's Allow", 2]]) {
    test(`Stop ${when}: no start is sent to the host`, T, async () => {
        const host = openHost();
        const inner = host.onNative;
        const asked = [];
        let spawns = 0;
        const run = await stoppedRun({ name: "python_exec", args: { code: "await ml.sh.run(['mytool', 'a.txt'])" } }, {
            cell: async (wire, bg) => { await wireCall(bg, wire, "sh.run", [["mytool", "a.txt"]]); },
            wire: (stop) => ({
                onNative: (name, e) => {
                    const recv = inner(name, e);
                    return recv && ((m) => { if (m.call === "spawn" && ++spawns === nth) return void stop().then(() => recv(m)); recv(m); });
                },
                onStep: async (bg, ev) => {
                    for (const a of ev.asks ?? []) if (a.state === "pending" && !asked.includes(a.id)) { asked.push(a.id); void bg.send({ type: "SET_APPROVAL", payload: { runId: ev.id, seq: ev.seq, ask: a.id, decision: true } }, { ...EXT }); }
                },
            }),
        });
        try {
            assert.ok(run.sent(), "control: the Stop landed there");
            assert.equal(asked.length, nth === 1 ? 0 : 1, "control: before or after the person's Allow");
            assert.equal(hostCount(host, "start"), 0, "nothing was started");
        } finally { await run.bg.context.__mlCancelAllRunsForTest(); }
    });
}

// --- a person's Stop and what the cell's code is still served ---
// An attached cell of a stopped turn is being interrupted: its wire serves nothing. A detached cell is its task's and runs
// on, so it is served as before.

/** A person's run whose python cell stays attached (its lease far off), with a policy that allows every other.example fetch. */
const attachedCell = () => levelRun({ attached: true, person: true, local: { ml_policies_global: [ALLOW_OTHER] }, script: [{ name: "python_exec", args: { code: "await long_job()", expect_ms: 100000 } }] });
const stopRun = (run) => void run.bg.send({ type: "CANCEL_RUN", payload: { runId: run.hash } }, { ...EXT });

test("a person's Stop while a python cell is attached: a policy-allowed ml.fetch and a read from that cell, sent before it answers its interrupt, are refused", T, async () => {
    const run = await attachedCell();
    try {
        const before = await wireCall(run.bg, run.first, "fetch", [`${OTHER}?n=1`]);
        assert.equal(before.error, undefined, `control: served while the turn is live ${JSON.stringify(before).slice(0, 200)}`);
        assert.equal((await wireCall(run.bg, run.first, "range", [2])).error, undefined, "control: and a read");
        stopRun(run);
        await until(() => cancelsSent(run) > 0);
        assert.ok(run.turnLive(), "control: the cell has not answered its interrupt");
        const fetched = await wireCall(run.bg, run.first, "fetch", [`${OTHER}?n=2`]);
        assert.equal(fetched.error?.code, "Denied", JSON.stringify(fetched).slice(0, 200));
        assert.match(fetched.error.message, /this call/, "refused as it arrived");
        const read = await wireCall(run.bg, run.first, "range", [2]);
        assert.equal(read.error?.code, "Denied", JSON.stringify(read).slice(0, 200));
        await sleep(100);
        assert.equal(fetches(run, `${OTHER}?n=2`), 0, "it reached no network");
        assert.equal((await rowsOf(run)).length, 0, "and no task");
    } finally { await end(run); }
});

test("a Stop that lands between a policy-allowed ml.fetch's arrival and its request: no request leaves", T, async () => {
    const run = await attachedCell();
    let resumed = false;
    try {
        // The settings read the wire makes after it took the call, before the member runs.
        stopAt(run.bg.context.chrome.storage.sync, "get", (stack) => stack.includes("onMlCall"), async () => { stopRun(run); await sleep(150); resumed = true; });
        const out = await wireCall(run.bg, run.first, "fetch", [`${OTHER}?n=3`]);
        assert.ok(resumed, "control: the Stop landed there, and the held read went on");
        assert.equal(out.error?.code, "Denied", JSON.stringify(out).slice(0, 200));
        assert.match(out.error.message, /ml\.fetch\(/, "control: it had passed the arrival check, and was refused at its request");
        assert.equal(fetches(run, `${OTHER}?n=3`), 0, "no request left");
    } finally { await end(run); }
});

test("after a person's Stop a detached cell still has a policy-allowed ml.fetch and a read served", T, async () => {
    const run = await levelRun({ person: true, hold: true, local: { ml_policies_global: [ALLOW_OTHER] } });
    try {
        await until(async () => (await pyRow(run))?.status === "running");
        assert.ok(run.turnLive(), "control: the turn is live");
        stopRun(run);
        run.releaseTurn();
        await until(() => !run.turnLive());
        const out = await wireCall(run.bg, run.first, "fetch", [`${OTHER}?n=4`]);
        assert.equal(out.error, undefined, JSON.stringify(out).slice(0, 200));
        assert.equal(fetches(run, `${OTHER}?n=4`), 1, "the request was made");
        assert.equal((await wireCall(run.bg, run.first, "range", [2])).error, undefined);
        assert.equal((await pyRow(run)).status, "running", "and the task runs on");
    } finally { await end(run); }
});

/**
 * The worker after an eviction: the first one's storage, nothing in memory, the cell running on in the sandbox.
 * @param run the first worker's run
 * @param idb the database both keep the session in
 * @param lists site lists that changed while no worker ran, put over the stored ones
 * @param session the session storage it finds: the first worker's, unless a fixture says otherwise
 * @param o `ended`: the sandbox no longer runs the cell; `sessionFails`: which reads of the session storage fail (tests/helpers.js); `midTurn`: the run's snapshot is there, as when the worker died before its turn had ended
 * @returns the worker, its stored python row, and the model calls it has made
 */
function nextWorker(run, idb, lists = {}, session = structuredClone(run.bg.sessionStore), { ended = false, sessionFails = {}, midTurn = false } = {}) {
    const local = { ...structuredClone(run.bg.localStore), ...lists };
    if (!midTurn) for (const k of Object.keys(local)) if (k.startsWith("ml_bgrun_")) delete local[k];
    let turns = 0;
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApprovePython: true, cdp: true, ...ON },
        siteGate: true, siteAgents: null, openTabs: [SITE], indexedDB: idb, local, session,
        sessionFails, onPyTail: () => (ended ? undefined : { running: true, text: "" }),
        onFetch: async (c) => {
            if (/\/(api|v1)\/models$/.test(c.url)) return jsonResponse({ data: [{ id: "default-model" }] });
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            turns++;
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => (msg.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : msg.type === "RUN_TOOL_IN_PAGE" ? { result: "" } : undefined),
    });
    const rowOf = () => (bg.sessionStore[`ml_tasks:${run.hash}`] ?? []).find((t) => t.tool === "python_exec");
    return { bg, rowOf, turns: () => turns };
}

// --- (b) a lost level after a worker restart, between turns ---
// The new worker holds nothing in memory: the task row and its waiting ask are read back from storage.

test("a lost agent level after a worker restart, between turns, still ends the task and the stored waiting ask: it is never left answerable", T, async () => {
    const idb = new IDBFactory();
    const run = await levelRun({ idb });
    let bg2;
    try {
        await until(() => !run.turnLive());
        const { ask } = await askFromCell(run);
        await until(() => (run.bg.sessionStore[`ml_tasks:${run.hash}`] ?? []).some((t) => t.askWaiting));
        await sleep(300);
        const next = nextWorker(run, idb);
        bg2 = next.bg;
        const rowOf = next.rowOf;
        const port = bg2.connect("ml-sessions", { url: EXT.url });
        port.send({ type: "sessions" });
        await until(() => port.messages.some((m) => m.type === "index" && JSON.stringify(m).includes(run.hash)));
        assert.ok(rowOf().askWaiting, "control: before the revoke the stored row holds a waiting ask");
        const r = await dropLevel(bg2);
        assert.ok(r.data, JSON.stringify(r));
        await until(() => !rowOf()?.askWaiting && rowOf()?.status === "cancelled", 5000);
        assert.equal(bg2.runtimeSent.filter((m) => m.type === "PY_CANCEL").length, 1, "the cell was cancelled once");
        const ended = (bg2.sessionStore.ml_run_log ?? []).filter((e) => e.kind === "task-ask" && e.detail?.ask === ask.id);
        assert.equal(ended.length, 1, `one record names the ask (${JSON.stringify(ended.map((e) => e.reason))})`);
        const ch = sessionChannel(bg2, run.hash);
        const answered = await ch.answer(ask, "approve");
        assert.notEqual(answered.data?.resolved, true, JSON.stringify(answered));
        void bg2.send({ type: "SET_APPROVAL", payload: { runId: run.hash, seq: ask.task.seq, ask: ask.id, decision: true } }, { ...EXT });
        await sleep(200);
        assert.equal(fetches(bg2 === undefined ? run : { bg: bg2 }), 0, "the allow ran nothing");
        assert.equal(next.turns(), 0, "no turn started");
        assert.equal((bg2.sessionStore.ml_run_log ?? []).filter((e) => e.subsystem === "task" && e.kind === "cancelled" && e.reason === "level-lost").length, 1, "one level-lost record");
    } finally { await end(run); await bg2?.context.__mlCancelAllRunsForTest(); }
});

// --- (c) after window.ml is lost, nothing the site's tab sends reaches the task or its ask ---
// tests/redteam-agent-level-2.test.mjs "a card answered Allow after the site's agent level was revoked starts nothing" is
// about a START card; tests/redteam-moved-asks.test.mjs covers a page sender's SET_APPROVAL on a moved ask while the site is
// approved. No row had the site's tab sending after the site lost `use`, so this one does.

for (const kind of ["TASK_CANCEL", "CANCEL_RUN", "RESUME_RUN"]) {
    test(`after window.ml is lost, ${kind} from the site's tab reaches neither the run's task nor its waiting ask`, T, async () => {
        const { run, call, ask } = await waitingRun();
        try {
            await dropUse(run.bg);
            await sleep(300);
            const row = await pyRow(run);
            const m = {
                TASK_CANCEL: { type: "TASK_CANCEL", payload: { session: `local:${run.hash}`, run: run.hash, id: row.id } },
                CANCEL_RUN: { type: "CANCEL_RUN", payload: { runId: run.hash } },
                RESUME_RUN: { type: "RESUME_RUN", payload: { runId: run.hash, task: "mine" } },
            }[kind];
            const answer = plain(await Promise.race([run.bg.send(m, { ...PAGE }), sleep(300).then(() => "no answer")]));
            await sleep(300);
            assert.ok(!answer?.data || answer.data.resolved === false || answer.data.ok === false, `answered with data: ${JSON.stringify(answer)}`);
            await assertUntouched(run, ask, `after the site's tab sent ${kind} (${JSON.stringify(answer)})`);
            assert.equal(run.turnLive(), false, "no turn started");
            // the person's own answer still works: nothing the page sent consumed the ask
            const res = await sessionChannel(run.bg, run.hash).answer(ask, "approve");
            assert.equal(res.data?.resolved, true, JSON.stringify(res));
            assert.equal((await call).error, undefined);
        } finally { await end(run); }
    });
}

// --- (d) a call raised from the task after a level drop does not run ---
// The cancelled cell's wire serves nothing: what needs a card is refused with no card, and what a policy would allow does not
// run either.

const ALLOW_OTHER = { id: "p-allow-other", scope: "global", consumer: "fetch", effect: "allow", source: "(c) => c.kind === \"fetch\" && c.url.startsWith(\"https://other.example/\")", label: "other.example reads", origin: "person", created: 1760000000000 };

for (const when of ["during a turn", "between turns"]) {
    test(`${when}: after the agent level is lost, a call from the cancelled task that would need a card is refused and raises none`, T, async () => {
        const mid = when === "during a turn";
        const run = await levelRun({ hold: mid });
        try {
            if (!mid) await until(() => !run.turnLive());
            await dropLevel(run.bg);
            await until(async () => (await pyRow(run)).status === "cancelled");
            const after = await wireCall(run.bg, run.first, "fetch", [`${OTHER}?n=2`]);
            assert.equal(after.error?.code, "Denied", JSON.stringify(after));
            await sleep(100);
            assert.equal(fetches(run, `${OTHER}?n=2`), 0, "it never ran");
            assert.deepEqual(pendingTaskAsks(run), [], "and raised no card");
        } finally { await end(run); }
    });

    test(`${when}: after the agent level is lost, a call from the cancelled task that a policy would allow does not run`, T, async () => {
        const mid = when === "during a turn";
        const run = await levelRun({ hold: mid, local: { ml_policies_global: [ALLOW_OTHER] } });
        try {
            if (!mid) await until(() => !run.turnLive());
            const ok = await wireCall(run.bg, run.first, "fetch", [`${OTHER}?n=1`]);
            assert.equal(ok.error, undefined, `control: the policy allows the call before the revoke (${JSON.stringify(ok)})`);
            assert.equal(fetches(run, `${OTHER}?n=1`), 1, "control: it ran");
            assert.deepEqual(pendingTaskAsks(run), [], "control: with no card");
            await dropLevel(run.bg);
            await until(async () => (await pyRow(run)).status === "cancelled");
            const after = await wireCall(run.bg, run.first, "fetch", [`${OTHER}?n=2`]);
            assert.equal(after.error?.code, "Denied", JSON.stringify(after).slice(0, 160));
            await sleep(100);
            assert.equal(fetches(run, `${OTHER}?n=2`), 0, "it never ran");
        } finally { await end(run); }
    });
}

// --- a worker that starts after the level was lost ---
// The run's stored start approval names its site: a worker reads it as it starts. An approval dropped for a lost level
// stays stored, at the scope "always", until the run's tasks have ended.

/** A site-started run between turns with its python cell detached, kept in a database a second worker can read. */
async function keptRun() {
    const idb = new IDBFactory();
    const run = await levelRun({ idb });
    await until(() => !run.turnLive());
    await until(() => (run.bg.sessionStore[`ml_tasks:${run.hash}`] ?? []).some((t) => t.tool === "python_exec" && t.status === "running"));
    return { run, idb };
}
const storedSite = (bg) => bg.sessionStore.ml_run_sites?.[APPROVED_RUN_ID];
const storedApproval = (bg) => bg.sessionStore.ml_start_approved?.[APPROVED_RUN_ID];
const cancelsOf = (bg) => bg.runtimeSent.filter((m) => m.type === "PY_CANCEL").length;
const levelRecords = (run, bg) => runLog({ bg, hash: run.hash }, (e) => e.subsystem === "task" && e.kind === "cancelled" && e.reason === "level-lost");
/** The new worker has ended the stored task for the lost level: once, parked, with no turn started. */
async function assertEndedByNext(run, next) {
    await until(() => next.rowOf()?.status === "cancelled");
    await until(async () => (await levelRecords(run, next.bg)).length > 0);
    await sleep(300);
    assert.equal(cancelsOf(next.bg), 1, "one PY_CANCEL");
    assert.equal((await levelRecords(run, next.bg)).length, 1, "one level-lost record");
    assert.equal(next.rowOf().text, LEVEL_LOST);
    assert.equal(next.rowOf().delivered, false, "parked for the person's next turn");
    assert.equal(next.turns(), 0, "no turn started");
}
/**
 * The person drops the level while the first worker's cancel of the cell is never answered, as when the worker dies there.
 * @returns `free`, which answers it, once the drop is stored
 */
async function dropWithCancelHeld(run) {
    let free;
    const gate = new Promise((r) => { free = r; });
    const real = run.bg.context.chrome.runtime.sendMessage;
    let reached = false;
    run.bg.context.chrome.runtime.sendMessage = async (m) => { if (m?.type === "PY_CANCEL") { reached = true; await gate; } return real(m); };
    await dropLevel(run.bg);
    await until(() => reached);
    await sleep(200);   // the drop's own write follows the cancel it started
    return free;
}

test("the level taken away while no worker ran: the next worker, asked nothing, ends the stored python task", T, async () => {
    const { run, idb } = await keptRun();
    let next;
    try {
        next = nextWorker(run, idb, { ml_site_agents: {} });
        await assertEndedByNext(run, next);
    } finally { await end(run); await next?.bg.context.__mlCancelAllRunsForTest(); }
});

test("a worker that dies during the cancel leaves the next one the approval, and that one cancels the task once", T, async () => {
    const { run, idb } = await keptRun();
    let next, free;
    try {
        free = await dropWithCancelHeld(run);
        assert.equal(storedApproval(run.bg)?.scope, "always", "the dropped approval is still stored");
        assert.equal((run.bg.sessionStore[`ml_tasks:${run.hash}`] ?? []).find((t) => t.tool === "python_exec")?.status, "running", "control: the stored row still runs");
        next = nextWorker(run, idb);
        await assertEndedByNext(run, next);
        // The first worker's cancel answers after all: with the task ended, its stored approval goes.
        free();
        await until(() => !storedApproval(run.bg));
    } finally { free?.(); await end(run); await next?.bg.context.__mlCancelAllRunsForTest(); }
});

test("the approval a dead worker left, read by a worker whose site is at \"ask\", lets no turn through without a start card", T, async () => {
    const { run, idb } = await keptRun();
    let next, free;
    try {
        free = await dropWithCancelHeld(run);
        // The harness's run is one the worker built, which a page may not drive at all. So the next worker finds only what
        // the gate reads of a page's turn: the browser session's mark and the dropped approval.
        const { ml_start_approved, ml_sessions_browser_seen, ml_browser_token } = structuredClone(run.bg.sessionStore);
        next = nextWorker(run, idb, { ml_site_agents: { [ORIGIN]: "ask" }, ml_handed_to_worker: [] },
            { ml_start_approved, ...(ml_sessions_browser_seen ? { ml_sessions_browser_seen } : {}), ...(ml_browser_token ? { ml_browser_token } : {}) });
        const cards = () => next.bg.tabMessages.flatMap((a) => a).map((m) => m?.event).filter((e) => e?.kind === "agent-start-ask").map((e) => e.ask);
        let answer;
        // A card of kind "start" is the one an approval that was never shown gets; one that was shown would be asked about a "change".
        const payload = { runId: run.hash, task: "mine", systemPrompt: "S", tools: [], model: "default-model", think: null, maxSteps: 8, surface: "off", autoApprovePython: false, autoApproveReadonly: false };
        void next.bg.send({ type: "START_RUN", payload }, { ...PAGE }).then((r) => { answer = plain(r); });
        await until(() => cards().length > 0 || answer !== undefined || next.turns() > 0);
        await sleep(100);
        assert.deepEqual(cards().map((c) => c.kind), ["start"], `a start card is raised (${JSON.stringify(answer)})`);
        assert.equal(next.turns(), 0, "no model call was made");
    } finally { free?.(); await end(run); await next?.bg.context.__mlCancelAllRunsForTest(); }
});

test("a task already being stopped when the level goes is waited for: the dropped approval stays until its cancel answers", T, async () => {
    const { run } = await keptRun();
    let free;
    try {
        const gate = new Promise((r) => { free = r; });
        const real = run.bg.context.chrome.runtime.sendMessage;
        let reached = 0;
        run.bg.context.chrome.runtime.sendMessage = async (m) => { if (m?.type === "PY_CANCEL") { reached++; await gate; } return real(m); };
        const id = (await pyRow(run)).id;
        void run.bg.send({ type: "TASK_CANCEL", payload: { session: `local:${run.hash}`, run: run.hash, id } }, { ...EXT });
        await until(() => reached === 1);
        await dropLevel(run.bg);
        await sleep(300);
        assert.equal(storedApproval(run.bg)?.scope, "always", "the dropped approval is still stored");
        assert.equal(reached, 1, "no second cancel");
        free();
        await until(() => !storedApproval(run.bg));
    } finally { free?.(); await end(run); }
});

test("control: a site that still holds the level keeps its task running in the next worker", T, async () => {
    const { run, idb } = await keptRun();
    let next;
    try {
        next = nextWorker(run, idb);
        const listed = async () => ((await next.bg.send({ type: "TASK_LIST" }, { ...EXT })).data?.rows ?? []).find((x) => x.owner?.run === run.hash && x.kind === "python");
        await until(listed);
        await sleep(400);
        assert.equal((await listed()).status, "running");
        assert.equal(next.rowOf().status, "running");
        assert.equal(cancelsOf(next.bg), 0, "nothing was cancelled");
    } finally { await end(run); await next?.bg.context.__mlCancelAllRunsForTest(); }
});

// --- the tab the run was allowed on closed, then the site lost the level ---
// The approval goes with its tab. The run's site stays named (`ml_run_sites`) while the run has a turn, a task or an
// unread result, so the loss reaches the run as it would with the tab open.

/** Control for a kept site: a run with nothing left, its tab closed, has its site dropped within the rounds. */
async function assertSiteDropped(bg) {
    bg.closeTab(SITE.id);
    const n = await rounds(() => !storedApproval(bg) && !storedSite(bg));
    assert.ok(n < ROUNDS / 4, `control: with nothing left the site is dropped soon after the close (${n})`);
}

/** The person closes the tab the run was allowed on, and the worker has written what it keeps. */
async function closeSiteTab(run) {
    run.bg.closeTab(SITE.id);
    await until(() => !storedApproval(run.bg));
}

test("tab closed, then the agent level lost, between turns: the running task is cancelled and its waiting ask settled, with no turn started", T, async () => {
    const run = await levelRun();
    try {
        await until(() => !run.turnLive());
        const { call } = await askFromCell(run);
        const calls0 = run.asked.length;
        await closeSiteTab(run);
        assert.equal(storedSite(run.bg), ORIGIN, "the run's site is kept");
        assert.equal((await pyRow(run)).status, "running", "control: closing the tab ends no task");
        await dropLevel(run.bg);
        await until(async () => (await pyRow(run)).status !== "running");
        assert.equal((await pyRow(run)).status, "cancelled");
        assert.equal(cancelsSent(run), 1, "one PY_CANCEL");
        assert.equal(run.gates(), 0, "no ask is left to answer");
        assert.ok((await call).error, "the call the ask was for is refused");
        assert.equal(fetches(run), 0, "and never left");
        assert.equal((await levelRecords(run, run.bg)).length, 1);
        await until(() => !storedSite(run.bg));
        await sleep(200);
        assert.equal(run.asked.length, calls0, "no turn started");
    } finally { await end(run); }
});

test("tab closed during a turn, then the agent level lost: the turn ends with the no-level text and its task is cancelled", T, async () => {
    const run = await levelRun({ hold: true });
    try {
        assert.ok(run.turnLive(), "control: the turn is live");
        // With its tab gone, the turn's result reaches the session channel only.
        const port = run.bg.connect("ml-sessions", { url: EXT.url });
        port.send({ type: "sessions" });
        port.send({ type: "events", sub: 1, hash: run.hash });
        const result = () => port.messages.map((m) => (m.type === "stream" && m.message?.type === "event" ? m.message.event : null)).filter((e) => e?.kind === "agent-result").at(-1);
        await closeSiteTab(run);
        assert.ok(run.turnLive(), "control: closing the tab leaves the turn running");
        assert.equal(storedSite(run.bg), ORIGIN);
        await dropLevel(run.bg);
        await until(async () => (await pyRow(run)).status === "cancelled");
        run.releaseTurn();
        await until(() => !run.turnLive());
        await until(result);
        assert.equal(result().cancelled, true, JSON.stringify(result()));
        assert.equal(result().summary, CANCELLED_NO_LEVEL);
        await until(() => !storedSite(run.bg));
    } finally { await end(run); }
});

test("tab closed during a turn of a run with no task, then the agent level lost: the site is kept while the turn runs, and the turn ends with the no-level text", T, async () => {
    const idle = await levelRun({ script: [] });
    try {
        await until(() => !idle.turnLive());
        await assertSiteDropped(idle.bg);
    } finally { await end(idle); }
    let asked = false, answer;
    const held = new Promise((r) => { answer = r; });
    const run = await levelRun({ script: [], beforeModel: async () => { asked = true; await held; }, stopped: () => asked });
    try {
        assert.ok(run.turnLive(), "control: the turn is live");
        assert.equal((await rowsOf(run)).length, 0, "control: the run has no task");
        const port = run.bg.connect("ml-sessions", { url: EXT.url });
        port.send({ type: "sessions" });
        port.send({ type: "events", sub: 1, hash: run.hash });
        const result = () => port.messages.map((m) => (m.type === "stream" && m.message?.type === "event" ? m.message.event : null)).filter((e) => e?.kind === "agent-result").at(-1);
        await closeSiteTab(run);
        await rounds();   // a release after the close would have been written by now
        assert.ok(run.turnLive(), "control: closing the tab leaves the turn running");
        assert.equal(storedSite(run.bg), ORIGIN);
        await dropLevel(run.bg);
        answer();
        await until(() => !run.turnLive());
        await until(result);
        assert.equal(result().cancelled, true, JSON.stringify(result()));
        assert.equal(result().summary, CANCELLED_NO_LEVEL);
        await until(() => !storedSite(run.bg));
    } finally { answer(); await end(run); }
});

test("tab closed, then the level taken away while no worker ran: the next worker ends the stored task", T, async () => {
    const { run, idb } = await keptRun();
    let next;
    try {
        await closeSiteTab(run);
        next = nextWorker(run, idb, { ml_site_agents: {} });
        await assertEndedByNext(run, next);
        await until(() => !storedSite(next.bg));
    } finally { await end(run); await next?.bg.context.__mlCancelAllRunsForTest(); }
});

test("a tab close that starts the worker: the stored approval's site is kept, and a later loss of the level ends the task", T, async () => {
    const { run, idb } = await keptRun();
    let next;
    try {
        next = nextWorker(run, idb);
        next.bg.closeTab(SITE.id);   // before the new worker has read anything back
        await until(() => !storedApproval(next.bg));
        assert.equal(storedSite(next.bg), ORIGIN);
        await sleep(100);
        assert.equal(next.rowOf().status, "running", "control: the task runs");
        await dropLevel(next.bg);
        await assertEndedByNext(run, next);
    } finally { await end(run); await next?.bg.context.__mlCancelAllRunsForTest(); }
});

test("tab closed while the run's stored tasks cannot be read: the site is kept, and once they can a lost level ends the task", T, async () => {
    const idle = await keptRun();
    let other;
    try {
        const session = structuredClone(idle.run.bg.sessionStore);
        delete session[`ml_tasks:${idle.run.hash}`];
        other = nextWorker(idle.run, idle.idb, {}, session);
        await assertSiteDropped(other.bg);
    } finally { await end(idle.run); await other?.bg.context.__mlCancelAllRunsForTest(); }
    const { run, idb } = await keptRun();
    const key = `ml_tasks:${run.hash}`;
    let next, failed = 0;
    const sessionFails = { get: (keys) => [keys].flat().includes(key) && ++failed > 0 };
    try {
        next = nextWorker(run, idb, {}, undefined, { sessionFails });
        next.bg.closeTab(SITE.id);
        await until(() => !storedApproval(next.bg));
        await until(() => failed > 0);
        await rounds();   // a release after the close would have been written by now
        assert.equal(storedSite(next.bg), ORIGIN);
        sessionFails.get = undefined;
        await dropLevel(next.bg);
        await assertEndedByNext(run, next);
    } finally { await end(run); await next?.bg.context.__mlCancelAllRunsForTest(); }
});

test("tab closed, then window.ml lost altogether: the run's task keeps running, and its site is named no more", T, async () => {
    const run = await levelRun();
    try {
        await until(() => !run.turnLive());
        await closeSiteTab(run);
        assert.equal(storedSite(run.bg), ORIGIN);
        await dropUse(run.bg);
        await until(() => !storedSite(run.bg));
        await sleep(200);
        assert.equal((await pyRow(run)).status, "running", "the task is the person's");
        assert.equal(cancelsSent(run), 0);
        await dropLevel(run.bg);
        await sleep(200);
        assert.equal((await pyRow(run)).status, "running");
    } finally { await end(run); }
});

test("the run moved to another tab, then the tab it was allowed on closed: a lost level still ends its task", T, async () => {
    const run = await levelRun({ tabs: [SITE, { ...SITE, id: SITE.id + 1, url: "https://elsewhere.example/" }] });
    try {
        await until(() => !run.turnLive());
        const moved = await run.bg.send({ type: "MOVE_RUN", payload: { runId: run.hash } }, { tab: { id: SITE.id + 1, url: "https://elsewhere.example/" }, url: "chrome-extension://test/hud.html", origin: "chrome-extension://test" });
        assert.ok(moved?.data && !moved.data.refused, `control: it moved (${JSON.stringify(moved)})`);
        await closeSiteTab(run);
        assert.equal(storedSite(run.bg), ORIGIN);
        await dropLevel(run.bg);
        await until(async () => (await pyRow(run)).status === "cancelled");
        assert.equal((await levelRecords(run, run.bg)).length, 1);
    } finally { await end(run); }
});

test("the site of a closed tab's run is named only while the run has work: gone once its task ended and its result was read", T, async () => {
    const run = await levelRun();
    try {
        await until(() => !run.turnLive());
        await closeSiteTab(run);
        assert.equal(storedSite(run.bg), ORIGIN);
        run.release();
        await until(async () => (await pyRow(run))?.status !== "running");
        await followUp(run);
        await until(() => !storedSite(run.bg));
        assert.equal(run.bg.sessionStore.ml_run_sites?.[run.hash], undefined);
    } finally { await end(run); }
});

test("nothing is kept past the browser session: a worker with an empty session store names no site and ends nothing", T, async () => {
    const { run, idb } = await keptRun();
    let next;
    try {
        await closeSiteTab(run);
        next = nextWorker(run, idb, { ml_site_agents: {} }, {});
        await sleep(400);
        assert.equal(storedSite(next.bg), undefined);
        assert.equal(cancelsOf(next.bg), 0);
    } finally { await end(run); await next?.bg.context.__mlCancelAllRunsForTest(); }
});

// --- a cancel for a lost level, stored with the task ---

test("a worker that dies before a lost level's cancel answers: the next one sends it again from the task's own row, the level given back or not", T, async () => {
    const { run, idb } = await keptRun();
    let next, free;
    try {
        free = await dropWithCancelHeld(run);
        const session = structuredClone(run.bg.sessionStore);
        assert.equal(session[`ml_tasks:${run.hash}`].find((t) => t.tool === "python_exec").levelLost, true, "the row says so");
        // Neither an approval nor a site is left to say it, and the site holds the level again.
        delete session.ml_start_approved; delete session.ml_run_sites;
        next = nextWorker(run, idb, { ml_site_agents: { [ORIGIN]: "always" } }, session);
        await next.bg.send({ type: "TASK_LIST" }, { ...EXT });
        await assertEndedByNext(run, next);
        assert.equal(next.rowOf().levelLost, undefined, "an ended row does not carry it");
    } finally { free?.(); await end(run); await next?.bg.context.__mlCancelAllRunsForTest(); }
});

for (const marked of [true, false]) {
    test(`${marked ? "" : "control: "}a worker that dies with a turn and a task still ending, the cell ended by itself meanwhile, its row ${marked ? "marked for a lost level: read back as ended, it starts no turn" : "not marked: read back as ended, it starts one"}`, T, async () => {
        const idb = new IDBFactory();
        const run = await levelRun({ idb, hold: true });
        let next, free;
        try {
            await until(() => (run.bg.sessionStore[`ml_tasks:${run.hash}`] ?? []).some((t) => t.tool === "python_exec" && t.status === "running"));
            free = await dropWithCancelHeld(run);
            const session = structuredClone(run.bg.sessionStore);
            assert.ok(run.bg.localStore[`ml_bgrun_${run.hash}`], "control: the turn had not ended");
            const row = session[`ml_tasks:${run.hash}`].find((t) => t.tool === "python_exec");
            assert.equal(row.levelLost, true, "control: the row says so");
            if (!marked) delete row.levelLost;
            // Neither an approval nor a site is left to say it, and the site holds the level again: only the row can.
            delete session.ml_start_approved; delete session.ml_run_sites;
            next = nextWorker(run, idb, { ml_site_agents: { [ORIGIN]: "always" } }, session, { ended: true, midTurn: true });
            const listed = next.bg.send({ type: "TASK_LIST" }, { ...EXT });
            await rounds(() => next.rowOf()?.status === "failed", 5000);
            assert.equal(next.rowOf()?.status, "failed");
            // Counted from the row's end: the unmarked row's turn comes well inside what the marked row waits out.
            const n = await rounds(() => next.turns() > 0);
            await listed;
            const parked = await runLog({ bg: next.bg, hash: run.hash }, (e) => e.subsystem === "task" && e.kind === "parked");
            assert.equal(parked.length, 1, "control: it ended with no turn live");
            if (!marked) assert.ok(n < ROUNDS / 4, `control: the turn starts soon after the row ends (${n})`);
            assert.equal(next.turns(), marked ? 0 : 1);
            assert.equal(cancelsOf(next.bg), 0, "control: nothing cancelled it");
        } finally { free?.(); await end(run); await next?.bg.context.__mlCancelAllRunsForTest(); }
    });
}

test("what the build before stored (a row without the mark, an approval, no kept sites) reads as before: the task runs, and a closed tab's loss ends it", T, async () => {
    const { run, idb } = await keptRun();
    let next;
    try {
        const session = structuredClone(run.bg.sessionStore);
        delete session.ml_run_sites;
        assert.equal(session[`ml_tasks:${run.hash}`].some((t) => "levelLost" in t), false, "a running task carries no mark");
        next = nextWorker(run, idb, {}, session);
        await next.bg.send({ type: "TASK_LIST" }, { ...EXT });
        await sleep(200);
        assert.equal(next.rowOf().status, "running");
        assert.equal(cancelsOf(next.bg), 0);
        next.bg.closeTab(SITE.id);
        await until(() => storedSite(next.bg) === ORIGIN);
        await dropLevel(next.bg);
        await assertEndedByNext(run, next);
    } finally { await end(run); await next?.bg.context.__mlCancelAllRunsForTest(); }
});
