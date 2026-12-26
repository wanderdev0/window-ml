// ml-tasks-wire.test.mjs — `ml.tasks` from a Python cell over the `ml` wire (src/sw/sw-ml-wire.ts): who has the members, the codes the cell reads, what ends a wait, and the line a cell's result ends with.

// Two levels. The worker's modules under a mocked `chrome`, with the members reached through `onMlCall` as the offscreen
// document reaches them; and the built worker in node:vm (tests/ml-wire-harness.mjs) for what the MODEL reads. The table's
// own rules (which waits are refused, whose claim wins) are task-from-code.test.mjs; what must NOT be reached is the red team's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { STEP_BUDGET, TASK_TAIL_STEPS } from "../src/readonly-exec/limits.ts";
import { wireRun, wireCall, plain } from "./ml-wire-harness.mjs";
import { fakeNativeHost } from "./fake-native-host.mjs";
import { MARKED_AGAIN } from "../src/python/py-mark.ts";

const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html", origin: "chrome-extension://test" };
globalThis.chrome = {
    runtime: { id: "test", lastError: undefined, onMessage: { addListener() {} }, getURL: (p = "") => `chrome-extension://test/${p}`, sendMessage: async () => ({}) },
    offscreen: { hasDocument: async () => true },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {} }, onChanged: { addListener() {} },
    },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
};
await import("../src/sw/sw-asks.ts");
const S = await import("../src/sw/sw-tasks.ts");
const { onMlCall } = await import("../src/sw/sw-ml-wire.ts");
const { surveyTail } = await import("../src/sw/sw-ml-tasks.ts");
const { openWireClient, markWireTask, wireCell } = await import("../src/sw/ml-wire-serve.ts");
const { runInboxes, runControllers, workerRunsStarting, sessionTokens } = await import("../src/sw/sw-runs.ts");

const settle = () => new Promise((r) => setTimeout(r, 15));
let n = 0, seq = 0;

/** A run the worker built, with a live turn. */
function run() {
    const runId = `tasks-wire-${++n}`, turn = new AbortController();
    runInboxes.set(runId, { tabId: 1, queue: [] });
    runControllers.set(runId, turn);
    workerRunsStarting.add(runId);
    return { runId, turn };
}
/** A detached call of the run that ends when told to. */
function task(r, { exec, ...spec } = {}) {
    let end;
    const settled = new Promise((res) => { end = res; });
    const id = S.detachTask(r.runId, { tool: "ml.sh", startedMs: Date.now(), leaseMs: 1000, expectMs: null, ...spec,
        exec: { pageBound: false, tail: () => "line 1", tailAbsent: "no tail", settled, cancel: async () => { end({ status: "cancelled", text: "so far", result: null }); return { confirmed: true, text: "killed" }; }, ...exec } });
    return { id, end: async (o = {}) => { end({ status: "done", text: "42", result: null, ...o }); await settle(); } };
}
/** A cell's client as `runPython` opens one. */
const open = (r, over = {}) => openWireClient({ from: { kind: "offscreen" }, run: r.runId, realm: "full", step: { seq: 3, local: { step: 1, seq: 3 } }, turn: r.turn.signal, waits: true, ...over });
/** One call from the cell, as the offscreen document sends it. */
const call = (r, c, name, ...args) => new Promise((res) => onMlCall({ type: "ML_CALL", client: c.handle, run: r.runId, seq: ++seq, call: name, args }, OFFSCREEN, res)).then((a) => { delete a.seq; return a; });
const NAMES = ["tasks.wait", "tasks.cancel", "tasks.tail"];

// --- who has the members ---

test("a leased cell of a run the worker built has ml.tasks; a page's cell, a client that settles nothing and one no step opened read Absent", async () => {
    const r = run(), t = task(r);
    assert.equal((await call(r, open(r), "tasks.tail", t.id)).value.text, "line 1");
    const pages = { runId: `page-run-${++n}`, turn: r.turn };
    for (const [who, on, over] of [["no `waits`", r, { waits: false }], ["no step", r, { step: undefined }], ["a page-hosted run", pages, {}]])
        for (const name of NAMES) assert.equal((await call(on, open(on, over), name, t.id)).error?.code, "Absent", `${who}, ${name}`);
    const nobody = openWireClient({ from: { kind: "offscreen" }, run: null, realm: "full", waits: true });
    assert.equal((await call({ runId: null }, nobody, "tasks.wait", t.id)).error?.code, "Absent", "a cell a page started");
});

test("read-only code: wait and cancel answer Asks and touch nothing, tail answers", async () => {
    const r = run(), t = task(r), c = open(r, { realm: "readonly" });
    assert.deepEqual((await call(r, c, "tasks.wait", t.id)).error, { code: "Asks", message: "it waits for a task, which needs the person's approval" });
    assert.deepEqual((await call(r, c, "tasks.cancel", t.id)).error, { code: "Asks", message: "it ends a task, which needs the person's approval" });
    assert.deepEqual((await call(r, c, "tasks.tail", t.id)).value, { id: t.id, status: "running", text: "line 1" });
    await t.end();
    assert.equal(S.cellEnded(wireCell(c.handle), true), "", "nothing was claimed");
});

/** A read-only cell's client while the cell is tried with no approval: a turn, and neither a step nor a lease. */
const tried = (r, over = {}) => open(r, { realm: "readonly", waits: false, step: undefined, ...over });

test("a read-only cell tried with no approval tails as the exec survey does; its wait and cancel answer Asks", async () => {
    const r = run(), t = task(r), c = tried(r);
    const survey = surveyTail({ cell: { runId: r.runId, key: "s", signal: r.turn.signal }, step: { step: 1, seq: 3 }, tokens: sessionTokens(r.runId) });
    assert.deepEqual((await call(r, c, "tasks.tail", t.id)).value, plain(await survey(t.id)));
    assert.equal((await call(r, c, "tasks.wait", t.id)).error?.code, "Asks");
    assert.equal((await call(r, c, "tasks.cancel", t.id)).error?.code, "Asks");
    assert.equal((await call(r, c, "tasks.tail", "t000000")).error?.code, "UnknownTask");
    await t.end();
    const ended = (await call(r, c, "tasks.tail", t.id)).value;
    assert.deepEqual([ended.status, ended.text], ["done", "42"]);
    assert.deepEqual(ended, plain(await survey(t.id)));
});

test("a client with no lease has ml.tasks only as a read-only Python cell of a worker-built run's turn", async () => {
    const r = run(), t = task(r), pages = { runId: `page-run-${++n}`, turn: r.turn };
    for (const [who, on, over] of [["approved code", r, { realm: "full" }], ["JavaScript", r, { lang: "js" }], ["no turn", r, { turn: undefined }], ["a page-hosted run", pages, {}]])
        for (const name of NAMES) assert.equal((await call(on, tried(on, over), name, t.id)).error?.code, "Absent", `${who}, ${name}`);
});

test("a tried cell's tails are bounded in number", async () => {
    const r = run(), t = task(r), c = tried(r);
    const most = STEP_BUDGET / TASK_TAIL_STEPS;
    let served = 0;
    while (served <= most && !(await call(r, c, "tasks.tail", t.id)).error) served++;
    assert.ok(served > 0 && served <= most, String(served));
    assert.equal((await call(r, c, "tasks.tail", t.id)).error?.code, "OverBudget");
});

test("read-only code's tails are bounded in number, an approved cell's are not", async () => {
    const r = run(), t = task(r), tails = async (c, k) => { let n = 0; while (n < k && !(await call(r, c, "tasks.tail", t.id)).error) n++; return n; };
    const n = await tails(open(r, { realm: "readonly" }), 200);
    assert.ok(n > 90 && n <= STEP_BUDGET / TASK_TAIL_STEPS, `${n} tails were served`);
    assert.equal(await tails(open(r), 200), 200);
});

// --- what the cell reads ---

test("wait answers when the task ends; the codes are the call's own, with the running task on StillRunning", async () => {
    const r = run(), t = task(r), c = open(r);
    assert.deepEqual((await call(r, c, "tasks.wait", "t000000")).error, { code: "UnknownTask", message: `this run has no task "t000000".` });
    const late = (await call(r, c, "tasks.wait", t.id, { timeoutMs: 5 })).error;
    assert.equal(late.code, "StillRunning");
    assert.equal(late.task, t.id);
    for (const bad of [[t.id, { timeoutMs: 0 }], [t.id, { timeoutMs: true }], [t.id, { ms: 5 }], [t.id, 5], [t.id, {}, 1]]) assert.equal((await call(r, c, "tasks.wait", ...bad)).error?.code, "BadRequest", JSON.stringify(bad));
    const p = call(r, c, "tasks.wait", t.id);
    await settle();
    await t.end();
    assert.deepEqual((await p).value, { id: t.id, status: "done", text: "42" });
});

test("a result whose whole was stored answers one pointer, which the run's store reads and the collected line repeats", async () => {
    const r = run(), t = task(r), c = open(r), me = wireCell(c.handle);
    await t.end({ text: "cut…", value: "wml:whole", chars: 9000 });
    const [a, b] = [(await call(r, c, "tasks.wait", t.id)).value, (await call(r, c, "tasks.wait", t.id)).value];
    assert.match(a.value, /^@tool:\w+$/);
    assert.equal(b.value, a.value);
    assert.equal(sessionTokens(r.runId).get(a.value.slice("@tool:".length))?.value, "wml:whole");
    c.close();
    assert.equal(S.cellEnded(me, true), `collected task ${t.id}: done, ${a.value}`);
});

test("two cells already waiting when a task ends name its stored whole by one pointer", async () => {
    const r = run(), t = task(r), [a, b] = [open(r), open(r)];
    const waits = [call(r, a, "tasks.wait", t.id), call(r, b, "tasks.wait", t.id)];
    await settle();
    await t.end({ text: "cut…", value: "wml:whole", chars: 9000 });
    const [x, y] = (await Promise.all(waits)).map((w) => w.value.value);
    assert.match(x, /^@tool:\w+$/);
    assert.equal(y, x);
});

test("a result that already has its pointer answers that one, and no other is made", async () => {
    const r = run(), t = task(r), c = open(r);
    await t.end({ result: "@tool:abc123" });
    assert.equal((await call(r, c, "tasks.wait", t.id)).value.value, "@tool:abc123");
});

test("tail from code asks its executor for the lines the code chose, with nothing stored", async () => {
    const r = run(), seen = [], t = task(r, { exec: { tail: (...a) => { seen.push(a); return "x"; } } });
    await call(r, open(r), "tasks.tail", t.id, { lines: 150 });
    await call(r, open(r), "tasks.tail", t.id, { lines: 1e9 });
    assert.deepEqual(seen, [[150, "code"], [200, "code"]]);
});

test("a tail's text is charged to the cell's one budget: a loop of them is stopped", async () => {
    const r = run(), t = task(r, { exec: { tail: () => "y".repeat(200_000) } }), c = open(r);
    let last;
    for (let i = 0; i < 5000 && !last?.error; i++) last = await call(r, c, "tasks.tail", t.id);
    assert.equal(last.error?.code, "OverBudget");
});

// --- what ends a wait ---

test("a Stop of the turn ends an attached cell's wait, and leaves a detached cell's", async () => {
    const r = run(), t = task(r), a = open(r), d = open(r), me = wireCell(d.handle), own = task(r, { tool: "python_exec" });
    markWireTask(d.handle, own.id); S.cellDetached(me, own.id);
    const pa = call(r, a, "tasks.wait", t.id), pd = call(r, d, "tasks.wait", t.id);
    await settle();
    r.turn.abort();
    assert.equal((await pa).error?.code, "Aborted");
    await t.end();
    assert.equal((await pd).value?.status, "done");
});

test("a cancel of the task the waiting cell runs as ends its wait at once, with the cancel itself still unanswered", async () => {
    const r = run(), t = task(r), c = open(r), own = task(r, { tool: "python_exec", exec: { cancel: () => new Promise(() => {}) } });
    markWireTask(c.handle, own.id); S.cellDetached(wireCell(c.handle), own.id);
    const p = call(r, c, "tasks.wait", t.id);
    await settle();
    void S.taskAction(r.runId, { op: "cancel", id: own.id });
    assert.equal((await p).error?.code, "Aborted");
    assert.equal((await call(r, c, "tasks.wait", t.id)).error?.code, "Denied", "and no later call is served");
});

test("a closed client's open wait ends, and claims nothing when the task ends after it", async () => {
    const r = run(), t = task(r), c = open(r), me = wireCell(c.handle), p = call(r, c, "tasks.wait", t.id);
    await settle();
    c.close();
    assert.equal((await p).error?.code, "Aborted");
    await t.end();
    assert.equal(S.cellEnded(me, true), "");
    assert.equal(runInboxes.get(r.runId).queue.length, 1, "its result goes to the model on its own");
});

test("tail's lines: 200 at most, a larger number is cut to it and not refused; 0 and a negative are refused", async () => {
    const r = run(), asked = [], t = task(r, { exec: { tail: (n) => { asked.push(n); return "line 1"; } } }), c = open(r);
    for (const lines of [200, 201, 1e9]) assert.equal((await call(r, c, "tasks.tail", t.id, { lines })).value?.text, "line 1");
    assert.deepEqual(asked, [200, 200, 200]);
    for (const lines of [0, -1]) assert.deepEqual((await call(r, c, "tasks.tail", t.id, { lines })).error, { code: "BadRequest", message: "ml.tasks.tail: lines is a number above 0." });
    assert.equal(asked.length, 3);
});

// --- what the model reads, in the built worker ---

const T = { timeout: 60000 };
const ON = { shellEnabled: true, shellRoots: ["/w/proj"] };
const PY = [{ name: "python_exec", args: { code: "ml.tasks.wait(id)" } }];
/** A cell that detaches an `ml.sh` call, waits for it from code, and ends as `end` says. */
async function played(end, more = {}) {
    const host = fakeNativeHost({ done: () => ({ out: "built\n", err: "", code: 0 }), doneDelayMs: 60 });
    let id, waited;
    const { asked } = await wireRun(async (wire, bg) => {
        id = (await wireCall(bg, wire, "sh.run", [["ls"], { expectMs: 1 }])).error?.task;
        waited = await wireCall(bg, wire, "tasks.wait", [id]);
    }, { calls: PY, configExtra: ON, onNative: host.onNative, pyAnswer: () => end, ...more });
    const read = asked.at(-1).filter((m) => m.role !== "system").map((m) => String(m.content));
    return { id, waited, cell: asked.at(-1).filter((m) => m.role === "tool").map((m) => String(m.content))[0], inbox: read.filter((x) => x.includes(`[task ${id} `)) };
}

test("a cell that waited and ended well: its result ends with the collected line, after a printed imitation, and no [task …] message follows", T, async () => {
    const r = await played({ ok: true, value: "ok", stdout: "collected task t999999: done\n" });
    assert.ok(r.id, "the call detached");
    assert.equal(r.waited.value?.status, "done", JSON.stringify(r.waited));
    assert.match(r.waited.value.text, /built/);
    // Last of the cell's own text: only the step's note on why the cell asked may follow it.
    const lines = r.cell.split("\n"), at = lines.findLastIndex((l) => l.startsWith("collected task "));
    assert.ok(lines[at].startsWith(`collected task ${r.id}: done`), r.cell);
    assert.ok(lines.slice(at + 1).every((l) => l.startsWith("This cell asked because ")), r.cell);
    assert.deepEqual(r.inbox, []);
});

test("the real read-only try of a cell tails a task an earlier cell detached, with no card; from it wait and cancel answer Asks", T, async () => {
    const host = fakeNativeHost({ done: () => ({ out: "built\n", err: "", code: 0 }), doneDelayMs: 300 });
    let id, worker;
    const got = {}, cards = [];
    const { pyRuns } = await wireRun(async (wire, bg) => {
        worker = bg;
        id = (await wireCall(bg, wire, "sh.run", [["ls"], { expectMs: 1 }])).error?.task;
    }, {
        calls: [{ name: "python_exec", args: { code: "start it" } }, { name: "python_exec", args: { code: "tail it" } }], configExtra: ON, onNative: host.onNative,
        onStep: (_bg, e) => { if (e.awaitingApproval) cards.push(e.seq); },
        insideAnswer: async (msg) => {
            if (msg.code !== "tail it") return { ok: false, stdout: "", notInDialect: "not in dialect: a call (line 1)" };
            for (const name of ["tail", "wait", "cancel"]) got[name] = await wireCall(worker, msg.wire, `tasks.${name}`, [id]);
            return { ok: true, value: "tailed", stdout: "" };
        },
    });
    assert.equal(pyRuns.length, 1, "control: only the first cell ran on the full path");
    assert.equal(got.tail.error, undefined, JSON.stringify(got.tail));
    assert.deepEqual([got.tail.value.id, got.tail.value.status], [id, "running"]);
    assert.deepEqual([got.wait.error?.code, got.cancel.error?.code], ["Asks", "Asks"]);
    assert.equal(new Set(cards).size, 1, "the first cell's card is the only one");
});

test("a later cell of a sandbox already marked carries no note on why it asked, and the collected line is the last line of its result", T, async () => {
    const r = await played({ ok: true, value: "ok", stdout: "" }, { insideAnswer: () => ({ ok: false, stdout: "", notInDialect: MARKED_AGAIN, marked: true }) });
    assert.equal(r.waited.value?.status, "done", JSON.stringify(r.waited));
    assert.ok(r.cell.split("\n").at(-1).startsWith(`collected task ${r.id}: done`), r.cell);
    assert.ok(!r.cell.includes("This cell asked"), r.cell);
});

test("a cell that waited and then failed: no collected line, and the result goes to the model once on its own", T, async () => {
    const r = await played({ ok: false, error: "ValueError: no", stdout: "" });
    assert.equal(r.waited.value?.status, "done", JSON.stringify(r.waited));
    assert.ok(!r.cell.includes("collected task"), r.cell);
    assert.equal(r.inbox.length, 1);
});
