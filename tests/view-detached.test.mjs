// view-detached.test.mjs — the views an exec compiles when it outlives its lease and runs on as a task: each id the
// script was given is a view the run's steps hold, whether it was compiled before the detach or after it
// (docs/spec/PROVENANCE_TEMPLATES.md, "Where it is reachable"; docs/spec/ASYNC_CALLS.md, mode 1).
import { test } from "node:test";
import assert from "node:assert/strict";
import "./stub-css.mjs";
import { runOn } from "./isolated-harness.mjs";

const { findViewRecord } = await import("../src/view/view-embed.ts");
const { onDebug, forgetSessionReduced } = await import("../src/sidebar/debug-reducer.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");

const T = { timeout: 30_000 };
const DATA = "https://data.example/three.csv";

/** A run whose one exec compiles a view, waits `waitMs`, and compiles a second; then `op` is done to the task, if any. Gives
 *  the steps as a surface holds them, folded from the run's events. */
async function twoViews(waitMs, op = "await") {
    const events = [];
    let taskId;
    const r = await runOn("cdp", [
        { name: "exec", args: (id) => ({ expect_ms: 200, js: `
            const a = await ml.view.compile("({ data }) => <List>{data.rows.map((r) => <Li>{r.n}</Li>)}</List>", "@tool:${id}");
            await new Promise((r) => setTimeout(r, ${waitMs}));
            const b = await ml.view.compile("({ data }) => <List>{data.rows.map((r) => <Li>{r.id}</Li>)}</List>", "@tool:${id}");
            return JSON.stringify([a, b]);` }) },
        { name: "task", args: () => ({ op, id: taskId ?? "none", ...(op === "await" ? { timeout_ms: 5000 } : {}) }) },
    ], {
        fetches: [{ url: DATA, token: "rows" }], bodies: { [DATA]: "id,n\n1,10\n2,20\n3,30" }, ticks: 4000,
        onEvaluate: (_bg, _params, ctx) => { ctx.setTimeout = setTimeout; },
        onStep: (_bg, ev) => {
            if (ev.tool === "exec") taskId ??= /detached as task (\S+)/.exec(String(ev.result ?? ""))?.[1];
        },
        onEvent: (ev) => events.push(JSON.parse(JSON.stringify(ev))),
    });
    await new Promise((res) => setTimeout(res, waitMs));   // a cancelled script runs on to its own end
    forgetSessionReduced(r.hash);
    for (const e of events) onDebug(e);
    const text = r.results.join("\n");
    return { ...r, text, taskId, events, steps: sessionMap.get(r.hash).steps, ids: [...new Set(text.match(/@view:[0-9a-f]+/g) ?? [])] };
}

// --- the ids a script was answered, and the records the run keeps ---

test("control: an exec that ends inside its lease leaves both its views on its step", T, async () => {
    const r = await twoViews(0);
    assert.equal(r.taskId, undefined, `it detached: ${r.text}`);
    assert.equal(r.ids.length, 2, r.text);
    for (const id of r.ids) assert.ok(findViewRecord(r.steps, r.hash, id.slice(6)), `${id} names no view the run holds`);
});

test("an exec that detaches between two compiles: each id its result gives is a view the run holds", T, async () => {
    const r = await twoViews(600);
    assert.ok(r.taskId, `it did not detach: ${r.text}`);
    assert.equal(r.ids.length, 2, r.text);
    assert.deepEqual(r.ids.filter((id) => !findViewRecord(r.steps, r.hash, id.slice(6))), [], "ids the model was given that name no view");
});

test("the views arrive before the result does: the event is ahead of the step that reads the task", T, async () => {
    const r = await twoViews(600);
    const at = r.events.findIndex((e) => e.kind === "agent-step-views");
    const read = r.events.findIndex((e) => e.kind === "agent-step" && e.tool === "task" && e.result !== undefined);
    assert.ok(at >= 0 && read > at, `views at ${at}, the read at ${read}`);
});

test("a detached exec the run cancelled leaves no view", T, async () => {
    const r = await twoViews(600, "cancel");
    assert.ok(r.taskId, `it did not detach: ${r.text}`);
    assert.equal(r.events.filter((e) => e.kind === "agent-step-views").length, 0);
    assert.equal(r.steps.filter((s) => s.views?.length).length, 0);
});
