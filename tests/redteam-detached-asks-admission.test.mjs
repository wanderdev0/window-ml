// redteam-detached-asks-admission.test.mjs — a hosted page writes no `agent-task-ask` event into a session, whatever
// the worker's claim about it (src/event-admission.ts, docs/spec/SITE_ACCESS.md): an ask card, its state and its
// `taskEnd` are the worker's alone, so a page that could write one could draw an ask the worker never raised or settle
// one the worker is still waiting on. RED at async/task-asks-restart 052d5410: `agent-task-ask` is missing from
// WORKER_ONLY_KINDS, and pageMayWrite("agent-task-ask", "none") is true.

import { test } from "node:test";
import assert from "node:assert/strict";
import { WORKER_ONLY_KINDS, pageMayWrite } from "../src/event-admission.ts";

test("RED admission: a page may write no agent-task-ask event, whatever the worker's claim, and it is a worker-only kind", () => {
    assert.equal(WORKER_ONLY_KINDS.has("agent-task-ask"), true, "agent-task-ask is declared a worker-only kind");
    for (const claim of ["none", "hosts", "owns"]) {
        assert.equal(pageMayWrite("agent-task-ask", claim), false, `pageMayWrite("agent-task-ask", "${claim}") refuses the page`);
    }
    // Positive control: the admission function still admits the lifecycle kinds a page does write on a run it built.
    assert.equal(pageMayWrite("agent-result", "hosts"), true, "a page-built run's result stays admitted while the worker hosts");
});
