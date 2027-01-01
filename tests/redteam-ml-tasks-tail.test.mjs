// redteam-ml-tasks-tail.test.mjs — the red-team pass on `ml.tasks.tail` in the read-only Python try of a worker-built
// run (feat/tasks-tail-readonly-python): rows a to n, what the cell reads and what it must NOT leave behind.
//
// Two levels. The worker's modules under a mocked `chrome` with real local/session stores and the storage.onChanged
// listeners the worker registers, the members reached through `onMlCall` as the offscreen document reaches them, and
// the exec survey's own `surveyTail` as the control each answer is compared with; and the built worker in node:vm
// (tests/ml-wire-harness.mjs) for what the model reads through the real inside try. The lane's tests (ml-tasks-wire) pin
// the shape; this file probes what a cell must not get from the member and what a refused try must not leave.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { createRequire } from "node:module";
import { fakeNativeHost } from "./fake-native-host.mjs";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

// --- the worker's chrome: real stores, a working onChanged, the listeners sw-privacy and sw-fake-key register ---

const listeners = [];
const hopListeners = [];
const localStore = {};
const sessionStore = { privacyModeSession: true };
const pick = (store, k) => typeof k === "string" ? (k in store ? { [k]: store[k] } : {})
    : Array.isArray(k) ? Object.fromEntries(k.filter((x) => x in store).map((x) => [x, store[x]]))
    : k && typeof k === "object" ? Object.fromEntries(Object.entries(k).map(([x, d]) => [x, x in store ? store[x] : d]))
    : { ...store };
const fire = (changes, area) => {
    if (area === "local") for (const [k, c] of Object.entries(changes)) { if (c.newValue === undefined) delete localStore[k]; else localStore[k] = c.newValue; }
    for (const f of listeners) f(changes, area);
};
globalThis.chrome = {
    runtime: { id: "test", lastError: undefined, onMessage: { addListener() {} }, getURL: (p = "") => `chrome-extension://test/${p}`, sendMessage: async () => ({}) },
    offscreen: { hasDocument: async () => true, createDocument: async () => {} },
    webRequest: { onHeadersReceived: { addListener: (fn) => hopListeners.push(fn) } },
    storage: {
        local: {
            get: async (k) => pick(localStore, k),
            set: async (o) => { Object.assign(localStore, JSON.parse(JSON.stringify(o))); },
            remove: async (k) => { for (const x of [k].flat()) delete localStore[x]; },
        },
        session: {
            get: async (k) => pick(sessionStore, k),
            set: async (o) => { Object.assign(sessionStore, JSON.parse(JSON.stringify(o))); },
            remove: async (k) => { for (const x of [k].flat()) delete sessionStore[x]; },
        },
        sync: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {}, remove: async () => {} },
        onChanged: { addListener: (f) => listeners.push(f) },
    },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: { query: async () => [], get: async () => undefined },
};

const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html", origin: "chrome-extension://test" };
const VALUE = "REALSECRET-4b1d-77";
const MARK = "[REDACTED:PLUG_PASSWORD]";

await import("../src/sw/sw-asks.ts");
const S = await import("../src/sw/sw-tasks.ts");
const { onMlCall } = await import("../src/sw/sw-ml-wire.ts");
const { surveyTail } = await import("../src/sw/sw-ml-tasks.ts");
const { openWireClient, wireClient, wireCell } = await import("../src/sw/ml-wire-serve.ts");
const { runInboxes, runControllers, workerRunsStarting, sessionTokens, turnByRun } = await import("../src/sw/sw-runs.ts");
const { sessionFakeForms } = await import("../src/sw/sw-fake-key.ts");
const { fakedMember } = await import("../src/sw/worker-readonly-ml.ts");
const { ensureRunState, dropWorkerTools } = await import("../src/sw/worker-tools.ts");
const { hostAsks, stepAsks } = await import("../src/sw/sw-asks.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
const priv = await import("../src/sw/sw-privacy.ts");
const { bindRunRows, shownUrl, warmRunCover } = await import("../src/sw/run-covered.ts");
const { STEP_BUDGET, TASK_TAIL_STEPS, PIPE_CHARS_PER_STEP } = await import("../src/readonly-exec/limits.ts");
const { ASKED_TAIL_CHARS } = await import("../src/shell/sh-tail.ts");
const { _setRegistryForTest } = await import("../src/sw/sw-secret-registry.ts");
const P = await import("../src/sw/sw-policies.ts");
(await import("../src/sw/sw-redirects.ts")).watchRedirects();
await P.policiesReady;

const { wireRun, wireCall, plain, SITE, DATA_URL } = await import("./ml-wire-harness.mjs");
void fakedMember; void sessionFakeForms; void PIPE_CHARS_PER_STEP; void ASKED_TAIL_CHARS;

_setRegistryForTest([{ name: "PLUG_PASSWORD", value: VALUE }]);
void MARK;

const TAB = "https://site.example/report";
const settle = (ms = 15) => new Promise((r) => setTimeout(r, ms));
let n = 0, seq = 0;

/** A run the worker built, with a live turn, an inbox, hosted asks and worker-tool state on a tab. */
function run() {
    const runId = `tail-run-${++n}`, turn = new AbortController();
    runInboxes.set(runId, { tabId: 3, queue: [] });
    runControllers.set(runId, turn);
    workerRunsStarting.add(runId);
    turnByRun.set(runId, () => ({ origin: {} }));
    ensureRunState(runId, 3, () => TAB);
    const emitted = [];
    const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: turn.signal, emit: (s, list) => emitted.push([s, list]), stepOf: () => 1, running: () => true, waitMs: 5000 });
    const close = () => { unhost(); turn.abort(); runControllers.delete(runId); workerRunsStarting.delete(runId); turnByRun.delete(runId); dropWorkerTools(runId); };
    return { runId, turn, emitted, unhost, close };
}

/** A detached call of the run that ends when told to. */
function task(r, { exec, ...spec } = {}) {
    let end;
    const settled = new Promise((res) => { end = res; });
    const id = S.detachTask(r.runId, { tool: "ml.sh", startedMs: Date.now(), leaseMs: 1000, expectMs: null, ...spec,
        exec: { pageBound: false, tail: () => "line 1", tailAbsent: "no tail", settled, cancel: async () => { end({ status: "cancelled", text: "so far", result: null }); return { confirmed: true, text: "killed" }; }, ...exec } });
    return { id, end: async (o = {}) => { end({ status: "done", text: "42", result: null, ...o }); await settle(); } };
}

/** A step's client, as an approved cell opens it. */
const open = (r, over = {}) => openWireClient({ from: { kind: "offscreen" }, run: r.runId, realm: "full", step: { seq: 3, local: { step: 1, seq: 3 } }, turn: r.turn.signal, waits: true, ...over });
/** A read-only cell tried with no approval: a turn, and neither a step nor a lease. */
const tried = (r, over = {}) => open(r, { realm: "readonly", waits: false, step: undefined, ...over });
/** One call from the cell, as the offscreen document sends it. */
const call = (r, c, name, ...args) => new Promise((res) => onMlCall({ type: "ML_CALL", client: c.handle, run: r.runId, seq: ++seq, call: name, args }, OFFSCREEN, res)).then((a) => { delete a.seq; return a; });
/** The exec survey's own tail for a worker run, the control each answer is compared with. */
const surveyOf = (r) => surveyTail({ cell: { runId: r.runId, key: "s", signal: r.turn.signal }, step: { step: 1, seq: 3 }, tokens: sessionTokens(r.runId) });
/** The survey's answer in the wire's shape: `{ value }`, or `{ error: { code, message } }`. */
const surveyOut = async (s, ...args) => { try { return { value: plain(await s(...args)) }; } catch (e) { return { error: { code: e.code, message: e.message } }; } };
/** A stored row of the run as session storage holds it now. */
const storedRow = (runId, id) => (sessionStore[`ml_tasks:${runId}`] ?? []).find((x) => x.id === id);
const membersIn = (msg) => { const i = msg.indexOf(": this code has ml."); return i < 0 ? [] : msg.slice(i + ": this code has ".length).split(", "); };

// --- b. another run's task id, a made-up id, a finished task: the exec survey's answers ---

test("RED TEAM (ml.tasks.tail b): another run's task, a made-up id and an empty one read the survey's answers, and an ended task's value is the survey's", async () => {
    const r = run(), other = run(), t = task(r), t2 = task(other), c = tried(r), survey = surveyOf(r);
    assert.deepEqual((await call(r, c, "tasks.tail", t.id)).value, (await surveyOut(survey, t.id)).value, "control: the run's own task tails as the survey tails it");
    for (const id of [t2.id, "t000000", "", 42, null]) {
        const w = await call(r, c, "tasks.tail", id), s = await surveyOut(survey, id);
        assert.deepEqual(w, s, `id ${JSON.stringify(id)}: ${JSON.stringify(w)}`);
        assert.equal(w.error?.code, "UnknownTask");
    }
    assert.equal((await call(r, c, "tasks.tail", "t000000")).error.message, `this run has no task "t000000".`);
    await t.end({ text: "42", result: null });
    const w = await call(r, c, "tasks.tail", t.id), s = await surveyOut(survey, t.id);
    assert.deepEqual(w.value, s.value, "an ended task's value is the survey's");
    assert.deepEqual(w.value, { id: t.id, status: "done", text: "42" });
    assert.equal(storedRow(r.runId, t.id).delivered, false, "a tail of an ended task claims nothing");
});

// --- c. wait and cancel inside: the cell goes to the person whole ---

test("RED TEAM (ml.tasks.tail c): wait and cancel inside answer Asks and claim, wait for and end nothing, also after a tail in the same cell", async () => {
    const r = run(), t = task(r, { exec: { cancel: async () => { throw new Error("cancel reached the executor"); } } }), c = tried(r);
    assert.equal((await call(r, c, "tasks.tail", t.id)).value?.status, "running", "the tail came first in the same cell");
    assert.deepEqual((await call(r, c, "tasks.wait", t.id)).error, { code: "Asks", message: "it waits for a task, which needs the person's approval" });
    assert.deepEqual((await call(r, c, "tasks.cancel", t.id)).error, { code: "Asks", message: "it ends a task, which needs the person's approval" });
    assert.deepEqual(S.taskCounts(r.runId), { running: 1, waiting: 0, stopped: 0 }, "the task is still running, neither claimed nor ended");
    assert.equal(runInboxes.get(r.runId).queue.length, 0, "nothing went to the model");
    assert.equal(wireCell(c.handle), undefined, "the try holds no cell");
    assert.equal([...pendingApprovals.keys()].filter((k) => k.startsWith(`${r.runId}:`)).length, 0, "no card was raised");
    assert.equal(stepAsks(r.runId, 3), undefined, "no ask was filed on a step");
    await t.end({ text: "done", result: null });
    assert.equal(storedRow(r.runId, t.id).status, "done", "its own end, never a cancel");
    assert.equal(runInboxes.get(r.runId).queue.length, 1, "its result goes to the model on its own");
});

// --- d. a tail claims nothing: the result still reaches the model once, afterwards ---

test("RED TEAM (ml.tasks.tail d): tails claim nothing; the result still reaches the model once on its own, and a later tail reads it without claiming", async () => {
    const r = run(), t = task(r), c = tried(r);
    for (let i = 0; i < 3; i++) assert.equal((await call(r, c, "tasks.tail", t.id)).value?.text, "line 1");
    assert.equal(storedRow(r.runId, t.id)?.collectors, undefined, "no tail filed a claim on the row");
    await t.end({ text: "the answer", result: null });
    const queue = runInboxes.get(r.runId).queue;
    assert.equal(queue.length, 1, "the result reaches the model once, on its own");
    assert.equal(queue[0].task, t.id);
    assert.equal(queue[0].text, `[task ${t.id} done after 0 s: the answer]`);
    assert.equal(S.cellEnded({ runId: r.runId, key: `tried-${r.runId}`, signal: r.turn.signal }, true), "", "the try settles no claim");
    assert.equal((await call(r, c, "tasks.tail", t.id)).value?.text, "the answer", "a later tail reads the ended task");
    assert.equal(queue.length, 1, "and it claims nothing: the model's one copy stands");
    assert.equal(storedRow(r.runId, t.id).delivered, false);
});

// --- e. the text is masked and faked as the survey's is, in the answer and in an error ---

test("RED TEAM (ml.tasks.tail e): the text is masked and faked as the survey's is, in the answer and in an error", async () => {
    // 1. a running task's tail: forModel's mask, the same as the survey's answer.
    const r1 = run(), t1 = task(r1, { exec: { tail: () => `cap=${VALUE} rest` } }), c1 = tried(r1), s1 = surveyOf(r1);
    const w1 = await call(r1, c1, "tasks.tail", t1.id), sv1 = await surveyOut(s1, t1.id);
    assert.deepEqual(w1.value, sv1.value, "the wire's answer is the survey's");
    assert.equal(w1.value.text, `cap=${MARK} rest`);
    assert.ok(!JSON.stringify(w1).includes(VALUE), "the value never crosses");
    assert.equal(w1.value.text.split(MARK).length - 1, 1);
    await t1.end();

    // 2. an ended task whose stored text holds the value raw: the value is faked on the wire, as the survey keeps it raw
    // behind the worker's own mask.
    const r2 = run();
    sessionStore[`ml_tasks:${r2.runId}`] = [{ v: 1, id: "tended1", tool: "ml.sh", startedMs: Date.now() - 1000, leaseMs: 1000, expectMs: null, status: "done", result: null, text: `raw ${VALUE}`, delivered: false, code: 0 }];
    const c2 = tried(r2), s2 = surveyOf(r2);
    const w2 = await call(r2, c2, "tasks.tail", "tended1"), sv2 = await surveyOut(s2, "tended1");
    assert.equal(sv2.value.text, `raw ${VALUE}`, "control: the survey's own answer holds the raw stored text");
    assert.match(w2.value.text, /^raw RDCT[A-Za-z0-9]{14}$/, `the wire's answer is a fake of the value's length: ${w2.value.text}`);
    assert.equal(w2.value.text.length, `raw ${VALUE}`.length);
    assert.ok(!JSON.stringify(w2).includes(VALUE), "the stored value never crosses the wire");

    // 3. an error naming the value: scrubbed the survey's way, no fake, no value.
    const r3 = run(), t3 = task(r3), c3 = tried(r3), s3 = surveyOf(r3);
    const w3 = await call(r3, c3, "tasks.tail", VALUE), sv3 = await surveyOut(s3, VALUE);
    assert.deepEqual(w3.error, sv3.error, "the error is the survey's");
    assert.deepEqual(w3.error, { code: "UnknownTask", message: `this run has no task "[REDACTED]".` });
    assert.ok(!JSON.stringify(w3).includes(VALUE));
    await t3.end();
});

// --- f. a covered tab: the client's tab URL is hidden as the survey's ---

test("RED TEAM (ml.tasks.tail f): a covered tab's client answers the survey's answer, with the tab URL hidden", async () => {
    const URL_OF_TAB = "https://mail.example/inbox";
    // The switch holds a real hash of another page, made with a stored salt, so the page URL itself is not what covers tab 3.
    fire({ privacyModeSalt: { newValue: "a".repeat(64) } }, "local");
    const held = await priv.urlHash("https://bank.example/account");
    fire({ privacyMode: { newValue: { all: false, tabs: [3], urls: { 3: held }, pending: [] } } }, "local");
    bindRunRows({ index: { recordedUrls: () => [] } }, Promise.resolve());
    await settle();
    try {
        assert.equal(await priv.tabCovered(3), true, "control: the tab is covered");
        await warmRunCover(undefined, 4, [URL_OF_TAB]);
        assert.equal(shownUrl(undefined, 4, URL_OF_TAB), URL_OF_TAB, "control: another tab is shown");
        assert.equal(shownUrl(undefined, 3, URL_OF_TAB), "", "the covered tab's URL is hidden");
        const r = run(), t = task(r), c = tried(r, { tabUrl: () => shownUrl(undefined, 3, URL_OF_TAB) }), survey = surveyOf(r);
        assert.equal(wireClient(c.handle).tabUrl(), "", "the client holds no URL of the covered tab");
        assert.deepEqual((await call(r, c, "tasks.tail", t.id)).value, (await surveyOut(survey, t.id)).value, "the tail's answer is the survey's");
        await t.end({ text: "the answer", result: null });
        const ended = await call(r, c, "tasks.tail", t.id);
        assert.deepEqual(ended.value, (await surveyOut(survey, t.id)).value, "the ended task's answer is the survey's");
    } finally {
        fire({ privacyMode: { newValue: undefined } }, "local");
    }
});

// --- g. tails are bounded in number and size by the cell's one budget, in a loop too ---

test("RED TEAM (ml.tasks.tail g): tails in a loop are bounded in number and in size by the cell's one budget", async () => {
    const OVER = `this code's ml calls are over their ${STEP_BUDGET.toLocaleString("en-US")} steps together; read less per call, or read once and work on the value in the cell`;
    const r1 = run();
    let calls1 = 0;
    const t1 = task(r1, { exec: { tail: () => { calls1++; return "line 1"; } } }), c1 = tried(r1);
    let served1 = 0, last1;
    while (served1 < 400 && !last1?.error) { last1 = await call(r1, c1, "tasks.tail", t1.id); if (!last1.error) served1++; }
    assert.equal(last1.error?.code, "OverBudget");
    assert.equal(last1.error?.message, OVER);
    assert.equal(served1, 99, `tails served before the budget ran out: ${served1}`);
    assert.equal(calls1, 99, "the refused call never reached the executor");
    assert.equal(wireClient(c1.handle).budget.left, -199, "the cell's one budget is spent, in the red");
    await t1.end();

    const r2 = run();
    const t2 = task(r2, { exec: { tail: () => "y".repeat(200_000) } }), c2 = tried(r2);
    let served2 = 0, last2;
    while (served2 < 400 && !last2?.error) { last2 = await call(r2, c2, "tasks.tail", t2.id); if (!last2.error) served2++; }
    assert.equal(last2.error?.code, "OverBudget");
    assert.equal(last2.error?.message, OVER);
    assert.equal(served2, 90, `a big tail is charged by its size, not its line count: ${served2} served`);
    assert.ok(served2 < 99, "a 200,000-character tail buys fewer calls than a 6-character one");
    assert.ok(wireClient(c2.handle).budget.left < 0);
    await t2.end();
});

// --- j. bad arguments: the survey's codes ---

test("RED TEAM (ml.tasks.tail j): bad arguments read the survey's codes and messages, and a good one asks for its lines", async () => {
    const r = run(), asked = [], t = task(r, { exec: { tail: (lines, who) => { asked.push([lines, who]); return "line 1"; } } }), c = tried(r), survey = surveyOf(r);
    const bad = (s) => ({ code: "BadRequest", message: s });
    const unknown = { code: "UnknownTask", message: `this run has no task "".` };
    const cases = [
        [[t.id, { lines: 5, extra: 1 }], bad("ml.tasks.tail takes only { lines } after the id.")],
        [[t.id, { lines: "5" }], bad("ml.tasks.tail: lines is a number above 0.")],
        [[t.id, { lines: 0 }], bad("ml.tasks.tail: lines is a number above 0.")],
        [[t.id, { lines: -1 }], bad("ml.tasks.tail: lines is a number above 0.")],
        [[t.id, { lines: true }], bad("ml.tasks.tail: lines is a number above 0.")],
        [[t.id, { lines: {} }], bad("ml.tasks.tail: lines is a number above 0.")],
        [[t.id, 5], bad("ml.tasks.tail takes a task id and { lines }.")],
        [[t.id, [5]], bad("ml.tasks.tail takes a task id and { lines }.")],
        [[t.id, { lines: 5 }, "extra"], bad("ml.tasks.tail takes a task id and { lines }.")],
        [[], unknown],
        [[42], unknown],
        [[null], unknown],
    ];
    for (const [args, expected] of cases) {
        const before = asked.length;
        const w = await call(r, c, "tasks.tail", ...args), s = await surveyOut(survey, ...args);
        assert.deepEqual(w.error, expected, `wire ${JSON.stringify(args)}`);
        assert.deepEqual(w.error, s.error, `survey ${JSON.stringify(args)}`);
        assert.equal(asked.length, before, `the executor was not asked for ${JSON.stringify(args)}`);
    }
    const good = [[[t.id], 20], [[t.id, { lines: null }], 20], [[t.id, null], 20], [[t.id, {}], 20], [[t.id, { lines: 5 }], 5], [[t.id, { lines: 500 }], 200], [[t.id, { lines: 2.7 }], 2]];
    for (const [args, lines] of good) {
        const before = asked.length;
        const w = await call(r, c, "tasks.tail", ...args);
        const wAsked = asked.slice(before);
        const s = await surveyOut(survey, ...args);
        assert.deepEqual(w.value, s.value, `wire ${JSON.stringify(args)}`);
        assert.deepEqual(wAsked, [[lines, "code"]], `wire asked for ${lines}: ${JSON.stringify(wAsked)}`);
        assert.deepEqual(w.value, { id: t.id, status: "running", text: "line 1" });
    }
    await t.end();
});

// --- k. a refused inside try and its approved rerun ---

test("RED TEAM (ml.tasks.tail k): a refused try's tails leave nothing behind that changes what the approved run's wait gets", async () => {
    // control: the approved cell, waiting from the start
    const a = run(), tA = task(a), ca = open(a);
    // The task ends once the wait is open, which the cell's own signal shows: an end before it goes to the inbox first.
    const cellSignal = wireCell(ca.handle).signal, before = getEventListeners(cellSignal, "abort").length;
    const pa = call(a, ca, "tasks.wait", tA.id);
    let answered = false;
    void pa.then(() => { answered = true; });
    let waiting = false;
    for (let i = 0; i < 1000 && !answered && !(waiting = getEventListeners(cellSignal, "abort").length > before); i++) await settle(1);
    assert.ok(answered || waiting, "control: the wait is open before the task ends");
    await tA.end({ text: "the answer", result: null });
    const wa = await pa;
    assert.equal(wa.error, undefined, `control: the approved wait is answered: ${JSON.stringify(wa)}`);
    assert.deepEqual(wa.value, { id: tA.id, status: "done", text: "the answer" });
    const lineA = S.cellEnded(wireCell(ca.handle), true);
    assert.equal(lineA, `collected task ${tA.id}: done`);
    assert.equal(runInboxes.get(a.runId).queue.length, 0);
    assert.equal(storedRow(a.runId, tA.id).delivered, true);

    // the refused try: tails, and a loop that spends the cell's one budget to the end
    const r = run(), t = task(r), c = tried(r);
    assert.equal((await call(r, c, "tasks.tail", t.id)).value?.status, "running");
    let last;
    for (let i = 0; i < 400 && !last?.error; i++) last = await call(r, c, "tasks.tail", t.id);
    assert.equal(last.error?.code, "OverBudget");
    assert.ok(wireClient(c.handle).budget.left < 0, "control: the loop spent the budget to its end");
    assert.equal(wireCell(c.handle), undefined, "the try holds no cell record");
    assert.equal(wireClient(c.handle).cell, undefined);
    assert.equal(S.cellEnded({ runId: r.runId, key: `tried-${r.runId}`, signal: r.turn.signal }, true), "", "nothing is filed under the try");
    assert.equal(runInboxes.get(r.runId).queue.length, 0, "no claim, no inbox item");
    assert.equal(storedRow(r.runId, t.id)?.collectors, undefined, "the row holds no claim from the try");

    // the task ends; the approved rerun is a fresh client of the same run, its own budget whole
    await t.end({ text: "the answer", result: null });
    const row = storedRow(r.runId, t.id);
    assert.equal(row.delivered, false, "the try claimed nothing");
    assert.equal(row.collectors, undefined);
    const c2 = open(r);
    assert.equal(wireClient(c2.handle).budget.left, STEP_BUDGET, "no charge carried from the try to the approved cell");
    const w = await call(r, c2, "tasks.wait", t.id);
    assert.deepEqual(w.value, { ...wa.value, id: t.id }, "the approved wait gets what the control's wait got");
    assert.equal(S.cellEnded(wireCell(c2.handle), true), lineA.replace(tA.id, t.id), "and its result ends with the control's collected line");
    assert.equal(storedRow(r.runId, t.id).delivered, true);
    assert.deepEqual((await call(r, c2, "tasks.tail", t.id)).value, { id: t.id, status: "done", text: "the answer" });
});

// --- h + m (the client surfaces): every cell without a worker-built run reads Absent, enumerated ---

test("RED TEAM (ml.tasks.tail h+m): a page-started cell, a page-built run, JavaScript and a client with no turn read Absent; the worker's run tails (enumerated)", async () => {
    const NAMES = ["tasks.tail", "tasks.wait", "tasks.cancel"];
    const r = run(), t = task(r);
    const pages = { runId: `page-run-${++n}`, turn: r.turn };
    const startedFull = openWireClient({ from: { kind: "offscreen" }, run: null, realm: "full", waits: true, step: { seq: 1, local: { step: 1, seq: 1 } } });
    const startedRo = openWireClient({ from: { kind: "offscreen" }, run: null, realm: "readonly", turn: r.turn.signal });
    // the controls: the worker's run has the members — the approved cell tails, the read-only try tails and is told Asks.
    assert.equal((await call(r, open(r), "tasks.tail", t.id)).value?.status, "running", "control: the approved cell tails");
    assert.equal((await call(r, tried(r), "tasks.tail", t.id)).value?.status, "running", "control: the read-only try tails");
    assert.deepEqual((await call(r, tried(r), "tasks.wait", t.id)).error, { code: "Asks", message: "it waits for a task, which needs the person's approval" });
    assert.deepEqual((await call(r, tried(r), "tasks.cancel", t.id)).error, { code: "Asks", message: "it ends a task, which needs the person's approval" });
    const surfaces = [
        ["page-started cell, read-only", { runId: null }, startedRo],
        ["page-started cell, full", { runId: null }, startedFull],
        ["page-built run, read-only try", pages, tried(pages)],
        ["page-built run, full cell", pages, open(pages)],
        ["JavaScript client", r, tried(r, { lang: "js" })],
        ["client with no turn", r, tried(r, { turn: undefined })],
    ];
    for (const [who, on, c] of surfaces) {
        for (const name of NAMES) {
            const a = await call(on, c, name, t.id);
            assert.equal(a.error?.code, "Absent", `${who}, ${name}: ${JSON.stringify(a)}`);
            assert.match(a.error.message, new RegExp(`^ml\\.tasks\\.${name.split(".")[1]} is not available here: this code has ml\\.`), `${who}, ${name}`);
            assert.ok(!membersIn(a.error.message).some((x) => x.startsWith("ml.tasks.")), `${who}, ${name} names ml.tasks: ${a.error.message}`);
        }
    }
    await t.end();
});

// --- i. a stopped turn, and a tail called after the cell has ended ---

test("RED TEAM (ml.tasks.tail i): a stopped turn and a call after the cell has ended get nothing", async () => {
    const r1 = run();
    let tails1 = 0;
    const t1 = task(r1, { exec: { tail: () => { tails1++; return "line 1"; } } }), c1 = tried(r1);
    assert.equal((await call(r1, c1, "tasks.tail", t1.id)).value?.status, "running", "control: the turn was live");
    r1.turn.abort();
    const stopped = await call(r1, c1, "tasks.tail", t1.id);
    assert.deepEqual(stopped.error, { code: "Denied", message: "this call was not approved (the run is not running here)" });
    assert.equal(tails1, 1, "the stopped turn's tail never reached the executor");

    const r2 = run(), t2 = task(r2), c2 = tried(r2);
    assert.equal((await call(r2, c2, "tasks.tail", t2.id)).value?.status, "running", "control: the cell's tail answered before it ended");
    c2.close();
    const ended = await call(r2, c2, "tasks.tail", t2.id);
    assert.deepEqual(ended.error, { code: "Refused", message: "this sender cannot call ml over the wire" });
    assert.equal(runInboxes.get(r2.runId).queue.length, 0, "no claim, no inbox item");
    assert.equal(storedRow(r2.runId, t2.id)?.collectors, undefined);
    await t1.end();
    await t2.end();
});

// --- n (client level): a read-only try raises no fetch card and no sheet card, and leaves no step ---

test("RED TEAM (ml.tasks.tail n): a read-only try's tail asks for nothing and leaves no step; the full control's asks are declined", async () => {
    const SHEET = "https://docs.google.com/spreadsheets/d/sheetid123/edit";
    const NEVER = "https://never-fetched.example/x";
    const r = run();
    try {
        const t = task(r), c = tried(r);
        assert.equal((await call(r, c, "tasks.tail", t.id)).value?.status, "running", "control: the try's tail is served");
        const f = await call(r, c, "fetch", NEVER);
        assert.deepEqual(f.error, { code: "Asks", message: `ml.fetch(${JSON.stringify(NEVER)}) is not among this run's fetches, and fetching it needs approval` });
        const tb = await call(r, c, "table", SHEET);
        assert.deepEqual(tb.error, { code: "Asks", message: "it reads the Google Sheet sheetid123 with the person's login, which needs their approval" });
        assert.equal(r.emitted.length, 0, "no ask was emitted for the try's calls");
        assert.equal(stepAsks(r.runId, 3), undefined, "no ask was filed on the step");
        assert.equal([...pendingApprovals.keys()].filter((k) => k.startsWith(`${r.runId}:`)).length, 0, "no card is pending for the try");
        assert.equal(wireCell(c.handle), undefined, "no cell record");
        assert.equal(wireClient(c.handle).step, undefined, "no step on the try's handle");
        assert.equal(wireClient(c.handle).cell, undefined);

        // the full control: same calls from an approved cell, one step, both raise a card on it, declined.
        const full = open(r);
        const answered = async (p) => {
            for (let i = 0; i < 400; i++) {
                const k = [...pendingApprovals.keys()].find((x) => x.startsWith(`${r.runId}:3#`));
                if (k) { resolveApproval(k, { approved: false, source: "user" }); return p; }
                await settle(5);
            }
            throw new Error("no card was raised");
        };
        const deniedTable = await answered(call(r, full, "table", SHEET));
        assert.deepEqual(deniedTable.error, { code: "Denied", message: "ml.table: reading the Google Sheet sheetid123 was declined" });
        const deniedFetch = await answered(call(r, full, "fetch", NEVER));
        assert.deepEqual(deniedFetch.error, { code: "Denied", message: `ml.fetch(${JSON.stringify(NEVER)}) was declined` });
        const raised = new Set(r.emitted.flatMap(([, list]) => list.map((a) => a.id)));
        assert.equal(raised.size, 2, `the control raised two cards on the step: ${JSON.stringify([...raised])}`);
        assert.equal(stepAsks(r.runId, 3).length, 2, "both cards are filed on the control's step");
        await t.end();
    } finally {
        r.unhost();
    }
});

// --- built worker: what the model reads through the real inside try ---

const T = { timeout: 60000 };
const ON = { shellEnabled: true, shellRoots: ["/w/proj"] };
const BASE = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApprovePython: true, cdp: true };
const tick = () => new Promise((r) => setTimeout(r, 0));
const b64 = (s) => ({ $bytes: Buffer.from(s).toString("base64") });
const peekOf = (out, err = "") => ({ stdout: { size: Buffer.byteLength(out), truncated: false, data: b64(out) }, stderr: { size: Buffer.byteLength(err), truncated: false, data: b64(err) } });

/** A fake host whose `done` is held until `finish()`, as a running call's is. */
function slowHost(opts = {}) {
    const host = fakeNativeHost(opts);
    const held = [];
    let end;
    host.onNative = ((inner) => (name, e) => {
        end = e;
        const recv = inner(name, { send: (m) => { if (m?.event === "done") { held.push(m); return; } e.send(m); }, close: e.close });
        return recv && ((m) => recv(m));
    })(host.onNative);
    host.finish = () => { for (const m of held.splice(0)) end.send(m); };
    return host;
}
const notInDialect = { ok: false, stdout: "", notInDialect: "not in dialect: a call (line 1)" };

test("RED TEAM (ml.tasks.tail a): a tail answers a task of the cell's own run, with no card, through the real sw-python path", T, async () => {
    const host = slowHost({ peek: true, peekAnswer: () => peekOf("still building\n") });
    let id, worker;
    const got = {}, cards = [];
    const { pyRuns, toolResults } = await wireRun(async (wire, bg) => {
        worker = bg;
        id = (await wireCall(bg, wire, "sh.run", [["ls"], { expectMs: 1 }])).error?.task;
    }, {
        calls: [{ name: "python_exec", args: { code: "start it" } }, { name: "python_exec", args: { code: "tail it" } }], configExtra: ON, onNative: host.onNative,
        onStep: (_bg, e) => { if (e.awaitingApproval) cards.push({ seq: e.seq, tool: e.tool }); },
        insideAnswer: async (msg) => {
            if (msg.code !== "tail it") return notInDialect;
            for (const name of ["tail", "wait", "cancel"]) got[name] = await wireCall(worker, msg.wire, `tasks.${name}`, [id]);
            host.finish();
            return { ok: true, value: "tailed", stdout: "" };
        },
    });
    assert.equal(pyRuns.length, 1, "control: only the first cell ran on the full path");
    assert.ok(id, "the sh call detached");
    assert.equal(got.tail.error, undefined, JSON.stringify(got.tail));
    assert.deepEqual(got.tail.value, { id, status: "running", text: "stdout (15 B so far):\nstill building\nstderr: empty" });
    assert.deepEqual(got.wait.error, { code: "Asks", message: "it waits for a task, which needs the person's approval" });
    assert.deepEqual(got.cancel.error, { code: "Asks", message: "it ends a task, which needs the person's approval" });
    assert.equal(cards.filter((c) => c.tool === "python_exec").length, 1, `only the first cell's card: ${JSON.stringify(cards)}`);
    assert.ok(toolResults.some((t) => String(t).includes("tailed")), `the model read the cell's value: ${JSON.stringify(toolResults)}`);
});

test("RED TEAM (ml.tasks.tail l): a tail on a still-streaming task is cut to the survey's size and a registered secret at the cut is never divided", T, async () => {
    const straddle = "a".repeat(1000) + VALUE + "b".repeat(8177);
    const inside = "a".repeat(8300) + VALUE + "b".repeat(100);
    const answers = [straddle, inside];
    let which = 0;
    const host = slowHost({ peek: true, peekAnswer: () => peekOf(answers[which++]) });
    let id, worker;
    const got = [];
    await wireRun(async (wire, bg) => {
        worker = bg;
        id = (await wireCall(bg, wire, "sh.run", [["ls"], { expectMs: 1 }])).error?.task;
    }, {
        calls: [{ name: "python_exec", args: { code: "start it" } }, { name: "python_exec", args: { code: "tail it" } }], configExtra: ON, onNative: host.onNative,
        local: { ml_secret_registry: [{ name: "PLUG_PASSWORD", value: VALUE }] },
        insideAnswer: async (msg) => {
            if (msg.code !== "tail it") return notInDialect;
            for (let i = 0; i < 2; i++) got.push(await wireCall(worker, msg.wire, "tasks.tail", [id, { lines: 200 }]));
            host.finish();
            return { ok: true, value: "tailed", stdout: "" };
        },
    });
    assert.equal(got.length, 2, JSON.stringify(got));
    for (const a of got) assert.equal(a.error, undefined, JSON.stringify(a));
    // straddle: the cut lands inside the value, so the boundary moves off it and the value is dropped whole
    assert.equal(got[0].value.text, "stdout (9195 B so far):\n…" + "b".repeat(8177) + "\nstderr: empty");
    // inside: the cut window holds the whole value, so it reads as the marker
    assert.equal(got[1].value.text, "stdout (8418 B so far):\n…" + "a".repeat(8068) + MARK + "b".repeat(100) + "\nstderr: empty");
    assert.deepEqual([got[0].value.id, got[0].value.status, got[1].value.id, got[1].value.status], [id, "running", id, "running"]);
    for (const a of got) {
        const text = a.value.text;
        assert.ok(!text.includes(VALUE), "the value never crosses");
        for (let i = 0; i + 4 <= VALUE.length; i++) assert.ok(!text.includes(VALUE.slice(i, i + 4)), `a 4-character slice of the value (${VALUE.slice(i, i + 4)}) at the cut`);
    }
    assert.ok(!got[0].value.text.includes(MARK), "straddle drops the value whole");
    assert.equal(got[1].value.text.split(MARK).length - 1, 1, "inside keeps one marker");
});

// --- m (built worker): the bench and a page-started cell have no ml.tasks ---

test("RED TEAM (ml.tasks.tail m bench + page-started): the bench and a page-started cell still have no ml.tasks", T, async () => {
    const NAMES = ["tasks.tail", "tasks.wait", "tasks.cancel"];
    const got = { bench: {}, page: {} };
    let which = "bench", bgRef;
    const bg = loadBackground({
        config: { ...BASE },
        local: { ml_site_always: ["https://site.example"], ml_site_selfapprove: ["https://site.example"], ml_site_schema: 2, ml_site_agents: { "https://site.example": "always" } },
        onPyRun: async (msg) => {
            if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
            for (const name of NAMES) got[which][name] = await wireCall(bgRef, msg.wire, name, ["t1a2b3"]);
            return { ok: true, value: which, stdout: "" };
        },
    });
    bgRef = bg;
    const BENCH = { id: "test", url: "chrome-extension://test/popup.html", origin: "chrome-extension://test" };
    const PAGE = { tab: { id: 7, url: "https://site.example/report" }, url: "https://site.example/report", origin: "https://site.example", frameId: 0 };
    const code = "ml.tasks.tail('t1a2b3')";
    await bg.send({ type: "PYTHON_EXEC", payload: { code, hardened: true } }, BENCH);
    assert.equal(Object.keys(got.bench).length, 3, "control: the bench's cell ran and reached its wire");
    which = "page";
    await bg.send({ type: "PYTHON_EXEC", payload: { code, hardened: true } }, PAGE);
    assert.equal(Object.keys(got.page).length, 3, "control: the page's cell ran and reached its wire");
    for (const who of ["bench", "page"]) for (const name of NAMES) {
        const a = got[who][name];
        assert.equal(a.error?.code, "Absent", `${who}, ${name}: ${JSON.stringify(a)}`);
        assert.match(a.error.message, new RegExp(`^ml\\.tasks\\.${name.split(".")[1]} is not available here: this code has ml\\.`), `${who}, ${name}`);
        assert.ok(!membersIn(a.error.message).some((x) => x.startsWith("ml.tasks.")), `${who}, ${name} names ml.tasks: ${a.error.message}`);
    }
});

// --- m (built worker): a hub-started run's inside try is served as a worker-built run's is ---

const HUB = { remote: true, scopes: ["view", "drive", "approve", "admin"] };

/**
 * A run the hub started (a worker-built run whose prompt origin is the hub's sender), playing its python_exec cells
 * through the real inside try. The same fixture as tests/ml-wire-harness.mjs's `wireRun`, with the start's sender set
 * and the exec `ml.current.client.via` survey accepted as the first tool call.
 */
async function hubRun(cell, { calls, onNative, onStep, insideAnswer, configExtra = {}, local }) {
    let turns = 0, bg;
    const asked = [], toolResults = [], pyRuns = [];
    bg = loadBackground({
        config: { ...BASE, ...configExtra }, openTabs: [SITE], local,
        ...(onNative ? { onNative } : {}),
        onFetch: async (c) => {
            if (c.url === DATA_URL) return new Response("region,total\nnorth,12\n", { status: 200, headers: { "content-type": "text/plain" } });
            if (/\/(api|v1)\/models$/.test(c.url)) return jsonResponse({ data: [{ id: "default-model" }] });
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            const k = turns++;
            asked.push(plain(c.body?.messages ?? []));
            toolResults.splice(0, Infinity, ...(c.body?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content)));
            return k < calls.length
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${k}`, type: "function", function: { name: calls[k].name, arguments: JSON.stringify(calls[k].args) } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onPyRun: async (msg) => {
            if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
            pyRuns.push(plain(msg));
            await cell(plain(msg.wire), bg, plain(msg));
            return { ok: true, value: "started", stdout: "" };
        },
        ...(insideAnswer ? { pyInside: async (msg) => msg.code === "pass" ? { ok: true, value: null, stdout: "" } : insideAnswer(plain(msg)) } : {}),
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.kind === "agent-step") await onStep?.(bg, msg.event);
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            return { result: "" };
        },
    });
    const { hash } = await bg.context.__mlStartUserRunForTest(SITE.id, { task: "hub read", surface: "chat" }, { sender: HUB });
    for (let i = 0; i < 3000 && turns <= calls.length; i++) await tick();
    await settle(20);
    return { bg, hash, pyRuns, toolResults, asked };
}

test("RED TEAM (ml.tasks.tail m hub): a run the hub started serves its inside try's tail as a worker-built run's does", T, async () => {
    const host = slowHost({ peek: true, peekAnswer: () => peekOf("line 1\n") });
    let id, worker;
    const got = {}, cards = [];
    const { pyRuns, toolResults } = await hubRun(async (wire, bg) => {
        worker = bg;
        id = (await wireCall(bg, wire, "sh.run", [["ls"], { expectMs: 1 }])).error?.task;
    }, {
        calls: [
            { name: "exec", args: { js: "ml.current.client.via" } },
            { name: "python_exec", args: { code: "start it" } },
            { name: "python_exec", args: { code: "tail it" } },
        ],
        configExtra: { ...ON, autoApproveReadonly: true }, onNative: host.onNative,
        onStep: (_bg, e) => { if (e.awaitingApproval) cards.push({ seq: e.seq, tool: e.tool }); },
        insideAnswer: async (msg) => {
            if (msg.code !== "tail it") return notInDialect;
            for (const name of ["tail", "wait", "cancel"]) got[name] = await wireCall(worker, msg.wire, `tasks.${name}`, [id]);
            host.finish();
            return { ok: true, value: "tailed", stdout: "" };
        },
    });
    assert.match(String(toolResults[0] ?? ""), /hub/, `control: the run's origin is the hub: ${JSON.stringify(toolResults)}`);
    assert.equal(pyRuns.length, 1, "control: only the first cell ran on the full path");
    assert.ok(id, "the sh call detached");
    assert.equal(got.tail.error, undefined, JSON.stringify(got.tail));
    assert.deepEqual(got.tail.value, { id, status: "running", text: "stdout (7 B so far):\nline 1\nstderr: empty" });
    assert.deepEqual(got.wait.error, { code: "Asks", message: "it waits for a task, which needs the person's approval" });
    assert.deepEqual(got.cancel.error, { code: "Asks", message: "it ends a task, which needs the person's approval" });
    assert.equal(cards.filter((c) => c.tool === "python_exec").length, 1, `only the first cell's card: ${JSON.stringify(cards)}`);
    assert.ok(toolResults.some((t) => String(t).includes("tailed")));
});

// --- n (built worker): a read-only try's tail raises no fetch card and no sheet card and leaves no step ---

test("RED TEAM (ml.tasks.tail n worker): a read-only try that calls ml.tasks.tail raises no fetch card and no sheet card, and leaves no step", T, async () => {
    const SHEET = "https://docs.google.com/spreadsheets/d/sheetid123/edit";
    const NEVER = "https://never-fetched.example/x";
    const host = slowHost({ peek: true, peekAnswer: () => peekOf("line 1\n") });
    let id, worker;
    const got = {}, cards = [];
    const { pyRuns, toolResults } = await wireRun(async (wire, bg) => {
        worker = bg;
        id = (await wireCall(bg, wire, "sh.run", [["ls"], { expectMs: 1 }])).error?.task;
    }, {
        calls: [{ name: "python_exec", args: { code: "start it" } }, { name: "python_exec", args: { code: "tail it" } }], configExtra: ON, onNative: host.onNative,
        onStep: (_bg, e) => { if (e.awaitingApproval) cards.push({ seq: e.seq, tool: e.tool }); },
        insideAnswer: async (msg) => {
            if (msg.code !== "tail it") return notInDialect;
            got.tail = await wireCall(worker, msg.wire, "tasks.tail", [id]);
            got.fetch = await wireCall(worker, msg.wire, "fetch", [NEVER]);
            got.table = await wireCall(worker, msg.wire, "table", [SHEET]);
            host.finish();
            return { ok: true, value: "tailed", stdout: "" };
        },
    });
    assert.equal(pyRuns.length, 1, "control: only the first cell ran on the full path");
    assert.equal(got.tail.error, undefined, JSON.stringify(got.tail));
    assert.deepEqual([got.tail.value.id, got.tail.value.status], [id, "running"]);
    assert.deepEqual(got.fetch.error, { code: "Asks", message: `ml.fetch(${JSON.stringify(NEVER)}) is not among this run's fetches, and fetching it needs approval` });
    assert.deepEqual(got.table.error, { code: "Asks", message: "it reads the Google Sheet sheetid123 with the person's login, which needs their approval" });
    assert.equal(cards.filter((c) => c.tool === "python_exec").length, 1, `no card from the inside try's tail, fetch or table: ${JSON.stringify(cards)}`);
    assert.ok(!cards.some((c) => c.tool === "table" || c.tool === "fetch"), `no fetch or sheet card: ${JSON.stringify(cards)}`);
    assert.ok(!JSON.stringify(toolResults).includes("sheetid123"), "no Sheet was read");
});
