// no-tab-exec-only.test.mjs — the guarantees of no-tab.ts `noTabExecOnly` (docs/spec/TABLESS_RUN.md, "As built, part 7";
// docs/spec/JS_SANDBOX.md, P3): for an `exec` while a run has no tab its read-only try never throws, a throw reads C2
// before any gate, and a `null` is passed through to the gate (an approved script then runs in the JS sandbox); and
// `needsPage("exec")` stays true, the delegate's no-tab backstop.
import { test } from "node:test";
import assert from "node:assert/strict";

const nt = await import("../src/sw/no-tab.ts");
const O = { sh: false, python: true };
const C2 = nt.noTabExecNoPage(O);
/** The run host's answer for an outcome, reduced to the pure function: C2. */
const answer = () => ({ result: nt.noTabExecNoPage(O) });

// --- noTabExecOnly: an exec with no tab never throws, and a null goes on to the gate ---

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

test("noTabExecOnly: an exec with no tab whose try answers null gets null back, to go on to the gate, and onThrew is not told", async () => {
    const told = [];
    const wrapped = nt.noTabExecOnly(() => true, async () => null, () => assert.fail("a null is not answered here"), (e) => told.push(e));
    assert.equal(await wrapped("exec", { js: "1" }), null);
    assert.deepEqual(told, []);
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
    const wrapped = nt.noTabExecOnly(() => noTab, async () => { if (throws) throw new Error("boom"); return null; }, answer);
    let throws = false;
    assert.equal(await wrapped("exec", {}), null, "a null is the try's, on a tab or not");
    throws = true;
    await assert.rejects(wrapped("exec", {}), /boom/, "on a tab a throw is the try's");
    noTab = true;
    assert.deepEqual(await wrapped("exec", {}), { result: C2 }, "with no tab, the same wrapper answers a throw C2");
    noTab = false;
    await assert.rejects(wrapped("exec", {}), /boom/, "back on a tab a throw is the try's again");
});

// --- needsPage: the delegate's backstop ---

test("needsPage(\"exec\") is true: a stray exec of a run with no tab that reaches the delegate is refused there", () => {
    assert.equal(nt.needsPage("exec"), true);
    assert.equal(nt.needsPage("exec", { js: "1" }), true);
    assert.equal(nt.needsPage("exec", {}, true), false, "a remote exec is the runtime's");
});
