// task-ask-refusals.test.mjs — the task asks refused WITHOUT a card (docs/spec/ASYNC_CALLS.md, "Asks from a detached
// cell"; the coordinator's born-settled ruling of 2026-12-18): `on_ask` "refuse", an earlier Deny the rest, and the two
// limits (a task's 64 asks, a run's 8 waiting ones). Each is ONE settled agent-task-ask event, never pending and never a
// card: state `denied`, `refused` naming the cause, `note` the exact reason the cell received. Past a task's 64, its later
// refusals store nothing but one closing entry that carries their count.
//
// The real sw-asks.ts and sw-tasks.ts under a mocked `chrome`; the clock is mocked.

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Session storage keeps the execution log's one key and nothing else, so its records read back and no task row does.
const RUN_LOG = "ml_run_log";
const logStore = new Map();
globalThis.chrome = {
    runtime: { id: "test", sendMessage: async () => ({}), onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}` },
    storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} }, session: { get: async (k) => (logStore.has(RUN_LOG) && [k].flat().includes(RUN_LOG) ? { [RUN_LOG]: structuredClone(logStore.get(RUN_LOG)) } : {}), set: async (o) => { if (RUN_LOG in o) logStore.set(RUN_LOG, structuredClone(o[RUN_LOG])); }, remove: async () => {} }, sync: { get: async (d) => ({ ...(d ?? {}) }) }, onChanged: { addListener() {} } },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
};
const { hostAsks, hostTaskAsks, raiseAsk, taskAskLogOf, ASK_WAIT_MS, deadlineNote, ASK_DEADLINE_MARGIN_MS, STEP_NOT_RUNNING, REST_REFUSED, OPTION_REFUSED, LIMIT_REFUSED, TASK_LIMIT_REFUSED, WAITING_REFUSED } = await import("../src/sw/sw-asks.ts");
const { MAX_ASKS_PER_STEP, MAX_WAITING_TASK_ASKS } = await import("../src/task-asks.ts");
const { detachTask, taskRowsOf, hydrateTasks } = await import("../src/sw/sw-tasks.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
const { currentLogRecords } = await import("../src/agent/current-context.ts");

// No real timer: an ask that waits when it should have been refused fails its row instead of holding the run for minutes.
mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });

const FACTS = { url: "https://api.example/data", effects: { reads: ["network"] } };
let n = 0;

/** One running detached python_exec task of `runId`, made at step `seq`, detached with `onAsk` (absent: the default). */
function task(runId, seq = 4, onAsk) {
    return detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: seq, ...(onAsk !== undefined ? { onAsk } : {}),
        exec: { pageBound: false, cancel: async () => ({ confirmed: true, text: "" }), tail: () => "", tailAbsent: "", settled: new Promise(() => {}) } });
}
/** A run hosting its task asks, with one task. */
function run(onAsk) {
    const runId = `run-r-${++n}`;
    const events = [];
    const unhost = hostTaskAsks({ runId, routing: "ui", emit: (ev) => events.push(structuredClone(ev)) });
    return { runId, id: task(runId, 4, onAsk), seq: 4, events, unhost };
}
const keysOf = (runId) => [...pendingApprovals.keys()].filter((k) => k.startsWith(`${runId}:`));
const eventsFor = (events, askId) => events.filter((e) => e.kind === "agent-task-ask" && e.ask?.id === askId);
const askIds = (events) => new Set(events.filter((e) => e.kind === "agent-task-ask").map((e) => e.ask.id));
/** A gated call from task `id` of the run, arriving now. */
const call = (c, id = c.id, url = "https://api.example/1") => raiseAsk(c.runId, c.seq, { kind: "fetch", consumer: "fetch", facts: { ...FACTS, url }, task: { id, arrivedAt: Date.now() } });
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
/** A call that must settle at once (refused, never waiting): its outcome, or a failed row when it is still waiting. */
async function settledNow(p) {
    const r = await Promise.race([p, flush().then(() => "still waiting")]);
    assert.notEqual(r, "still waiting", "settled at once, not waiting for the person");
    return r;
}
/** Exactly one settled event for the ask, never a pending one, and no card. */
function bornSettled(c, o, refused) {
    const mine = eventsFor(c.events, o.askId);
    assert.equal(mine.length, 1, "one event: born settled");
    assert.equal(mine[0].ask.state, "denied");
    assert.equal(mine[0].ask.refused, refused);
    assert.equal(mine[0].ask.note, o.note, "the reason the cell received");
    assert.equal(mine[0].ask.task.id, c.id);
}

// --- the reasons: the existing strings, named ---

test("the refusal reasons are the ruled strings", () => {
    assert.equal(OPTION_REFUSED, "refused without asking: this task was detached with on_ask \"refuse\"");
    assert.equal(REST_REFUSED, "refused: the person denied this task's remaining calls that need approval");
    assert.equal(LIMIT_REFUSED, `this step already asked ${MAX_ASKS_PER_STEP} times; make fewer calls that need approval in one step`);
    assert.equal(MAX_ASKS_PER_STEP, 64);
    assert.equal(MAX_WAITING_TASK_ASKS, 8);
});

test("a task's own 64 names the task, not the step, and its figure is the constant", () => {
    assert.equal(TASK_LIMIT_REFUSED, "this task already asked 64 times; make fewer calls that need approval in one task");
    assert.ok(TASK_LIMIT_REFUSED.includes(` ${MAX_ASKS_PER_STEP} `));
    assert.notEqual(TASK_LIMIT_REFUSED, LIMIT_REFUSED, "the step path keeps its own sentence");
});

test("a run's 8 waiting names the waiting asks, not 64, and its figure is the constant", () => {
    assert.equal(WAITING_REFUSED, "this run already has 8 asks waiting for the person; wait for an answer before another call that needs approval");
    assert.ok(WAITING_REFUSED.includes(` ${MAX_WAITING_TASK_ASKS} `));
    assert.ok(!WAITING_REFUSED.includes(String(MAX_ASKS_PER_STEP)), "no figure that is false here");
});

// --- on_ask ---

test("on_ask \"refuse\": a call that would ask is refused at once, one settled record, no card", async () => {
    const c = run("refuse");
    try {
        const o = await settledNow(call(c));
        assert.deepEqual([o.allowed, o.state, o.note, o.waitedMs], [false, "denied", OPTION_REFUSED, 0]);
        await flush();
        assert.deepEqual(keysOf(c.runId), []);
        bornSettled(c, o, "option");
    } finally { c.unhost(); }
});

test("on_ask absent, \"ask\", or any other value: the call shows a card", async () => {
    for (const onAsk of [undefined, "ask", "REFUSE", "deny", 1]) {
        const c = run(onAsk);
        try {
            const o = call(c);
            await flush();
            assert.equal(keysOf(c.runId).length, 1, `on_ask ${String(onAsk)} asks`);
            resolveApproval(keysOf(c.runId)[0], { approved: false, source: "user" });
            assert.equal((await o).state, "denied");
        } finally { c.unhost(); }
    }
});

test("on_ask is kept on the task row, and only as \"refuse\"", () => {
    const runId = `run-r-${++n}`;
    const a = task(runId, 4, "refuse");
    const b = task(runId, 4, "ask");
    const d = task(runId, 4, "nonsense");
    const rows = new Map(taskRowsOf(runId).map((r) => [r.id, r]));
    assert.equal(rows.get(a).onAsk, "refuse");
    assert.equal("onAsk" in rows.get(b), false, "the default is not stored");
    assert.equal("onAsk" in rows.get(d), false);
});

test("on_ask \"refuse\" is read back from a stored row", async () => {
    const runId = `run-r-${++n}`;
    const get = chrome.storage.session.get;
    const row = (id, onAsk) => ({ v: 1, id, tool: "python_exec", startedMs: 1, leaseMs: 1, expectMs: null, status: "done", result: null, text: "ok", delivered: false, code: null, ...(onAsk ? { onAsk } : {}) });
    chrome.storage.session.get = async () => ({ [`ml_tasks:${runId}`]: [row("t-a", "refuse"), row("t-b")] });
    try { await hydrateTasks(runId); } finally { chrome.storage.session.get = get; }
    const rows = new Map(taskRowsOf(runId).map((r) => [r.id, r]));
    assert.equal(rows.get("t-a").onAsk, "refuse");
    assert.equal("onAsk" in rows.get("t-b"), false);
});

// --- Deny the rest, for a call made after it ---

test("after Deny the rest, the task's next call is refused at once, one settled record, no card; another task still asks", async () => {
    const c = run();
    try {
        const first = call(c);
        await flush();
        resolveApproval(keysOf(c.runId)[0], { approved: false, rest: true, source: "user" });
        await first;
        const o = await settledNow(call(c));
        assert.deepEqual([o.allowed, o.state, o.note], [false, "denied", REST_REFUSED]);
        await flush();
        assert.deepEqual(keysOf(c.runId), []);
        bornSettled(c, o, "rest");
        const other = task(c.runId);
        const p = call(c, other);
        await flush();
        assert.equal(keysOf(c.runId).length, 1, "Deny the rest is that task's only");
        resolveApproval(keysOf(c.runId)[0], { approved: true, source: "user" });
        assert.equal((await p).allowed, true);
    } finally { c.unhost(); }
});

test("Deny the rest on one task leaves another task's asks alone, even one whose state the run already holds", async () => {
    const c = run();
    try {
        const other = task(c.runId);
        const before = call(c, other);
        await flush();
        resolveApproval(keysOf(c.runId)[0], { approved: true, source: "user" });
        await before;
        const first = call(c);
        await flush();
        resolveApproval(keysOf(c.runId)[0], { approved: false, rest: true, source: "user" });
        await first;
        const p = call(c, other, "https://api.example/2");
        await flush();
        assert.equal(keysOf(c.runId).length, 1, "the other task still asks");
        resolveApproval(keysOf(c.runId)[0], { approved: true, source: "user" });
        assert.equal((await p).allowed, true);
    } finally { c.unhost(); }
});

// --- a task's 64 ---

test("past a task's 64 asks the next call is refused for the limit, with no card", async () => {
    const c = run();
    try {
        for (let i = 0; i < MAX_ASKS_PER_STEP; i++) {
            const o = call(c);
            await flush();
            resolveApproval(keysOf(c.runId)[0], { approved: false, source: "user" });
            await o;
        }
        const o = await settledNow(call(c));
        assert.deepEqual([o.allowed, o.state, o.note], [false, "denied", TASK_LIMIT_REFUSED]);
        await flush();
        assert.deepEqual(keysOf(c.runId), []);
        bornSettled(c, o, "limit");
    } finally { c.unhost(); }
});

test("born-settled refusals count toward the 64, and past it later refusals store only one closing entry with their count", async () => {
    const c = run("refuse");
    try {
        for (let i = 0; i < MAX_ASKS_PER_STEP; i++) assert.equal((await settledNow(call(c))).note, OPTION_REFUSED);
        assert.equal(askIds(c.events).size, MAX_ASKS_PER_STEP, "each of the 64 is its own record");
        const past = [];
        for (let i = 0; i < 3; i++) past.push(await settledNow(call(c)));
        for (const o of past) assert.deepEqual([o.allowed, o.state, o.note], [false, "denied", TASK_LIMIT_REFUSED], "the cell gets its reason every time");
        assert.equal(askIds(c.events).size, MAX_ASKS_PER_STEP + 1, "one closing entry, not three");
        const closing = c.events.filter((e) => e.kind === "agent-task-ask" && e.ask.refused === "limit");
        assert.equal(new Set(closing.map((e) => e.ask.id)).size, 1);
        assert.equal(closing.at(-1).ask.refusedCount, 3, "its count is every call refused past the limit");
        assert.ok(closing.every((e) => e.ask.state === "denied"), "never pending");
    } finally { c.unhost(); }
});

// --- refusedCount: the worker's own, on the closing record only, never the model ---

/** A `refuse` task taken past its 64, then `extra` calls more: their outcomes, and every event of the run. */
async function pastLimit(extra, facts = FACTS) {
    const c = run("refuse");
    try {
        for (let i = 0; i < MAX_ASKS_PER_STEP; i++) await settledNow(call(c));
        const past = [];
        for (let i = 0; i < extra; i++) past.push(await settledNow(raiseAsk(c.runId, c.seq, { kind: "fetch", consumer: "fetch", facts, task: { id: c.id, arrivedAt: Date.now() } })));
        return { c, past };
    } finally { c.unhost(); }
}

test("refusedCount is not on the outcome the cell reads, past the limit or before it", async () => {
    const { c, past } = await pastLimit(2);
    assert.equal(c.events.filter((e) => e.ask?.refusedCount !== undefined).at(-1).ask.refusedCount, 2, "positive control: the closing record has it");
    for (const o of past) {
        assert.equal("refusedCount" in o, false);
        assert.doesNotMatch(JSON.stringify(o), /refusedCount/);
    }
});

test("refusedCount is not in run.approvals: no refusal past the limit ever registers a card for the model to read", async () => {
    const c = run("refuse");
    const seen = [];
    try {
        for (let i = 0; i < MAX_ASKS_PER_STEP + 2; i++) {
            const p = call(c);
            seen.push(...[...pendingApprovals.entries()].filter(([k]) => k.startsWith(`${c.runId}:`)).map(([, v]) => JSON.stringify(v.descriptor)));
            await settledNow(p);
        }
        assert.ok(c.events.some((e) => e.ask?.refusedCount === 2), "positive control: the count was kept");
        assert.deepEqual(seen, [], "no pending approval, so nothing of the count in run.approvals");
    } finally { c.unhost(); }
});

test("refusedCount is not on any record but the closing one: not on the 64 before it, and not on an ordinary refusal", async () => {
    const { c } = await pastLimit(1);
    const withCount = c.events.filter((e) => e.kind === "agent-task-ask" && e.ask.refusedCount !== undefined);
    assert.equal(new Set(withCount.map((e) => e.ask.id)).size, 1, "one record carries it");
    assert.equal(withCount[0].ask.refused, "limit");
    assert.equal(c.events.filter((e) => e.kind === "agent-task-ask" && e.ask.refused === "option" && "refusedCount" in e.ask).length, 0);
});

test("refusedCount is not taken from a cell or a page: a count in the call's facts changes nothing", async () => {
    const { c } = await pastLimit(1, { ...FACTS, refusedCount: 999 });
    const closing = c.events.filter((e) => e.ask?.refused === "limit").at(-1).ask;
    assert.equal(closing.refusedCount, 1);
});

test("the page-hosted loop's step event names neither refusedCount nor taskEnd", () => {
    const src = readFileSync(new URL("../src/ml/ml-agent-run.ts", import.meta.url), "utf8");
    const at = src.indexOf('kind: "agent-step", id: runHash');
    assert.ok(at > 0, "positive control: the page-hosted agent-step emit is where it was");
    const emit = src.slice(at, src.indexOf("});", at));
    assert.doesNotMatch(emit, /refusedCount|taskEnd/);
});

// --- a run's 8 waiting ---

test("a run with 8 task asks waiting refuses a 9th task's call for the limit, with no card; a queued call and a refusing task are not counted", async () => {
    const c = run();
    try {
        const ids = [c.id, ...Array.from({ length: MAX_WAITING_TASK_ASKS - 1 }, () => task(c.runId))];
        const waiting = ids.map((id) => call(c, id));
        await flush();
        assert.equal(keysOf(c.runId).length, MAX_WAITING_TASK_ASKS);
        const ninth = task(c.runId);
        const o = await settledNow(call(c, ninth));
        assert.deepEqual([o.allowed, o.state, o.note], [false, "denied", WAITING_REFUSED]);
        await flush();
        assert.equal(keysOf(c.runId).length, MAX_WAITING_TASK_ASKS, "no ninth card");
        const mine = eventsFor(c.events, o.askId);
        assert.deepEqual([mine.length, mine[0].ask.state, mine[0].ask.refused, mine[0].ask.task.id], [1, "denied", "limit", ninth]);
        const queued = call(c, c.id, "https://api.example/2");
        const refusing = task(c.runId, 4, "refuse");
        assert.equal((await settledNow(call(c, refusing))).note, OPTION_REFUSED, "a refusing task's call is refused for its option, not the bound");
        resolveApproval(keysOf(c.runId).find((k) => pendingApprovals.get(k).descriptor.arguments.url === "https://api.example/1" && k.includes(`#`)), { approved: true, source: "user" });
        await flush();
        assert.equal(keysOf(c.runId).length, MAX_WAITING_TASK_ASKS, "the first task's queued call took its place");
        for (const k of keysOf(c.runId)) resolveApproval(k, { approved: false, source: "user" });
        await Promise.all([...waiting, queued]);
    } finally { c.unhost(); }
});

test("a call queued behind a showing ask is not counted toward the run's 8: with 7 showing and one queued, an 8th task still asks", async () => {
    const c = run();
    try {
        const ids = [c.id, ...Array.from({ length: MAX_WAITING_TASK_ASKS - 2 }, () => task(c.runId))];
        const waiting = ids.map((id) => call(c, id));
        await flush();
        const queued = call(c, c.id, "https://api.example/2");
        await flush();
        assert.equal(keysOf(c.runId).length, MAX_WAITING_TASK_ASKS - 1);
        const eighth = task(c.runId);
        const p = call(c, eighth, "https://api.example/8");
        await flush();
        assert.equal(keysOf(c.runId).length, MAX_WAITING_TASK_ASKS, "the 8th shows");
        for (let i = 0; i < 3; i++) { for (const k of keysOf(c.runId)) resolveApproval(k, { approved: false, source: "user" }); await flush(); }
        await Promise.all([...waiting, queued, p]);
    } finally { c.unhost(); }
});

// --- the run log: a refusal with no card names its cause; the person's answer is recorded as before ---

/** This run's `consent` records, as the execution log reads them back. */
const consentLog = async (runId) => (await globalThis.__mlRunLog.all()).filter((e) => e.run === runId && e.subsystem === "consent");
const refusedLog = async (runId) => (await consentLog(runId)).filter((e) => e.kind === "task-ask-refused");

test("run log: on_ask \"refuse\" writes one task-ask-refused record, cause option, detail exactly kind, seq and cause", async () => {
    const c = run("refuse");
    try {
        const o = await settledNow(call(c));
        const log = await consentLog(c.runId);
        assert.equal(log.length, 1, "one record for the one settled ask, not a task-ask beside it");
        assert.equal(o.note, OPTION_REFUSED, "cause option: the cell read the on_ask sentence");
        assert.deepEqual([log[0].kind, log[0].reason, log[0].level, log[0].ms], ["task-ask-refused", "option", "warn", 0], "born settled: it waited 0 ms");
        assert.deepEqual(log[0].detail, { kind: "fetch", seq: c.seq, cause: "option" }, "no URL, policy, argument or call text");
    } finally { c.unhost(); }
});

test("run log: after Deny the rest the person's answer stays task-ask denied, and each of N later calls writes one task-ask-refused record, cause rest", async () => {
    const c = run();
    try {
        const first = call(c);
        await flush();
        resolveApproval(keysOf(c.runId)[0], { approved: false, rest: true, source: "user" });
        await first;
        const N = 3;
        for (let i = 0; i < N; i++) assert.equal((await settledNow(call(c, c.id, `https://api.example/${i + 2}`))).note, REST_REFUSED, "cause rest: the cell read the Deny the rest sentence");
        const log = await consentLog(c.runId);
        assert.deepEqual(log.map((e) => [e.kind, e.reason, e.level]), [["task-ask", "denied", "warn"], ...Array.from({ length: N }, () => ["task-ask-refused", "rest", "warn"])]);
        for (const e of log.slice(1)) assert.deepEqual(e.detail, { kind: "fetch", seq: c.seq, cause: "rest" });
    } finally { c.unhost(); }
});

test("run log: a 9th task's call refused for the run's 8 waiting writes task-ask-refused, cause limit", async () => {
    const c = run();
    try {
        const ids = [c.id, ...Array.from({ length: MAX_WAITING_TASK_ASKS - 1 }, () => task(c.runId))];
        const waiting = ids.map((id) => call(c, id));
        await flush();
        assert.equal((await settledNow(call(c, task(c.runId)))).note, WAITING_REFUSED, "cause limit: the cell read the 8-waiting sentence");
        const refused = await refusedLog(c.runId);
        assert.deepEqual(refused.map((e) => [e.reason, e.level, e.detail]), [["limit", "warn", { kind: "fetch", seq: c.seq, cause: "limit" }]]);
        for (const k of keysOf(c.runId)) resolveApproval(k, { approved: false, source: "user" });
        await Promise.all(waiting);
    } finally { c.unhost(); }
});

test("run log: the person's plain Deny is task-ask denied, never task-ask-refused", async () => {
    const c = run();
    try {
        const o = call(c);
        await flush();
        resolveApproval(keysOf(c.runId)[0], { approved: false, source: "user" });
        await o;
        const log = await consentLog(c.runId);
        assert.deepEqual(log.map((e) => [e.kind, e.reason]), [["task-ask", "denied"]]);
        assert.deepEqual(log[0].detail, { kind: "fetch", seq: c.seq });
    } finally { c.unhost(); }
});

test("run log: the person's Approve is one task-ask allowed record, whole object by equality: level info, ms the wait", async () => {
    const c = run();
    try {
        const o = call(c);
        await flush();
        mock.timers.tick(1234);   // the person answers after 1234 ms, so a record writing 0 in place of the wait fails
        resolveApproval(keysOf(c.runId)[0], { approved: true, source: "user" });
        assert.equal((await o).allowed, true);
        const log = await consentLog(c.runId);
        assert.equal(log.length, 1);
        assert.deepEqual(log[0], { t: log[0].t, run: c.runId, origin: "worker", subsystem: "consent", kind: "task-ask", reason: "allowed", ms: 1234, detail: { kind: "fetch", seq: c.seq } }, "the whole record: no level (info), ms the 1234 ms wait, never task-ask-refused");
    } finally { c.unhost(); }
});

test("run log: past a task's 64 the closing record is one task-ask limit, the kind telling it from the 8-waiting refusal", async () => {
    const c = run("refuse");
    try {
        for (let i = 0; i < MAX_ASKS_PER_STEP + 2; i++) await settledNow(call(c));
        const log = await consentLog(c.runId);
        assert.equal(log.filter((e) => e.kind === "task-ask-refused").length, MAX_ASKS_PER_STEP, "each of the 64 names option");
        assert.deepEqual(log.slice(MAX_ASKS_PER_STEP).map((e) => [e.kind, e.reason]), [["task-ask", "limit"]], "one record for the two refused calls past the 64");
    } finally { c.unhost(); }
});

test("run log: a refused cause that is not option, rest or limit never becomes a task-ask-refused record with a free-text reason", () => {
    assert.deepEqual(taskAskLogOf("denied", "option"), { kind: "task-ask-refused", reason: "option", cause: "option" });
    assert.deepEqual(taskAskLogOf("denied", "rest"), { kind: "task-ask-refused", reason: "rest", cause: "rest" });
    assert.deepEqual(taskAskLogOf("denied", "limit"), { kind: "task-ask-refused", reason: "limit", cause: "limit" });
    for (const forced of ["Option", "the person said no", "rest ", "", undefined])
        assert.deepEqual(taskAskLogOf("denied", forced), { kind: "task-ask", reason: "denied" }, `cause ${JSON.stringify(forced)} falls back to task-ask with the state`);
    assert.deepEqual(taskAskLogOf("allowed", undefined), { kind: "task-ask", reason: "allowed" });
});

test("run log, as the model reads it (ml.current.log): the whole task-ask-refused record by equality, with no key, tab, origin or run", async () => {
    const c = run("refuse");
    try {
        await settledNow(call(c));
        const raw = (await consentLog(c.runId))[0];
        // The model's view of its own run: the worker reads that run's records (runLog.forRun) and passes them through currentLogRecords.
        const seen = currentLogRecords((await globalThis.__mlRunLog.all()).filter((e) => e.run === c.runId));
        assert.deepEqual(seen, [{ ts: raw.t, level: "warn", subsystem: "consent", kind: "task-ask-refused", reason: "option", detail: { kind: "fetch", seq: c.seq, cause: "option" } }]);
        for (const k of ["key", "tab", "origin", "run"]) assert.equal(k in seen[0], false, `no ${k}`);
    } finally { c.unhost(); }
});

// --- the run log past the 64: one record for a task, one for a step, however many calls are refused ---

const limitLog = async (runId, kind) => (await consentLog(runId)).filter((e) => e.kind === kind && e.reason === "limit");

test("run log: 66 calls from one task write one task-ask limit record, and calls 65 and 66 still read TASK_LIMIT_REFUSED", async () => {
    const c = run("refuse");
    try {
        const outcomes = [];
        for (let i = 0; i < MAX_ASKS_PER_STEP + 2; i++) outcomes.push(await settledNow(call(c)));
        for (const o of outcomes.slice(MAX_ASKS_PER_STEP)) assert.deepEqual([o.allowed, o.state, o.note], [false, "denied", TASK_LIMIT_REFUSED], "calls 65 and 66: the cell reads the limit's words byte for byte");
        assert.deepEqual((await limitLog(c.runId, "task-ask")).map((e) => e.detail), [{ kind: "fetch", seq: c.seq }], "one record, written when the closing ask is made");
        const closing = c.events.filter((e) => e.kind === "agent-task-ask" && e.ask.refused === "limit").at(-1);
        assert.equal(closing.ask.refusedCount, 2, "the second refusal is counted on the closing ask, not logged again");
    } finally { c.unhost(); }
});

test("run log: two tasks of one run past their 64 each write their own one task-ask limit record", async () => {
    const c = run("refuse");
    try {
        const other = task(c.runId, 4, "refuse");
        for (const id of [c.id, other]) for (let i = 0; i < MAX_ASKS_PER_STEP + 3; i++) await settledNow(call(c, id));
        assert.equal((await limitLog(c.runId, "task-ask")).length, 2, "one per task, not one per run and not one per call");
    } finally { c.unhost(); }
});

/** A run hosting attached step asks (the step's own calls, not a task's), with the log mocked above. */
function stepRun(runId = `run-s-${++n}`, running = () => true) {
    const ctl = new AbortController();
    const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, emit: () => {}, stepOf: () => 4, running });
    return { runId, unhost, ctl };
}
/** Fill step `seq` to its 64 with asks left waiting, then make `extra` more calls; their outcomes. */
async function pastStepCap(runId, seq, extra) {
    for (let i = 0; i < MAX_ASKS_PER_STEP; i++) void raiseAsk(runId, seq, { kind: "sh", facts: FACTS });
    const past = [];
    for (let i = 0; i < extra; i++) past.push(await settledNow(raiseAsk(runId, seq, { kind: "sh", facts: FACTS })));
    return past;
}

test("run log: 66 asks in one attached step write one consent ask limit record, and calls 65 and 66 still read LIMIT_REFUSED", async () => {
    const s = stepRun();
    try {
        const past = await pastStepCap(s.runId, 3, 2);
        for (const o of past) assert.deepEqual([o.allowed, o.state, o.note], [false, "limit", LIMIT_REFUSED], "calls 65 and 66: the cell reads the limit's words byte for byte");
        assert.deepEqual((await limitLog(s.runId, "ask")).map((e) => e.detail), [{ kind: "sh", seq: 3 }]);
    } finally { s.unhost(); }
});

test("run log: two attached steps past their 64 each write one consent ask limit record", async () => {
    const s = stepRun();
    try {
        await pastStepCap(s.runId, 3, 3);
        await pastStepCap(s.runId, 5, 3);
        assert.deepEqual((await limitLog(s.runId, "ask")).map((e) => e.detail.seq), [3, 5]);
    } finally { s.unhost(); }
});

test("run log: the step's one-record mark goes with its turn: the same run and seq hosted again writes its limit record again", async () => {
    const runId = `run-s-${++n}`;
    const first = stepRun(runId);
    await pastStepCap(runId, 3, 2);
    first.unhost();
    const again = stepRun(runId);
    try {
        await pastStepCap(runId, 3, 2);
        assert.equal((await limitLog(runId, "ask")).length, 2, "one per hosting: the mark was cleared with the step's asks, so it does not grow across turns");
    } finally { again.unhost(); }
});

test("run log: unhosting one run keeps another run's one-record mark: its later calls past the 64 write no second record", async () => {
    const a = stepRun();
    const b = stepRun();
    try {
        await pastStepCap(a.runId, 3, 2);
        await pastStepCap(b.runId, 3, 2);
        a.unhost();
        for (let i = 0; i < 2; i++) assert.equal((await settledNow(raiseAsk(b.runId, 3, { kind: "sh", facts: FACTS }))).note, LIMIT_REFUSED);
        assert.equal((await limitLog(b.runId, "ask")).length, 1, "the mark is cleared by run, not for every run at once");
    } finally { b.unhost(); }
});

// --- the run log at raise time: a call refused because nothing is running writes nothing; one past its deadline writes one record ---

test("run log: an attached call refused at raise time because the run or its step is not running writes no record", async () => {
    const outcomes = [];
    outcomes.push([await settledNow(raiseAsk(`run-none-${++n}`, 3, { kind: "sh", facts: FACTS })), "the run is not running here"]);
    const aborted = stepRun();
    aborted.ctl.abort();
    const idle = stepRun(undefined, () => false);
    try {
        outcomes.push([await settledNow(raiseAsk(aborted.runId, 3, { kind: "sh", facts: FACTS })), "the run is not running here"]);
        outcomes.push([await settledNow(raiseAsk(idle.runId, 3, { kind: "sh", facts: FACTS })), STEP_NOT_RUNNING]);
        for (const [o, note] of outcomes) assert.deepEqual([o.allowed, o.state, o.note], [false, "ended", note]);
        for (const runId of [aborted.runId, idle.runId]) assert.deepEqual(await consentLog(runId), [], "no record: the call never reached a step");
    } finally { aborted.unhost(); idle.unhost(); }
});

test("run log: an attached call whose deadline leaves no room to ask writes one consent ask timeout record, detail kind and seq", async () => {
    const s = stepRun();
    try {
        const limitMs = 30_000;
        const o = await settledNow(raiseAsk(s.runId, 3, { kind: "sh", facts: FACTS, deadline: { at: Date.now() + ASK_DEADLINE_MARGIN_MS, limitMs } }));
        assert.deepEqual([o.allowed, o.state, o.note], [false, "timeout", deadlineNote(limitMs, false)]);
        const log = await consentLog(s.runId);
        assert.deepEqual(log.map((e) => [e.kind, e.reason, e.level, e.detail]), [["ask", "timeout", "warn", { kind: "sh", seq: 3 }]]);
    } finally { s.unhost(); }
});

// --- two tasks each with an ask waiting at once (row 29) ---

/** A run with two tasks, `a` raising its ask now and `b` raising its own `lateMs` later; both are waiting on return. */
async function twoWaiting(lateMs = 60_000) {
    const c = run();
    const a = c.id;
    const b = task(c.runId);
    const t0 = Date.now();
    const pa = call(c, a, "https://api.example/a");
    await flush();
    const keyA = keysOf(c.runId)[0];
    mock.timers.tick(lateMs);
    const pb = call(c, b, "https://api.example/b");
    await flush();
    const keyB = keysOf(c.runId).find((k) => k !== keyA);
    assert.ok(keyA && keyB, "both asks are waiting at once");
    return { c, a, b, t0, pa, pb, keyA, keyB };
}

test("each task's waiting ask has its own five minutes: A times out at its arrival plus ASK_WAIT_MS while B still waits, then B at its own", async () => {
    const { c, t0, pa, pb, keyA, keyB } = await twoWaiting();
    try {
        mock.timers.tick(t0 + ASK_WAIT_MS - Date.now());
        const oa = await pa;
        await flush();
        assert.deepEqual([oa.allowed, oa.state, oa.note], [false, "timeout", "nobody answered in time"]);
        assert.ok(!pendingApprovals.has(keyA), "A's card is gone");
        assert.ok(pendingApprovals.has(keyB), "B's ask is still waiting");
        assert.equal(await Promise.race([pb, flush().then(() => "waiting")]), "waiting", "B has not settled");
        mock.timers.tick(60_000 - 1);
        await flush();
        assert.ok(pendingApprovals.has(keyB), "still waiting one millisecond before B's own deadline");
        mock.timers.tick(1);
        const ob = await pb;
        assert.deepEqual([ob.allowed, ob.state, ob.note], [false, "timeout", "nobody answered in time"]);
        assert.equal(Date.now() - t0, ASK_WAIT_MS + 60_000);
        assert.deepEqual(keysOf(c.runId), []);
    } finally { c.unhost(); }
});

test("answering one task's ask settles only that one: Approve on A leaves B waiting", async () => {
    const { c, pa, pb, keyA, keyB } = await twoWaiting();
    try {
        resolveApproval(keyA, { approved: true, source: "user" });
        assert.equal((await pa).allowed, true);
        await flush();
        assert.ok(!pendingApprovals.has(keyA));
        assert.ok(pendingApprovals.has(keyB), "B still waiting");
        resolveApproval(keyB, { approved: true, source: "user" });
        assert.equal((await pb).allowed, true);
    } finally { c.unhost(); }
});

test("Deny the rest on A while B's ask waits leaves B's ask asking, on its own deadline", async () => {
    const { c, t0, pa, pb, keyA, keyB } = await twoWaiting();
    try {
        resolveApproval(keyA, { approved: false, rest: true, source: "user" });
        const oa = await pa;
        assert.deepEqual([oa.allowed, oa.state], [false, "denied"]);
        await flush();
        assert.ok(pendingApprovals.has(keyB), "B's waiting ask is not settled by A's Deny the rest");
        assert.equal(await Promise.race([pb, flush().then(() => "waiting")]), "waiting");
        mock.timers.tick(t0 + ASK_WAIT_MS + 60_000 - Date.now() - 1);
        await flush();
        assert.ok(pendingApprovals.has(keyB), "B keeps its own deadline, A's answer did not move it");
        mock.timers.tick(1);
        const ob = await pb;
        assert.deepEqual([ob.allowed, ob.state, ob.note], [false, "timeout", "nobody answered in time"]);
    } finally { c.unhost(); }
});

test("after A's Deny the rest, B's waiting ask can still be answered, A's next call is refused at once and B's next call asks", async () => {
    const { c, a, b, pa, pb, keyA, keyB } = await twoWaiting();
    try {
        resolveApproval(keyA, { approved: false, rest: true, source: "user" });
        await pa;
        await flush();
        resolveApproval(keyB, { approved: true, source: "user" });
        assert.equal((await pb).allowed, true, "B's ask was still answerable");
        const oa = await settledNow(call(c, a, "https://api.example/a2"));
        assert.deepEqual([oa.allowed, oa.state, oa.note], [false, "denied", REST_REFUSED]);
        assert.deepEqual(keysOf(c.runId), [], "A's next call showed no card");
        const next = call(c, b, "https://api.example/b2");
        await flush();
        assert.equal(keysOf(c.runId).length, 1, "B's next call asks");
        resolveApproval(keysOf(c.runId)[0], { approved: true, source: "user" });
        assert.equal((await next).allowed, true);
    } finally { c.unhost(); }
});
