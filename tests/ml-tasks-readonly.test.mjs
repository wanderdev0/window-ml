// ml-tasks-readonly.test.mjs — `ml.tasks.tail` in the read-only dialect (src/readonly-exec/policy.ts `mlFacade`, evaluator.ts `onTasks`): what a survey reads with it, and the adversarial probes the dialect's rule asks for (docs/dev/readonly-exec.md, "The rule for extending the dialect").

// `wait` claims a result and `cancel` ends a task, so no spelling of either may run here; the script goes to the person whole.
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { evalReadonly, NotInDialect, Denied, NeedsPage } from "../src/readonly-exec.ts";
import { STEP_BUDGET, TASK_TAIL_STEPS, ResourceStop } from "../src/readonly-exec/limits.ts";

const doc = () => new JSDOM("<!doctype html><body></body>").window.document;
/** An `ml` whose `tasks` holds all three members and records every call that reached one. */
function host(answer = { id: "t1", status: "running", text: "line 1\nline 2" }) {
    const calls = [];
    const member = (name) => async (...a) => {
        calls.push([name, ...a]);
        if (a[0] === "gone") throw Object.assign(new Error(`this run has no task "gone".`), { code: "UnknownTask" });
        return structuredClone(answer);
    };
    return { calls, ml: { tasks: { tail: member("tail"), wait: member("wait"), cancel: member("cancel") }, range: (n) => Array.from({ length: n }, (_, i) => i) } };
}
const run = (js, h = host(), opts = { realm: "worker" }) => evalReadonly(js, doc(), h.ml, undefined, opts);
const asks = (e) => (e instanceof NotInDialect || e instanceof Denied) && !(e instanceof NeedsPage);

// --- what a survey reads with it ---

test("a survey tails a task and works on its text, and the host gets the id and a plain option", async () => {
    const h = host();
    const r = await run(`const r = await ml.tasks.tail("t1", { lines: 5 }); return [r.status, r.text.split("\\n").length]`, h);
    assert.deepEqual(r.value, ["running", 2]);
    assert.deepEqual(h.calls.map((c) => [c[0], c[1], { ...c[2] }]), [["tail", "t1", { lines: 5 }]]);
});

test("a refusal is an error the script can catch, with its code", async () => {
    assert.equal((await run(`try { await ml.tasks.tail("gone") } catch (e) { return e.code }`)).value, "UnknownTask");
});

test("several tails at once each reach the host", async () => {
    const h = host();
    assert.equal((await run(`return (await Promise.all(["a", "b"].map(x => ml.tasks.tail(x)))).length`, h)).value, 2);
    assert.equal(h.calls.length, 2);
});

// --- wait and cancel run in no spelling ---

for (const name of ["wait", "cancel"]) test(`ml.tasks.${name}: every way to spell the call asks, and the host is never reached`, async () => {
    for (const js of [
        `await ml.tasks.${name}("t1")`, `await ml.tasks["${name}"]("t1")`, `const k = "${name}"; await ml.tasks[k]("t1")`,
        `await ml.tasks.${name}?.("t1")`, `await ml.tasks?.${name}("t1")`, `const t = ml.tasks; await t.${name}("t1")`,
        `const { ${name} } = ml.tasks; await ${name}("t1")`, `const { tasks: { ${name} } } = ml; await ${name}("t1")`,
        `const f = ml.tasks.${name}; await f("t1")`, `await ml.tasks.${name}.call(null, "t1")`, `await ["t1"].map(ml.tasks.${name})`,
        `try { await ml.tasks.${name}("t1") } catch (e) { return "caught" }`,
        `const o = { ...ml.tasks }; await o.${name}("t1")`, `await Object.values(ml.tasks).map(f => f("t1"))`,
        `await ml.tasks.tail("t1"); await ml.tasks.${name}("t1")`,
    ]) {
        const h = host();
        await assert.rejects(run(js, h), asks, js);
        assert.deepEqual(h.calls.filter((c) => c[0] !== "tail"), [], js);
    }
});

test("an unknown member asks, and the page's realm has no ml.tasks", async () => {
    await assert.rejects(run(`await ml.tasks.start("x")`), asks);
    const h = host();
    await assert.rejects(run(`await ml.tasks.tail("t1")`, h, { realm: "page" }));
    assert.equal(h.calls.length, 0);
});

// --- what a hostile script does not get from tail ---

test("the member is not replaced, deleted, extended, detached or indirectly called", async () => {
    for (const js of [`ml.tasks.tail = () => 1`, `ml.tasks.x = 1`, `delete ml.tasks.tail`, `ml.tasks = {}`, `Object.assign(ml.tasks, { tail: 1 })`,
        `const f = ml.tasks.tail; return await f("t1")`, `return await ml.tasks.tail.call(null, "t1")`, `return await ml.tasks.tail.constructor("return 1")()`,
        `return ml.tasks.constructor`, `return ml.tasks.__proto__`]) {
        const h = host();
        await assert.rejects(run(js, h), undefined, js);
        assert.equal(h.calls.length, 0, js);
    }
});

test("an argument that is not plain data never reaches the host", async () => {
    for (const a of [`() => "t1"`, `{ toString: () => "t1" }`, `"t1", { lines: () => 5 }`, `NaN`]) {
        const h = host();
        await assert.rejects(run(`return await ml.tasks.tail(${a})`, h), TypeError, a);
        assert.equal(h.calls.length, 0, a);
    }
});

test("the answer is not the script's to write", async () => {
    await assert.rejects(run(`const r = await ml.tasks.tail("t1"); r.text = "x"; return r`), asks);
});

test("a polling loop ends at the budget, after at most a hundred reads, and cannot catch its way past it", async () => {
    for (const js of [`let i = 0; while (i < 500) { i++; await ml.tasks.tail("t1") }`, `let i = 0; while (i < 500) { i++; try { await ml.tasks.tail("t1") } catch (e) {} }`,
        `await Promise.all(ml.range(5000).map(() => ml.tasks.tail("t1")))`]) {
        const h = host();
        await assert.rejects(run(js, h), ResourceStop, js);
        assert.ok(h.calls.length > 90 && h.calls.length <= STEP_BUDGET / TASK_TAIL_STEPS, `${js}: ${h.calls.length} reads`);
    }
});
