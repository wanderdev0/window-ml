// ask-deadline-cell.test.mjs — the deadline runPython (sw-python.ts) gives a cell's wire client, which every nested ask
// from that cell ends before (sw-asks.ts), is the limit the offscreen document kills the cell by, and the text a timed-out
// ask carries names that same limit.
//
// The real sw-python.ts under a mocked `chrome`: the PY_RUN it sends is read, and the client it opened is looked up by the
// handle the PY_RUN carries, while the cell "runs". The clock is moved, not waited out.

import { test } from "node:test";
import assert from "node:assert/strict";

const sync = {};   // chrome.storage.sync: the person's settings
let onPyRun = async () => {};
globalThis.chrome = {
    runtime: { id: "test", sendMessage: async (m) => { if (m?.type === "PY_RUN") await onPyRun(m); return { ok: true, stdout: "" }; }, onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}` },
    offscreen: { hasDocument: async () => true },
    storage: { local: { get: async () => ({}), set: async () => {} }, session: { get: async () => ({}), set: async () => {} }, sync: { get: async (d) => ({ ...(d ?? {}), ...sync }) }, onChanged: { addListener() {} } },
    tabs: {},
};
const { runPython, pythonStarted } = await import("../src/sw/sw-python.ts");
const { wireClient, openWireClient, anchorDeadline } = await import("../src/sw/ml-wire-serve.ts");
const { hostAsks, raiseAsk, ASK_DEADLINE_MARGIN_MS, deadlineNote } = await import("../src/sw/sw-asks.ts");
const { detachedCapMs } = await import("../src/sw/sw-tasks.ts");
const { clampDetachedMs, PY_TIMEOUT_MS } = await import("../src/python/py-lease.ts");

/** The browser's facts for a message from the extension's offscreen document, and for one from a page. */
const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html" };
const PAGE = { id: "test", url: "https://site.example/", tab: { id: 3 } };
const FACTS = { argv: ["git", "status"], cwd: { path: "/w", inRoot: true }, effects: "unknown", sandboxed: true, placement: "host-sandbox" };
let n = 0;

/**
 * Run one cell for `caller` and, while it runs, raise an ask with its client's own deadline, the clock moved to `leftMs`
 * before the margin.
 * @returns the PY_RUN, the client's deadline and the ask's outcome
 */
async function askFromCell(caller, leftMs) {
    const runId = `run-dl-${++n}`;
    const ctl = new AbortController();
    const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, emit: () => {}, stepOf: () => 2, running: () => true });
    let got;
    onPyRun = async (m) => {
        const deadline = wireClient(m.wire.client)?.deadline;
        const realNow = Date.now;
        const shift = deadline.at - ASK_DEADLINE_MARGIN_MS - leftMs - realNow();
        Date.now = () => realNow() + shift;
        try { got = { run: m, deadline, outcome: await raiseAsk(runId, 2, { kind: "sh", facts: FACTS, deadline }) }; }
        finally { Date.now = realNow; }
    };
    try {
        const r = await runPython({ code: "print(1)" }, `req-${n}`, { ownSurface: false, untrusted: async () => true, pyCodeOk: (c) => c === "print(1)", disclose: false, tabUrl: () => "", runGated: true, wireRun: runId, ...caller });
        assert.equal(r.error, undefined, "the cell was sent");
    } finally { onPyRun = async () => {}; unhost(); }
    assert.ok(got, "positive control: the PY_RUN reached the fake document with a client");
    return got;
}

// --- the limit in an ask's text is the one the clamp counted from, and the one the document kills by ---

test("a leased cell under a cap of 3 min: its ask ends a margin before 3 min and says 3 min, the cap the document kills by", async () => {
    sync.detachedTaskMaxMin = 3;
    try {
        const detachedMaxMs = await detachedCapMs();
        const { run, deadline, outcome } = await askFromCell({ cell: "cell-3", detachedMaxMs }, 30);
        assert.equal(clampDetachedMs(run.detachedMaxMs), 3 * 60_000, "the document's kill, from the PY_RUN it was sent");
        assert.equal(deadline.limitMs, clampDetachedMs(run.detachedMaxMs), "the clamp counted from the kill's own value");
        assert.deepEqual([outcome.allowed, outcome.state], [false, "timeout"]);
        assert.equal(outcome.note, deadlineNote(3 * 60_000, true));
        assert.match(outcome.note, /time limit \(3 min\)/);
        assert.doesNotMatch(outcome.note, /60 min/, "never the default's figure");
    } finally { delete sync.detachedTaskMaxMin; }
});

test("a cell with no lease gets the clamp at the 15 s the document kills it by, and its text says 15 s", async () => {
    sync.detachedTaskMaxMin = 3;   // a cap that is NOT this cell's: it must not leak into the figure
    try {
        const raised = await askFromCell({}, 30);
        assert.equal("detachedMaxMs" in raised.run, false, "no lease, no cap sent");
        assert.equal(raised.deadline.limitMs, PY_TIMEOUT_MS);
        assert.equal(raised.outcome.note, deadlineNote(PY_TIMEOUT_MS, true));
        assert.match(raised.outcome.note, /time limit \(15 s\)/);
        const instant = await askFromCell({}, 0);
        assert.deepEqual([instant.outcome.state, instant.outcome.waitedMs], ["timeout", 0]);
        assert.equal(instant.outcome.note, deadlineNote(PY_TIMEOUT_MS, false));
        assert.match(instant.outcome.note, /^not asked: this cell's time limit \(15 s\)/);
    } finally { delete sync.detachedTaskMaxMin; }
});

// --- the start re-anchors the deadline: once, from the document, never past the kill ---

/** A client opened at `openedAt` (the clock moved there) with a deadline `limitMs` from then. */
function openAt(openedAt, limitMs = PY_TIMEOUT_MS) {
    const realNow = Date.now;
    Date.now = () => openedAt;
    try { return openWireClient({ from: { kind: "offscreen" }, run: "run-anchor", realm: "full", deadline: { at: openedAt + limitMs, limitMs } }); }
    finally { Date.now = realNow; }
}

test("the first start moves the deadline to the earlier of the document's stamp and now, plus the limit; a second moves nothing", () => {
    const w = openAt(1_000);
    try {
        assert.equal(wireClient(w.handle).deadline.at, 1_000 + PY_TIMEOUT_MS, "until the start: counted from the open");
        assert.equal(anchorDeadline(w.handle, 13_000, 13_040), true);
        assert.deepEqual(wireClient(w.handle).deadline, { at: 13_000 + PY_TIMEOUT_MS, limitMs: PY_TIMEOUT_MS }, "the document's stamp, which is before the kill timer");
        assert.equal(anchorDeadline(w.handle, 40_000, 40_000), false, "a second start");
        assert.equal(wireClient(w.handle).deadline.at, 13_000 + PY_TIMEOUT_MS, "moved nothing");
    } finally { w.close(); }
    const ahead = openAt(1_000);
    try {
        assert.equal(anchorDeadline(ahead.handle, 99_000, 13_000), true);
        assert.equal(wireClient(ahead.handle).deadline.at, 13_000 + PY_TIMEOUT_MS, "a stamp later than the worker's now is not taken: never past the kill");
    } finally { ahead.close(); }
});

test("an unknown handle, a closed client, a client with no deadline and a stamp that is not a number move nothing", () => {
    assert.equal(anchorDeadline("mlw-not-a-client", 5_000), false);
    const closed = openAt(1_000);
    closed.close();
    assert.equal(anchorDeadline(closed.handle, 5_000), false, "closed");
    assert.equal(wireClient(closed.handle), undefined);
    const none = openWireClient({ from: { kind: "offscreen" }, run: "run-anchor", realm: "full" });
    try {
        assert.equal(anchorDeadline(none.handle, 5_000), false, "no deadline (a bench cell with no timeout)");
        assert.equal(wireClient(none.handle).deadline, undefined, "and none is made");
    } finally { none.close(); }
    const w = openAt(1_000);
    try {
        for (const bad of [undefined, null, "13000", NaN, Infinity, -Infinity, { valueOf: () => 13_000 }]) assert.equal(anchorDeadline(w.handle, bad, 13_000), false, String(bad));
        assert.equal(wireClient(w.handle).deadline.at, 1_000 + PY_TIMEOUT_MS);
        assert.equal(anchorDeadline(w.handle, 13_000, 13_000), true, "positive control: a bad stamp did not use up the one move");
    } finally { w.close(); }
});

test("PY_STARTED moves a deadline only from the extension's own document; a page's or another origin's moves nothing", () => {
    const w = openAt(1_000);
    try {
        pythonStarted({ type: "PY_STARTED", client: w.handle, startedAt: Date.now() }, PAGE);
        pythonStarted({ type: "PY_STARTED", client: w.handle, startedAt: Date.now() }, { id: "other", url: "https://evil.example/" });
        assert.equal(wireClient(w.handle).deadline.at, 1_000 + PY_TIMEOUT_MS, "neither moved it");
        const stamp = Date.now();
        pythonStarted({ type: "PY_STARTED", client: w.handle, startedAt: stamp }, OFFSCREEN);
        assert.equal(wireClient(w.handle).deadline.at, stamp + PY_TIMEOUT_MS, "positive control: the document's did");
    } finally { w.close(); }
});

test("a cold start longer than the margin: before PY_STARTED the open-time deadline stands; after it an ask waits its full clamp", async () => {
    const runId = `run-dl-${++n}`;
    const ctl = new AbortController();
    const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, emit: () => {}, stepOf: () => 2, running: () => true });
    const realNow = Date.now;
    const realSetTimeout = globalThis.setTimeout;
    const COLD = PY_TIMEOUT_MS - ASK_DEADLINE_MARGIN_MS + 2_000;   // the boot took longer than the cell's limit less the margin
    let before, waited, after;
    onPyRun = async (m) => {
        const t0 = realNow();
        Date.now = () => realNow() + COLD;   // the sandbox booted for COLD ms; the cell starts now
        try {
            before = await raiseAsk(runId, 2, { kind: "sh", facts: FACTS, deadline: wireClient(m.wire.client).deadline });
            pythonStarted({ type: "PY_STARTED", client: m.wire.client, startedAt: Date.now() }, OFFSCREEN);
            const d = wireClient(m.wire.client).deadline;
            assert.ok(d.at >= t0 + COLD + PY_TIMEOUT_MS - 50, "the deadline is the start's, not the open's");
            globalThis.setTimeout = (fn, ms, ...a) => { waited ??= ms; return realSetTimeout(fn, ms, ...a); };
            const p = raiseAsk(runId, 2, { kind: "sh", facts: FACTS, deadline: d });
            const [key] = [...(await import("../src/sw/sw-consent.ts")).pendingApprovals.keys()].filter((k) => k.startsWith(`${runId}:`));
            assert.ok(key, "a card is up: the ask was raised, not refused");
            (await import("../src/sw/sw-consent.ts")).resolveApproval(key, { approved: true, source: "user" });
            after = await p;
        } finally { Date.now = realNow; globalThis.setTimeout = realSetTimeout; }
    };
    try {
        const r = await runPython({ code: "print(1)" }, `req-${n}`, { ownSurface: false, untrusted: async () => true, pyCodeOk: (c) => c === "print(1)", disclose: false, tabUrl: () => "", runGated: true, wireRun: runId });
        assert.equal(r.error, undefined, "the cell was sent");
    } finally { onPyRun = async () => {}; unhost(); }
    assert.deepEqual([before.state, before.waitedMs], ["timeout", 0], "before the start: refused at once by the open-time deadline (conservative)");
    assert.ok(waited >= PY_TIMEOUT_MS - ASK_DEADLINE_MARGIN_MS - 100 && waited <= PY_TIMEOUT_MS - ASK_DEADLINE_MARGIN_MS, `the card's clamp is the cell's whole limit less the margin: ${waited}`);
    assert.deepEqual([after.allowed, after.state], [true, "allowed"]);
});

// --- the client's deadline reaches the ask raised through it: ml.sh's context, and ml.table's sheet ask ---

const { shContextFor } = await import("../src/sw/sw-ml-wire.ts");
const { sheetAsk } = await import("../src/sw/sw-ml-table.ts");
const { runControllers } = await import("../src/sw/sw-runs.ts");
const consent = await import("../src/sw/sw-consent.ts");

/** A full client of a running run, opened by its step 4, with `deadline` (or none). */
function fullClient(runId, deadline) {
    return openWireClient({ from: { kind: "offscreen" }, run: runId, realm: "full", step: { seq: 4, local: { step: 1, seq: 4 } }, ...(deadline ? { deadline } : {}) });
}

test("ml.sh's call context carries the client's deadline, as it stands when the call is made (after the start moved it)", () => {
    const runId = `run-shctx-${++n}`;
    runControllers.set(runId, new AbortController());
    const w = fullClient(runId, { at: 1_000 + PY_TIMEOUT_MS, limitMs: PY_TIMEOUT_MS });
    const none = fullClient(runId);
    try {
        assert.deepEqual(shContextFor(wireClient(w.handle)).deadline, { at: 1_000 + PY_TIMEOUT_MS, limitMs: PY_TIMEOUT_MS });
        anchorDeadline(w.handle, 20_000, 20_000);
        assert.deepEqual(shContextFor(wireClient(w.handle)).deadline, { at: 20_000 + PY_TIMEOUT_MS, limitMs: PY_TIMEOUT_MS }, "the moved one");
        const ctx = shContextFor(wireClient(none.handle));
        assert.ok(ctx, "positive control: a client with no deadline still has ml.sh");
        assert.equal("deadline" in ctx, false, "and its calls carry none");
    } finally { w.close(); none.close(); runControllers.delete(runId); }
});

test("ml.table's sheet ask from a cell whose kill is too near is refused at once with the deadline's text and no card; with no deadline it raises one", async () => {
    for (const near of [true, false]) {
        const runId = `run-sheet-${++n}`;
        const ctl = new AbortController();
        const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, emit: () => {}, stepOf: () => 1, running: () => true, waitMs: 5_000 });
        const w = fullClient(runId, near ? { at: Date.now() + ASK_DEADLINE_MARGIN_MS - 1_000, limitMs: PY_TIMEOUT_MS } : undefined);
        try {
            const p = sheetAsk(wireClient(w.handle), runId, "sheet-id-1", "https://docs.google.com/spreadsheets/d/sheet-id-1/edit");
            if (near) {
                await assert.rejects(p, (e) => e.code === "Denied" && e.message.includes(`not approved (${deadlineNote(PY_TIMEOUT_MS, false)})`), "refused with the deadline's text");
                assert.deepEqual([...consent.pendingApprovals.keys()].filter((k) => k.startsWith(`${runId}:`)), [], "no card");
            } else {
                // Positive control: with no deadline a card is raised, and a deny is a decline.
                let key;
                for (let i = 0; i < 200 && !key; i++) { [key] = [...consent.pendingApprovals.keys()].filter((k) => k.startsWith(`${runId}:`)); if (!key) await new Promise((r) => setTimeout(r, 5)); }
                assert.ok(key, "a card is up");
                consent.resolveApproval(key, { approved: false, source: "user" });
                await assert.rejects(p, (e) => e.code === "Denied" && /declined/.test(e.message));
            }
        } finally { w.close(); unhost(); ctl.abort(); }
    }
});
