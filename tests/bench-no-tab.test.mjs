// bench-no-tab.test.mjs — the bench harness's run with NO TAB (D4, docs/spec/TABLESS_RUN.md): a task's `noTab` and what
// it hands run-once, its place in the cache key, the refusals before anything launches, and the one approval rule of an
// ml.sh run with the step tools a task may name.

import { test } from "node:test";
import assert from "node:assert/strict";

const { shLeaseDecide, SH_OWN_TOOLS, SH_APPROVABLE } = await import("./e2e/bench/sh-lease-approver.mjs");
const { cellKey, runConfig } = await import("./e2e/bench/cells.mjs");
const { runOnce, NO_TAB } = await import("./e2e/run-once.mjs");

// --- the approval rule of an ml.sh run ---

test("an ml.sh run approves its own exec step by default, and a python_exec cell only where the task names it; never a nested ask or another tool", () => {
    assert.deepEqual(SH_OWN_TOOLS, ["exec"]);
    assert.deepEqual(SH_APPROVABLE, ["exec", "python_exec"]);
    assert.equal(shLeaseDecide({ tool: "exec" }), true);
    assert.equal(shLeaseDecide({ tool: "python_exec" }), false, "not by default");
    assert.equal(shLeaseDecide({ tool: "python_exec" }, ["python_exec"]), true);
    for (const own of [SH_OWN_TOOLS, ["exec", "python_exec"]]) {
        assert.equal(shLeaseDecide({ tool: "sh", askId: "a1" }, own), false, "a nested ml.sh ask");
        assert.equal(shLeaseDecide({ tool: "exec", askId: "a1" }, own), false, "a nested ask on an exec step");
        for (const tool of ["click", "type", "navigate", "fetch_url", undefined]) assert.equal(shLeaseDecide({ tool }, own), false, String(tool));
    }
    assert.equal(shLeaseDecide(null), false);
});

// --- the cell and its cache key ---

const cell = { combo: { model: "m1" }, repeat: 0, effects: {}, task: { id: "sh-count", task: "t", surface: "hud", shell: { files: { "a.txt": "x\n" }, approve: ["exec"] } } };

test("a cell without noTab keeps the key main gave it; noTab is part of a cell's identity", () => {
    assert.equal(cellKey(cell, "golden"), "561ea4b48dae1ffa", "main's cells.mjs keyed this cell so (computed 2026-12-08 at e3c9f25f)");
    assert.notEqual(cellKey({ ...cell, task: { ...cell.task, noTab: true } }, "golden"), cellKey(cell, "golden"));
});

test("runConfig hands run-once noTab only for a task that sets it", () => {
    const env = { backend: null, timeoutMs: 1000, capture: "failure" };
    assert.equal(runConfig({ ...cell, task: { ...cell.task, noTab: true } }, env, "/tmp/x").noTab, true);
    assert.ok(!("noTab" in runConfig(cell, env, "/tmp/x")));
});

// --- refusing what the harness cannot honour, before anything launches ---

test("runOnce refuses a run with no tab that has no surface, names a start page or a crash, and a shell that approves another tool", async () => {
    assert.equal(NO_TAB, -1, "the browser's chrome.tabs.TAB_ID_NONE, as no-tab.ts names it");
    await assert.rejects(runOnce({ noTab: true }), /`noTab` needs a UI `surface`/);
    await assert.rejects(runOnce({ noTab: true, surface: "hud", start: "/step3" }), /`noTab` with a `start` page/);
    await assert.rejects(runOnce({ noTab: true, surface: "hud", crashAt: 1, crashHint: false }), /`noTab` with `crashAt`: a run with no tab has no page to crash/);
    await assert.rejects(runOnce({ surface: "hud", shell: { approve: ["click"] } }), /`shell.approve` names only exec and python_exec/);
    await assert.rejects(runOnce({ surface: "hud", shell: { approve: [] } }), /`shell.approve` names only/);
});
