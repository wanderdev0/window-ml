// no-tab-exec-only.test.mjs — the two guarantees of no-tab.ts `noTabExecOnly` (tier 1, docs/spec/TABLESS_RUN.md, "As
// built, part 7"): for an `exec` while a run has no tab its read-only try never throws and never answers `null`, either
// of which would send the call on to the gate; and `needsPage("exec")` stays true, the delegate's no-tab backstop.
import { test } from "node:test";
import assert from "node:assert/strict";

const nt = await import("../src/sw/no-tab.ts");
const O = { sh: false, python: true };
const C2 = nt.noTabExecNoPage(O);
/** The run host's answer, reduced to the pure function. */
const answer = (t) => nt.noTabExecAnswer(t, O);

// --- noTabExecOnly: an exec with no tab is always answered ---

test("noTabExecOnly: an exec with no tab whose try throws is answered C2, with the throw told, and never rethrows", async () => {
    const told = [];
    const wrapped = nt.noTabExecOnly(() => true, async () => { throw new Error("boom"); }, answer, (e) => told.push(e.message));
    assert.deepEqual(await wrapped("exec", { js: "1" }), { result: C2 });
    assert.deepEqual(told, ["boom"]);
});

test("noTabExecOnly: an exec with no tab whose try throws, and whose onThrew throws too, is still answered C2", async () => {
    const wrapped = nt.noTabExecOnly(() => true, async () => { throw new Error("boom"); }, answer, () => { throw new Error("log down"); });
    assert.deepEqual(await wrapped("exec", { js: "1" }), { result: C2 });
});

test("noTabExecOnly: an exec with no tab whose try answers null is answered C2, never null", async () => {
    const wrapped = nt.noTabExecOnly(() => true, async () => null, answer);
    assert.deepEqual(await wrapped("exec", { js: "1" }), { result: C2 });
});

test("noTabExecOnly: an exec with no tab whose try answers keeps its result", async () => {
    const r = { result: "42" };
    const wrapped = nt.noTabExecOnly(() => true, async () => r, answer);
    assert.equal(await wrapped("exec", { js: "1" }), r);
});

test("noTabExecOnly: a call that is not exec, and an exec on a tab, reach the try unchanged: its null, its throw and its args", async () => {
    for (const [noTab, name] of [[true, "click"], [true, "python_exec"], [false, "exec"]]) {
        const seen = [];
        const nul = nt.noTabExecOnly(() => noTab, async (...a) => { seen.push(a); return null; }, answer);
        assert.equal(await nul(name, { js: "1" }, "live", { seq: 3, step: 1 }), null, `${name} noTab=${noTab}`);
        assert.deepEqual(seen, [[name, { js: "1" }, "live", { seq: 3, step: 1 }]]);
        const thr = nt.noTabExecOnly(() => noTab, async () => { throw new Error("kept"); }, answer);
        await assert.rejects(thr(name, {}), /kept/, `${name} noTab=${noTab}`);
    }
});

test("noTabExecOnly: whether the run has no tab is read per call (a run moves)", async () => {
    let noTab = false;
    const wrapped = nt.noTabExecOnly(() => noTab, async () => null, answer);
    assert.equal(await wrapped("exec", {}), null);
    noTab = true;
    assert.deepEqual(await wrapped("exec", {}), { result: C2 });
});

// --- needsPage: the delegate's backstop ---

test("needsPage(\"exec\") is true: a stray exec of a run with no tab that reaches the delegate is refused there", () => {
    assert.equal(nt.needsPage("exec"), true);
    assert.equal(nt.needsPage("exec", { js: "1" }), true);
    assert.equal(nt.needsPage("exec", {}, true), false, "a remote exec is the runtime's");
});
