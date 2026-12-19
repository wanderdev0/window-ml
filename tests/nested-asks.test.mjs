// nested-asks.test.mjs — a call made from inside a running step that needs the person (src/sw/sw-asks.ts): raised as an
// ask on the step, kept in the one pending-approvals store under `${runId}:${seq}#${askId}`, and ended by the person, the
// clock, a cancel, the turn's end or the run having nobody to ask. The surfaces' half is tests/sidebar-asks.test.js.

import { test } from "node:test";
import assert from "node:assert/strict";
import { hostAsks, raiseAsk, canAsk, stepAsks, noteAskOutcome, ASK_DEADLINE_MARGIN_MS, ASK_WAIT_MS, deadlineNote } from "../src/sw/sw-asks.ts";
import { MAX_ASKS_PER_STEP } from "../src/task-asks.js";
import { cellLimitMs, clampDetachedMs, PY_TIMEOUT_MS } from "../src/python/py-lease.ts";
import { ASK_ID, approvalKey, approvalPayload } from "../src/approval-key.ts";
import { externalApprovals, pendingApprovals, resolveApproval } from "../src/sw/sw-consent.ts";

const FACTS = { argv: ["git", "--no-pager", "status"], cwd: { path: "/w", inRoot: true }, effects: "unknown", sandboxed: true, placement: "host-sandbox" };
let n = 0;
/** A run hosting asks, recording what it emitted. */
function run(over = {}) {
    const ctl = new AbortController();
    const emitted = [];
    const r = { runId: `run${++n}`, unattended: false, routing: "ui", signal: ctl.signal, emit: (seq, asks) => emitted.push({ seq, asks }), stepOf: () => 4, running: () => true, ...over };
    const unhost = hostAsks(r);
    return { r, ctl, emitted, unhost };
}
const keysOf = (runId) => [...pendingApprovals.keys()].filter((k) => k.startsWith(`${runId}:`));
const tick = () => new Promise((res) => setTimeout(res, 0));

// --- raising one, and its answers ---

test("an ask waits in the one store under the step's key plus its id, shows on the step, and the person's allow ends it", async () => {
    const { r, emitted, unhost } = run();
    const p = raiseAsk(r.runId, 7, { kind: "sh", facts: FACTS, consumer: "sh", placement: "host-sandbox" });
    const [key] = keysOf(r.runId);
    const id = key.split("#")[1];
    assert.match(key, new RegExp(`^${r.runId}:7#a[0-9a-f]{24}$`));
    assert.ok(ASK_ID.test(id));
    const d = pendingApprovals.get(key).descriptor;
    assert.deepEqual([d.askId, d.consumer, d.placement, d.seq, d.step, d.tool], [id, "sh", "host-sandbox", 7, 4, "sh"]);
    assert.deepEqual(d.facts, FACTS, "the descriptor carries the policy's c, which a store re-judges by");
    assert.deepEqual(emitted.map((e) => [e.seq, e.asks.map((a) => a.state)]), [[7, ["pending"]]], "the step is re-emitted with the ask");
    assert.equal(resolveApproval(key, { approved: true, source: "user" }), true);
    const o = await p;
    assert.deepEqual([o.allowed, o.state], [true, "allowed"]);
    assert.ok(o.answeredAt >= o.raisedAt && o.waitedMs === o.answeredAt - o.raisedAt, "the wait is measured, for the call's result to say");
    assert.deepEqual(emitted.at(-1).asks.map((a) => a.state), ["allowed"]);
    assert.equal(keysOf(r.runId).length, 0, "an answered ask leaves the store");
    unhost();
});

test("a denial carries the person's note; the facts on the step are a copy, not the consumer's object", async () => {
    const { r, emitted, unhost } = run();
    const facts = { argv: ["rm", "x"] };
    const p = raiseAsk(r.runId, 1, { kind: "sh", facts });
    facts.argv.push("y");
    resolveApproval(keysOf(r.runId)[0], { approved: false, feedback: "not that file", source: "user" });
    const o = await p;
    assert.deepEqual([o.allowed, o.state, o.note], [false, "denied", "not that file"]);
    assert.deepEqual(emitted.at(-1).asks[0].facts.argv, ["rm", "x"]);
    assert.equal(emitted.at(-1).asks[0].note, "not that file");
    unhost();
});

test("asks accumulate on their step, history included, and each step keeps its own", async () => {
    const { r, emitted, unhost } = run();
    const a = raiseAsk(r.runId, 3, { kind: "sh", facts: { argv: ["a"] } });
    resolveApproval(keysOf(r.runId)[0], { approved: true });
    await a;
    const b = raiseAsk(r.runId, 3, { kind: "sh", facts: { argv: ["b"] } });
    const c = raiseAsk(r.runId, 5, { kind: "sh", facts: { argv: ["c"] } });
    assert.deepEqual(stepAsks(r.runId, 3).map((x) => [x.facts.argv[0], x.state]), [["a", "allowed"], ["b", "pending"]]);
    assert.deepEqual(stepAsks(r.runId, 5).map((x) => x.facts.argv[0]), ["c"]);
    assert.deepEqual(emitted.at(-1), { seq: 5, asks: stepAsks(r.runId, 5) });
    for (const k of keysOf(r.runId)) resolveApproval(k, { approved: false });
    await Promise.all([b, c]);
    unhost();
});

test("an approver that answers the moment the ask is shown finds it registered: shown only once it can be answered", async () => {
    let id;
    const { r, unhost } = run({
        // A surface (or an external approver) answering on the same turn as the event that shows the ask.
        emit: (seq, asks) => {
            const a = asks.find((x) => x.state === "pending");
            if (a && !id) { id = a.id; resolveApproval(approvalKey(r.runId, seq, a.id), { approved: false, source: "user" }); }
        },
    });
    const o = await raiseAsk(r.runId, 2, { kind: "sh", facts: FACTS });
    assert.ok(id, "the ask was shown");
    assert.deepEqual([o.allowed, o.state], [false, "denied"], "the answer reached it");
    assert.equal(keysOf(r.runId).length, 0);
    unhost();
});

test("an allowed ask's outcome lands on it and re-emits the step; a denied ask, an unknown id or a step that stopped is left alone", async () => {
    let live = true;
    const { r, emitted, unhost } = run({ running: () => live });
    const p = raiseAsk(r.runId, 3, { kind: "sh", facts: FACTS });
    resolveApproval(keysOf(r.runId)[0], { approved: true, source: "user" });
    const o = await p;
    assert.ok(ASK_ID.test(o.askId), "the outcome names its ask");
    const q = raiseAsk(r.runId, 3, { kind: "sh", facts: FACTS });
    resolveApproval(keysOf(r.runId)[0], { approved: false, source: "user" });
    const no = await q;
    const before = emitted.length;
    const out = { protectedChanged: [{ root: "/w", name: ".envrc", change: "created" }] };
    noteAskOutcome(r.runId, 3, o.askId, out);
    out.protectedChanged.push("later");
    assert.equal(emitted.length, before + 1, "re-emitted once");
    assert.deepEqual(emitted.at(-1).asks.map((a) => a.outcome?.protectedChanged.length), [1, undefined], "a copy, on the allowed ask only");
    noteAskOutcome(r.runId, 3, no.askId, out);
    noteAskOutcome(r.runId, 3, "a000000000000000000000000", out);
    noteAskOutcome(r.runId, 4, o.askId, out);
    live = false;
    noteAskOutcome(r.runId, 3, o.askId, { protectedChanged: [] });
    assert.equal(emitted.length, before + 1, "none of those emitted");
    assert.equal(stepAsks(r.runId, 3)[0].outcome.protectedChanged.length, 1, "nor changed what the step holds");
    unhost();
});

// --- every way it ends without the person ---

test("an ask on a step that is not running (finished, or never drawn) is refused at once, with no card", async () => {
    const { r, emitted, unhost } = run({ running: (seq) => seq === 1 });
    const o = await raiseAsk(r.runId, 2, { kind: "sh", facts: FACTS });
    assert.deepEqual([o.allowed, o.state], [false, "ended"]);
    assert.equal(keysOf(r.runId).length, 0);
    assert.equal(emitted.length, 0);
    unhost();
});

test("a run with nobody to ask refuses at once: no card, nothing in the store", async () => {
    const { r, emitted, unhost } = run({ unattended: true });
    const o = await raiseAsk(r.runId, 1, { kind: "sh", facts: FACTS });
    assert.deepEqual([o.allowed, o.state, o.waitedMs], [false, "unattended", 0]);
    assert.equal(keysOf(r.runId).length, 0);
    assert.deepEqual(emitted.at(-1).asks.map((a) => a.state), ["unattended"], "the step still records what was asked");
    unhost();
});

test("an unattended refusal says waitedMs 0 even when the wall clock ticks between the two readings", async () => {
    // "Refused at once" is the product guarantee. Measuring the instant path reported a phantom
    // millisecond (or three, on a slow runner) whenever the clock ticked across raise and answer.
    const orig = Date.now.bind(Date);
    let reads = 0;
    Date.now = () => (reads++ === 0 ? orig() : orig() + 5);
    try {
        const { r, emitted, unhost } = run({ unattended: true });
        const o = await raiseAsk(r.runId, 1, { kind: "sh", facts: FACTS });
        assert.deepEqual([o.allowed, o.state, o.waitedMs], [false, "unattended", 0]);
        assert.equal(o.answeredAt, o.raisedAt, "an instant refusal answers at the raise time");
        assert.equal(o.waitedMs, o.answeredAt - o.raisedAt, "the wait is still measured, for the call's result to say");
        assert.equal(keysOf(r.runId).length, 0);
        assert.deepEqual(emitted.at(-1).asks.map((a) => a.state), ["unattended"]);
        unhost();
    } finally {
        Date.now = orig;
    }
});

test("an ask nobody answers is denied when the wall clock runs out", async () => {
    const { r, unhost } = run({ waitMs: 5 });
    const o = await raiseAsk(r.runId, 1, { kind: "sh", facts: FACTS });
    assert.deepEqual([o.allowed, o.state], [false, "timeout"]);
    assert.equal(keysOf(r.runId).length, 0);
    unhost();
});

test("cancelling the run denies its pending asks with that reason, whether by its signal or by the store's cancel", async () => {
    const one = run();
    const p = raiseAsk(one.r.runId, 1, { kind: "sh", facts: FACTS });
    one.ctl.abort();
    assert.deepEqual([(await p).state, (await p).allowed], ["cancelled", false]);
    assert.equal(keysOf(one.r.runId).length, 0);
    one.unhost();
    // background.ts's cancelBackgroundRun resolves every key under the run's prefix with { cancelled: true }.
    const two = run();
    const q = raiseAsk(two.r.runId, 1, { kind: "sh", facts: FACTS });
    for (const [key, e] of [...pendingApprovals]) if (key.startsWith(`${two.r.runId}:`)) { pendingApprovals.delete(key); e.resolve({ approved: false, cancelled: true }); }
    assert.equal((await q).state, "cancelled");
    two.unhost();
});

test("the turn ending ends its pending asks, and no ask can be raised after it, or for a run this worker is not hosting", async () => {
    const { r, unhost } = run();
    const p = raiseAsk(r.runId, 1, { kind: "sh", facts: FACTS });
    assert.equal(canAsk(r.runId), true);
    unhost();
    const o = await p;
    assert.deepEqual([o.allowed, o.state], [false, "ended"]);
    assert.equal(canAsk(r.runId), false);
    assert.equal((await raiseAsk(r.runId, 1, { kind: "sh", facts: FACTS })).state, "ended", "after the turn");
    assert.equal((await raiseAsk("never-hosted", 1, { kind: "sh", facts: FACTS })).state, "ended", "an unknown run (an evicted worker) fails closed");
    assert.equal(keysOf(r.runId).length, 0);
});

test("a step that has asked MAX_ASKS_PER_STEP times is refused without a card", async () => {
    const { r, unhost } = run();
    const all = Array.from({ length: MAX_ASKS_PER_STEP }, () => raiseAsk(r.runId, 1, { kind: "sh", facts: FACTS }));
    const over = await raiseAsk(r.runId, 1, { kind: "sh", facts: FACTS });
    assert.deepEqual([over.allowed, over.state], [false, "limit"]);
    assert.equal(keysOf(r.runId).length, MAX_ASKS_PER_STEP, "no card was raised past the cap");
    assert.equal(stepAsks(r.runId, 1).length, MAX_ASKS_PER_STEP, "and the step's record did not grow");
    unhost();
    await Promise.all(all);
});

// --- an answer that lands after the ask's step ended: an approve performs nothing (e3's F2, ruled 2026-12-18) ---

/** The note a step ask ends with when its step is not running, at its raise or at an approve. */
const STEP_ENDED = "no step of this run is running under that seq";
/** An ask raised on step 7 while it runs; `end()` ends the step and leaves the card waiting. */
function lateAsk(ask = { kind: "sh", facts: FACTS }) {
    let live = true;
    const h = run({ running: () => live });
    const p = raiseAsk(h.r.runId, 7, ask);
    const [key] = keysOf(h.r.runId);
    assert.ok(key, "positive control: raised while its step ran, so a card waits");
    return { ...h, p, key, end: () => { live = false; } };
}

test("an approve that lands after the ask's step ended settles ended with the raise-time note: not allowed, the card shows ended", async () => {
    const a = lateAsk();
    try {
        a.end();
        assert.equal(resolveApproval(a.key, { approved: true, source: "user" }), true);
        const o = await a.p;
        assert.deepEqual([o.allowed, o.state, o.note], [false, "ended", STEP_ENDED]);
        assert.deepEqual(a.emitted.at(-1).asks.map((x) => [x.state, x.note]), [["ended", STEP_ENDED]], "the card shows ended, with the note");
        assert.equal(keysOf(a.r.runId).length, 0, "nothing left in the store");
    } finally { a.unhost(); }
});

test("an approve that lands while a LATER step runs settles ended: the run running is not the ask's step running (the shape of e3's R6c)", async () => {
    let current = 7;
    const h = run({ running: (seq) => seq === current });
    try {
        const p = raiseAsk(h.r.runId, 7, { kind: "sh", facts: FACTS });
        const [key] = keysOf(h.r.runId);
        assert.ok(key, "positive control: raised while step 7 ran, so a card waits");
        current = 8;
        assert.ok(h.r.running(8), "positive control: step 8 of the same run is running");
        assert.deepEqual(h.emitted.at(-1).asks.map((x) => x.state), [h.emitted[0].asks[0].state], "the card stays shown as it was raised until it is answered");
        assert.equal(resolveApproval(key, { approved: true, source: "user" }), true);
        const o = await p;
        assert.deepEqual([o.allowed, o.state, o.note], [false, "ended", STEP_ENDED]);
    } finally { h.unhost(); }
});

test("against it: the same approve while the ask's step still runs is allowed", async () => {
    const a = lateAsk();
    try {
        resolveApproval(a.key, { approved: true, source: "user" });
        assert.deepEqual([(await a.p).allowed, (await a.p).state], [true, "allowed"]);
    } finally { a.unhost(); }
});

test("a deny after the step ended stays denied with the person's note, and a cancel after it stays cancelled", async () => {
    const d = lateAsk();
    try {
        d.end();
        resolveApproval(d.key, { approved: false, feedback: "not now", source: "user" });
        const o = await d.p;
        assert.deepEqual([o.allowed, o.state, o.note], [false, "denied", "not now"]);
    } finally { d.unhost(); }
    const c = lateAsk();
    try {
        c.end();
        resolveApproval(c.key, { approved: false, cancelled: true });
        const o = await c.p;
        assert.deepEqual([o.allowed, o.state, o.note], [false, "cancelled", "the run was cancelled"]);
    } finally { c.unhost(); }
});

test("an ask raised with outlivesStep (the arrival cards) is allowed when approved after its step ended", async () => {
    const a = lateAsk({ kind: "arrival", facts: { url: "https://b.example/" }, outlivesStep: true });
    try {
        a.end();
        resolveApproval(a.key, { approved: true, source: "user" });
        const o = await a.p;
        assert.deepEqual([o.allowed, o.state], [true, "allowed"]);
    } finally { a.unhost(); }
});

test("outlivesStep counts only on the request itself: facts carrying it, a truthy non-true value, do not exempt the ask", async () => {
    for (const ask of [
        { kind: "sh", facts: { ...FACTS, outlivesStep: true } },
        { kind: "sh", facts: { ...FACTS, ask: { outlivesStep: true } } },
        { kind: "sh", facts: FACTS, outlivesStep: "true" },
        { kind: "sh", facts: FACTS, outlivesStep: 1 },
    ]) {
        const a = lateAsk(ask);
        try {
            a.end();
            resolveApproval(a.key, { approved: true, source: "user" });
            const o = await a.p;
            assert.deepEqual([o.allowed, o.state, o.note], [false, "ended", STEP_ENDED], JSON.stringify(ask));
        } finally { a.unhost(); }
    }
});

test("an outlivesStep ask still waiting when the run's turn ends ends there as every ask does, and a later approve reaches nothing", async () => {
    const a = lateAsk({ kind: "arrival", facts: { url: "https://b.example/" }, outlivesStep: true });
    a.end();
    a.unhost();
    const o = await a.p;
    assert.deepEqual([o.allowed, o.state, o.note], [false, "ended", "the run's turn ended before anyone answered"]);
    const shown = a.emitted.length;
    assert.equal(resolveApproval(a.key, { approved: true, source: "user" }), false, "the approve finds no card");
    assert.equal(a.emitted.length, shown, "and changes nothing the step shows");
});

// --- the caller's kill: an ask from a cell ends before the cell does (ruled 2026-12-08) ---

/** A deadline whose margin leaves `roomMs` for the card, for a cell whose whole limit is `limitMs`. */
const deadlineIn = (roomMs, limitMs = 60_000) => ({ at: Date.now() + ASK_DEADLINE_MARGIN_MS + roomMs, limitMs });

test("a card still unanswered when its cell's limit is near ends as a timeout before the kill, saying nobody declined it", async () => {
    const { r, emitted, unhost } = run();
    const deadline = deadlineIn(40);
    const o = await raiseAsk(r.runId, 2, { kind: "sh", facts: FACTS, deadline });
    assert.deepEqual([o.allowed, o.state], [false, "timeout"]);
    assert.equal(o.note, deadlineNote(60_000, true));
    assert.match(o.note, /time limit \(1 min\)/);
    assert.match(o.note, /nobody declined it/);
    assert.doesNotMatch(o.note, /\bdeclined\b(?! it)|\bdenied\b|the person (declined|denied)/, "it never says the person decided");
    assert.ok(o.answeredAt <= deadline.at - ASK_DEADLINE_MARGIN_MS + 50, "it ended a margin before the kill");
    assert.ok(o.answeredAt + ASK_DEADLINE_MARGIN_MS - 50 <= deadline.at, "so the cell is alive to read it");
    assert.equal(keysOf(r.runId).length, 0, "the card left the store");
    assert.deepEqual(emitted.at(-1).asks.map((a) => [a.state, a.note]), [["timeout", deadlineNote(60_000, true)]], "the step shows how it ended");
    unhost();
});

test("a deny before the cell's limit is near answers Denied as always", async () => {
    const { r, unhost } = run();
    const p = raiseAsk(r.runId, 2, { kind: "sh", facts: FACTS, deadline: deadlineIn(60_000) });
    resolveApproval(keysOf(r.runId)[0], { approved: false, feedback: "no", source: "user" });
    const o = await p;
    assert.deepEqual([o.allowed, o.state, o.note], [false, "denied", "no"]);
    unhost();
});

test("with no deadline nearer than the wait, the card times out at the wait as before, with the old note", async () => {
    for (const deadline of [undefined, { at: Date.now() + ASK_WAIT_MS + 60_000, limitMs: 60 * 60_000 }]) {
        const { r, unhost } = run({ waitMs: 5 });
        const o = await raiseAsk(r.runId, 2, { kind: "sh", facts: FACTS, ...(deadline ? { deadline } : {}) });
        assert.deepEqual([o.state, o.note], ["timeout", "nobody answered in time"], JSON.stringify(deadline));
        unhost();
    }
});

test("a cell whose limit is already within the margin is refused at once: no card, nothing on the step", async () => {
    for (const roomMs of [0, -1, -60_000]) {
        const { r, emitted, unhost } = run();
        const o = await raiseAsk(r.runId, 2, { kind: "sh", facts: FACTS, deadline: deadlineIn(roomMs, 15_000) });
        assert.deepEqual([o.allowed, o.state, o.waitedMs], [false, "timeout", 0], String(roomMs));
        assert.equal(o.note, deadlineNote(15_000, false));
        assert.match(o.note, /^not asked: this cell's time limit \(15 s\)/);
        assert.equal(keysOf(r.runId).length, 0, "no card");
        assert.deepEqual(emitted, [], "nothing emitted");
        assert.deepEqual(stepAsks(r.runId, 2) ?? [], [], "nothing on the step");
        unhost();
    }
});

test("a click on a card the clamp already ended reaches nothing and changes nothing the step says", async () => {
    const { r, emitted, unhost } = run();
    const p = raiseAsk(r.runId, 2, { kind: "sh", facts: FACTS, deadline: deadlineIn(30) });
    const [key] = keysOf(r.runId);
    const o = await p;
    const before = emitted.length;
    assert.equal(resolveApproval(key, { approved: true, source: "user" }), false, "the late click resolves no gate");
    await tick();
    assert.equal(emitted.length, before, "nothing re-emitted");
    assert.deepEqual(stepAsks(r.runId, 2).map((a) => a.state), ["timeout"], "the step still says it timed out");
    assert.equal(o.allowed, false);
    unhost();
});

test("the cell's limit the worker hands an ask is the one the offscreen document kills by", () => {
    // offscreen.ts: a leased cell is killed at clampDetachedMs(entry.detachedMaxMs), any other at PY_TIMEOUT_MS, a bench
    // run with noTimeout never.
    for (const v of [undefined, 60_000, 30 * 60_000, 0, -5, 999 * 60_000, "x"]) assert.equal(cellLimitMs(true, v, false), clampDetachedMs(v), String(v));
    assert.equal(cellLimitMs(false, 60_000, false), PY_TIMEOUT_MS);
    assert.equal(cellLimitMs(true, 60_000, true), undefined);
    assert.equal(cellLimitMs(false, undefined, true), undefined);
});

// --- a policy change and a pending ask (rejudgePending, sw-consent.ts) ---

test("a policy added while an ask waits answers it only when its facts carry resolved effects; without them the person decides", async () => {
    const { addGlobalPolicy, removePolicy } = await import("../src/sw/sw-policies.ts");
    const { r, unhost } = run();
    const withEffects = raiseAsk(r.runId, 2, { kind: "sh", facts: { argv: ["ls"], effects: [] }, consumer: "sh", placement: "host-sandbox" });
    raiseAsk(r.runId, 3, { kind: "sh", facts: { argv: ["ls"] }, consumer: "sh", placement: "host-sandbox" });
    raiseAsk(r.runId, 4, { kind: "mail", facts: { to: "x", effects: [] }, consumer: "mail" });
    const all = addGlobalPolicy({ consumer: "sh", effect: "allow", source: "(c) => true", label: "every sh call" });
    await tick();
    assert.equal((await withEffects).state, "allowed", "positive control: facts with effects are judged, and the allow answers");
    const left = keysOf(r.runId).map((k) => k.split(":")[1].split("#")[0]).sort();
    assert.equal(JSON.stringify(left), JSON.stringify(["3", "4"]), "the ask without effects, and the one of no policy consumer, still wait");
    removePolicy(all.id);
    unhost();
});

test("an ASK policy resolves no pending card, and it keeps an allow from answering one; a deny still refuses it", async () => {
    const { addGlobalPolicy, removePolicy } = await import("../src/sw/sw-policies.ts");
    const { r, unhost } = run();
    const facts = { argv: ["ls"], effects: [] };
    const ask = (seq) => raiseAsk(r.runId, seq, { kind: "sh", facts, consumer: "sh", placement: "host-sandbox" });
    const pending = ask(2);
    const asking = addGlobalPolicy({ consumer: "sh", effect: "ask", source: "(c) => true", label: "ask on every sh call" });
    await tick();
    assert.equal(keysOf(r.runId).length, 1, "an ask policy added while the card waits answers nothing");
    const allowing = addGlobalPolicy({ consumer: "sh", effect: "allow", source: "(c) => true", label: "every sh call" });
    await tick();
    assert.equal(keysOf(r.runId).length, 1, "and an allow added after it does not answer for the person either");
    const denying = addGlobalPolicy({ consumer: "sh", effect: "deny", source: "(c) => true", label: "no sh at all" });
    await tick();
    assert.deepEqual([(await pending).allowed, (await pending).state], [false, "denied"], "a deny beats the ask and refuses the pending card");
    for (const p of [asking, allowing, denying]) removePolicy(p.id);
    unhost();
});

// --- red team: what an answer may name ---

test("an answer reaches only the ask it names exactly: a guessed id, another run's key or a malformed id resolves nothing", async () => {
    const a = run(), b = run();
    const p = raiseAsk(a.r.runId, 2, { kind: "sh", facts: FACTS });
    const [key] = keysOf(a.r.runId);
    const id = key.split("#")[1];
    const guessed = `a${"f".repeat(24)}`;
    assert.equal(resolveApproval(approvalKey(a.r.runId, 2, guessed), { approved: true }), false, "a well-formed guess names no gate");
    assert.equal(resolveApproval(approvalKey(b.r.runId, 2, id), { approved: true }), false, "run A's ask id under run B's key is refused");
    assert.equal(resolveApproval(approvalKey(a.r.runId, 3, id), { approved: true }), false, "and under another step of the same run");
    for (const bad of ["x", `${id}#`, id.toUpperCase(), 7, {}, null, ""]) assert.equal(approvalKey(a.r.runId, 2, bad), null, `malformed ${JSON.stringify(bad)} names no key`);
    await tick();
    assert.equal(keysOf(a.r.runId).length, 1, "the ask is still waiting");
    assert.equal(approvalKey(a.r.runId, 2), `${a.r.runId}:2`, "positive control: no ask id is the step's own gate");
    assert.equal(resolveApproval(approvalKey(a.r.runId, 2, id), { approved: true }), true, "positive control: the exact key resolves it");
    assert.equal((await p).state, "allowed");
    a.unhost(); b.unhost();
});

test("the step's own gate is never answered by a message that names a malformed ask", () => {
    const key = "runX:4";
    let decided = null;
    pendingApprovals.set(key, { resolve: (d) => { decided = d; }, descriptor: { key, runId: "runX", seq: 4, step: 4, tool: "exec", arguments: {}, ts: 0, routing: "ui" } });
    const k = approvalKey("runX", 4, "not-an-id");
    assert.equal(k, null);
    assert.equal(decided, null);
    assert.equal(resolveApproval(approvalKey("runX", 4), { approved: false }), true, "positive control");
});

test("the sidebar hosts' payload carries the denial's note and the ask, and nothing else the app's message had", () => {
    assert.deepEqual(approvalPayload({ hash: "h", seq: 2, decision: 1, persist: 0, feedback: "why", ask: "a1", evil: true, runId: "other" }),
        { runId: "h", seq: 2, decision: true, persist: false, feedback: "why", ask: "a1" });
    assert.deepEqual(approvalPayload({ hash: "h", seq: 2, feedback: 5, ask: 9 }), { runId: "h", seq: 2, decision: false, persist: false, ask: 9 },
        "an ask of the wrong type is kept for the worker to refuse, never dropped into an answer for the step's own gate");
    assert.deepEqual(approvalPayload({ hash: "h", seq: 2, feedback: 5 }), { runId: "h", seq: 2, decision: false, persist: false });
    assert.equal(approvalPayload({ hash: "h", seq: 2, feedback: "x".repeat(5000) }).feedback.length, 2000);
});

// --- in the worker: a run's exec step raises an ask; the surfaces' SET_APPROVAL and Stop answer it ---

import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, pageKey } = require("./helpers");
const SITE = { id: 7, windowId: 1, active: true, url: "https://site.example/", title: "Site" };
const T = { timeout: 30000 };

/**
 * A worker-built run whose model calls one page tool (a click), approved, which stays RUNNING until `release()`: the step
 * an ask is raised from (a click rather than an exec, which a default build routes to an isolated world that answers at
 * once). Every step event the surfaces get is kept.
 */
async function runningStep({ approve = true, local = {} } = {}) {
    let turns = 0, release;
    const held = new Promise((r) => { release = r; });
    const events = [];
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: false },
        openTabs: [SITE], siteGate: false, local,
        onFetch: (c) => {
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            return turns++ === 0
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c0", type: "function", function: { name: "click", arguments: JSON.stringify({ selector: "#go" }) } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.kind === "agent-step") events.push(JSON.parse(JSON.stringify(msg.event)));
            if (approve && msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish || msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return msg.payload.finish ? { result: "" } : {};
            await held;
            return { result: "value: 1" };
        },
    });
    const { hash } = await bg.context.__mlStartUserRunForTest(SITE.id, { task: "t", surface: "hud" });
    for (let i = 0; i < 400 && !events.some((e) => e.tool === "click" && e.pending && (approve ? e.approval === "user" : e.awaitingApproval)); i++) await tick();
    const seq = events.find((e) => e.tool === "click")?.seq;
    const raise = (facts = FACTS) => bg.context.__mlRaiseAskForTest(hash, seq, "sh", facts);
    const asksOn = () => events.filter((e) => e.seq === seq && e.asks).at(-1)?.asks ?? [];
    return { bg, hash, seq, events, raise, asksOn, release, finish: async () => { release(); for (let i = 0; i < 400 && turns < 2; i++) await tick(); await tick(); } };
}

test("a running step's ask reaches the surfaces on the step's own event, and their SET_APPROVAL with the ask id answers it", T, async () => {
    const w = await runningStep();
    assert.equal(typeof w.seq, "number", "positive control: the step is running");
    const p = w.raise();
    await tick();
    const [a] = w.asksOn();
    assert.deepEqual([a.kind, a.state, a.facts.argv], ["sh", "pending", FACTS.argv]);
    const ev = w.events.filter((e) => e.seq === w.seq && e.asks).at(-1);
    assert.equal(ev.tool, "click", "the ask rides the step's event, which keeps its tool");
    assert.equal(ev.awaitingApproval, false, "the step's own gate is not reopened");
    void w.bg.send({ type: "SET_APPROVAL", payload: { runId: w.hash, seq: w.seq, decision: false, feedback: "not now", ask: a.id } });   // fire-and-forget: it answers nothing
    const o = await p;
    assert.deepEqual([o.state, o.note], ["denied", "not now"]);
    assert.deepEqual(w.asksOn().map((x) => [x.state, x.note]), [["denied", "not now"]]);
    await w.finish();
    const done = w.events.filter((e) => e.seq === w.seq).at(-1);
    assert.ok(!done.pending && typeof done.result === "string", "positive control: the step finished");
    assert.deepEqual(done.asks?.map((x) => x.state), ["denied"], "the step's DONE still carries what it asked");
});

test("red team: a guessed ask id, another run's id, or a malformed one through SET_APPROVAL leaves the ask waiting", T, async () => {
    const w = await runningStep();
    const p = w.raise();
    await tick();
    const [a] = w.asksOn();
    for (const payload of [
        { runId: w.hash, seq: w.seq, decision: true, ask: `a${"0".repeat(24)}` },
        { runId: "someotherrun", seq: w.seq, decision: true, ask: a.id },
        { runId: w.hash, seq: w.seq + 1, decision: true, ask: a.id },
        { runId: w.hash, seq: w.seq, decision: true, ask: "x" },
        { runId: w.hash, seq: w.seq, decision: true, ask: { id: a.id } },
    ]) void w.bg.send({ type: "SET_APPROVAL", payload });
    await tick();
    assert.equal(w.asksOn()[0].state, "pending", "nothing answered it");
    void w.bg.send({ type: "CANCEL_RUN", payload: { runId: w.hash } });
    const o = await p;
    assert.deepEqual([o.allowed, o.state], [false, "cancelled"], "Stop denies the pending ask with that reason");
    w.release();
});

test("red team: SET_APPROVAL naming a malformed ask never falls back to the step's own pending gate", T, async () => {
    const w = await runningStep({ approve: false });
    assert.ok(w.events.some((e) => e.seq === w.seq && e.awaitingApproval), "positive control: the step's own gate is open");
    for (const ask of ["x", 5, "", `a${"0".repeat(24)}`]) void w.bg.send({ type: "SET_APPROVAL", payload: { runId: w.hash, seq: w.seq, decision: true, ask } });
    for (let i = 0; i < 20; i++) await tick();
    assert.ok(!w.events.some((e) => e.seq === w.seq && e.approval === "user"), "the gate is still closed");
    void w.bg.send({ type: "SET_APPROVAL", payload: { runId: w.hash, seq: w.seq, decision: true } });
    for (let i = 0; i < 20 && !w.events.some((e) => e.approval === "user"); i++) await tick();
    assert.ok(w.events.some((e) => e.seq === w.seq && e.approval === "user"), "positive control: no ask id opens it");
    w.release();
});

// --- red team (review of the nested-asks change): what an answer reaches, and where an ask may be raised ---

test("red team: an app message naming an ask of the wrong type is never forwarded as the step's own answer", () => {
    // The sidebar's hosts rebuild SET_APPROVAL from the app's message with approvalPayload. An `ask` that is present but
    // not a string (a number, an object, a forged event's id of another type) must reach the worker as a malformed ask,
    // which approvalKey refuses, never vanish so that the answer lands on the step's own gate.
    for (const ask of [9, { id: "a0123456789abcdef01234567" }, true]) {
        const p = approvalPayload({ hash: "h", seq: 2, decision: true, ask });
        assert.notEqual(approvalKey(p.runId, p.seq, p.ask), "h:2", `ask ${JSON.stringify(ask)} became the step's own gate`);
    }
    // positive control: no ask at all is the step's own gate
    const own = approvalPayload({ hash: "h", seq: 2, decision: true });
    assert.equal(approvalKey(own.runId, own.seq, own.ask), "h:2");
});

test("red team: SET_APPROVAL from another tab's content script does not answer a run on this tab, neither its ask nor its gate", T, async () => {
    const OTHER = { tab: { id: 9, url: "https://evil.example/attack" }, url: "https://evil.example/attack", frameId: 0 };
    const RUN_TAB = { tab: { id: SITE.id, url: SITE.url }, url: SITE.url, frameId: 0 };
    // The ask: its id reaches the shell of the run's own tab only, but the worker does not check who answers.
    const w = await runningStep();
    const g = await runningStep({ approve: false });
    const stop = () => { for (const r of [w, g]) { void r.bg.send({ type: "CANCEL_RUN", payload: { runId: r.hash } }); r.release(); } };
    try {
    const p = w.raise();
    await tick();
    const [a] = w.asksOn();
    void w.bg.send({ type: "SET_APPROVAL", payload: { runId: w.hash, seq: w.seq, decision: true, ask: a.id } }, OTHER);
    for (let i = 0; i < 10; i++) await tick();
    assert.equal(w.asksOn()[0].state, "pending", "tab 9's shell answered an ask of the run on tab 7");
    void w.bg.send({ type: "SET_APPROVAL", payload: { runId: w.hash, seq: w.seq, decision: false, ask: a.id } }, RUN_TAB);
    assert.equal((await p).state, "denied", "positive control: the run's own tab answers it");
    // The step's own gate: a page on tab 9 whose overlay sidebar draws run X under the "none" claim (shell.ts workerClaim:
    // the worker never spoke for X on tab 9) gets a person's click there forwarded as SET_APPROVAL for X.
    void g.bg.send({ type: "SET_APPROVAL", payload: { runId: g.hash, seq: g.seq, decision: true } }, OTHER);
    for (let i = 0; i < 20; i++) await tick();
    assert.ok(!g.events.some((e) => e.seq === g.seq && e.approval === "user"), "tab 9's shell approved the gate of the run on tab 7");
    void g.bg.send({ type: "SET_APPROVAL", payload: { runId: g.hash, seq: g.seq, decision: true } }, RUN_TAB);
    for (let i = 0; i < 20 && !g.events.some((e) => e.approval === "user"); i++) await tick();
    assert.ok(g.events.some((e) => e.seq === g.seq && e.approval === "user"), "positive control: the run's own tab approves it");
    } finally { stop(); }
});

test("red team: an ask raised on a seq no surface has a step for is refused at once, not left waiting where nobody can see it", T, async () => {
    const w = await runningStep();
    const before = w.events.length;
    const p = w.bg.context.__mlRaiseAskForTest(w.hash, w.seq + 50, "sh", FACTS);
    try {
    const settled = await Promise.race([p.then((o) => o), new Promise((r) => setTimeout(() => r(null), 200))]);
    const shown = w.events.slice(before).some((e) => e.seq === w.seq + 50 && e.asks?.length);
    assert.ok(settled || shown, "the ask waits (up to ASK_WAIT_MS) with no step event carrying it: no card, no gate count, no way to answer it but the clock");
    // positive control: an ask on the running step is shown
    const q = w.raise();
    await tick();
    assert.equal(w.asksOn().length, 1);
    void w.bg.send({ type: "CANCEL_RUN", payload: { runId: w.hash } });
    await q;
    } finally { void w.bg.send({ type: "CANCEL_RUN", payload: { runId: w.hash } }); await p; w.release(); }
});

// --- what the step's event keeps of an ask: the stored scrub, and the live card's raw facts (sw-asks.ts) ---

const VALUE = "tok-9f8e7d6c5b4a3210";
const MARK = "[REDACTED:API_TOKEN]";
/** A stored scrub as the run host's: the registered value as its marker, by name. */
const keep = async (v) => JSON.parse(JSON.stringify(v).replaceAll(VALUE, MARK));
const SECRET_FACTS = { ...FACTS, argv: ["curl", "-H", `Authorization: Bearer ${VALUE}`, "https://api.example/"] };
const holds = (v, what) => JSON.stringify(v ?? null).includes(what);

test("the step's event keeps the scrubbed facts; the live copy has the raw ones only while the ask waits; a policy judges the raw", async () => {
    const emitted = [];
    const { r, unhost } = run({ keep, emit: (seq, asks, live) => emitted.push({ seq, asks, live }) });
    const p = raiseAsk(r.runId, 2, { kind: "sh", facts: SECRET_FACTS, consumer: "sh", placement: "host-sandbox" });
    for (let i = 0; i < 20 && !emitted.length; i++) await tick();
    const [key] = keysOf(r.runId);
    const d = pendingApprovals.get(key).descriptor;
    assert.ok(holds(d.facts, VALUE), "the policy's c is the facts as the host reported them");
    assert.ok(!holds(d.arguments, VALUE) && holds(d.arguments, MARK), "what a reader of the pending gates gets (run.approvals, the external approver) is the kept copy");
    assert.ok(!holds(emitted[0].asks, VALUE) && holds(emitted[0].asks, MARK), "the event keeps the marker, by the value's name");
    assert.ok(holds(emitted[0].live, VALUE), "the live card shows the person what they are approving");
    assert.ok(!holds(stepAsks(r.runId, 2), VALUE) && holds(stepAsks(r.runId, 2, true), VALUE));
    resolveApproval(key, { approved: false, feedback: `not with ${VALUE}`, source: "user" });
    const o = await p;
    assert.equal(o.state, "denied");
    const last = emitted.at(-1);
    assert.equal(last.asks[0].state, "denied");
    assert.ok(!holds(last, VALUE), "once it settled, neither copy holds the value: not the facts, not the person's note");
    assert.equal(last.asks[0].note, `not with ${MARK}`);
    assert.ok(!holds(stepAsks(r.runId, 2, true), VALUE), "a later event of the step (its DONE) gets no raw facts either");
    unhost();
});

test("the external approver's list (__mlApprovals.list) gets the kept copy in facts and arguments; the policy keeps the raw", async () => {
    const { r, unhost } = run({ keep, routing: "external" });
    const p = raiseAsk(r.runId, 5, { kind: "sh", facts: SECRET_FACTS, consumer: "sh", placement: "host-sandbox" });
    for (let i = 0; i < 20 && !keysOf(r.runId).length; i++) await tick();
    const [key] = keysOf(r.runId);
    const mine = externalApprovals().filter((d) => d.key === key);
    assert.equal(mine.length, 1, "positive control: an externally routed gate is listed");
    assert.ok(!holds(mine, VALUE), JSON.stringify(mine[0].facts));
    assert.ok(holds(mine[0].facts, MARK) && holds(mine[0].arguments, MARK));
    assert.ok(holds(pendingApprovals.get(key).descriptor.facts, VALUE), "what a policy judges is still the raw copy");
    resolveApproval(key, { approved: false, source: "external" });
    await p;
    unhost();
});

test("an allowed call's outcome is kept through the same scrub before it rides the step", async () => {
    const emitted = [];
    const { r, unhost } = run({ keep, emit: (seq, asks, live) => emitted.push({ seq, asks, live }) });
    const p = raiseAsk(r.runId, 3, { kind: "sh", facts: FACTS });
    for (let i = 0; i < 20 && !keysOf(r.runId).length; i++) await tick();
    resolveApproval(keysOf(r.runId)[0], { approved: true, source: "user" });
    const o = await p;
    await noteAskOutcome(r.runId, 3, o.askId, { protectedChanged: [{ root: "/w", name: `.env-${VALUE}`, change: "created" }] });
    assert.ok(!holds(emitted.at(-1), VALUE) && holds(emitted.at(-1).asks[0].outcome, MARK));
    unhost();
});

test("fails closed: a scrub that throws keeps no fact, no note and no outcome, and the live card still shows the raw facts", async () => {
    const emitted = [];
    const { r, unhost } = run({ keep: async () => { throw new Error("registry unreadable"); }, emit: (seq, asks, live) => emitted.push({ seq, asks, live }) });
    const p = raiseAsk(r.runId, 4, { kind: "sh", facts: SECRET_FACTS });
    for (let i = 0; i < 20 && !emitted.length; i++) await tick();
    assert.deepEqual(emitted[0].asks[0].facts, { withheld: "the registered secrets could not be read" });
    assert.ok(holds(emitted[0].live, VALUE), "the person can still judge the call");
    resolveApproval(keysOf(r.runId)[0], { approved: false, feedback: VALUE, source: "user" });
    await p;
    assert.ok(!holds(emitted.at(-1), VALUE));
    assert.equal(emitted.at(-1).asks[0].note, "[withheld: the registered secrets could not be read]");
    unhost();
});

const REG = { ml_secret_registry: [{ name: "API_TOKEN", value: VALUE }] };
const EXT_PAGE = { url: "chrome-extension://test/chat.html" };
/** Every stream message a session-server subscription got, for one session. */
function backfill(bg, hash) {
    const port = bg.connect("ml-sessions", EXT_PAGE);
    port.send({ type: "events", sub: 1, hash });
    return port;
}

test("in the worker: a waiting ask's raw facts reach only the live card; the session server's backfill, a late DevTools panel and the replay hold the marker", T, async () => {
    const w = await runningStep({ local: REG });
    const p = w.raise(SECRET_FACTS);
    for (let i = 0; i < 100 && !w.asksOn().length; i++) await tick();
    assert.ok(holds(w.asksOn(), VALUE), "positive control: the card the person answers from shows the raw facts");
    // (3) a backfill taken while the ask is PENDING
    const port = backfill(w.bg, w.hash);
    for (let i = 0; i < 20; i++) await tick();
    assert.ok(holds(port.messages, MARK), "positive control: the backfill carries the ask");
    assert.ok(!holds(port.messages, VALUE), "the session server's ring holds no registered value");
    // (2) a DevTools panel opened now replays the ring, and a page that rebuilds the card replays the run's buffer
    const panel = w.bg.connect("ml-devtools");
    panel.send({ type: "ml-devtools-init", tabId: SITE.id });
    assert.ok(holds(panel.messages, MARK) && !holds(panel.messages, VALUE), "the DevTools ring keeps the scrubbed copy");
    const before = w.events.length;
    const sender = { tab: SITE, frameId: 0, url: SITE.url };
    await w.bg.send({ type: "CONTENT_READY" }, sender); void w.bg.send({ type: "SHELL_LISTENING" }, sender);
    for (let i = 0; i < 20; i++) await tick();
    const replayed = w.events.slice(before);
    assert.ok(replayed.some((e) => e.asks?.length), "positive control: the replay carries the step with its ask");
    assert.ok(!holds(replayed, VALUE), "the replay buffer keeps the scrubbed copy");
    // settled: every fan's latest copy, and both buffers, hold none
    const [a] = w.asksOn();
    void w.bg.send({ type: "SET_APPROVAL", payload: { runId: w.hash, seq: w.seq, decision: false, ask: a.id } });
    await p;
    for (let i = 0; i < 20; i++) await tick();
    assert.equal(w.asksOn()[0].state, "denied");
    assert.ok(!holds(w.asksOn(), VALUE), "the live card's last copy drops the raw facts once the ask settles");
    const later = w.bg.connect("ml-devtools");
    later.send({ type: "ml-devtools-init", tabId: SITE.id });
    assert.ok(!holds(later.messages, VALUE));
    assert.ok(!holds(backfill(w.bg, w.hash).messages, VALUE));
    await w.finish();
});

test("upgrade: an ask a kept session stored with its raw facts (the code before the stored scrub) is served back with the marker", T, async () => {
    const { IDBFactory } = await import("fake-indexeddb");
    const idb = new IDBFactory();
    const hash = "aaaa0042";
    const config = { chatUrl: "http://llm.test/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai" };
    const tab = { tab: { id: 9, url: "https://site9.example/", title: "Site 9" }, url: "https://site9.example/" };
    // FIXTURE: a step event as the old code stored it, the ask's facts, note and outcome as the call had them.
    const old = { kind: "agent-step", id: hash, ts: 2, save: false, session: { hash, turn: 1 }, step: 1, seq: 1, tool: "exec", pending: false, result: "ok",
        asks: [{ id: "a0123456789abcdef01234567", kind: "sh", state: "allowed", raisedAt: 1, answeredAt: 2, note: `ran with ${VALUE}`, facts: SECRET_FACTS, outcome: { ran: "host-sandbox", protectedChanged: [{ root: "/w", name: VALUE, change: "created" }] } }] };
    const first = loadBackground({ config, indexedDB: idb, local: REG });
    // The page's session is kept under its site's key (pageSessionKey, docs/dev/state.md); the store is read by it.
    const key = pageKey("https://site9.example", hash);
    first.context.__mlKeepSessionForTest(key);
    void first.send({ type: "ML_DEBUG_EVENT", event: { kind: "agent", id: hash, ts: 1, save: false, session: { hash, turn: 0 }, task: "t", model: "m", maxSteps: 5, config: null } }, tab);
    void first.send({ type: "ML_DEBUG_EVENT", event: old }, tab);
    for (let i = 0; i < 50; i++) await tick();
    // A restarted worker serves the session from the store.
    const bg = loadBackground({ config, indexedDB: idb, local: REG });
    let port;
    for (let i = 0; i < 200; i++) {
        await tick();
        if (i % 20 === 19) { port = backfill(bg, key); for (let j = 0; j < 20; j++) await tick(); if (holds(port.messages, "a0123456789abcdef01234567")) break; }
    }
    const steps = (port?.messages ?? []).flatMap((m) => m.message?.events ?? (m.message?.event ? [m.message.event] : [])).filter((e) => e?.asks);
    assert.ok(steps.length, "positive control: the stored step came back from the store");
    const [a] = steps.at(-1).asks;
    assert.ok(!holds(a, VALUE), "no fact, note or outcome of the old ask leaves the store with the value");
    assert.ok(a.facts.argv.includes(`Authorization: Bearer ${MARK}`), "the card the person reads names the hidden secret");
    assert.equal(a.note, `ran with ${MARK}`);
    assert.deepEqual([a.state, a.kind, a.facts.program, a.outcome.ran], ["allowed", "sh", SECRET_FACTS.program, "host-sandbox"], "everything else is as stored");
});
