// python-left-offscreen.test.mjs — the offscreen document's half of what a returned Python cell leaves running
// (docs/spec/ASYNC_CALLS.md "(b)", item 3): who may leave anything, the wire that stays, the end, the cap, the cancel.

// src/offscreen.ts imported for real under a mocked `chrome`, a fake `Worker` and mocked timers. What the worker itself does
// with a cancel or an interrupt is real CPython's (python-left-cells.test.mjs).
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });

// --- a fake chrome and Worker around the real offscreen document ---

const listeners = [], sent = [], workers = [];
class FakeWorker {
    constructor() { this.posts = []; this.terminated = false; workers.push(this); }
    postMessage(m) { this.posts.push(m); }
    terminate() { this.terminated = true; }
    reply(data) { this.onmessage({ data }); }
    get flag() { return this.posts.find((p) => p.interruptBuffer)?.interruptBuffer; }
    /** The ids this worker was asked to end. */
    get cancels() { return this.posts.filter((p) => p.cancelLeft !== undefined).map((p) => p.cancelLeft); }
}
globalThis.Worker = FakeWorker;
globalThis.chrome = {
    runtime: {
        id: "test",
        getURL: (p) => `chrome-extension://test/${p}`,
        onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: (m) => { sent.push(m); return new Promise(() => {}); },
    },
};
await import("../src/offscreen.ts");
const { INT_AIM, INT_RUNNING, INT_SIGNAL, claimStart } = await import("../src/python/cell-left.ts");
const { CELL_DROPPED, PY_INTERRUPT_KILL_MS } = await import("../src/python/py-lease.ts");

const SW = { id: "test" };
const send = (msg, sender = SW) => new Promise((resolve) => {
    for (const fn of listeners) if (fn(msg, sender, resolve) === true) return;
    resolve(undefined);
});
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
/** A promise's value, or "pending". */
const now = async (p) => { let v = "pending"; p.then((x) => { v = x; }); await settle(); return v; };
let n = 0, from = 1;
/** Time passing in steps, so a timer set by a timer runs when it is due. */
const pass = (ms) => { for (let t = 0; t < ms; t += 250) mock.timers.tick(250); };

/** One cell of a run, posted. `left` is the service worker's permission. */
async function cell({ run = `r${++n}`, left = { capMs: 60_000, from }, sender = SW, extra = {}, starts = true } = {}) {
    const client = `c${++n}`, before = new Map(workers.map((w) => [w, w.posts.length]));
    const answer = send({ type: "PY_RUN", code: "x", hardened: true, tables: null, principal: `run:${run}`, wire: { client, run }, cell: `cell-${n}`, ...(left ? { left } : {}), ...extra }, sender);
    await settle();
    const w = workers.find((x) => x.posts.length > (before.get(x) ?? 0));
    assert.ok(w, `posted: ${JSON.stringify([extra, left, await now(answer)])}`);
    const post = w.posts.findLast((p) => p.code !== undefined);
    if (starts) w.reply({ id: post.id, started: true });
    return { cell: `cell-${n}`, w, id: post.id, post, client, run, answer, left: () => send({ type: "PY_LEFT", client }), cancel: () => send({ type: "PY_LEFT_CANCEL", client }), tail: () => send({ type: "PY_LEFT_TAIL", client }) };
}
/** A cell whose script returned with work still running. */
async function kept(o) {
    const c = await cell(o);
    c.w.reply({ id: c.id, ok: true, stdout: "", left: true });
    c.result = await c.answer;
    return c;
}
const over = (c, end = {}) => c.w.reply({ leftOver: c.id, end: { waiting: 0, error: "", ...end } });
const calls = (c) => sent.filter((m) => m.type === "ML_CALL" && m.client === c.client).length;

// --- who may leave something running ---

test("only the service worker's word, for a run's own approved cell, lets a cell leave work running", async () => {
    assert.equal((await cell()).post.left, true);
    for (const [why, o] of Object.entries({
        "not permitted": { left: null },
        "a cell tried inside the dialect": { extra: { inside: true } },
        "another principal": { extra: { principal: "own" } },
        "no start time": { left: { capMs: 60_000 } },
        "a start time that is no number": { left: { capMs: 60_000, from: "1" } },
    })) assert.equal("left" in (await cell(o)).post, false, why);
});

test("a worker that says a cell left work running, when it was not permitted, is not believed", async () => {
    const c = await cell({ left: null });
    c.w.reply({ id: c.id, ok: true, stdout: "", left: true });
    assert.equal("left" in await c.answer, false);
    assert.equal(await c.left(), null);
});

// --- running on, and the end ---

test("a cell that left work running answers `left`, its calls go on under its own wire, and after its end they are refused", async () => {
    const c = await kept();
    assert.equal(c.result.left, true);
    c.w.reply({ id: c.id, mlCall: { seq: 1, call: "sh", args: [] } });
    assert.equal(calls(c), 1);
    over(c);
    c.w.reply({ id: c.id, mlCall: { seq: 2, call: "sh", args: [] } });
    assert.equal(calls(c), 1, "no call after the end");
    assert.equal(c.w.posts.at(-1).mlAnswer.answer.error.code, "Refused");
});

test("its end is answered when it comes, once, with what it printed, the first error and the count of waiting tasks", async () => {
    const c = await kept(), left = c.left();
    assert.equal(await now(left), "pending");
    c.w.reply({ leftSaid: c.id, chunk: "a\n", ts: 1 });
    c.w.reply({ leftSaid: c.id, chunk: "b\n", ts: 2 });
    assert.equal((await c.tail()).text, "a\nb\n");
    over(c, { waiting: 1, error: "ValueError: x", dropped: 3 });
    assert.deepEqual(await left, { how: "done", waiting: 1, error: "ValueError: x", text: "a\nb\n", dropped: 3 });
    assert.equal(await c.left(), null, "read once");
    assert.equal(await c.tail(), null, "and nothing of it is held");
});

test("work that printed and ended before the cell's result was read still has its end", async () => {
    const c = await cell();
    c.w.reply({ leftSaid: c.id, chunk: "early", ts: 1 });
    over(c);
    c.w.reply({ id: c.id, ok: true, stdout: "", left: true });
    assert.equal((await c.answer).left, true);
    assert.deepEqual(await c.left(), { how: "done", waiting: 0, error: "", text: "early", dropped: 0 });
});

test("a cell that left nothing has no row, and its wire is gone", async () => {
    const c = await cell();
    c.w.reply({ id: c.id, ok: true, stdout: "" });
    await c.answer;
    assert.equal(await c.left(), null);
    c.w.reply({ id: c.id, mlCall: { seq: 1, call: "sh", args: [] } });
    assert.equal(calls(c), 0);
});

// --- what ends it ---

test("beside work a cell left running the run's next cell is never tried inside the dialect; in a run with no approved cell it is", async () => {
    const a = await kept(), posted = () => a.w.posts.filter((p) => p.code !== undefined).length, before = posted();
    const next = send({ type: "PY_RUN", code: "x = 1", inside: true, hardened: true, principal: `run:${a.run}` });
    assert.equal((await now(next)).marked, true);
    assert.equal(posted(), before);
    const other = await cell({ left: null, extra: { inside: true } });
    assert.equal(other.post.code, "x");
});

test("the cap counts from the cell's start and cancels what is left", async () => {
    const c = await cell();
    mock.timers.tick(50_000);
    c.w.reply({ id: c.id, ok: true, stdout: "", left: true });
    await c.answer;
    mock.timers.tick(9_999);
    assert.deepEqual(c.w.cancels, []);
    mock.timers.tick(1);
    assert.deepEqual(c.w.cancels, [c.id]);
    over(c);
    assert.equal((await c.left()).how, "cancelled");
});

test("a cancel refuses its calls at once, is answered when it is over, and an end that came by itself meanwhile reads cancelled", async () => {
    const c = await kept(), done = c.cancel();
    await settle();
    c.w.reply({ id: c.id, mlCall: { seq: 1, call: "sh", args: [] } });
    assert.equal(calls(c), 0);
    assert.deepEqual(c.w.cancels, [c.id]);
    assert.equal(await now(done), "pending");
    void c.cancel();
    await settle();
    assert.deepEqual(c.w.cancels, [c.id], "asked once");
    over(c);
    assert.equal(await done, true);
    assert.equal((await c.left()).how, "cancelled");
    mock.timers.tick(60_000);
    assert.equal(c.w.terminated, false);
});

test("code that holds the thread is interrupted by its number, then its worker is ended, and the run's other rows read lost", async () => {
    const a = await kept(), b = await kept({ run: a.run }), flag = a.w.flag;
    const aLeft = a.left(), bLeft = b.left(), done = a.cancel();
    await settle();
    Atomics.store(flag, INT_RUNNING, a.id);
    mock.timers.tick(PY_INTERRUPT_KILL_MS - 1);
    assert.equal(Atomics.load(flag, INT_SIGNAL), 0);
    mock.timers.tick(1);
    assert.deepEqual([Atomics.load(flag, INT_SIGNAL), Atomics.load(flag, INT_AIM)], [2, a.id]);
    assert.equal(a.w.terminated, false);
    mock.timers.tick(PY_INTERRUPT_KILL_MS);
    assert.equal(a.w.terminated, true);
    assert.equal(await done, true);
    assert.equal((await aLeft).how, "killed");
    assert.equal((await bLeft).how, "lost");
});

test("while another cell holds the thread a cancel interrupts nothing and ends no worker", async () => {
    const a = await kept(), b = await cell({ run: a.run });
    void a.cancel();
    await settle();
    Atomics.store(a.w.flag, INT_RUNNING, b.id);
    pass(30_000);
    assert.equal(Atomics.load(a.w.flag, INT_SIGNAL), 0);
    assert.equal(a.w.terminated, false);
    over(a);
    assert.equal((await a.left()).how, "cancelled");
});

test("a cancel nobody's code stands in the way of, and that is still not over, ends the worker in the end", async () => {
    const a = await kept();
    void a.cancel();
    await settle();
    pass(30_000);
    assert.equal(a.w.terminated, true);
    assert.equal((await a.left()).how, "killed");
});

test("a cell that was being stopped leaves nothing running", async () => {
    const c = await cell();
    const stop = send({ type: "PY_CANCEL", cell: `cell-${n}` });
    await settle();
    assert.equal(Atomics.load(c.w.flag, INT_AIM), c.id, "its interrupt is its own");
    c.w.reply({ id: c.id, ok: true, stdout: "", left: true });
    await stop;
    assert.deepEqual(c.w.cancels, [c.id]);
});

test("a cell sent by a service worker that started later ends what an earlier one's cells left, and a late return of theirs too", async () => {
    const a = await kept(), late = await cell({ run: a.run });
    from++;
    await cell();
    assert.deepEqual(a.w.cancels, [a.id]);
    assert.equal(await a.left(), null, "nobody is left to read it");
    late.w.reply({ id: late.id, ok: true, stdout: "", left: true });
    await late.answer;
    assert.deepEqual(a.w.cancels, [a.id, late.id]);
});

test("dropping the run cancels what its cells left before it asks for the drop, and a worker that cannot answer is ended", async () => {
    const c = await kept();
    void send({ type: "PY_DELETE_RUN", run: c.run, principal: `run:${c.run}` });
    await settle();
    const order = c.w.posts.map((p) => p.cancelLeft !== undefined ? "cancel" : p.deleteRun ? "drop" : null).filter(Boolean);
    assert.deepEqual(order, ["cancel", "drop"]);
    Atomics.store(c.w.flag, INT_RUNNING, c.id);
    pass(2 * PY_INTERRUPT_KILL_MS);
    assert.equal(c.w.terminated, true);
});

test("an interpreter that dies under what a cell left ends the worker and the row; with no row the note does nothing", async () => {
    const none = await cell();
    none.w.reply({ id: none.id, ok: true, stdout: "" });
    await none.answer;
    none.w.reply({ leftDied: "x" });
    assert.equal(none.w.terminated, false);
    const c = await kept();
    c.w.reply({ leftDied: "x" });
    assert.equal(c.w.terminated, true);
    assert.equal((await c.left()).how, "lost");
});

test("the idle stop waits while a row is open, and counts from its end", async () => {
    const c = await kept({ left: { capMs: 3_600_000, from } });
    mock.timers.tick(3_000_000);
    await settle();
    assert.equal(c.w.posts.some((p) => p.takeDropped), false);
    over(c);
    mock.timers.tick(3_000_000);
    await settle();
    assert.equal(c.w.posts.some((p) => p.takeDropped), true);
});

// --- a cell sent behind work that holds the thread ---

test("a cancel of a cell that waits behind what another left is answered at once: it never starts, and the run's Python stays", async () => {
    const a = await kept(), b = await cell({ run: a.run, starts: false });
    assert.deepEqual(await now(send({ type: "PY_CANCEL", cell: b.cell })), { how: "unstarted" });
    assert.deepEqual(await now(b.answer), { ok: false, stdout: "", error: CELL_DROPPED, ...((await now(b.answer)).markSet ? { markSet: true } : {}) });
    assert.equal(claimStart(a.w.flag, b.id), false, "the worker may not start it");
    b.w.reply({ id: b.id, ok: false, stdout: "", error: CELL_DROPPED });
    pass(PY_INTERRUPT_KILL_MS * 3);
    await settle();
    assert.equal(a.w.terminated, false);
    const c = await cell({ run: a.run, starts: false });
    assert.equal(claimStart(a.w.flag, c.id), true, "the next cell may");
});

test("one the worker started just before its cancel is interrupted, and with nothing left running a cancel waits for the start", async () => {
    const a = await kept(), b = await cell({ run: a.run, starts: false });
    assert.equal(claimStart(a.w.flag, b.id), true);
    const stop = send({ type: "PY_CANCEL", cell: b.cell });
    assert.equal(await now(stop), "pending");
    b.w.reply({ id: b.id, started: true });
    assert.deepEqual([a.w.flag[INT_SIGNAL], a.w.flag[INT_AIM]], [2, b.id]);
    b.w.reply({ id: b.id, ok: false, stdout: "", error: "KeyboardInterrupt" });
    assert.equal((await stop).how, "interrupted");
    const alone = await cell({ starts: false });
    assert.equal(await now(send({ type: "PY_CANCEL", cell: alone.cell })), "pending");
    assert.equal(claimStart(alone.w.flag, alone.id), true);
});

test("a cell that waits behind what another left is not ended by the sandbox's start limit, but by its own cap", async () => {
    const alone = await cell({ starts: false });
    const a = await kept({ left: { capMs: 3_600_000, from } }), b = await cell({ run: a.run, starts: false, extra: { detachedMaxMs: 600_000 } });
    pass(130_000);
    await settle();
    assert.match((await now(alone.answer)).error, /did not start within 120s/);
    assert.equal(await now(b.answer), "pending");
    assert.equal(a.w.terminated, false);
    pass(480_000);
    await settle();
    assert.match((await now(b.answer)).error, /did not start within 600 s: work an earlier cell left running held Python\. This run's Python was restarted, and its variables are gone\.$/);
    assert.equal((await a.left()).how, "lost");
});

test("when the other cell's cap ends the run's Python first, the waiting cell did not run, says so, and its successor is told the names are gone", async () => {
    for (const starts of [false, true]) {
        const a = await kept({ left: { capMs: 5_000, from } }), b = await cell({ run: a.run, starts, extra: { detachedMaxMs: 600_000 } });
        Atomics.store(a.w.flag, INT_RUNNING, a.id);
        pass(8_000);
        await settle();
        assert.equal(a.w.terminated, true);
        assert.equal((await a.left()).how, "killed");
        assert.equal((await now(b.answer)).error, `${starts ? "Stopped" : "Not started, nothing of it ran"}: this run's Python was restarted to end work an earlier cell left running, and the run's variables are gone.`);
        assert.equal(b.w.posts.filter((p) => p.code !== undefined).length, 2, "it is not sent again");
        const c = await cell({ run: a.run });
        assert.notEqual(c.w, a.w);
        c.w.reply({ id: c.id, ok: true, stdout: "" });
        assert.match((await c.answer).nsReset, /./);
    }
});

// --- whose word it is ---

test("a worker's note about another principal's row does nothing to it and is recorded once", async () => {
    const src = readFileSync(new URL("../src/offscreen.ts", import.meta.url), "utf8");
    const asked = [...src.matchAll(/(?:ownLeft|leftWire)\(e\.data\.\w+, "([a-z-]+)"\)/g)].map((m) => m[1]).sort();
    const notes = { "left-said": (id) => ({ leftSaid: id, chunk: "PLANTED" }), "left-over": (id) => ({ leftOver: id, end: {} }), "ml-call": (id) => ({ id, mlCall: { seq: 1, call: "sh", args: [] } }), "ml-stopped": (id) => ({ id, mlStopped: { at: null } }) };
    assert.deepEqual(asked, Object.keys(notes).sort(), "every note that names a row is here");
    for (const [branch, note] of Object.entries(notes)) {
        const victim = await kept(), other = await cell();
        sent.length = 0;
        other.w.reply(note(victim.id));
        await settle();
        assert.deepEqual(sent.filter((m) => m.type === "HOUSEKEEPING_REPORT").map((m) => m.payload.reason), [branch]);
        assert.equal(sent.some((m) => m.client === victim.client), false, branch);
        assert.equal((await victim.tail()).text, "", `${branch}: the row runs on as it was`);
    }
});

test("a page, a content script and another extension cannot read, cancel or wait for a row", async () => {
    const c = await kept();
    for (const sender of [{ id: "test", tab: { id: 7 } }, { id: "other" }, { id: "test", url: "chrome-extension://test/chat.html" }])
        for (const type of ["PY_LEFT", "PY_LEFT_CANCEL", "PY_LEFT_TAIL"]) assert.equal(await send({ type, client: c.client }, sender), undefined);
    assert.deepEqual(c.w.cancels, []);
});
