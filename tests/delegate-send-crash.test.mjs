// delegate-send-crash.test.mjs — how delegateSend tells a crashed renderer from a navigation: the tab's own report
// (`status: "unloaded"`, not discarded) turns a lost channel into "crashed" and records it in the run's log.
// delegate-send.ts imports the worker's state, so a minimal `chrome` is stood up before it is loaded.
import { test } from "node:test";
import assert from "node:assert";

// --- a scripted chrome: tabs.get answers `tab` (or throws what `tab()` throws), tabs.sendMessage runs `onSend` ---
const area = () => { const m = {}; return { get: async (k) => (typeof k === "string" ? { [k]: m[k] } : { ...m }), set: async (o) => { Object.assign(m, o); }, remove: async () => {} }; };
let tab = { status: "complete", discarded: false };
let onSend = async () => { throw new Error("Receiving end does not exist"); };
globalThis.chrome = {
    storage: { session: area(), local: area(), sync: area() },
    runtime: { getManifest: () => ({ version: "0" }), onMessage: { addListener() {} }, id: "x" },
    tabs: { get: async () => (typeof tab === "function" ? tab() : tab), sendMessage: (...a) => onSend(...a), reload: async () => {} },
};

const { delegateSend, refuseIfCrashed } = await import("../src/sw/delegate-send.ts");
const { PageUnreachable } = await import("../src/sw/page-reachable.ts");
const { activeRuns } = await import("../src/sw/sw-runs.ts");
const { runLog } = await import("../src/sw/sw-run-log.ts");

// --- a lost channel on a crashed tab versus a navigating one ---

test("a send that loses its channel on an unloaded, not-discarded tab fails as crashed and logs page/unreachable crashed", async () => {
    tab = { status: "unloaded", discarded: false };
    activeRuns.set(41, new Set(["run-crash"]));
    const e = await delegateSend(41, { type: "X" }).then(() => null, (x) => x);
    assert.ok(e instanceof PageUnreachable, String(e));
    assert.equal(e.state, "crashed");
    assert.match(e.message, /crashed/);
    const rec = (await runLog.forRun("run-crash")).find((r) => r.subsystem === "page" && r.kind === "unreachable");
    assert.ok(rec, "a page/unreachable record");
    assert.equal(rec.reason, "crashed");
});

test("the same rejection on a complete, not-discarded tab does NOT say crashed", async () => {
    tab = { status: "complete", discarded: false };
    activeRuns.set(42, new Set(["run-nav"]));
    const e = await delegateSend(42, { type: "X" }).then(() => null, (x) => x);
    assert.ok(e instanceof Error);
    assert.doesNotMatch(String(e.message), /crashed/);
    assert.ok(!(e instanceof PageUnreachable && e.state === "crashed"));
    const recs = await runLog.forRun("run-nav");
    assert.ok(!recs.some((r) => r.reason === "crashed"));
});

// --- the check a worker look or locate makes before the navigation barrier: only a crash is refused ---

test("refuseIfCrashed on an unloaded, not-discarded tab throws crashed and logs page/unreachable crashed with the tool", async () => {
    tab = { status: "unloaded", discarded: false };
    activeRuns.set(43, new Set(["run-early-crash"]));
    const e = await refuseIfCrashed(43, { payload: { name: "look" } }).then(() => null, (x) => x);
    assert.ok(e instanceof PageUnreachable && e.state === "crashed", String(e));
    const recs = (await runLog.forRun("run-early-crash")).filter((r) => r.subsystem === "page" && r.kind === "unreachable");
    assert.deepEqual(recs.map((r) => [r.reason, r.detail?.tool]), [["crashed", "look"]]);
});

// A sleeping tab (discarded: delegateSend reloads it), a navigating one (loading) and a closed one (tabs.get rejects)
// are not crashes: the call goes on to the navigation barrier, and nothing is logged.
// Each row has its own tab: the log line is written after the call returns, under the runs then on the tab.
for (const [tabId, what, read] of [
    [46, "a sleeping (discarded) tab", () => ({ status: "unloaded", discarded: true })],
    [47, "a navigating (loading) tab", () => ({ status: "loading", discarded: false })],
    [48, "a closed tab (tabs.get rejects)", () => { throw new Error("No tab with id: 48."); }],
]) {
    test(`refuseIfCrashed on ${what} returns, so the look goes on to the navigation barrier, and logs nothing`, async () => {
        tab = read;
        const runId = `run-not-crash-${tabId}`;
        activeRuns.set(tabId, new Set([runId]));
        const e = await refuseIfCrashed(tabId, { payload: { name: "look" } }).then(() => null, (x) => x);
        assert.equal(e, null, `refused: ${e}`);
        const recs = await runLog.forRun(runId);
        assert.ok(!recs.some((r) => r.reason === "crashed"), JSON.stringify(recs));
    });
}

test("on a sleeping (discarded, unloaded) tab, a send that loses its channel does NOT say crashed", async () => {
    tab = { status: "unloaded", discarded: true };
    activeRuns.set(45, new Set(["run-asleep"]));
    const e = await delegateSend(45, { type: "X" }).then(() => null, (x) => x);
    assert.ok(!(e instanceof PageUnreachable && e.state === "crashed"), String(e));
    assert.ok(!(await runLog.forRun("run-asleep")).some((r) => r.reason === "crashed"));
});
