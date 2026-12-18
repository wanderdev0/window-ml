// task-ask-expires.test.mjs — `StepAsk.expiresAt`, the instant a detached task's ask settles "nobody answered in time"
// (the coordinator's ruling of 2026-12-18): set once by the worker as the call's arrival plus ASK_WAIT_MS, on task asks
// only, never recomputed and never from anything a page or a cell supplies. It reaches the card and the export schema,
// never the model: not the ask's outcome (what the cell reads), not `run.approvals` (which the model may read), not the
// page-hosted loop's step event.
//
// The real sw-asks.ts and sw-tasks.ts under a mocked `chrome`; the clock is mocked.

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

globalThis.chrome = {
    runtime: { id: "test", sendMessage: async () => ({}), onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}` },
    storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} }, session: { get: async () => ({}), set: async () => {}, remove: async () => {} }, sync: { get: async (d) => ({ ...(d ?? {}) }) }, onChanged: { addListener() {} } },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
};
const { hostAsks, hostTaskAsks, raiseAsk, ASK_WAIT_MS } = await import("../src/sw/sw-asks.ts");
const { detachTask } = await import("../src/sw/sw-tasks.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
const { buildSchema } = await import("../scripts/gen-export-schema.mjs");
const { validate } = await import("./helpers-validate.mjs");

const FACTS = { url: "https://api.example/data", effects: { reads: ["network"] } };
const T0 = 1_000_000;
let n = 0;

/** A run with one running detached python_exec task made at step `seq`, and its task-ask surface. */
function detachedCell(seq = 4) {
    const runId = `run-x-${++n}`;
    const id = detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: seq,
        exec: { pageBound: false, cancel: async () => ({ confirmed: true, text: "" }), tail: () => "", tailAbsent: "", settled: new Promise(() => {}) } });
    const events = [];
    const unhost = hostTaskAsks({ runId, routing: "ui", emit: (ev) => events.push(structuredClone(ev)) });
    return { runId, id, seq, events, unhost };
}
const keysOf = (runId) => [...pendingApprovals.keys()].filter((k) => k.startsWith(`${runId}:`));
/** The first pending agent-task-ask event the surface got for each ask id, in order. */
const shownAsks = (events) => { const seen = new Map(); for (const e of events) if (e.kind === "agent-task-ask" && e.ask.state === "pending" && !seen.has(e.ask.id)) seen.set(e.ask.id, e.ask); return [...seen.values()]; };
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

// --- the value: the call's arrival plus ASK_WAIT_MS, queued or not ---

test("a queued ask that shows late carries the expiresAt it would have had unqueued: its call's arrival plus ASK_WAIT_MS", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: T0 });
    let c;
    try {
        c = detachedCell();
        const first = raiseAsk(c.runId, c.seq, { kind: "fetch", consumer: "fetch", facts: FACTS, task: { id: c.id, arrivedAt: T0 } });
        mock.timers.tick(10_000);
        const second = raiseAsk(c.runId, c.seq, { kind: "fetch", consumer: "fetch", facts: FACTS, task: { id: c.id, arrivedAt: T0 + 10_000 } });
        await flush();
        mock.timers.tick(50_000);
        resolveApproval(keysOf(c.runId)[0], { approved: true, source: "user" });
        await first;
        await flush();
        const [a, b] = shownAsks(c.events);
        assert.equal(a.expiresAt, T0 + ASK_WAIT_MS, "unqueued");
        assert.equal(b.expiresAt, T0 + 10_000 + ASK_WAIT_MS, "shown 60 s in, counted from its own arrival 10 s in");
        const settled = c.events.filter((e) => e.ask?.id === a.id).at(-1).ask;
        assert.equal(settled.expiresAt, a.expiresAt, "never recomputed when it settles");
        resolveApproval(keysOf(c.runId)[0], { approved: false, source: "user" });
        await second;
    } finally { c?.unhost(); mock.timers.reset(); }
});

test("expiresAt is the worker's own: one a cell or a page puts in the request or the facts is not taken", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: T0 });
    let c;
    try {
        c = detachedCell();
        const o = raiseAsk(c.runId, c.seq, { kind: "fetch", consumer: "fetch", facts: { ...FACTS, expiresAt: T0 + 99 * 60_000 }, expiresAt: T0 + 99 * 60_000, task: { id: c.id, arrivedAt: T0, expiresAt: T0 + 99 * 60_000 } });
        await flush();
        assert.equal(shownAsks(c.events)[0].expiresAt, T0 + ASK_WAIT_MS);
        mock.timers.tick(ASK_WAIT_MS);
        assert.equal((await o).state, "timeout", "and the ask times out by the worker's value");
    } finally { c?.unhost(); mock.timers.reset(); }
});

test("expiresAt counts from the call's arrival when it came before the raise, and from the raise for an arrival stamped in the future", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: T0 });
    let c;
    try {
        c = detachedCell();
        const ask = (arrivedAt, url) => raiseAsk(c.runId, c.seq, { kind: "fetch", consumer: "fetch", facts: { ...FACTS, url }, task: { id: c.id, arrivedAt } });
        const early = ask(T0 - 60_000, "https://api.example/early");
        await flush();
        assert.equal(shownAsks(c.events)[0].expiresAt, T0 - 60_000 + ASK_WAIT_MS, "from the arrival");
        resolveApproval(keysOf(c.runId)[0], { approved: true, source: "user" });
        await early;
        const future = ask(T0 + 3_600_000, "https://api.example/future");
        await flush();
        assert.equal(shownAsks(c.events)[1].expiresAt, T0 + ASK_WAIT_MS, "from the raise");
        resolveApproval(keysOf(c.runId)[0], { approved: true, source: "user" });
        await future;
    } finally { c?.unhost(); mock.timers.reset(); }
});

// --- absent on every ordinary step ask ---

test("an ordinary step ask carries no expiresAt", async () => {
    const runId = `run-x-${++n}`;
    const emitted = [];
    const ctl = new AbortController();
    const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, emit: (seq, asks) => emitted.push(structuredClone(asks)), stepOf: () => 2, running: () => true });
    try {
        const o = raiseAsk(runId, 2, { kind: "fetch", consumer: "fetch", facts: FACTS });
        await flush();
        assert.equal("expiresAt" in emitted[0][0], false, "pending");
        resolveApproval(keysOf(runId)[0], { approved: true, source: "user" });
        await o;
        assert.equal("expiresAt" in emitted.at(-1)[0], false, "settled");
    } finally { unhost(); }
});

test("upgrade: an ask as main saves it today (no expiresAt) still validates, and the schema declares expiresAt optional", () => {
    const schema = buildSchema();
    const def = schema.$defs.ExportedAsk;
    const today = { id: "a0123456789abcdef01234567", kind: "fetch", facts: { url: "https://api.example/data" }, state: "allowed", raisedAt: T0, answeredAt: T0 + 4_000 };
    assert.deepEqual(validate(today, def, schema), [], "today's saved ask");
    assert.equal(def.properties.expiresAt?.type, "number", "declared, for the card and the export");
    assert.ok(!def.required.includes("expiresAt"), "optional");
    assert.deepEqual(validate({ ...today, state: "pending", expiresAt: T0 + ASK_WAIT_MS, task: { id: "t1", step: 4, localStep: 4, detachedAt: T0 - 1 } }, def, schema), [], "a task ask with it");
});

// --- never the model ---

test("expiresAt reaches neither the cell's outcome nor run.approvals, which the model may read", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: T0 });
    let c;
    try {
        c = detachedCell();
        const o = raiseAsk(c.runId, c.seq, { kind: "fetch", consumer: "fetch", facts: FACTS, task: { id: c.id, arrivedAt: T0 } });
        await flush();
        assert.equal(shownAsks(c.events)[0].expiresAt, T0 + ASK_WAIT_MS, "positive control: the card has it");
        const d = pendingApprovals.get(keysOf(c.runId)[0]).descriptor;
        assert.doesNotMatch(JSON.stringify(d), /expiresAt/, "run.approvals' entry");
        assert.doesNotMatch(JSON.stringify(d), new RegExp(String(T0 + ASK_WAIT_MS)), "nor its value under another name");
        resolveApproval(keysOf(c.runId)[0], { approved: false, source: "user" });
        const out = await o;
        assert.equal("expiresAt" in out, false, "the outcome the consumer turns into the cell's text");
        assert.doesNotMatch(JSON.stringify(out), new RegExp(String(T0 + ASK_WAIT_MS)));
    } finally { c?.unhost(); mock.timers.reset(); }
});

test("the page-hosted loop's step event names no ask fields: neither expiresAt nor asks reaches it", () => {
    const src = readFileSync(new URL("../src/ml/ml-agent-run.ts", import.meta.url), "utf8");
    const at = src.indexOf('kind: "agent-step", id: runHash');
    assert.ok(at > 0, "positive control: the page-hosted agent-step emit is where it was");
    const emit = src.slice(at, src.indexOf("});", at));
    assert.doesNotMatch(emit, /expiresAt|\basks\b|agent-task-ask/);
});
