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

/** A run hosting attached asks, recording each step's asks as emitted. `keep`: the stored scrub. */
function attached({ keep } = {}) {
    const ctl = new AbortController();
    const emitted = [];
    const r = { runId: `run-by-a${++n}`, unattended: false, routing: "ui", signal: ctl.signal, emit: (seq, asks) => emitted.push(structuredClone(asks)), stepOf: () => 4, running: () => true, ...(keep ? { keep } : {}) };
    const unhost = hostAsks(r);
    const last = (id) => emitted.flat().filter((a) => a.id === id).at(-1);
    return { r, emitted, unhost, last };
}
/** A run hosting a detached task's asks, with one running task. `keep`: the stored scrub. */
function detached({ keep } = {}) {
    const runId = `run-by-t${++n}`;
    const events = [];
    const unhost = hostTaskAsks({ runId, routing: "ui", emit: (ev) => events.push(structuredClone(ev)), ...(keep ? { keep } : {}) });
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

// --- the label is kept through the ask's scrub, as its note is ---

const SECRET = "tok-9f8e7d6c5b4a3210";
const MARKER = "[REDACTED:API_TOKEN]";

test("`by` is kept through the same scrub as the note: a registered secret in the label is the marker on both paths, and a scrub that fails withholds it", async () => {
    for (const [keep, want] of [
        [async (v) => JSON.parse(JSON.stringify(v).replaceAll(SECRET, MARKER)), `git with ${MARKER}`],
        [async () => { throw new Error("the registered secrets could not be read"); }, null],
    ]) {
        const a = attached({ keep }), t = detached({ keep });
        try {
            const pa = raiseAsk(a.r.runId, 2, { kind: "sh", consumer: "sh", facts: SH, placement: "host-sandbox" });
            const pt = t.call({ kind: "sh", consumer: "sh", facts: SH, placement: "host-sandbox" });
            await flush();
            const [oa, ot] = await withPolicy({ consumer: "sh", effect: "allow", source: "(c) => true", label: `git with ${SECRET}` }, async () => { await flush(); return Promise.all([pa, pt]); });
            assert.deepEqual([oa.state, ot.state], ["allowed", "allowed"], "positive control: the policy answered both");
            for (const ask of [a.last(oa.askId), t.last(ot.askId)]) {
                assert.equal(typeof ask.by?.policy, "string", "the ask names a policy");
                if (want) assert.equal(ask.by.policy, want);
                else assert.match(ask.by.policy, /^\[withheld: /);
                assert.ok(!JSON.stringify(ask).includes(SECRET), "the value is nowhere on the kept ask");
            }
        } finally { a.unhost(); t.unhost(); }
    }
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
    assert.match(line, /: \{ approved: false, feedback: p\.feedback, source: "user"(, \.\.\.\(p\.rest === true \? \{ rest: true \} : \{\}\))? \}\)/);
    assert.ok(!/policy|\bby\b|\.\.\.p\b/.test(line), "no payload field naming a policy, and no spread of the payload");
});

test("not the page-hosted loop: its step event's fields carry no `by`", () => {
    const src = readFileSync(new URL("../src/ml/ml-agent-run.ts", import.meta.url), "utf8");
    const at = src.indexOf('kind: "agent-step", id: runHash');
    assert.ok(at > 0);
    const block = src.slice(at, src.indexOf("});", at));
    assert.ok(!/\bby\b/.test(block.replace(/\/\/.*$/gm, "")), "no `by` among the fields");
});

// --- not the worker's edges: a surface's or an external approver's decision naming a policy ---
// The two ways a decision reaches the worker from outside it: the surfaces' SET_APPROVAL (the card) and the external
// approver (`__mlApprovals.resolve`, a run that opted in). Each is rebuilt at the edge (background.ts), so a payload that
// says `source: "policy"` with a label is the person's or the approver's answer and sets no `by`. Run on the built worker.

import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const SITE = { id: 7, windowId: 1, active: true, url: "https://site.example/", title: "Site" };
const T = { timeout: 30000 };
const tick = () => new Promise((res) => setTimeout(res, 0));
const FORGED = { source: "policy", policy: "forged label", by: { policy: "forged label" } };

/**
 * A worker-built run whose one approved click step stays RUNNING until `finish()`, so a nested ask can be raised from it
 * (as nested-asks.test.mjs's `runningStep`). `external` opts the run into the external approver.
 */
async function edgeStep({ external = false } = {}) {
    let turns = 0, release;
    const held = new Promise((r) => { release = r; });
    const events = [];
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: false },
        openTabs: [SITE], siteGate: false,
        onFetch: (c) => {
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            return turns++ === 0
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c0", type: "function", function: { name: "click", arguments: JSON.stringify({ selector: "#go" }) } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.kind === "agent-step") events.push(JSON.parse(JSON.stringify(msg.event)));
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish || msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return msg.payload.finish ? { result: "" } : {};
            await held;
            return { result: "value: 1" };
        },
    });
    const { hash } = await bg.context.__mlStartUserRunForTest(SITE.id, { task: "t", surface: "hud" }, external ? { approvalRouting: "both" } : undefined);
    for (let i = 0; i < 400 && !events.some((e) => e.tool === "click" && e.pending && e.approval === "user"); i++) await tick();
    const seq = events.find((e) => e.tool === "click")?.seq;
    const raise = () => bg.context.__mlRaiseAskForTest(hash, seq, "sh", { argv: ["git", "status"], effects: [] });
    const askOn = (id) => events.filter((e) => e.seq === seq && e.asks).at(-1)?.asks?.find((a) => a.id === id);
    return { bg, hash, seq, events, raise, askOn, finish: async () => { release(); for (let i = 0; i < 400 && turns < 2; i++) await tick(); await tick(); } };
}

test("not a surface: SET_APPROVAL whose payload says source \"policy\" with a label settles the ask as the person's, with no `by`, allowed or denied", T, async () => {
    for (const decision of [true, false]) {
        const w = await edgeStep();
        assert.equal(typeof w.seq, "number", "positive control: the step is running");
        const p = w.raise();
        await tick();
        const id = w.events.filter((e) => e.seq === w.seq && e.asks).at(-1)?.asks?.[0]?.id;
        assert.ok(id, "positive control: the ask is on the step");
        void w.bg.send({ type: "SET_APPROVAL", payload: { runId: w.hash, seq: w.seq, ask: id, decision, ...FORGED } });
        const o = await p;
        assert.equal(o.state, decision ? "allowed" : "denied", "positive control: the payload answered the ask");
        assert.equal(w.askOn(id).by, undefined);
        assert.ok(!JSON.stringify(w.events).includes("forged label"), "the label is nowhere in what the surfaces got");
        assert.ok(!JSON.stringify(o).includes("forged label"), "nor in what the call's code got");
        await w.finish();
    }
});

test("not an external approver: __mlApprovals.resolve with source \"policy\" and a label settles the ask as the approver's, with no `by`, allowed or denied", T, async () => {
    for (const approved of [true, false]) {
        const w = await edgeStep({ external: true });
        assert.equal(typeof w.seq, "number", "positive control: the step is running");
        const p = w.raise();
        await tick();
        const gates = JSON.parse(JSON.stringify(w.bg.context.__mlApprovals.list())).filter((g) => g.runId === w.hash && g.askId);
        assert.equal(gates.length, 1, "positive control: the ask is the approver's to answer");
        assert.equal(w.bg.context.__mlApprovals.resolve(gates[0].key, { approved, ...FORGED }), true);
        const o = await p;
        assert.equal(o.state, approved ? "allowed" : "denied", "positive control: the approver answered the ask");
        assert.equal(w.askOn(gates[0].askId).by, undefined);
        assert.ok(!JSON.stringify(w.events).includes("forged label"), "the label is nowhere in what the surfaces got");
        assert.ok(!JSON.stringify(o).includes("forged label"), "nor in what the call's code got");
        await w.finish();
    }
});

test("not the chat page: an approval.answer command carrying source \"policy\" and a label settles the ask as the person's, with no `by`, allowed or denied", T, async () => {
    for (const decision of ["approve", "deny"]) {
        const w = await edgeStep();
        assert.equal(typeof w.seq, "number", "positive control: the step is running");
        const p = w.raise();
        await tick();
        const id = w.events.filter((e) => e.seq === w.seq && e.asks).at(-1)?.asks?.[0]?.id;
        assert.ok(id, "positive control: the ask is on the step");
        const port = w.bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
        port.send({ type: "cmd", id: 1, command: { type: "approval.answer", session: { runtime: "local", hash: w.hash }, seq: w.seq, ask: id, decision, ...FORGED } });
        const o = await p;
        assert.equal(o.state, decision === "approve" ? "allowed" : "denied", "positive control: the command answered the ask");
        assert.equal(w.askOn(id).by, undefined);
        assert.ok(!JSON.stringify(w.events).includes("forged label"), "the label is nowhere in what the surfaces got");
        assert.ok(!JSON.stringify(o).includes("forged label"), "nor in what the call's code got");
        await w.finish();
    }
});
