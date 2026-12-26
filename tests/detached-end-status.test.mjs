// Which status a finished background task gets when the call itself went wrong, as the worker words it. A detached step's
// status dot is drawn from these (src/sidebar/step-tasks.ts). The exec and fetch rows are beside their leases'
// (task-ask-detached-exec.test.mjs, fetch-lease.test.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";

const { plainPyOutcome } = await import("../src/sw/sw-python-late.ts");
const { taskOutcomeOf } = await import("../src/sw/sw-shell-call.ts");

test("a python cell that ended with a traceback is a failed task", () => {
    assert.equal(plainPyOutcome({ ok: false, error: "Traceback (most recent call last):\nZeroDivisionError: division by zero" }).status, "failed");
});

test("an ml.sh command with a non-zero exit is a DONE task that carries the code", () => {
    const stream = { size: 0, text: "" };
    const out = taskOutcomeOf({ ok: { ok: false, code: 2, stdout: stream, stderr: stream } });
    assert.equal(out.status, "done");
    assert.equal(out.code, 2);
});
