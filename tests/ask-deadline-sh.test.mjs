// ask-deadline-sh.test.mjs — the calling cell's deadline reaches an `ml.sh` call's ask and an `ml.sh.put`'s ask
// (sw-shell-call.ts `decide`, `decidePut`): from a cell whose kill is too near, each is refused at once with the
// deadline's text and no card. Called directly, with the policy store never loaded, so each call asks.

import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.chrome = {
    runtime: { id: "test", onMessage: { addListener() {} }, getURL: (p) => p },
    storage: {
        // The policy store never loads, so `judgeCall` answers "ask" and every call reaches the person.
        local: { get: async (keys) => (Array.isArray(keys) && keys.includes("ml_policies_global") ? new Promise(() => {}) : {}), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
};
const { decide, decidePut } = await import("../src/sw/sw-shell-call.ts");
const { hostAsks, stepAsks, ASK_DEADLINE_MARGIN_MS, deadlineNote } = await import("../src/sw/sw-asks.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
const { TokenStore } = await import("../src/pointers/token-pipe.ts");

const SEQ = 3;
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
/** A deadline already inside the margin: the cell is killed before anyone could answer. */
const tooNear = () => ({ at: Date.now() + ASK_DEADLINE_MARGIN_MS - 1000, limitMs: 15_000 });
/** An sh call's facts: git status inside the roots, under the sandbox. */
const shFacts = { argv: ["git", "status"], program: { path: "/w/proj/bin/git", inRoot: true, fingerprint: "1:2:3:4" }, cwd: { path: "/w/proj", inRoot: true }, env: { set: [], secrets: [], free: true }, repo: null, repoConfigRunsCode: null, paths: [], effects: "unknown", mode: "host", sandboxed: true, placement: "host-sandbox" };
/** A put's facts: an existing file, which always asks. */
const putFacts = { argv: ["put", "r.pdf"], program: { path: "", inRoot: false, version: null }, cwd: { path: "/w/proj", inRoot: true }, env: { set: [], free: true }, secrets: [], paths: [], repo: null, repoConfigRunsCode: null, described: false, why: [], runner: false, mode: "host", sandboxed: false, placement: "host-sandbox", credential: null, effects: { writes: [{ path: "/w/proj/r.pdf" }] }, put: { file: "@file:aaaaaaa", type: "application/pdf", size: 50, sha256: "0".repeat(64), path: "/w/proj/r.pdf", root: "/w/proj", rel: "r.pdf", exists: true, existingSize: 5, tilde: [] } };

let n = 0;
/**
 * Run `fn(ctx)` for a hosted run, with `deadline` on the context (or none). The positive control answers the card it
 * raises with a deny.
 */
async function withRun(near, fn) {
    const runId = `sh-deadline-${++n}`;
    const ctl = new AbortController();
    const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, emit: () => {}, stepOf: () => 1, running: () => true, waitMs: 5000 });
    try {
        const ctx = { runId, seq: SEQ, local: { step: 1, seq: SEQ }, signal: ctl.signal, tokens: new TokenStore(), origin: () => ({}), ...(near ? { deadline: tooNear() } : {}) };
        const p = fn(ctx);
        if (!near) {
            let key;
            for (let i = 0; i < 400 && !key; i++) { [key] = [...pendingApprovals.keys()].filter((k) => k.startsWith(`${runId}:`)); if (!key) await tick(5); }
            assert.ok(key, "positive control: with no deadline a card is raised");
            resolveApproval(key, { approved: false, source: "user" });
        }
        return { r: await p, asks: stepAsks(runId, SEQ) ?? [] };
    } finally { unhost(); ctl.abort(); }
}

// --- the cell's kill reaches the ask of an sh call and of a put ---

test("an sh call that asks, from a cell whose kill is too near, is refused at once with the deadline's text and no card; with no deadline it raises one", async () => {
    const near = await withRun(true, (ctx) => decide(ctx, shFacts));
    assert.ok("refused" in near.r, JSON.stringify(near.r));
    assert.ok(near.r.refused.includes(deadlineNote(15_000, false)), `the deadline's text: ${near.r.refused}`);
    assert.deepEqual(near.asks, [], "no card, nothing on the step");
    const none = await withRun(false, (ctx) => decide(ctx, shFacts));
    assert.equal(none.asks.length, 1, "a card was raised");
    assert.match(none.r.refused, /declined/);
});

test("ml.sh.put of an existing file, from a cell whose kill is too near, is refused at once with the deadline's text and no card; with no deadline it raises one", async () => {
    const near = await withRun(true, (ctx) => decidePut(ctx, putFacts));
    assert.ok("refused" in near.r, JSON.stringify(near.r));
    assert.ok(near.r.refused.includes(deadlineNote(15_000, false)), `the deadline's text: ${near.r.refused}`);
    assert.match(near.r.refused, /nothing was written$/);
    assert.deepEqual(near.asks, [], "no card, nothing on the step");
    const none = await withRun(false, (ctx) => decidePut(ctx, putFacts));
    assert.equal(none.asks.length, 1, "a card was raised");
    assert.match(none.r.refused, /declined/);
});
