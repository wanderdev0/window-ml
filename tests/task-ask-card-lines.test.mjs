// task-ask-card-lines.test.mjs — what the task-ask card reads before it draws (src/task-asks.ts): which seq it answers
// under, whether it still offers buttons, the times on its lines, its expiry timer, and the counted lines a call refused
// without a card leaves on its task's step (docs/spec/ASYNC_CALLS.md, "The card"; slice 2b).
import { test } from "node:test";
import assert from "node:assert/strict";
import "./stub-css.mjs";
const {
    taskSeqOf, taskCardLook, taskClock, taskAskSubline, taskAskExpiryLine, taskRefusedLines, armTaskExpiry,
    MAX_ASKS_PER_STEP, MAX_WAITING_TASK_ASKS, TASK_ASK_HEADER, TASK_ASK_TIPS, TASK_ASK_LOST, TASK_ASK_ELSEWHERE,
} = await import("../src/task-asks.ts");
const { TaskAskStepLines, taskAskStepCount } = await import("../src/sidebar/transcript/task-ask-card.tsx");
const { ChatStore } = await import("../src/chat/chat-store.ts");
const { FakeHost } = await import("../src/chat/fake-host.ts");
const { hostServices } = await import("../src/chat/host-services.ts");
const { dayLabel, hhmmss } = await import("../src/sidebar/timestamps.ts");

// Every number in task differs from the others, so a card that mixes them up fails here (the coordinator's ruling: seq
// answers, step reveals, localStep is shown).
const T0 = new Date(2026, 11, 19, 9, 41, 0).getTime();
const task = (over = {}) => ({ id: "t1", step: 3, localStep: 2, seq: 7, detachedAt: T0, ...over });
const ask = (over = {}) => ({ id: "a0123456789abcdef01234567", kind: "sh", facts: { argv: ["git", "status"] }, state: "pending", raisedAt: T0 + 60_000, task: task(), expiresAt: T0 + 360_000, ...over });
const hm = (ts) => hhmmss(ts).slice(0, 5);

// --- the seq a card answers under: task.seq, never derived ---

test("the card answers under task.seq, a whole non-negative number, and under nothing else", () => {
    assert.equal(taskSeqOf(ask()), 7);
    assert.equal(taskSeqOf(ask({ task: task({ seq: 0 }) })), 0);
    for (const seq of [undefined, null, "7", -1, 1.5, NaN, Infinity, 2 ** 60]) {
        assert.equal(taskSeqOf(ask({ task: task({ seq }) })), undefined, `seq ${String(seq)} names no gate`);
    }
    const { seq: _drop, ...noSeq } = task();
    assert.equal(taskSeqOf(ask({ task: noSeq })), undefined, "no task.seq: the step number is never used in its place");
});

// --- whether the card offers buttons ---

test("a waiting ask on a live run before its expiry offers buttons; after it, the card keeps its place with none", () => {
    assert.equal(taskCardLook(ask(), { live: true, now: T0 + 120_000, expired: false }), "waiting");
    assert.equal(taskCardLook(ask(), { live: true, now: T0 + 360_000, expired: false }), "expired");
    assert.equal(taskCardLook(ask(), { live: true, now: T0 + 120_000, expired: true }), "expired", "once the card's own timer fired, a clock set backwards does not bring the buttons back");
    assert.equal(taskCardLook(ask({ expiresAt: undefined }), { live: true, now: T0 + 10 ** 9, expired: false }), "waiting", "no expiresAt: the worker's own timeout settles it");
});

test("lost is drawn only when the run is not live, never on a timer", () => {
    assert.equal(taskCardLook(ask(), { live: false, now: T0 + 120_000, expired: false }), "lost");
    assert.equal(taskCardLook(ask(), { live: true, now: T0 + 10 ** 9, expired: true }), "expired", "past expiry on a live run is not lost");
});

test("a settled ask reads settled from the worker's own state, and a state this reader does not know reads ended", () => {
    for (const state of ["allowed", "denied", "timeout"]) assert.equal(taskCardLook(ask({ state }), { live: true, now: T0, expired: false }), "settled");
    assert.equal(taskCardLook(ask({ state: "ended", taskEnd: "finished" }), { live: true, now: T0, expired: false }), "settled");
    assert.equal(taskCardLook(ask({ state: "ended", taskEnd: "vanished" }), { live: true, now: T0, expired: false }), "ended");
    assert.equal(taskCardLook(ask({ state: "withdrawn" }), { live: true, now: T0, expired: false }), "ended");
});

// --- the line on a surface with no card: whether the question still waits ---

/** The text a vnode tree draws. */
const textOf = (v) => v == null || typeof v === "boolean" ? "" : Array.isArray(v) ? v.map(textOf).join("") : typeof v === "object" ? textOf(v.props?.children) : String(v);
const drawn = (over = {}, at = {}) => textOf(TaskAskStepLines({ asks: [ask({ expiresAt: Date.now() + 300_000, ...over })], live: false, tasksRun: true, ...at }));

test("the turn ended and the cell still waits on its question: the line says it waits and where it is answered", () => {
    assert.equal(drawn(), TASK_ASK_ELSEWHERE);
    assert.equal(TASK_ASK_ELSEWHERE, "Still waiting for approval. Answer it in the browser that runs this session.");
    assert.equal(drawn({ expiresAt: undefined }), TASK_ASK_ELSEWHERE, "no expiresAt: the worker's own timeout settles it");
});

test("the question is gone: no task of the run is running, or its time has passed, or it is settled", () => {
    assert.equal(drawn({}, { tasksRun: false }), TASK_ASK_LOST);
    assert.equal(drawn({}, { tasksRun: undefined }), TASK_ASK_LOST, "a surface that cannot say");
    assert.equal(drawn({ expiresAt: Date.now() - 1 }), TASK_ASK_LOST);
    assert.equal(drawn({ expiresAt: "soon" }), TASK_ASK_LOST, "a malformed time promises nothing");
    assert.equal(drawn({ state: "ended", taskEnd: "cancelled" }), "The cell ended before you answered: it was cancelled.");
    assert.equal(drawn({ state: "allowed" }), "Approved.");
});

test("a live run draws no line for a waiting question, whatever its tasks do", () => {
    for (const tasksRun of [true, false, undefined]) assert.equal(drawn({}, { live: true, tasksRun }), "");
});

test("only a question the cell still waits on is drawn outside the step's fold, and the fold does not count it", () => {
    const at = { expiresAt: Date.now() + 300_000 };
    const asks = [ask({ ...at }), ask({ ...at, id: "a1123456789abcdef01234567", state: "allowed" }),
        ask({ ...at, id: "a2123456789abcdef01234567", state: "denied", refused: "limit", note: "refused" })];
    const draw = (only, tasksRun = true) => textOf(TaskAskStepLines({ asks, live: false, tasksRun, only }));
    const counted = taskRefusedLines(asks).join("");
    assert.equal(draw("waiting"), TASK_ASK_ELSEWHERE);
    assert.equal(draw("ended"), `Approved.${counted}`);
    assert.equal(taskAskStepCount(asks, false, true), 2);
    assert.equal(draw("waiting", false), "", "no task runs: nothing waits");
    assert.equal(draw("ended", false), `${TASK_ASK_LOST}Approved.${counted}`);
    assert.equal(taskAskStepCount(asks, false, false), 3);
});

test("the chat page reads whether a task runs from the runtime's summary, not from the session's status", async () => {
    const fake = new FakeHost({ runtimes: [{ id: "laptop", name: "laptop", kind: "browser", online: true, contractVersion: 1, capabilities: {}, grants: [{ scope: "view" }] }] });
    const store = new ChatStore(fake);
    store.start();
    try {
        const svc = hostServices(store, { kind: "web", prefs: { get: () => undefined, set() {} }, openImage() {}, saveFile() {}, copyText: async () => true });
        const add = (hash, over) => fake.addSession({ id: { runtime: "laptop", hash }, kind: "agent", status: "done", task: "t", createdTs: 1, lastTs: 1, pendingApprovals: 0, saved: true, ...over }, []);
        add("runs0001", { background: { running: 1, waiting: 0 } });
        add("read0001", { background: { running: 0, waiting: 1 } });
        add("none0001", {});
        add("live0001", { status: "running" });
        for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
        assert.equal(svc.stillLive("laptop:runs0001"), false, "control: its turn has ended");
        assert.deepEqual(["runs0001", "read0001", "none0001", "live0001", "nosuch01"].map((h) => svc.tasksRun(`laptop:${h}`)), [true, false, false, false, false]);
    } finally { store.dispose(); }
});

// --- the times on the card ---

test("a time is HH:MM on the day it is read, and carries its date on another day", () => {
    assert.equal(taskClock(T0, T0 + 3_600_000), hm(T0));
    assert.equal(taskClock(T0, T0 + 86_400_000), `${dayLabel(T0)} ${hm(T0)}`);
});

test("the subline names the per-turn step and the detach time, in the spec's words", () => {
    assert.equal(taskAskSubline(ask(), T0 + 60_000), `Detached from step 2 at ${hm(T0)}. It kept running and has reached a call that needs you.`);
    assert.equal(TASK_ASK_HEADER, "An earlier cell is asking for approval");
});

test("the expiry line reads the ask's own expiresAt: a queued ask shown late shows its call's arrival plus five minutes, not now plus five", () => {
    const late = ask({ raisedAt: T0 + 240_000 });   // queued behind its task's other ask, shown four minutes after its call arrived
    assert.equal(taskAskExpiryLine(late, T0 + 240_000), `If no one answers by ${hm(T0 + 360_000)}, this call does not run.`);
    assert.equal(taskAskExpiryLine(ask({ expiresAt: T0 + 360_000 + 86_400_000 }), T0), `If no one answers by ${dayLabel(T0 + 86_400_000)} ${hm(T0 + 360_000)}, this call does not run.`);
    assert.equal(taskAskExpiryLine(ask({ expiresAt: undefined }), T0), null, "no expiresAt, no line");
    assert.equal(taskAskExpiryLine(ask({ expiresAt: "soon" }), T0), null, "a malformed one draws no line");
});

test("the three buttons' tips are the spec's words", () => {
    assert.deepEqual(TASK_ASK_TIPS, {
        approve: "Run this call. The cell carries on.",
        deny: "Refuse this call. The cell gets an error it can handle, and carries on.",
        rest: "Refuse this call and any later call from this cell that would ask you. Calls your policies allow still run, and other tasks are not affected.",
    });
});

// --- the expiry timer: one per card ---

/** A clock and a setTimeout the test drives. */
function fakeTimers(start) {
    const t = { now: start, armed: [], cleared: 0 };
    t.setTimeout = (fn, ms) => { const h = { fn, at: t.now + ms, ms }; t.armed.push(h); return h; };
    t.clearTimeout = (h) => { const i = t.armed.indexOf(h); if (i >= 0) { t.armed.splice(i, 1); t.cleared++; } };
    t.run = (to) => { t.now = to; for (const h of t.armed.filter((x) => x.at <= to)) { t.armed.splice(t.armed.indexOf(h), 1); h.fn(); } };
    return t;
}

test("the expiry timer fires once, at expiresAt, and a far expiresAt is clamped so it never fires early", () => {
    const t = fakeTimers(T0);
    let fired = 0;
    armTaskExpiry(T0 + 300_000, () => t.now, () => fired++, t);
    assert.equal(t.armed.length, 1, "one timer for the card");
    t.run(T0 + 299_999);
    assert.equal(fired, 0);
    t.run(T0 + 300_000);
    assert.equal(fired, 1);
    t.run(T0 + 10 ** 9);
    assert.equal(fired, 1, "fires once");

    const far = fakeTimers(T0);
    let farFired = 0;
    armTaskExpiry(T0 + 2 ** 40, () => far.now, () => farFired++, far);
    assert.ok(far.armed[0].ms <= 2 ** 31 - 1, "clamped to what setTimeout can hold, which would otherwise fire at once");
    far.run(T0 + 2 ** 31);
    assert.equal(farFired, 0, "re-checked at fire: not yet due, so it re-arms");
    assert.equal(far.armed.length, 1);
});

test("the expiry timer is cleared by its card's cleanup (unmount, settle) and never fires after", () => {
    const t = fakeTimers(T0);
    let fired = 0;
    const clear = armTaskExpiry(T0 + 300_000, () => t.now, () => fired++, t);
    clear();
    assert.equal(t.cleared, 1);
    t.run(T0 + 10 ** 9);
    assert.equal(fired, 0);
    let past = 0;
    armTaskExpiry(T0 - 1, () => T0, () => past++, fakeTimers(T0));
    assert.equal(past, 1, "already past: fires at once, with no timer");
});

// --- a call refused without a card: one counted line per task per cause, at the task's step ---

const refused = (refusedCause, n, over = {}) => Array.from({ length: n }, (_, i) => ask({ id: `r${refusedCause}${i}${over.task?.id ?? ""}`, state: "denied", refused: refusedCause, note: "the reason", ...over }));

test("Deny the rest's refusals: one line, n=1 its own form", () => {
    assert.deepEqual(taskRefusedLines(refused("rest", 1)), ["A later call from this cell was refused without asking you, because you denied its remaining asks."]);
    assert.deepEqual(taskRefusedLines(refused("rest", 3)), ["3 later calls from this cell were refused without asking you, because you denied its remaining asks."]);
});

test("on_ask refuse's refusals: one line, n=1 its own form", () => {
    assert.deepEqual(taskRefusedLines(refused("option", 1)), ["A call from this cell was refused without asking you: it was detached to refuse anything that needs approval."]);
    assert.deepEqual(taskRefusedLines(refused("option", 2)), ["2 calls from this cell were refused without asking you: it was detached to refuse anything that needs approval."]);
});

test("a limit with no refusedCount is the run's waiting bound; the closing record's refusedCount is the task's 64", () => {
    assert.deepEqual(taskRefusedLines(refused("limit", 1)), [`A call from this cell was refused without asking you: the run already had ${MAX_WAITING_TASK_ASKS} calls waiting for your answer.`]);
    assert.deepEqual(taskRefusedLines(refused("limit", 4)), [`4 calls from this cell were refused without asking you: the run already had ${MAX_WAITING_TASK_ASKS} calls waiting for your answer.`]);
    assert.deepEqual(taskRefusedLines(refused("limit", 1, { refusedCount: 9 })), [`9 calls from this cell were refused without asking you: this cell had already asked ${MAX_ASKS_PER_STEP} times.`]);
    assert.deepEqual(taskRefusedLines(refused("limit", 1, { refusedCount: 1 })), [`A call from this cell was refused without asking you: this cell had already asked ${MAX_ASKS_PER_STEP} times.`]);
});

test("the figures in the limit lines are the constants', so a changed bound changes the words", () => {
    assert.equal(MAX_WAITING_TASK_ASKS, 8);
    assert.equal(MAX_ASKS_PER_STEP, 64);
    assert.ok(taskRefusedLines(refused("limit", 2))[0].includes(` ${MAX_WAITING_TASK_ASKS} calls waiting`));
    assert.ok(taskRefusedLines(refused("limit", 1, { refusedCount: 3 }))[0].includes(` ${MAX_ASKS_PER_STEP} times`));
});

test("refusedCount on a record of another cause changes nothing", () => {
    assert.deepEqual(taskRefusedLines(refused("rest", 2, { refusedCount: 40 })), taskRefusedLines(refused("rest", 2)));
    assert.deepEqual(taskRefusedLines(refused("option", 1, { refusedCount: 40 })), taskRefusedLines(refused("option", 1)));
});

test("one line per task per cause, in the order each first appeared; asks that were asked, and an unknown cause, draw no counted line", () => {
    const asks = [
        ...refused("option", 2),
        ask({ id: "shown", state: "denied" }),                       // a person's Deny: its own settled line, not counted
        ...refused("rest", 1, { task: task({ id: "t2" }) }),
        ...refused("option", 1, { task: task({ id: "t2" }) }),
        ask({ id: "odd", state: "denied", refused: "elsewhere" }),
    ];
    assert.deepEqual(taskRefusedLines(asks), [
        "2 calls from this cell were refused without asking you: it was detached to refuse anything that needs approval.",
        "A later call from this cell was refused without asking you, because you denied its remaining asks.",
        "A call from this cell was refused without asking you: it was detached to refuse anything that needs approval.",
    ]);
});

// --- the HUD: a run with a task ask waiting needs the person ---

const { onDebug, forgetSessionReduced } = await import("../src/sidebar/debug-reducer.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");
const { hasPendingGate, runIsPending } = await import("../src/sidebar/card/card-state.ts");
const { decidedSteps, askKey } = await import("../src/sidebar/ui-kit.tsx");

/** A run `hash` whose turn has ended, with these task asks folded in. */
function runWith(hash, asks) {
    forgetSessionReduced(hash);
    onDebug({ kind: "agent", id: hash, ts: 1000, save: true, session: { hash, turn: 0 }, task: "do it", model: "m", maxSteps: 5, config: null });
    onDebug({ kind: "agent-result", id: hash, ts: 1100, save: true, session: { hash, turn: 1 }, summary: "ok", steps: 3, hitCap: false });
    for (const a of asks) onDebug({ kind: "agent-task-ask", id: hash, ts: 1200, save: true, session: { hash, turn: 0 }, ask: a });
    return sessionMap.get(hash);
}

// The HUD reads the real clock: these rows' asks expire five minutes from NOW, not from the fixed T0 above.
const liveAsk = (over = {}) => ask({ expiresAt: Date.now() + 300_000, ...over });

test("a waiting task ask the panel can answer makes its run one that needs the person, after its turn ended", () => {
    const s = runWith("tacG1", [liveAsk()]);
    assert.equal(hasPendingGate(s), true);
    assert.equal(runIsPending(s), true);
});

test("a task ask past its expiresAt does not: no answer can reach it any more", () => {
    assert.equal(hasPendingGate(runWith("tacG0", [liveAsk({ expiresAt: Date.now() - 1 })])), false);
});

test("a task ask that is settled, born refused, answered here, without task.seq or with a malformed id does not", () => {
    const { seq: _drop, ...noSeq } = task();
    for (const [name, a] of [
        ["settled", liveAsk({ state: "allowed" })],
        ["born refused", liveAsk({ state: "denied", refused: "rest" })],
        ["no task.seq", liveAsk({ task: noSeq })],
        ["malformed id", liveAsk({ id: "nope" })],
        ["external", liveAsk({ external: true })],
    ]) assert.equal(hasPendingGate(runWith(`tacG2${name}`, [a])), false, name);
    const s = runWith("tacG3", [liveAsk()]);
    decidedSteps.add(askKey("tacG3", 7, liveAsk().id));
    assert.equal(hasPendingGate(s), false, "answered from this surface, before the worker's event lands");
});
