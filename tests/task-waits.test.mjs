// task-waits.test.mjs — which waits on a detached task made from code could never end, their exact sentences, and the lines a cell ends with for the results it read.

import test from "node:test";
import assert from "node:assert/strict";
import { waitRefusal, claimKey, collectedLines, CANCELS_ITSELF } from "../src/sw/task-waits.ts";

const cell = (task, key = `k-${task}`) => ({ runId: "r", key, ...(task ? { task } : {}), signal: new AbortController().signal });
/** The refusal of `from` awaiting `to`, over `waits` as [cell, awaited] and `queue` as { queued: holder }. */
const ask = (from, to, waits = [], queue = {}) => waitRefusal(from, to, waits.map(([c, awaited]) => ({ cell: c, awaited })), (id) => queue[id]);
const WAITING = (id) => `task ${id} is waiting for this cell, so neither would end. Return, or cancel it.`;
const QUEUED = (id) => `task ${id} is queued behind this cell and starts when this cell ends. Return, and read it in a later cell.`;

// --- a wait that could never end is refused, with its sentence ---

test("a cell awaiting its own task is refused", () => {
    assert.equal(ask(cell("a"), "a"), "a cell cannot wait for itself.");
});

test("the refusal of a cell cancelling its own task reads as ruled", () => {
    assert.equal(CANCELS_ITSELF, "a cell cannot cancel itself. Return instead.");
});

test("a cycle of two, three and ten cells is refused, and names the awaited task", () => {
    for (const n of [2, 3, 10]) {
        const ids = Array.from({ length: n }, (_, i) => `t${i}`);
        // t1 awaits t2, … and the last awaits t0; t0 now asks for t1.
        const waits = ids.slice(1).map((id, i) => [cell(id), ids[(i + 2) % n]]);
        assert.equal(ask(cell("t0"), "t1", waits), WAITING("t1"), `${n} cells`);
        assert.equal(ask(cell("t0"), "t1", waits.slice(0, -1)), null, `${n} cells, control: the last wait is not open`);
    }
});

test("a cell with several waits open at once reaches the caller through any of them", () => {
    const b = cell("b");
    for (const waits of [[[b, "a"], [b, "p"]], [[b, "p"], [b, "a"]], [[b, "p"], [b, "a"], [b, "q"]]]) {
        assert.equal(ask(cell("a"), "b", waits), WAITING("b"), waits.map(([, to]) => to).join(", "));
    }
    assert.equal(ask(cell("a"), "b", [[b, "p"], [b, "q"]]), null, "control: none of them is the caller");
});

test("the cell queued behind the caller is refused with the queue's sentence", () => {
    assert.equal(ask(cell("a"), "c", [], { c: "a" }), QUEUED("c"));
});

test("a task that awaits the cell queued behind the caller is refused, in both orders of the two waits", () => {
    const a = cell("a"), j = cell("j");
    // j already awaits c, a asks for j; and a already awaits j, j asks for c.
    assert.equal(ask(a, "j", [[j, "c"]], { c: "a" }), WAITING("j"));
    assert.equal(ask(j, "c", [[a, "j"]], { c: "a" }), WAITING("c"));
});

// --- a cell that detaches while it waits ---

test("a wait opened while the cell was attached counts once it detaches", () => {
    const a = cell(undefined, "ka"), b = cell("b");
    const waits = [[a, "b"]];
    assert.equal(ask(a, "b"), null, "an attached cell can be reached by nothing");
    assert.equal(ask(b, "a1", waits), null, "control: not detached yet");
    a.task = "a1";
    assert.equal(ask(b, "a1", waits), WAITING("a1"));
});

// --- waits that end ---

test("waits that can end are allowed: a chain, two waiters on one task, a cell queued behind another", () => {
    const a = cell("a"), b = cell("b");
    assert.equal(ask(a, "b", [[b, "p"]]), null);
    assert.equal(ask(a, "p", [[b, "p"]]), null);
    assert.equal(ask(a, "c", [], { c: "b" }), null);
});

test("a cycle the caller is not in does not hold the check", () => {
    assert.equal(ask(cell("a"), "x", [[cell("x"), "y"], [cell("y"), "x"]]), null);
});

test("a wait graph of 20,000 open waits is answered in under a second", () => {
    const n = 20000, waits = Array.from({ length: n }, (_, i) => [cell(`t${i + 1}`), `t${(i + 2) % (n + 1)}`]);
    const at = performance.now();
    assert.equal(ask(cell("t0"), "t1", waits), WAITING("t1"));
    assert.ok(performance.now() - at < 1000);
});

// --- what a cell says it collected ---

test("a claim is filed under the task id once there is one", () => {
    assert.equal(claimKey(cell(undefined, "k")), "k");
    assert.equal(claimKey(cell("a", "k")), "a");
});

test("one line per collected task, in the order given, with the pointer when there is one", () => {
    assert.equal(collectedLines([{ id: "b", status: "done", result: "@tool:x1" }, { id: "a", status: "failed", result: null }]), "collected task b: done, @tool:x1\ncollected task a: failed");
    assert.equal(collectedLines([]), "");
});
