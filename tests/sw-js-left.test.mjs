// sw-js-left.test.mjs — the task a no-tab JavaScript cell becomes when it left `ml` calls open (src/sw/sw-js-left.ts,
// docs/spec/JS_SANDBOX.md, "What a cell leaves running"): each text the model reads, the cancel, the cap and the tail.
// The real sw-tasks.ts and sw-asks.ts under a mocked `chrome`; the kept cell is played.

import { test, mock, after } from "node:test";
import assert from "node:assert/strict";

globalThis.chrome = {
    runtime: { id: "test", sendMessage: async () => ({}), onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}` },
    storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} }, session: { get: async () => ({}), set: async () => {}, remove: async () => {} }, sync: { get: async (d) => ({ ...(d ?? {}) }) }, onChanged: { addListener() {} } },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
};
const { detachJsLeft } = await import("../src/sw/sw-js-left.ts");
const { taskAction, taskRowsOf, endTurnTasks, endTasks } = await import("../src/sw/sw-tasks.ts");
const { jsLeftText } = await import("../src/agent/js-left.ts");
const { JS_KEPT_TEXT, JS_BOUND_TEXT } = await import("../src/js-sandbox/limits.ts");
const { OUTPUT_CAP } = await import("../src/contract/contract-pointers.ts");

const MIN = 60_000;
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
const DONE = { ok: true, answered: 2, failed: 0, logs: [], droppedLogChars: 0, broken: false };
let n = 0;
/** Ends every cell a row left running: its cap's timer would hold this file open. */
const open = [];
after(async () => { for (const end of open) end(DONE); await flush(); });

/** A kept cell as a task of a fresh run: `end(x)` ends it, `cancels` counts its cancels, `lines` is what it printed so far. */
function leftTask({ capMs = 60 * MIN, age = 0, lines = [], code = "ml.sh.run(['x']); return 1" } = {}) {
    const runId = `run-js-left-${++n}`;
    let end, cancels = 0;
    const ended = new Promise((r) => { end = r; });
    open.push(end);
    const left = { handle: `mlw-t${n}`, ended, lines: async () => lines, cancel: async () => { cancels++; end({ ok: false, stop: "cancelled", message: "", logs: lines.map((text) => ({ level: "log", text })), droppedLogChars: 0, broken: false }); } };
    const id = detachJsLeft(left, { runId, code, seq: 4, startedMs: Date.now() - age, capMs });
    const row = () => taskRowsOf(runId).find((t) => t.id === id);
    return { runId, id, row, end: async (x) => { end(x); await flush(); return row(); }, cancels: () => cancels };
}

// --- what the model reads ---

test("the sentence after a cell's answer names the task, and the one at the count bound names the bound", () => {
    assert.equal(jsLeftText("t1a2b3c"), "Still running: work this cell started is task t1a2b3c. It runs on after your answer. `task` can await or cancel it.");
    assert.equal(JS_KEPT_TEXT, "Its unfinished calls were cancelled: this run already keeps 2 cells running in the background.");
});

test("each end reads its own text and status: done with the calls counted, a bound failed with its sentence, a lost sandbox failed", async () => {
    const ends = [
        [DONE, "done", "Everything this cell left running has ended. Calls answered after it returned: 2."],
        [{ ...DONE, failed: 1, first: { member: "sh.run", code: "Denied" } }, "done", "Everything this cell left running has ended. Calls answered after it returned: 2. 1 of them failed, the first: sh.run: Denied."],
        [{ ok: false, stop: "time", message: JS_BOUND_TEXT.time, logs: [], droppedLogChars: 0, broken: false }, "failed", `What this cell left running was ended. ${JS_BOUND_TEXT.time}`],
        [{ ok: false, stop: "kill", message: JS_BOUND_TEXT.kill, logs: [], droppedLogChars: 0, broken: true }, "failed", `What this cell left running was ended. ${JS_BOUND_TEXT.kill}`],
        [{ ok: false, stop: "lost", message: "", logs: [], droppedLogChars: 0, broken: true }, "failed", "What this cell left running was ended: the run's JavaScript sandbox had to be restarted."],
    ];
    for (const [end, status, text] of ends) {
        const row = await leftTask().end(end);
        assert.deepEqual([row.status, row.text], [status, text]);
    }
});

test("lines printed after the return follow under console:, cut at an exec's cap with the whole kept", async () => {
    const line = "abcdefghi ".repeat(OUTPUT_CAP.exec.default / 5);
    const short = await leftTask().end({ ...DONE, logs: [{ level: "log", text: "one" }, { level: "warn", text: "two" }] });
    assert.match(short.text, /returned: 2\.\n\nconsole:\none\ntwo$/);
    const long = await leftTask().end({ ...DONE, logs: [{ level: "log", text: line }] });
    assert.ok(long.text.length < line.length, "the row's text is cut");
    assert.ok(long.chars === undefined || long.chars > line.length, "what is kept whole is the whole");
});

test("a tail reads what was printed so far, and says so when that is nothing", async () => {
    const quiet = leftTask(), loud = leftTask({ lines: ["one", "two\nthree"] });
    assert.match(await taskAction(quiet.runId, { op: "tail", id: quiet.id }), /It has printed nothing since its script returned\.$/);
    const t = await taskAction(loud.runId, { op: "tail", id: loud.id, lines: 2 });
    const text = typeof t === "string" ? t : t.content;
    assert.match(text, /two\nthree/);
    assert.doesNotMatch(text, /one/);
});

// --- what ends it ---

test("the model's cancel ends the cell once and reads that its calls are not undone; its row is cancelled", async () => {
    const k = leftTask();
    const text = await taskAction(k.runId, { op: "cancel", id: k.id });
    await flush();
    assert.equal(text, `task ${k.id}: the cell and everything it left running have stopped. Calls it had already made are not undone.`);
    assert.deepEqual([k.cancels(), k.row().status], [1, "cancelled"]);
    assert.equal(await taskAction(k.runId, { op: "await", id: k.id }), `task ${k.id} cancelled: the cell and everything it left running have stopped. Calls it had already made are not undone.`, "asked for again, under the other prefix");
});

test("the cap counts from the cell's start and ends it with the person's limit named", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000_000 });
    try {
        const k = leftTask({ capMs: 5 * MIN, age: 2 * MIN });
        mock.timers.tick(3 * MIN - 1);
        assert.equal(k.cancels(), 0);
        mock.timers.tick(1);
        await flush();
        assert.deepEqual([k.cancels(), k.row().status, k.row().text], [1, "cancelled", "stopped: it reached the limit of 5 min"]);
    } finally { mock.timers.reset(); }
});

test("a cancel nobody here asked for is the sandbox's own copy of the cap", async () => {
    const row = await leftTask({ capMs: 5 * MIN }).end({ ok: false, stop: "cancelled", message: "", logs: [], droppedLogChars: 0, broken: false });
    assert.deepEqual([row.status, row.text], ["cancelled", "stopped: it reached the limit of 5 min"]);
});

test("the turn's end leaves it running; the session's end cancels it", async () => {
    const k = leftTask();
    await endTurnTasks(k.runId);
    assert.deepEqual([k.cancels(), k.row().status], [0, "running"]);
    await endTasks(k.runId, "deleted");
    assert.equal(k.cancels(), 1);
});

test("its row names the cell's own first line and step", () => {
    const k = leftTask({ code: "const a = 1;\nreturn a" });
    assert.equal(k.row().step, 4);
    assert.equal(k.row().tool, "exec");
});
