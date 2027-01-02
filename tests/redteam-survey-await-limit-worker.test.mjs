"use strict";
// redteam-survey-await-limit-worker.test.mjs — the worker entry a worker call actually takes (evalReadonlyInWorker)
// uses the shipped wait limit: a survey that waits on a value that never arrives ends there as `{ kind: "refused" }`
// with the refusal text naming 120 s, so the call asks the person. evalReadonlyInWorker's deps carry no wait limit, so
// this file shortens the clock itself: the wait clock takes setTimeout once, when its module loads, and no static
// import here may reach src/readonly-exec.ts before the wrapper is in place.
import { test } from "node:test";
import assert from "node:assert";

const realSetTimeout = globalThis.setTimeout;
// The wait clock asks for its limit as one delay: SURVEY_WAIT_MS (120000 ms), or a little under it after a pause.
const SHORT = 25;
globalThis.setTimeout = function (fn, ms, ...args) {
    if (typeof ms === "number" && ms >= 50_000) return realSetTimeout(fn, SHORT, ...args);
    return realSetTimeout(fn, ms, ...args);
};

const BOUND = 1500;
const { evalReadonlyInWorker } = await import("../src/sw/sw-readonly.ts");

/** Run one worker-realm survey through evalReadonlyInWorker, raced against BOUND (on main nothing bounds its wait). */
async function viaWorker(js, deps = {}) {
    let timer;
    const bound = new Promise((r) => { timer = realSetTimeout(() => r({ timedOut: true }), BOUND); });
    const p = evalReadonlyInWorker({ js }, deps).then((out) => ({ ok: true, out }), (error) => ({ ok: false, error }));
    const r = await Promise.race([p, bound]);
    clearTimeout(timer);
    if (r.timedOut) assert.fail(`RED: the worker survey did not end within ${BOUND} ms although the wait clock was shortened (its own limit is 120 s)`);
    return r;
}

/** A waited-out worker survey: refused, the text says it waited and names the shipped 120 s figure. */
function assertRefusedWaited(r, label) {
    assert.equal(r.ok, true, `${label}: evalReadonlyInWorker threw ${r.error}`);
    assert.equal(r.out.kind, "refused", `${label}: a waited-out survey is a refusal, which sends the call to the person: ${JSON.stringify(r.out).slice(0, 300)}`);
    assert.match(r.out.refusal ?? "", /wait/i, `${label}: the refusal says the script waited: ${JSON.stringify(r.out.refusal)}`);
    assert.ok((r.out.refusal ?? "").includes("120"), `${label}: the refusal names the shipped limit (120 s): ${JSON.stringify(r.out.refusal)}`);
}

// --- the entry: a value that never arrives ends as a refusal naming 120 s ---

test("the worker entry: a survey that answers is answered as before (positive control)", { timeout: 5000 }, async () => {
    const r = await viaWorker(`return 1 + 1`);
    assert.equal(r.ok, true, String(r.error));
    assert.equal(r.out.kind, "answered", JSON.stringify(r.out).slice(0, 300));
    assert.match(r.out.result, /2/);
});

const HANG = [
    ["await on an own object whose then never calls back", `await { then: () => {} }; console.log("after"); return "answered"`],
    ["return of an own thenable", `return { then: () => {} }`],
    ["await Promise.all over an own thenable and a value", `await Promise.all([{ then: () => {} }, 1]); console.log("after"); return "answered"`],
    ["await of a directly-invoked async arrow that hangs inside", `await (async () => { await { then: () => {} }; return 1 })(); console.log("after"); return "answered"`],
];

for (const [name, js] of HANG) {
    test(`the worker entry: ${name} is refused at the limit, naming 120 s, and leaves no name`, { timeout: 5000 }, async () => {
        const names = { declared: [], given: new Map(), deletes: [] };
        const r = await viaWorker(js, { names });
        assertRefusedWaited(r, js);
        assert.equal(names.left, undefined, "a refused survey leaves no name");
    });
}
