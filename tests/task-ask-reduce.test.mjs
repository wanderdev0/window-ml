// task-ask-reduce.test.mjs — a detached task's asks reach the session model the sidebar and the chat page both read
// (debug-reducer.ts `onDebug`), through the one fold (task-asks.ts); and the session index takes the kind from the
// worker only (docs/spec/ASYNC_CALLS.md, "Where a task ask is stored").
import { test } from "node:test";
import assert from "node:assert/strict";
import "./stub-css.mjs";
import { onDebug, forgetSessionReduced } from "../src/sidebar/debug-reducer.ts";
import { sessionMap } from "../src/sidebar/store.ts";
import { SessionIndex } from "../src/session/session-index.ts";
const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
const { serializeSession } = await import("../src/sidebar/export/export.ts");

const agentStart = (hash) => ({ kind: "agent", id: hash, ts: 1000, save: true, session: { hash, turn: 0 }, task: "do it", model: "m", maxSteps: 5, config: null });
const task = (id = "t1", step = 1) => ({ id, step, localStep: step, detachedAt: 1500 });
const ask = (over = {}) => ({ id: "q1", kind: "sh", facts: { argv: ["git", "status"] }, state: "pending", raisedAt: 2000, task: task(), expiresAt: 302_000, ...over });
// The envelope the wiring PR gives it (as agent-task-say's, sw-run-host.ts): the run's id, a stamp, turn 0.
const taskAsk = (hash, a, ts = 2100) => ({ kind: "agent-task-ask", id: hash, ts, save: true, session: { hash, turn: 0 }, ask: a });

/** A fresh session `hash` in the reducer, started. */
function started(hash) {
    forgetSessionReduced(hash);
    onDebug(agentStart(hash));
    return () => sessionMap.get(hash);
}

// --- the reducer: one entry per ask id, through the fold ---

test("a task ask is held on its session, the latest state of each id replacing the earlier", () => {
    const s = started("tarA0001");
    onDebug(taskAsk("tarA0001", ask()));
    assert.deepEqual(s().taskAsks, [ask()]);
    onDebug(taskAsk("tarA0001", ask({ state: "allowed", answeredAt: 3000 }), 3000));
    assert.equal(s().taskAsks.length, 1);
    assert.equal(s().taskAsks[0].state, "allowed");
});

test("a settled task ask never reverts: a replayed waiting state after it changes nothing", () => {
    const s = started("tarA0002");
    onDebug(taskAsk("tarA0002", ask({ state: "denied", rest: true, answeredAt: 3000 })));
    onDebug(taskAsk("tarA0002", ask(), 3100));
    assert.equal(s().taskAsks[0].state, "denied");
    assert.equal(s().taskAsks[0].rest, true);
});

test("two tasks' asks are held in first-arrival order, and a later state keeps its ask's place", () => {
    const s = started("tarA0003");
    onDebug(taskAsk("tarA0003", ask({ id: "qA", task: task("tA") })));
    onDebug(taskAsk("tarA0003", ask({ id: "qB", task: task("tB", 2) })));
    onDebug(taskAsk("tarA0003", ask({ id: "qA", task: task("tA"), state: "timeout", answeredAt: 302_000 })));
    assert.deepEqual(s().taskAsks.map((a) => [a.id, a.state]), [["qA", "timeout"], ["qB", "pending"]]);
});

test("a task ask is never written on a step: the step's own asks are left alone", () => {
    const s = started("tarA0004");
    onDebug({ kind: "agent-step", id: "tarA0004", ts: 1200, save: true, session: { hash: "tarA0004", turn: 0 }, step: 1, seq: 1, tool: "python_exec", arguments: { code: "x" }, result: "detached" });
    onDebug(taskAsk("tarA0004", ask()));
    assert.equal(s().steps.find((st) => st.step === 1).asks, undefined);
    assert.equal(s().taskAsks.length, 1);
});

test("a record that is not a task ask is not held, and leaves what is held alone", () => {
    const s = started("tarA0005");
    onDebug(taskAsk("tarA0005", ask()));
    for (const bad of [undefined, null, "x", ask({ task: undefined }), ask({ id: "" }), ask({ state: 7 })]) onDebug(taskAsk("tarA0005", bad, 2200));
    assert.deepEqual(s().taskAsks, [ask()]);
});

test("the session's last activity moves with a task ask", () => {
    const s = started("tarA0006");
    onDebug(taskAsk("tarA0006", ask(), 9000));
    assert.equal(s().lastTs, 9000);
});

test("the held copy is the reader's own: changing the event afterwards changes nothing held", () => {
    const s = started("tarA0007");
    const a = ask();
    onDebug(taskAsk("tarA0007", a));
    a.facts.argv.push("--force"); a.state = "allowed";
    assert.deepEqual(s().taskAsks[0].facts.argv, ["git", "status"]);
    assert.equal(s().taskAsks[0].state, "pending");
});

test("the chat page's reduction (a runtime key) holds a task ask on runtime:hash, as the sidebar does on hash", () => {
    forgetSessionReduced("rt1:tarA0008");
    onDebug(agentStart("tarA0008"), "rt1");
    onDebug(taskAsk("tarA0008", ask()), "rt1");
    assert.deepEqual(sessionMap.get("rt1:tarA0008").taskAsks, [ask()]);
    assert.equal(sessionMap.get("tarA0008"), undefined);
});

test("a task ask that arrives before its session's start is held once the start arrives", () => {
    forgetSessionReduced("tarA0009");
    onDebug(taskAsk("tarA0009", ask()));
    onDebug(agentStart("tarA0009"));
    assert.deepEqual(sessionMap.get("tarA0009")?.taskAsks, [ask()]);
});

// --- the upgrade: a session saved before the kind ---

test("a session whose events predate the kind reduces and exports as it did: no taskAsks anywhere", () => {
    const s = started("tarA0010");
    onDebug({ kind: "agent-step", id: "tarA0010", ts: 1200, save: true, session: { hash: "tarA0010", turn: 0 }, step: 1, seq: 1, tool: "python_exec", arguments: { code: "x" }, result: "ok" });
    onDebug({ kind: "agent-result", id: "tarA0010", ts: 1300, save: true, session: { hash: "tarA0010", turn: 0 }, status: "ok", summary: "done" });
    assert.equal("taskAsks" in s(), false);
    assert.equal("taskAsks" in sessionToJson(s()).session, false);
    assert.doesNotMatch(serializeSession(s()).md, /Task \S+ asked|Task asks at steps/);
});

// --- the session index: worker-only ---

test("the session index takes agent-task-ask from the worker only, and a page's copy is refused", () => {
    const ix = new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1000 });
    const h = "tarA0011";
    assert.equal(ix.ingest(agentStart(h), { tabId: 1, trusted: true }).accepted, true);
    const pageSrc = { tabId: 1, trusted: false, page: { url: "https://site.example/", title: "x" } };
    assert.equal(ix.ingest(taskAsk(h, ask()), pageSrc).accepted, false, "a page wrote a task ask");
    assert.equal(ix.ingest(taskAsk(h, ask({ state: "allowed", answeredAt: 3000 })), pageSrc).accepted, false, "a page answered a task ask");
    assert.equal(ix.ingest(taskAsk(h, ask()), { tabId: 1, trusted: true }).accepted, true, "positive control: the worker's is taken");
    assert.equal(ix.ingest(taskAsk(h, ask({ state: "allowed", answeredAt: 3000 }), 3000), { tabId: 1, trusted: true }).accepted, true, "each state is its own event, and each is kept");
});

test("the session index keeps one copy of each state of a task ask: a replay of the same id in the same state is a duplicate", () => {
    const ix = new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1000 });
    const h = "tarA0012", bg = { tabId: 1, trusted: true };
    ix.ingest(agentStart(h), bg);
    assert.equal(ix.ingest(taskAsk(h, ask()), bg).accepted, true);
    assert.equal(ix.ingest(taskAsk(h, ask()), bg).accepted, false, "a replayed waiting state was kept twice");
    assert.equal(ix.ingest(taskAsk(h, ask({ id: "q2" })), bg).accepted, true, "another ask's same state was taken for a duplicate");
    assert.equal(ix.ingest(taskAsk(h, ask({ state: "allowed", answeredAt: 3000 }), 3000), bg).accepted, true, "the ask's next state was taken for a duplicate");
    assert.equal(ix.ingest(taskAsk(h, ask({ state: "allowed", answeredAt: 3000 }), 3000), bg).accepted, false, "a replayed settled state was kept twice");
});

test("a task ask re-emitted in the same state with a changed fact is kept: the closing record past the limit counts up under one id", () => {
    // sw-asks.ts pastLimit emits the task's ONE closing record again for each call refused past the limit, the same id and
    // state "denied", only `refusedCount` grown: a rule keyed on id and state alone would keep the first count for good.
    const ix = new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1000 });
    const h = "tarA0013", bg = { tabId: 1, trusted: true };
    ix.ingest(agentStart(h), bg);
    const closing = (refusedCount) => ask({ id: "qL", state: "denied", refused: "limit", refusedCount, answeredAt: 2000, note: "x" });
    assert.equal(ix.ingest(taskAsk(h, closing(1)), bg).accepted, true);
    assert.equal(ix.ingest(taskAsk(h, closing(2)), bg).accepted, true, "the grown count was dropped as a duplicate");
    assert.equal(ix.ingest(taskAsk(h, closing(2)), bg).accepted, false, "control: a replay of the same count is a duplicate");
    const s = started(h);
    onDebug(taskAsk(h, closing(1))); onDebug(taskAsk(h, closing(2)));
    assert.equal(s().taskAsks[0].refusedCount, 2, "the fold shows the latest count");
});

// --- a second ended copy of one ask (a settle that could not read what was recorded) ---
// A settle that cannot read the run log, or one after a browser restart emptied it, may end an ask already ended:
// the same id and state, a later answeredAt. The index keeps the record; the person's card stays one, ended.

test("a second ended copy of a task ask, with a later answeredAt, leaves one ended entry for the card", () => {
    const ix = new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1000 });
    const h = "tarA0014", bg = { tabId: 1, trusted: true };
    ix.ingest(agentStart(h), bg);
    const ended = (answeredAt) => ask({ state: "ended", taskEnd: "cancelled", answeredAt });
    assert.equal(ix.ingest(taskAsk(h, ask()), bg).accepted, true);
    assert.equal(ix.ingest(taskAsk(h, ended(3000), 3000), bg).accepted, true);
    assert.equal(ix.ingest(taskAsk(h, ended(4000), 4000), bg).accepted, true, "the second copy is kept as its own record");
    const s = started(h);
    for (const [a, ts] of [[ask(), 2100], [ended(3000), 3000], [ended(4000), 4000]]) onDebug(taskAsk(h, a, ts));
    assert.equal(s().taskAsks.length, 1, "one entry for the ask");
    assert.equal(s().taskAsks[0].state, "ended");
    assert.equal(s().taskAsks.filter((a) => a.state === "pending").length, 0, "nothing waiting for the card to draw");
});

// --- a state this reader does not know: every reader keeps it and draws it ended ---

// AskState is @unstable (contract-debug.ts): a newer runtime may add a state. Each reader keeps the record and shows
// "Ended." with no buttons; the JSON export keeps the raw state.
const unknown = () => ask({ state: "withdrawn", answeredAt: 3000 });

test("the reducer holds a task ask in a state it does not know, as the worker sent it", () => {
    const s = started("tarA0020");
    onDebug(taskAsk("tarA0020", ask()));
    onDebug(taskAsk("tarA0020", unknown(), 3000));
    assert.deepEqual(s().taskAsks, [unknown()]);
});

// Pins unchanged behaviour: the index takes agent-task-ask by kind and never reads the state, so this row held before
// the ruling too.
test("the session index keeps the worker's task ask in a state it does not know (unchanged: the index never reads the state)", () => {
    const ix = new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1000 });
    const h = "tarA0021", bg = { tabId: 1, trusted: true };
    ix.ingest(agentStart(h), bg);
    assert.equal(ix.ingest(taskAsk(h, unknown(), 3000), bg).accepted, true);
});

test("the Markdown export draws a task ask in a state it does not know as Ended., with no invented outcome", () => {
    const s = started("tarA0022");
    onDebug(taskAsk("tarA0022", unknown(), 3000));
    const { md } = serializeSession(s());
    assert.match(md, /Task t1 asked \(sh: git status\): Ended\./);
    assert.doesNotMatch(md, /withdrawn/, "no wording is built from a state this reader does not know");
});

test("the JSON export keeps a task ask in a state it does not know, with its raw state", () => {
    const s = started("tarA0023");
    onDebug(taskAsk("tarA0023", unknown(), 3000));
    assert.deepEqual(sessionToJson(s()).session.taskAsks, [unknown()]);
});
