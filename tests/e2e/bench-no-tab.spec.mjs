// A bench cell with NO TAB, end to end (docs/spec/TABLESS_RUN.md; run-once.mjs `noTab`): the cell's own config
// (bench/cells.mjs `runConfig`) through `runOnce`, against the fake model, in the built extension. What the unit rows
// (tests/bench-no-tab.test.mjs) cannot show: the run starts on the sentinel host, its events reach the harness only over
// the session channel, and the harness's page is never navigated, so no tab holds the run.
//
// Host-free: no `shell`, so no wmlhost binary is needed.

import { test, expect } from "./fake-log-fixture.mjs";
import { runOnce } from "./run-once.mjs";
import { runConfig } from "./bench/cells.mjs";

const cell = {
    combo: { model: "fake" }, repeat: 0, effects: {},
    task: { id: "no-tab-docs", task: "Look up how to read a page, then say done.", surface: "hud", noTab: true,
        script: [{ tool: "agent_api_docs", args: { search: "page" } }, { content: "done, with no page" }] },
};

test("a bench cell with no tab runs to its answer through runConfig, followed on the session channel, and no tab holds it", async () => {
    const cfg = runConfig(cell, { backend: null, timeoutMs: 60000, capture: "failure" }, null);
    expect(cfg.start, "a cell with no tab has no route").toBeUndefined();
    const run = await runOnce({ ...cfg, log: () => {} });
    expect(run.error, `the run failed: ${run.error}`).toBeFalsy();
    // Every event below came over the session channel: a run with no tab has no tab feed (sw-debug.ts returns early for
    // NO_TAB) and the page is about:blank, so the page tap carries nothing of it.
    const results = run.events.filter((e) => e.kind === "agent-result");
    expect(results.length, "the run's result was followed").toBe(1);
    const hash = results[0].id;
    const steps = run.events.filter((e) => e.kind === "agent-step" && e.id === hash && e.tool === "agent_api_docs" && !e.pending && e.result != null);
    expect(steps.length, "its one tool step, followed once").toBe(1);
    expect(run.startUrl, "no start page").toBeNull();
    expect(run.finalUrl, "the harness's page was never navigated").toBe("about:blank");
});
