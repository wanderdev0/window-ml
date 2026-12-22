// task-ask-drivers.test.mjs — the e2e drivers never leave a detached task's ask waiting (docs/spec/ASYNC_CALLS.md): a
// task ask is a gate whose descriptor carries `task`, with no click behind it unless the run is driven by a person.
// `decideApproval` and `runOnce`'s hold branch (tests/e2e/run-once.mjs), `approveGates` (tests/e2e/harness.mjs). The
// ml.sh bench's `shLeaseDecide` is in sh-lease-approver.test.mjs.
//
// Pure functions and a stand-in for the extension's worker handle; no browser.

import { test } from "node:test";
import assert from "node:assert/strict";

const { decideApproval } = await import("./e2e/run-once.mjs");
const { approveGates } = await import("./e2e/harness.mjs");

const TASK = { id: "t1a2b3", seq: 6, step: 11, localStep: 1 };
/** A gate as `__mlApprovals.list()` gives it: a step's own, and a detached task's ask (which carries an `askId` too). */
const step = (tool, args) => ({ key: `r:6`, tool, ...(args ? { arguments: args } : {}) });
const task = (tool = "fetch") => ({ key: `r:6#a1`, tool, askId: "a1", task: TASK });

// --- decideApproval: the policy's answer for a task ask and for a step's own gate ---

test("APPROVE=auto approves a task ask and a step's gate; APPROVE=deny refuses both", () => {
    for (const g of [step("exec"), step("python_exec", { mode: "full" }), task("fetch"), task("sh"), task("exec")]) {
        assert.equal(decideApproval("auto", g), true, JSON.stringify(g));
        assert.equal(decideApproval("deny", g), false, JSON.stringify(g));
    }
});

test("APPROVE=readonly refuses a task ask whatever its tool, while a step's own exec or readonly python_exec gate is approved", () => {
    for (const tool of ["exec", "python_exec", "fetch", "sh", "put", "sheet"]) assert.equal(decideApproval("readonly", task(tool)), false, `task ask for ${tool}`);
    assert.equal(decideApproval("readonly", step("exec")), true, "positive control: the step's gate");
    assert.equal(decideApproval("readonly", step("python_exec", { mode: "readonly" })), true);
    assert.equal(decideApproval("readonly", step("python_exec", { mode: "full" })), false);
    assert.equal(decideApproval("readonly", step("fetch_url")), false);
});

test("APPROVE=hold refuses a task ask, which nobody is there to click", () => {
    for (const tool of ["exec", "python_exec", "fetch", "sh"]) assert.equal(decideApproval("hold", task(tool)), false, `task ask for ${tool}`);
});

test("a gate with no task field is not a task ask, whatever else it carries", () => {
    for (const g of [{ tool: "exec", task: undefined }, { tool: "exec", task: null }, { tool: "exec", askId: "a1" }]) assert.equal(decideApproval("readonly", g), true, JSON.stringify(g));
    assert.equal(decideApproval("hold", { tool: "exec", askId: "a1" }), true, "a nested step ask (askId, no task) is the step's");
});

// --- approveGates: yes for the named tool, no for a task ask of any other tool, nothing for the rest ---

/**
 * Run `approveGates` against a stand-in worker whose `__mlApprovals` lists `gates` and records each answer, for as long as
 * one poll takes.
 * @param gates what `list()` returns
 * @param tool the tool approveGates is asked for (default python_exec)
 * @returns the answers, by key
 */
async function pollOnce(gates, tool) {
    const answers = [];
    const had = globalThis.__mlApprovals;
    globalThis.__mlApprovals = { list: () => gates, resolve: (key, yes) => { answers.push([key, yes]); return true; } };
    // The extension handle: `sw.evaluate(fn, arg)` runs fn where `__mlApprovals` lives.
    const ext = { sw: { evaluate: async (fn, arg) => fn(arg) } };
    const stop = tool === undefined ? approveGates(ext) : approveGates(ext, tool);
    try { await new Promise((r) => setTimeout(r, 120)); } finally { stop(); globalThis.__mlApprovals = had; }
    return answers;
}

test("approveGates answers yes to a gate of its tool and no to a detached task's ask for another tool", async () => {
    const answers = await pollOnce([
        { key: "own", tool: "python_exec" },
        { key: "task-fetch", tool: "fetch", askId: "a1", task: TASK },
        { key: "task-sh", tool: "sh", askId: "a2", task: TASK },
    ]);
    const first = Object.fromEntries(answers);
    assert.equal(first.own, true);
    assert.equal(first["task-fetch"], false, "a task ask of another tool is refused, not left to wait");
    assert.equal(first["task-sh"], false);
});

test("approveGates leaves a step's gate of another tool, and a nested step ask, alone", async () => {
    const answers = await pollOnce([
        { key: "other-step", tool: "exec" },
        { key: "nested-step-ask", tool: "sh", askId: "a1" },
        { key: "own", tool: "python_exec" },
    ]);
    assert.deepEqual([...new Set(answers.map(([k]) => k))], ["own"], "only the named tool's gate is answered");
    assert.ok(answers.every(([, yes]) => yes === true));
});

test("approveGates for another tool: that tool's gates are approved and a task ask of python_exec is refused", async () => {
    const answers = await pollOnce([
        { key: "own", tool: "exec" },
        { key: "py-task", tool: "python_exec", askId: "a1", task: TASK },
    ], "exec");
    const first = Object.fromEntries(answers);
    assert.deepEqual(first, { own: true, "py-task": false });
});
