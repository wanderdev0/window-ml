// The crash measurement's trigger, end to end (bench/crash-arm.mjs `armPageCrash`; notebooks/move-run/crash-arms): a
// run's tab is crashed on its Nth page tool call AT THE PAGE, that call held there until the renderer is gone. What the
// unit rows (tests/bench-crash.test.mjs) cannot show: in the built extension, call N itself answers with the crash
// error, whatever the model's pace, and every call before it answers normally. The trigger it replaces fired from the
// run's events, which reach the harness late and in batches: call N answered normally and the crash landed after it,
// at times after the run's last call (9 of 9 fake runs; 3 of them never saw the crash).
//
// Against the fake model, both arms: arm A is dist/, arm B is built here with the define the bench uses.

import { test, expect } from "./fake-log-fixture.mjs";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runOnce } from "./run-once.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { CRASH_ERROR_RE, CRASH_HINT } from "./bench/crash-arm.mjs";

test.describe.configure({ mode: "default", timeout: 180_000 });

const ROOT = path.resolve(import.meta.dirname, "../..");
let armB = null;

test.beforeAll(async () => {
    armB = fs.mkdtempSync(path.join(os.tmpdir(), "crash-arm-b-"));
    execFileSync("node", ["build.mjs", "--outdir", armB, "--define", `__CRASH_ERROR_HINT__=${JSON.stringify("on")}`], { cwd: ROOT, stdio: "pipe" });
});
test.afterAll(() => { if (armB) fs.rmSync(armB, { recursive: true, force: true }); });

/** One model turn that calls `tool`; `slow` holds the stream 1.5 s first, a model's pace rather than the fake's. */
const call = (tool, args = {}, slow = false) => ({ tool, args, ...(slow ? { emit: [{ kind: "pause", ms: 1500 }, { kind: "call" }] } : {}) });

/** The run's finished tool steps, in call order: `{ tool, result }`. */
const toolSteps = (run) => {
    const done = run.events.filter((e) => e.kind === "agent-step" && e.tool && e.pending !== true && e.result != null);
    const bySeq = new Map();
    for (const e of done) bySeq.set(e.seq ?? `${e.step}:${e.tool}`, e);
    return [...bySeq.values()].sort((a, b) => (a.seq ?? a.step) - (b.seq ?? b.step)).map((e) => ({ tool: e.tool, result: String(e.result) }));
};

/** A crash run on the crash table page: `calls` are the model's turns, then it stops. */
const crashRun = (arm, calls, extra = {}) => runOnce({
    task: "What is the total of the Amount column over all the orders in this page's table? Answer with the number.",
    start: "/crash-table", surface: "hud", crashAt: 2, crashHint: arm === "B", maxSteps: 12,
    dist: arm === "B" ? armB : null, timeoutMs: 120_000, log: () => {},
    focusSidebar: false,   // as the bench runs it (cells.mjs): no sidebar to open in a crashed tab
    script: [...calls, { content: "stopping" }], ...extra,
});

/** Call 2 answered with the crash error under its own name, call 1 normally, and the arm's sentence only in arm B. */
const expectCrashAtCall2 = (run, arm, second) => {
    expect(run.error, `the run failed: ${run.error}`).toBeFalsy();
    const steps = toolSteps(run);
    expect(steps.length, JSON.stringify(steps)).toBeGreaterThanOrEqual(2);
    expect(steps[0].result, "call 1 answered normally").not.toMatch(CRASH_ERROR_RE);
    expect(steps[1].tool).toBe(second);
    expect(steps[1].result, "call 2 ITSELF answered with the crash error").toMatch(CRASH_ERROR_RE);
    expect(steps[1].result).toContain(`could not reach the page to run "${second}"`);
    expect(steps[1].result.includes(CRASH_HINT), `arm ${arm}: the sentence in arm B only`).toBe(arm === "B");
    expect(run.crash?.fault, "the crash took").toBeNull();
    expect(run.crash?.fired?.call, "fired on call 2").toBe(2);
};

// --- call N itself is the one the crash answers ---

for (const arm of ["A", "B"]) {
    for (const slow of [false, true]) {
        test(`arm ${arm}, ${slow ? "a model's pace" : "the fake's pace"}: page call 2 itself answers with the crash error, and call 1 answered normally`, async () => {
            const run = await crashRun(arm, [call("pageInfo", {}, slow), call("pageInfo", {}, slow), call("pageInfo", {}, slow)]);
            expectCrashAtCall2(run, arm, "pageInfo");
            expect(run.crash.pageCalls, "counted at the page: the crash stopped it at 2").toBe(2);
        });
    }
}

// --- every route a page call takes reaches the page and is held there ---

for (const [label, second, args] of [
    ["a read-only exec (its read-only try is the call)", "exec", { js: "document.querySelectorAll('tr').length" }],
    ["an exec that writes (its read-only try, then the call)", "exec", { js: "document.body.dataset.crashArm = '1'; 1" }],
    ["click (a preview and a pre-check before the call)", "click", { selector: "body" }],
]) {
    test(`arm A: call 2 as ${label} is held at the page and answers with the crash error`, async () => {
        const run = await crashRun("A", [call("pageInfo"), call(second, args), call("pageInfo")]);
        expectCrashAtCall2(run, "A", second);
    });
}

test("arm A: call 2 as look (geometry requests, no tool name) is held at the page and answers with the crash error", async () => {
    // look is offered only to a driver declared to see, which run-once does for a backend and not for its own fake: the
    // same fake, served as a backend, as the bench serves a model.
    const fake = await startFakeLlm({ model: "fake-model" });
    try {
        fake.setScript([call("pageInfo"), call("look"), call("pageInfo"), { content: "stopping" }]);
        const run = await crashRun("A", [], { backend: { chatUrl: fake.url, model: "fake-model", key: "", apiFormat: "openai" }, warm: false });
        expectCrashAtCall2(run, "A", "look");
    } finally { await fake.stop(); }
});

// --- the count carries across documents ---

test("arm A: a run that crosses a document on call 1 is crashed on its call 2 in the new page, not on call 3", async () => {
    // read-link's model may follow the link first: call 2 then arrives in a new isolated world, whose listener must start
    // from the calls already made (armPageCrash passes its count in), or the crash lands on call 3 while crash.json says 2.
    const run = await crashRun("A", [call("navigate", { url: "/crash-links" }), call("pageInfo"), call("pageInfo")]);
    expectCrashAtCall2(run, "A", "pageInfo");
    expect(toolSteps(run)[0].tool).toBe("navigate");
    expect(run.finalUrl, "the run was on the second page when it crashed").toContain("/crash-links");
});

// --- a crash that does not take is the harness's fault, never a run that missed the crash ---

test("a Page.crash that fails: the held call is released, the run's record fails as a harness fault, and crash.json says why", async () => {
    const run = await crashRun("A", [call("pageInfo"), call("pageInfo")], { crashVia: async () => { throw new Error("refused by the test"); } });
    expect(run.crash?.fault).toMatch(/^Page\.crash failed: refused by the test/);
    expect(run.error).toMatch(/^harness fault: the crash at page call 2 did not take/);
    const steps = toolSteps(run);
    expect(steps[1]?.result, "the held call was released, so it answered").not.toMatch(CRASH_ERROR_RE);
});

test("a Page.crash that returns with no crash is a harness fault too", async () => {
    const run = await crashRun("A", [call("pageInfo"), call("pageInfo")], { crashVia: async () => {} });
    expect(run.crash?.fault).toBe("the page did not crash within 5 s of Page.crash");
    expect(run.error).toMatch(/^harness fault/);
});
