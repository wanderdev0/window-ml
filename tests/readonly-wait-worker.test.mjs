// readonly-wait-worker.test.mjs — what the worker makes of a survey that spent its waiting time: why it asks, and what the
// model reads when the survey had started an `ml.sh` call.

// The limit as it ships (docs/dev/readonly-exec.md, "Halting"), its timer shortened before the interpreter's module takes it:
// so nothing here may import the interpreter statically.
import { test } from "node:test";
import assert from "node:assert/strict";

const wait = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...a) => wait(fn, ms > 100_000 ? 30 : ms, ...a);
const { evalReadonlyInWorker } = await import("../src/sw/sw-readonly.ts");
const { guardSurvey, stoppedAfterCalls } = await import("../src/sw/sw-survey-sh.ts");
const { composeCellFacts } = await import("../src/agent/cell-facts.ts");

const T = { timeout: 10000 };
const NEVER = "return { then: (ok) => 1 }";
const CALL = [{ program: "/usr/bin/git", outcome: "ran" }];
/** The text every exit after an `ml.sh` call shares. */
const text = (where, last) => `Error: this script started 1 ml.sh call (git: ran) and then ${where}. It was stopped there and NOT run again, because running it again would make those calls twice.${last}`;
const PAGE_WORK = " Put the page work in its own exec.";
const WAITED = "waited 120 s in all for values that did not arrive";

test("a survey that spent its waiting time says so in the cell's facts, and a refused one keeps its own reason", T, async () => {
    const w = await evalReadonlyInWorker({ js: NEVER }, {});
    assert.deepEqual([w.kind, w.waited, w.refusal], ["refused", true, `the script ${WAITED}`]);
    assert.deepEqual(w.cell.why, { kind: "waited" });
    assert.deepEqual(composeCellFacts("js", "user", w.cell).why, { kind: "waited" });
    const refused = await evalReadonlyInWorker({ js: "class A {}" }, {});
    assert.deepEqual([refused.kind, refused.waited], ["refused", undefined]);
    assert.notEqual(refused.cell.why.kind, "waited");
});

test("after an `ml.sh` call a survey that spent its waiting time reads that, and every other exit reads what it did", T, async () => {
    const after = async (js) => (await guardSurvey({ started: CALL }, () => evalReadonlyInWorker({ js }, {})));
    const r = await after(NEVER);
    assert.deepEqual([r.kind, r.why, r.result.result], ["stopped", "waited", text(WAITED, "")]);
    assert.equal((await after("class A {}")).result.result, text("reached something outside the worker's dialect", PAGE_WORK));
    assert.equal((await after("return document.title")).result.result, text("reached for the page", PAGE_WORK));
    assert.equal(stoppedAfterCalls(CALL, "threw").result, text("failed outside the script's own code", PAGE_WORK));
});
