// task-ask-reader.test.mjs — a detached task's asks as every reader holds and draws them (src/task-asks.ts): one entry
// per ask id, the latest in stream order, a settled one never reverting to waiting; the mark at the step the task was
// detached from, derived when read; and what a reader without the worker's sweep may draw: a waiting ask past its
// `expiresAt`, or whose run is not live, is LOST (no live buttons), and a `taskEnd` it does not know is "ended",
// with nothing invented in the stored data (docs/spec/ASYNC_CALLS.md, "Readers without the sweep").

import { test } from "node:test";
import assert from "node:assert/strict";

const { foldTaskAsk, taskAsksAt, taskAskLook, taskAskLine, KNOWN_TASK_ENDS, TASK_ASK_ENDED } = await import("../src/task-asks.ts");

const T0 = 1_766_000_000_000;
const task = (id = "t1", step = 4) => ({ id, step, localStep: step, detachedAt: T0 - 1000 });
const ask = (over = {}) => ({ id: "a1", kind: "fetch", facts: { url: "https://example.com/" }, state: "pending", raisedAt: T0, task: task(), expiresAt: T0 + 300_000, ...over });

// --- the fold: one entry per ask id, latest in stream order, settled never reverting ---

test("one entry per ask id: the latest in stream order replaces the earlier", () => {
    const held = new Map();
    assert.equal(foldTaskAsk(held, ask()), true);
    assert.equal(foldTaskAsk(held, ask({ state: "allowed", answeredAt: T0 + 5 })), true);
    assert.equal(held.size, 1);
    assert.equal(held.get("a1").state, "allowed");
});

test("a settled ask never reverts to waiting: a pending event after it is ignored", () => {
    const held = new Map();
    foldTaskAsk(held, ask({ state: "denied", rest: true }));
    assert.equal(foldTaskAsk(held, ask()), false, "reports no change");
    assert.equal(held.get("a1").state, "denied");
    assert.equal(held.get("a1").rest, true);
});

test("control: a pending event before the settle is held, then replaced", () => {
    const held = new Map();
    foldTaskAsk(held, ask());
    assert.equal(held.get("a1").state, "pending");
    foldTaskAsk(held, ask({ state: "ended", taskEnd: "finished" }));
    assert.equal(held.get("a1").state, "ended");
});

test("asks keep their FIRST arrival order when a later state replaces one", () => {
    const held = new Map();
    foldTaskAsk(held, ask({ id: "a1" }));
    foldTaskAsk(held, ask({ id: "a2", raisedAt: T0 + 1 }));
    foldTaskAsk(held, ask({ id: "a1", state: "allowed" }));
    assert.deepEqual([...held.keys()], ["a1", "a2"]);
});

test("the fold holds a copy: changing the event afterwards changes nothing held", () => {
    const held = new Map();
    const a = ask();
    foldTaskAsk(held, a);
    a.state = "allowed"; a.task.step = 99;
    assert.equal(held.get("a1").state, "pending");
    assert.equal(held.get("a1").task.step, 4);
});

// --- what the fold refuses: a record that is not a task ask is not held ---

for (const [name, bad] of [
    ["no ask", undefined],
    ["null", null],
    ["a string", "a1"],
    ["no id", ask({ id: undefined })],
    ["an empty id", ask({ id: "" })],
    ["a numeric id", ask({ id: 7 })],
    ["no task (an attached ask)", ask({ task: undefined })],
    ["a task with no id", ask({ task: { ...task(), id: undefined } })],
    ["a task step that is not an integer", ask({ task: { ...task(), step: 4.5 } })],
    ["a negative task step", ask({ task: { ...task(), step: -1 } })],
    ["a task step as a string", ask({ task: { ...task(), step: "4" } })],
    ["a state that is not a string", ask({ state: 7 })],
    ["no state", ask({ state: undefined })],
    ["an empty state", ask({ state: "" })],
    ["a state named like a prototype member (hasOwnProperty)", ask({ state: "hasOwnProperty" })],
    ["a state named like a prototype member (valueOf)", ask({ state: "valueOf" })],
]) {
    test(`not held: ${name}`, () => {
        const held = new Map();
        assert.equal(foldTaskAsk(held, bad), false);
        assert.equal(held.size, 0);
    });
}

test("a bad record does not disturb one already held under its id", () => {
    const held = new Map();
    foldTaskAsk(held, ask());
    foldTaskAsk(held, ask({ state: 7 }));
    assert.equal(held.get("a1").state, "pending");
});

// --- a state this reader does not know: held, and drawn as ended ---

// AskState is @unstable: a newer runtime may add a state. A record that vanished would hide that the ask happened, so
// it is held and reads "Ended." with no buttons; every other refusal stays (a prototype-shaped state among them:
// tests/redteam-task-ask-reader.test.mjs).
test("an unknown state is held, and reads ended with no buttons even while its run is live and before its expiresAt", () => {
    const held = new Map();
    assert.equal(foldTaskAsk(held, ask({ state: "withdrawn" })), true);
    const a = held.get("a1");
    assert.equal(a.state, "withdrawn", "the raw state is kept, not normalised");
    assert.equal(taskAskLook(a, { live: true, now: T0 }), "ended");
    assert.equal(taskAskLine(a, "ended"), TASK_ASK_ENDED);
});

test("an unknown state settles a waiting ask under its id, and a replayed waiting record does not reopen it", () => {
    const held = new Map();
    foldTaskAsk(held, ask());
    assert.equal(foldTaskAsk(held, ask({ state: "withdrawn" })), true);
    assert.equal(foldTaskAsk(held, ask()), false);
    assert.equal(held.get("a1").state, "withdrawn");
});

// --- the mark at the task's step, derived when read ---

test("taskAsksAt: the asks whose task was detached from that step, in arrival order; another step's are not", () => {
    const held = new Map();
    foldTaskAsk(held, ask({ id: "a1", task: task("t1", 4) }));
    foldTaskAsk(held, ask({ id: "b1", task: task("t2", 7) }));
    foldTaskAsk(held, ask({ id: "a2", task: task("t3", 4) }));
    assert.deepEqual(taskAsksAt(held, 4).map((a) => a.id), ["a1", "a2"]);
    assert.deepEqual(taskAsksAt(held, 7).map((a) => a.id), ["b1"]);
    assert.deepEqual(taskAsksAt(held, 5), []);
});

// --- what a reader draws: waiting, lost, settled, ended ---

test("a pending ask of a live run before its expiresAt is waiting", () => {
    assert.equal(taskAskLook(ask(), { live: true, now: T0 + 1 }), "waiting");
});

test("a pending ask past its expiresAt with no closing event is LOST, live run or not", () => {
    assert.equal(taskAskLook(ask(), { live: true, now: T0 + 300_000 }), "lost", "at the instant");
    assert.equal(taskAskLook(ask(), { live: true, now: T0 + 300_001 }), "lost");
    assert.equal(taskAskLook(ask(), { live: false, now: T0 + 300_001 }), "lost");
});

test("a pending ask whose run is not live is LOST, even before its expiresAt", () => {
    assert.equal(taskAskLook(ask(), { live: false, now: T0 + 1 }), "lost");
});

test("a pending ask with no expiresAt (an upgrade) waits only while its run is live", () => {
    const a = ask({ expiresAt: undefined });
    assert.equal(taskAskLook(a, { live: true, now: T0 + 10 * 3_600_000 }), "waiting");
    assert.equal(taskAskLook(a, { live: false, now: T0 }), "lost");
});

test("an expiresAt that is not a finite number reads as lost, never as waiting forever", () => {
    for (const expiresAt of [NaN, Infinity, "9999999999999", null]) assert.equal(taskAskLook(ask({ expiresAt }), { live: true, now: T0 }), "lost", String(expiresAt));
});

test("a settled ask is settled, whatever the clock or the run", () => {
    for (const state of ["allowed", "denied", "cancelled", "timeout", "unattended", "limit"]) {
        assert.equal(taskAskLook(ask({ state }), { live: false, now: T0 + 1e9 }), "settled", state);
        assert.equal(taskAskLook(ask({ state }), { live: true, now: T0 }), "settled", state);
    }
});

test("ended with each known taskEnd is settled; the known list is the contract's six", () => {
    assert.deepEqual([...KNOWN_TASK_ENDS].sort(), ["ask-lost", "cancelled", "finished", "page-left", "restart", "run-ended"]);
    for (const taskEnd of KNOWN_TASK_ENDS) assert.equal(taskAskLook(ask({ state: "ended", taskEnd }), { live: true, now: T0 }), "settled", taskEnd);
});

test("ended with a taskEnd the reader does not know, or none, is 'ended': no invented wording", () => {
    assert.equal(taskAskLook(ask({ state: "ended", taskEnd: "moon-landed" }), { live: true, now: T0 }), "ended");
    assert.equal(taskAskLook(ask({ state: "ended" }), { live: true, now: T0 }), "ended");
    assert.equal(taskAskLook(ask({ state: "ended", taskEnd: "toString" }), { live: true, now: T0 }), "ended", "not read through the prototype");
});

test("the look reads and never writes: the held ask is unchanged, no taskEnd is invented", () => {
    const a = ask();
    const before = JSON.stringify(a);
    taskAskLook(a, { live: false, now: T0 + 1e9 });
    assert.equal(JSON.stringify(a), before);
});
