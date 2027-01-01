// step-views-late.test.mjs — the views of a call that detached, which reach the step it was made in after that step was
// answered (`agent-step-views`): what the reducer adds and drops, what the session index takes, which view a name means
// once a record has an arrival time, and both exports (docs/spec/PROVENANCE_TEMPLATES.md, "Where it is reachable").
import { test } from "node:test";
import assert from "node:assert/strict";
import "./stub-css.mjs";

const { onDebug, forgetSessionReduced, batchReduce } = await import("../src/sidebar/debug-reducer.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");
const { SessionIndex } = await import("../src/session/session-index.ts");
const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
const { serializeSession } = await import("../src/sidebar/export/export.ts");
const { findViewRecord, ownViews } = await import("../src/view/view-embed.ts");
const { viewId } = await import("../src/view/view-id.ts");
const { toolToken } = await import("../src/util.ts");

const TPL_A = "({ data }) => <Text>{data.a}</Text>", TPL_B = "({ data }) => <Text>{data.b}</Text>";
const envelope = (hash, ts) => ({ id: hash, ts, save: true, session: { hash, turn: 0 } });
const start = (hash) => ({ kind: "agent", ...envelope(hash, 1000), task: "do it", model: "m", maxSteps: 9, config: null });
const step = (hash, seq, tool, over = {}) => ({ kind: "agent-step", ...envelope(hash, 1000 + seq * 100), step: seq, seq, tool, arguments: {}, result: "ok", ...over });
const rec = (hash, seq, template = TPL_A, over = {}) => {
    const handle = `@tool:${toolToken(hash, 1)}`, n = over.n ?? 0;
    return { view: viewId({ runHash: hash, seq, n }, template, handle), template, handle, n, ...over };
};
const late = (hash, seq, views, ts = 5000) => ({ kind: "agent-step-views", ...envelope(hash, ts), save: false, seq, views: views.map((v) => ({ ...v, arrived: ts })) });

/** Session `hash` with a fetch (seq 1) and a detached exec (seq 2), then `events`; gives its steps. */
function run(hash, ...events) {
    forgetSessionReduced(hash);
    for (const e of [start(hash), step(hash, 1, "fetch_url", { token: toolToken(hash, 1), result: '{"a":"ALPHA","b":"BETA"}' }), step(hash, 2, "exec", { result: "detached as task t1" }), ...events]) onDebug(e);
    return sessionMap.get(hash);
}
const held = (s) => s.steps.map((x) => [x.seq, (x.views ?? []).map((v) => v.view)]);

// --- the reducer: added to the step of that seq, and to nothing else ---

test("late views go on the step the call was made in, and the step's own output stays as it was", () => {
    const h = "5e1a0001", r = rec(h, 2);
    const s = run(h, late(h, 2, [r]));
    assert.deepEqual(held(s), [[1, []], [2, [r.view]]]);
    assert.equal(s.steps[1].result, "detached as task t1");
    assert.equal(s.steps[1].views[0].arrived, 5000);
});

test("the same event twice adds nothing, and a view the step already has stays as it is", () => {
    const h = "5e1a0002", r = rec(h, 2), other = rec(h, 2, TPL_B, { n: 1 });
    const s = run(h, late(h, 2, [r]), late(h, 2, [r], 6000), late(h, 2, [{ ...r, template: "changed" }, other], 7000));
    assert.deepEqual(held(s)[1], [2, [r.view, other.view]]);
    assert.deepEqual([s.steps[1].views[0].template, s.steps[1].views[0].arrived], [TPL_A, 5000]);
});

test("a seq that is no step of the session, or a list that is none, is dropped: no row is made and none changes", () => {
    const h = "5e1a0003", r = rec(h, 9);
    const s = run(h, late(h, 9, [r]), { ...late(h, 2, []), views: "x" }, { ...late(h, 2, []), views: [null, 7, {}] });
    assert.deepEqual(held(s), [[1, []], [2, []]]);
    onDebug(step(h, 9, "exec"));
    assert.deepEqual(held(sessionMap.get(h))[2], [9, []], "a step that comes later does not find it held");
});

test("a later event of the step that carries no views keeps them", () => {
    const h = "5e1a0004", r = rec(h, 2);
    assert.deepEqual(held(run(h, late(h, 2, [r]), step(h, 2, "exec")))[1], [2, [r.view]]);
});

test("a whole session folded in one batch gives the same rows, and one that arrives before the start waits for it", () => {
    const h = "5e1a0005", r = rec(h, 2);
    const evs = [step(h, 1, "fetch_url"), step(h, 2, "exec"), late(h, 2, [r])];
    forgetSessionReduced(h);
    batchReduce(() => { for (const e of [start(h), ...evs]) onDebug(e); });
    assert.deepEqual(held(sessionMap.get(h)), [[1, []], [2, [r.view]]]);
    forgetSessionReduced(h);
    for (const e of [...evs, start(h)]) onDebug(e);
    assert.deepEqual(held(sessionMap.get(h)), [[1, []], [2, [r.view]]]);
});

// --- the session index: the worker's event only ---

test("the index takes late views from the worker only, once a step, creates no session for them, and a finished run stays finished", () => {
    const ix = new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1000 });
    const h = "5e1a0006", bg = { tabId: 1, trusted: true };
    assert.equal(ix.ingest(late("5e1a00ff", 2, []), bg).accepted, false, "no session is made for it");
    ix.ingest(start(h), bg);
    ix.ingest(step(h, 2, "exec"), bg);
    ix.ingest({ kind: "agent-result", ...envelope(h, 2000), status: "ok", summary: "done" }, bg);
    const before = ix.get(h)?.status;
    assert.ok(before, "control: the index lists the session");
    const ev = late(h, 2, [rec(h, 2)]);
    assert.equal(ix.ingest(ev, { tabId: 1, trusted: false, page: { url: "https://site.example/", title: "x" } }).accepted, false, "a page wrote a step's views");
    assert.equal(ix.ingest(ev, bg).accepted, true, "control: the worker's is taken");
    assert.equal(ix.ingest(ev, bg).accepted, false, "a replay is a duplicate");
    assert.equal(ix.get(h)?.status, before);
});

test("the index gives the newest stamp it holds for a session, whatever the order, and 0 for one it does not hold", () => {
    const ix = new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1000 });
    const h = "5e1a0009", bg = { tabId: 1, trusted: true };
    ix.ingest(start(h), bg);
    ix.ingest({ ...step(h, 1, "exec"), ts: 9000 }, bg);
    ix.ingest({ ...step(h, 2, "exec"), ts: 4000 }, bg);
    assert.equal(ix.lastStamp(h), 9000);
    assert.equal(ix.lastStamp("5e1a00fe"), 0);
});

// --- which view a name means, once records arrive late ---

const RUN = "a1b2c3d4";
const named = (seq, template, arrived) => ({ seq, step: seq, ts: seq * 100, views: [{ ...rec(RUN, seq, template), name: "hotels", ...(arrived ? { arrived } : {}) }] });
const template = (steps, atStep, atTs, ref = "hotels") => findViewRecord(steps, RUN, ref, atStep, atTs)?.template;

test("a view that arrived after a message changes no name in it, though its step came before; its id is found all the same", () => {
    const steps = [named(1, TPL_A), named(2, TPL_B, 5000)];
    assert.equal(template(steps, 2, 4000), TPL_A, "the message came before the task ended");
    assert.equal(template(steps, 2, 6000), TPL_B, "the message came after it, with no step between");
    assert.equal(template(steps, 2, 5000), TPL_A, "stamped the same moment, it counts as after the message");
    assert.equal(template([named(2, TPL_B, 5000)], 2, 4000), undefined, "with no other view so named the message draws none");
    assert.equal(template(steps, 2, 4000, steps[1].views[0].view.slice("@view:".length)), TPL_B);
});

test("of two views with one name the later to arrive is the latest, whichever step is first", () => {
    assert.equal(template([named(1, TPL_A, 5000), named(2, TPL_B)]), TPL_A, "step 1's call ended after step 2");
    assert.equal(template([named(1, TPL_A, 150), named(2, TPL_B)]), TPL_B, "step 1's call ended before step 2");
    assert.equal(template([named(1, TPL_A, 6000), named(2, TPL_B, 5000)]), TPL_A);
});

test("a view written another way (`view:<name>`) is read as an embed only in a message that came after the view arrived", () => {
    const steps = [{ seq: 1, step: 1 }, named(2, TPL_A, 5000)];
    for (const [ts, own] of [[4999, false], [5000, false], [5001, true]]) assert.equal(ownViews(steps, RUN, 2, ts)("hotels", false), own, String(ts));
});

// --- the exports, and a session stored before the field ---

test("the JSON export carries when a view arrived, and the Markdown export places its name by it", () => {
    const h = "5e1a0007";
    const answer = (ts, text) => ({ kind: "agent-result", ...envelope(h, ts), status: "ok", summary: text });
    const s = run(h, answer(4000, "early ![x](@view:hotels)"), late(h, 2, [rec(h, 2, TPL_A, { name: "hotels" })]));
    assert.deepEqual(sessionToJson(s).session.steps.flatMap((x) => x.views ?? []).map((v) => [v.name, v.arrived]), [["hotels", 5000]]);
    assert.match(serializeSession(s).md, /view @view:hotels is not in this session/, "the answer came before the view");
    onDebug(answer(6000, "later ![x](@view:hotels)"));
    const md = serializeSession(sessionMap.get(h)).md;
    assert.doesNotMatch(md.slice(md.lastIndexOf("later")), /not in this session/);
});

test("UPGRADE: views stored before the field resolve and export as they did, with no arrival time anywhere", () => {
    const h = "5e1a0008", a = rec(h, 2, TPL_A, { name: "hotels" }), b = rec(h, 3, TPL_B, { name: "hotels" });
    const s = JSON.parse(JSON.stringify(run(h, step(h, 2, "compile_view", { views: [a] }), step(h, 3, "compile_view", { views: [b] }))));
    assert.equal(findViewRecord(s.steps, h, "hotels", 2, 9000)?.template, TPL_A, "its step still places it");
    assert.equal(findViewRecord(s.steps, h, "hotels", 3, 9000)?.template, TPL_B);
    assert.doesNotMatch(JSON.stringify(sessionToJson(s)), /"arrived"/);
});
