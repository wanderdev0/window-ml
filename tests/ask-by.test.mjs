// ask-by.test.mjs — an ask a policy answered says so: `StepAsk.by` (docs/spec/ASYNC_CALLS.md, "Re-judged when a policy
// changes", rows 8-11). A policy added while an ask waits settles it through `rejudgePending` (sw-consent.ts), and the
// settled ask, attached or a detached task's, carries `by: { policy: <label> }`. Only the worker sets it, from the
// re-judge's own decision: never the model's answer (AskOutcome), never a page, a cell, an external approver or the
// person's SET_APPROVAL payload.
//
// The real sw-asks.ts, sw-tasks.ts, sw-consent.ts and sw-policies.ts under a mocked `chrome`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

globalThis.chrome = {
    runtime: { id: "test", sendMessage: async () => ({}), onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}` },
    storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} }, session: { get: async () => ({}), set: async () => {}, remove: async () => {} }, sync: { get: async (d) => ({ ...(d ?? {}) }) }, onChanged: { addListener() {} } },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
};
const { hostAsks, hostTaskAsks, raiseAsk } = await import("../src/sw/sw-asks.ts");
const { detachTask } = await import("../src/sw/sw-tasks.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
const { addGlobalPolicy, removePolicy, policiesReady, judgeCall, fetchFacts } = await import("../src/sw/sw-policies.ts");
const { decide } = await import("../src/sw/sw-shell-call.ts");
const { REST_REFUSED } = await import("../src/sw/sw-asks.ts");
// A policy added before the store's read judges nothing yet (it fails closed): every row starts after it.
await policiesReady;

const SH = { argv: ["git", "status"], effects: [] };
const FETCH = { url: "https://api.example/data", effects: [] };
let n = 0;
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); };
const keysOf = (runId) => [...pendingApprovals.keys()].filter((k) => k.startsWith(`${runId}:`));

/** A run hosting attached asks, recording each step's asks as emitted. */
function attached() {
    const ctl = new AbortController();
    const emitted = [];
    const r = { runId: `run-by-a${++n}`, unattended: false, routing: "ui", signal: ctl.signal, emit: (seq, asks) => emitted.push(structuredClone(asks)), stepOf: () => 4, running: () => true };
    const unhost = hostAsks(r);
    const last = (id) => emitted.flat().filter((a) => a.id === id).at(-1);
    return { r, emitted, unhost, last };
}
/** A run hosting a detached task's asks, with one running task. */
function detached() {
    const runId = `run-by-t${++n}`;
    const events = [];
    const unhost = hostTaskAsks({ runId, routing: "ui", emit: (ev) => events.push(structuredClone(ev)) });
    const id = detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 4,
        exec: { pageBound: false, cancel: async () => ({ confirmed: true, text: "" }), tail: () => "", tailAbsent: "", settled: new Promise(() => {}) } });
    const last = (askId) => events.filter((e) => e.kind === "agent-task-ask" && e.ask.id === askId).at(-1)?.ask;
    const call = (req) => raiseAsk(runId, 4, { ...req, task: { id, arrivedAt: Date.now() } });
    return { runId, id, events, unhost, last, call };
}
/** A global policy for the length of `fn`. */
async function withPolicy(p, fn) {
    const made = addGlobalPolicy(p);
    try { return await fn(made); } finally { removePolicy(made.id); }
}

// --- row 7: Deny the rest, then an allow added ---
// The policy is judged before the ask (decision order: policy, then Deny the rest, then on_ask), so a call it covers never
// reaches the refusal; a call it does not cover reaches the ask and is refused. Unwired: no product caller passes a task to
// `decide` or `fetchCall` yet, so the covered half is the judgement each makes before it would ask, and the uncovered half
// the ask the wiring will raise.

/** A task of a fresh run whose person answered Deny the rest. */
async function restDenied() {
    const t = detached();
    const p = t.call({ kind: "sh", consumer: "sh", facts: SH, placement: "host-sandbox" });
    await flush();
    resolveApproval(keysOf(t.runId)[0], { approved: false, source: "user", rest: true });
    assert.equal((await p).state, "denied");
    return t;
}

test("row 7, ml.sh: after Deny the rest, a call an allow added later covers is the policy's, named, with no ask; one it does not cover is still refused", async () => {
    const t = await restDenied();
    try {
        await withPolicy({ consumer: "sh", effect: "allow", source: "(c) => c.argv[0] === \"ls\"", label: "always ls" }, async () => {
            const before = t.events.length;
            const v = await decide({ runId: t.runId, seq: 4 }, { argv: ["ls"], effects: [], placement: "host-sandbox", tilde: [], hiddenSecrets: [], files: [] });
            assert.deepEqual(v, { by: 'policy "always ls"', policy: "always ls" }, "what the unasked line is built from (sw-shell-call.ts): it names the policy");
            assert.equal(t.events.length, before, "no ask, so nothing for Deny the rest to refuse");
            assert.deepEqual(keysOf(t.runId), []);
            const o = await t.call({ kind: "sh", consumer: "sh", facts: { argv: ["rm", "x"], effects: [] }, placement: "host-sandbox" });
            assert.deepEqual([o.state, o.note], ["denied", REST_REFUSED], "a call the policy does not cover is refused at its ask");
            assert.equal(t.last(o.askId).refused, "rest");
            assert.equal(t.last(o.askId).by, undefined, "a refusal by Deny the rest names no policy");
        });
    } finally { t.unhost(); }
});

test("row 7, ml.fetch: after Deny the rest, a URL an allow added later covers is allowed by it before any ask; one it does not cover is still refused", async () => {
    const t = await restDenied();
    try {
        await withPolicy({ consumer: "fetch", effect: "allow", source: "(c) => c.url.startsWith(\"https://api.example/ok\")", label: "the ok api" }, async () => {
            const covered = judgeCall(t.runId, "fetch", fetchFacts("https://api.example/ok/1"));
            assert.equal(covered.decision, "allow");
            assert.equal(covered.by?.label, "the ok api", "the judgement fetchCall and cellFetchCovered make before they would ask");
            assert.notEqual(judgeCall(t.runId, "fetch", fetchFacts("https://api.example/other")).decision, "allow", "control: the other URL is not covered");
            const o = await t.call({ kind: "fetch", consumer: "fetch", facts: fetchFacts("https://api.example/other") });
            assert.deepEqual([o.state, o.note], ["denied", REST_REFUSED]);
            assert.equal(t.last(o.askId).refused, "rest");
        });
    } finally { t.unhost(); }
});

// --- row 9: an allow added while a task ask waits ---

test("row 9: an allow added while a task ask waits runs the call, and the card settles allowed with `by`", async () => {
    const t = detached();
    try {
        const p = t.call({ kind: "fetch", consumer: "fetch", facts: FETCH });
        await flush();
        assert.equal(keysOf(t.runId).length, 1, "the card waits");
        const o = await withPolicy({ consumer: "fetch", effect: "allow", source: "(c) => true", label: "every fetch" }, async () => { await flush(); return p; });
        assert.deepEqual([o.allowed, o.state], [true, "allowed"]);
        const ask = t.last(o.askId);
        assert.equal(ask.state, "allowed");
        assert.deepEqual(ask.by, { policy: "every fetch" });
    } finally { t.unhost(); }
});

// --- row 8: an always-reject added while a task ask waits ---

test("row 8: a deny added while a task ask and an attached ask wait settles both with `by`, and the task's note is the attached one's, byte for byte", async () => {
    const a = attached(), t = detached();
    try {
        const pa = raiseAsk(a.r.runId, 2, { kind: "sh", consumer: "sh", facts: SH, placement: "host-sandbox" });
        const pt = t.call({ kind: "sh", consumer: "sh", facts: SH, placement: "host-sandbox" });
        await flush();
        const [oa, ot] = await withPolicy({ consumer: "sh", effect: "deny", source: "(c) => true", label: "no git" }, async () => { await flush(); return Promise.all([pa, pt]); });
        const askA = a.last(oa.askId), askT = t.last(ot.askId);
        assert.deepEqual([askT.state, askT.by], ["denied", { policy: "no git" }]);
        assert.deepEqual([askA.state, askA.by], ["denied", { policy: "no git" }]);
        assert.equal(typeof askA.note, "string");
        assert.equal(askT.note, askA.note, "the same call and policy read the same reason on both paths");
        assert.equal(ot.note, oa.note, "and the code reads the same reason");
        assert.equal(askT.rest, undefined, "a policy's denial never denies the rest");
    } finally { a.unhost(); t.unhost(); }
});

// --- row 10: an attached nested ask ---

test("row 10: an attached nested ask an allow answers carries `by` too", async () => {
    const a = attached();
    try {
        const p = raiseAsk(a.r.runId, 2, { kind: "sh", consumer: "sh", facts: SH, placement: "host-sandbox" });
        await flush();
        const o = await withPolicy({ consumer: "sh", effect: "allow", source: "(c) => true", label: "git is fine" }, async () => { await flush(); return p; });
        assert.equal(o.state, "allowed");
        assert.deepEqual(a.last(o.askId).by, { policy: "git is fine" });
    } finally { a.unhost(); }
});

// --- row 11: a sheet ask is not re-judged ---

test("row 11: a `sheet` task ask is not re-judged when a matching policy is added, and the person's answer carries no `by`", async () => {
    const t = detached();
    try {
        const p = t.call({ kind: "sheet", facts: { url: "https://docs.google.com/spreadsheets/d/x/export?format=csv", effects: [] } });
        await flush();
        await withPolicy({ consumer: "fetch", effect: "allow", source: "(c) => true", label: "every fetch" }, async () => {
            await flush();
            assert.equal(keysOf(t.runId).length, 1, "still waiting for the person");
            resolveApproval(keysOf(t.runId)[0], { approved: true, source: "user" });
        });
        const o = await p;
        assert.equal(o.state, "allowed");
        assert.equal(t.last(o.askId).by, undefined);
    } finally { t.unhost(); }
});

// --- `by` reaches the card and the exports only, and only the worker sets it ---

test("not the model: the outcome the call's code reads has no `by`, on either path", async () => {
    const a = attached(), t = detached();
    try {
        const pa = raiseAsk(a.r.runId, 2, { kind: "sh", consumer: "sh", facts: SH, placement: "host-sandbox" });
        const pt = t.call({ kind: "sh", consumer: "sh", facts: SH, placement: "host-sandbox" });
        await flush();
        const [oa, ot] = await withPolicy({ consumer: "sh", effect: "allow", source: "(c) => true", label: "git is fine" }, async () => { await flush(); return Promise.all([pa, pt]); });
        assert.deepEqual(a.last(oa.askId).by, { policy: "git is fine" }, "positive control: the ask carries it");
        assert.deepEqual(t.last(ot.askId).by, { policy: "git is fine" }, "positive control: the task ask carries it");
        for (const o of [oa, ot]) {
            assert.equal(Object.hasOwn(o, "by"), false);
            assert.ok(!JSON.stringify(o).includes("git is fine"), "nor the label anywhere in it");
        }
    } finally { a.unhost(); t.unhost(); }
});

test("not an approver: a person's, an external or the worker's answer naming a policy sets no `by`; a policy answer with no label sets none", async () => {
    for (const d of [
        { approved: true, source: "user", policy: "forged" },
        { approved: false, source: "user", feedback: "no", policy: "forged" },
        { approved: true, source: "external", policy: "forged" },
        { approved: false, source: "worker", feedback: "changed", policy: "forged" },
        { approved: true, policy: "forged" },
        { approved: true, source: "policy" },
        { approved: true, source: "policy", policy: 7 },
        { approved: true, source: "policy", by: { policy: "forged" } },
    ]) {
        const a = attached(), t = detached();
        try {
            const pa = raiseAsk(a.r.runId, 2, { kind: "sh", consumer: "sh", facts: SH, placement: "host-sandbox" });
            const pt = t.call({ kind: "sh", consumer: "sh", facts: SH, placement: "host-sandbox" });
            await flush();
            for (const k of keysOf(a.r.runId)) resolveApproval(k, d);
            for (const k of keysOf(t.runId)) resolveApproval(k, d);
            const [oa, ot] = await Promise.all([pa, pt]);
            assert.equal(a.last(oa.askId).by, undefined, JSON.stringify(d));
            assert.equal(t.last(ot.askId).by, undefined, JSON.stringify(d));
        } finally { a.unhost(); t.unhost(); }
    }
});

test("not a cell: an ask raised with a `by` of its own does not carry it, waiting or settled", async () => {
    const a = attached(), t = detached();
    try {
        const pa = raiseAsk(a.r.runId, 2, { kind: "sh", consumer: "sh", facts: SH, placement: "host-sandbox", by: { policy: "forged" } });
        const pt = t.call({ kind: "sh", consumer: "sh", facts: SH, placement: "host-sandbox", by: { policy: "forged" } });
        await flush();
        assert.ok(!JSON.stringify(a.emitted).includes("forged") && !JSON.stringify(t.events).includes("forged"), "not on the waiting ask");
        for (const k of [...keysOf(a.r.runId), ...keysOf(t.runId)]) resolveApproval(k, { approved: true, source: "user" });
        await Promise.all([pa, pt]);
        assert.ok(!JSON.stringify(a.emitted).includes("forged") && !JSON.stringify(t.events).includes("forged"), "nor on the settled one");
    } finally { a.unhost(); t.unhost(); }
});

test("not SET_APPROVAL's payload: the person's answer is rebuilt as source \"user\" with nothing of the payload's naming a policy", () => {
    const src = readFileSync(new URL("../src/background.ts", import.meta.url), "utf8");
    const at = src.indexOf("const key = approvalKey(p.runId, p.seq, p.ask);");
    assert.ok(at > 0, "the SET_APPROVAL branch's resolve is where this row reads it");
    const line = src.slice(at, src.indexOf("\n", src.indexOf("\n", at) + 1));
    assert.match(line, /resolveApproval\(key, p\.decision \? \{ approved: true, source: "user"/);
    assert.match(line, /: \{ approved: false, feedback: p\.feedback, source: "user" \}\)/);
    assert.ok(!/policy|\bby\b|\.\.\.p\b/.test(line), "no payload field naming a policy, and no spread of the payload");
});

test("not the page-hosted loop: its step event's fields carry no `by`", () => {
    const src = readFileSync(new URL("../src/ml/ml-agent-run.ts", import.meta.url), "utf8");
    const at = src.indexOf('kind: "agent-step", id: runHash');
    assert.ok(at > 0);
    const block = src.slice(at, src.indexOf("});", at));
    assert.ok(!/\bby\b/.test(block.replace(/\/\/.*$/gm, "")), "no `by` among the fields");
});
