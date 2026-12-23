// harness-sampling.spec.mjs — `runOnce`'s `sampling` option: the sampling settings of every model step, on a console run and on a
// run started as from the panel (`surface: "hud"`), read from the requests the fake model received.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { test, expect } from "./fake-log-fixture.mjs";
import { runOnce } from "./run-once.mjs";

const SAMPLING = { seed: 42, temperature: 0 };

/** A two-step run on `surface` (null: the console), and the requests the fake model received. */
async function sampledRun(artDir, surface, extra = {}) {
    const run = await runOnce({
        task: "Find the heading and say done.", start: "/step3", surface, focusSidebar: false, timeoutMs: 60000, artDir,
        script: [{ tool: "findByText", args: { text: "a" } }, { content: "done" }], ...extra,
    });
    const requests = JSON.parse(await readFile(path.join(artDir, "llm-requests.json"), "utf8"));
    return { run, steps: requests.filter((r) => r.tools.length) };
}

// --- the option reaches every model step, and run.json records it ---

for (const surface of [null, "hud"]) {
    test(`a ${surface ?? "console"} run sends the given sampling on every step, and records it`, async ({}, info) => {
        const { run, steps } = await sampledRun(info.outputPath("run"), surface, { sampling: SAMPLING });
        expect(run.error, String(run.error)).toBeFalsy();
        expect(steps.length).toBeGreaterThanOrEqual(2);
        for (const s of steps) expect(s.params).toMatchObject(SAMPLING);
        expect(JSON.parse(run.runJson).session.config.sampling).toEqual(SAMPLING);
    });
}

test("with no sampling a UI run sends no seed and no temperature", async ({}, info) => {
    const { run, steps } = await sampledRun(info.outputPath("run"), "hud");
    expect(run.error, String(run.error)).toBeFalsy();
    for (const s of steps) { expect(s.params?.seed).toBeUndefined(); expect(s.params?.temperature).toBeUndefined(); }
});

// --- a bad value starts nothing ---
// The UI start only: a console run's refusal is `ml.agent`'s own (tests/agent.test.js), which runOnce reports as a timeout.

test("a UI run with an unknown sampling key is refused naming it, and no step is sent", async ({}, info) => {
    const { run, steps } = await sampledRun(info.outputPath("run"), "hud", { sampling: { top_p: 0.5 }, timeoutMs: 15000 });
    expect(String(run.error)).toContain("sampling.top_p is not a sampling setting");
    expect(steps).toEqual([]);
});
