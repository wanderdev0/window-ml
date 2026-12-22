// crash-ends-turn.test.mjs — a page crash under a worker-hosted run's page call is latched where it is raised, named as a crash by a worker page read, and ends the loop's turn after its step.
//
// delegate-send.ts imports the worker's state, so a minimal `chrome` is stood up before it is loaded.
import { test } from "node:test";
import assert from "node:assert";

// --- a scripted chrome: tabs.get answers `tab`, tabs.sendMessage runs `onSend`, webNavigation.getFrame answers `frame` ---
const area = () => { const m = {}; return { get: async (k) => (typeof k === "string" ? { [k]: m[k] } : { ...m }), set: async (o) => { Object.assign(m, o); }, remove: async () => {} }; };
let tab = { status: "complete", discarded: false };
let frame = { documentId: "doc-1", url: "https://example.test/" };
let onSend = async () => { throw new Error("Receiving end does not exist"); };
globalThis.chrome = {
    storage: { session: area(), local: area(), sync: area() },
    runtime: { getManifest: () => ({ version: "0" }), onMessage: { addListener() {} }, id: "x" },
    tabs: { get: async () => tab, sendMessage: (...a) => onSend(...a), reload: async () => {} },
    webNavigation: { getFrame: async () => frame },
};

const { delegateSend, refuseIfCrashed } = await import("../src/sw/delegate-send.ts");
const { PageUnreachable } = await import("../src/sw/page-reachable.ts");
const { activeRuns } = await import("../src/sw/sw-runs.ts");
const { pageCallRun, crashedThisTurn, beginTurn, endTurn } = await import("../src/sw/crash-latch.ts");
const { workerPageTable, PAGE_READ_REFUSED, PAGE_READ_MOVED } = await import("../src/sw/worker-page-read.ts");
const { runAgentLoop, CRASH_UNSENT_RESULT } = await import("../src/agent/agent-loop.ts");
const { CRASH_SUMMARY } = await import("../src/agent/crash-summary.ts");

const crashedTab = () => { tab = { status: "unloaded", discarded: false }; };
const send = (tabId, payload) => delegateSend(tabId, { type: "RUN_TOOL_IN_PAGE", payload }).then(() => null, (x) => x);

// --- the latch: which delegated calls record a crash ---

for (const [i, payload] of [
    [1, { name: "pageInfo" }],
    [2, { geometry: {} }],
    [3, { pageRead: {} }],
    [4, { name: "answer", answerSelect: {} }],
    [5, { answerSelect: {} }],
]) {
    test(`a crashed send of ${JSON.stringify(payload)} rejects crashed and latches the tab for the run`, async () => {
        const runId = `latch-run-${i}`, tabId = 100 + i;
        crashedTab();
        activeRuns.set(tabId, new Set([runId]));
        beginTurn(runId);
        const e = await send(tabId, { runId, ...payload });
        assert.ok(e instanceof PageUnreachable && e.state === "crashed", String(e));
        assert.equal(crashedThisTurn(runId), tabId);
    });
}

test("a run's finish on a crashed tab rejects but latches nothing; a message with no runId latches nothing", async () => {
    crashedTab();
    activeRuns.set(110, new Set(["latch-finish"]));
    beginTurn("latch-finish");
    const e = await send(110, { runId: "latch-finish", finish: true });
    assert.ok(e instanceof PageUnreachable && e.state === "crashed", String(e));
    assert.equal(crashedThisTurn("latch-finish"), undefined);
    assert.equal(pageCallRun({ payload: { name: "pageInfo" } }), undefined);
    assert.equal(pageCallRun({ type: "X" }), undefined);
    assert.equal(pageCallRun(null), undefined);
    const e2 = await send(110, { name: "pageInfo" });
    assert.ok(e2 instanceof PageUnreachable);
});

test("a crashed tool call that is also a finish ({ name, finish }) latches nothing: the finish is sent after the turn", async () => {
    crashedTab();
    activeRuns.set(111, new Set(["latch-finish-named"]));
    beginTurn("latch-finish-named");
    const e = await send(111, { runId: "latch-finish-named", name: "pageInfo", finish: {} });
    assert.ok(e instanceof PageUnreachable && e.state === "crashed", String(e));
    assert.equal(crashedThisTurn("latch-finish-named"), undefined);
});

test("a crashed ADOPT_RUN_NOW { runId, rebuild } latches nothing: an adopt is not a page call of the turn", async () => {
    crashedTab();
    activeRuns.set(112, new Set(["latch-adopt"]));
    beginTurn("latch-adopt");
    const e = await delegateSend(112, { type: "ADOPT_RUN_NOW", payload: { runId: "latch-adopt", rebuild: {} } }).then(() => null, (x) => x);
    assert.ok(e instanceof PageUnreachable && e.state === "crashed", String(e));
    assert.equal(crashedThisTurn("latch-adopt"), undefined);
});

test("a non-crash failure (tab complete, channel lost) latches nothing", async () => {
    tab = { status: "complete", discarded: false };
    activeRuns.set(120, new Set(["latch-nav"]));
    beginTurn("latch-nav");
    const e = await send(120, { runId: "latch-nav", name: "pageInfo" });
    assert.ok(e instanceof Error);
    assert.ok(!(e instanceof PageUnreachable && e.state === "crashed"));
    assert.equal(crashedThisTurn("latch-nav"), undefined);
});

test("refuseIfCrashed on a crashed tab latches the run's crash", async () => {
    crashedTab();
    activeRuns.set(130, new Set(["latch-early"]));
    beginTurn("latch-early");
    const e = await refuseIfCrashed(130, { payload: { runId: "latch-early", name: "look" } }).then(() => null, (x) => x);
    assert.ok(e instanceof PageUnreachable && e.state === "crashed", String(e));
    assert.equal(crashedThisTurn("latch-early"), 130);
});

test("the latch is per turn: a turn's start clears it, and a page call that meets the crash again latches it again (a send to a still-crashed tab starts no turn at all: crash-ends-turn-run.test.mjs)", async () => {
    crashedTab();
    activeRuns.set(140, new Set(["latch-next"]));
    beginTurn("latch-next");
    await send(140, { runId: "latch-next", name: "pageInfo" });
    assert.equal(crashedThisTurn("latch-next"), 140);
    endTurn("latch-next");
    beginTurn("latch-next");   // the next turn's start
    assert.equal(crashedThisTurn("latch-next"), undefined);
    await send(140, { runId: "latch-next", name: "pageInfo" });
    assert.equal(crashedThisTurn("latch-next"), 140);
});

test("the worker dying between the crash and the settle loses the latch (worker memory): the turn that never settled leaves nothing latched, so no offer, and a crashed page call after the wake latches again", async () => {
    crashedTab();
    activeRuns.set(150, new Set(["latch-evict"]));
    beginTurn("latch-evict");
    await send(150, { runId: "latch-evict", name: "pageInfo" });
    assert.equal(crashedThisTurn("latch-evict"), 150);
    endTurn("latch-evict");   // stands in for the eviction: a fresh worker holds no latch and no live turn
    beginTurn("latch-evict");   // a turn after the wake
    assert.equal(crashedThisTurn("latch-evict"), undefined, "nothing is latched after the loss");
    const e = await send(150, { runId: "latch-evict", name: "pageInfo" });
    assert.ok(e instanceof PageUnreachable && e.state === "crashed");
    assert.equal(crashedThisTurn("latch-evict"), 150);
});

test("a send its turn left watched that rejects crashed after the turn settled latches nothing, so the next turn (on another tab, after a move) is not ended", async () => {
    tab = { status: "complete", discarded: false };
    let reject;
    onSend = () => new Promise((_ok, no) => { reject = no; });
    activeRuns.set(170, new Set(["latch-late"]));
    beginTurn("latch-late");
    const late = send(170, { runId: "latch-late", pageRead: {} });   // a worker page read answered slow: its send is still watched
    await new Promise((r) => setTimeout(r, 0));
    endTurn("latch-late");   // the turn settles
    crashedTab();
    reject(new Error("A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received"));
    const e = await late;
    assert.ok(e instanceof PageUnreachable && e.state === "crashed", String(e));
    assert.equal(crashedThisTurn("latch-late"), undefined, "a settled turn records no crash");
    beginTurn("latch-late");   // the next turn, on the tab the run moved to
    assert.equal(crashedThisTurn("latch-late"), undefined);
    onSend = async () => { throw new Error("Receiving end does not exist"); };
});

test("a send its turn left watched that rejects crashed after the NEXT turn began latches nothing: the latch is for the turn the send started in", async () => {
    tab = { status: "complete", discarded: false };
    let reject;
    onSend = () => new Promise((_ok, no) => { reject = no; });
    activeRuns.set(180, new Set(["latch-gen"]));
    beginTurn("latch-gen");
    const late = send(180, { runId: "latch-gen", pageRead: {} });
    await new Promise((r) => setTimeout(r, 0));
    endTurn("latch-gen");
    beginTurn("latch-gen");   // the next turn is already live when the old send rejects
    crashedTab();
    reject(new Error("A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received"));
    const e = await late;
    assert.ok(e instanceof PageUnreachable && e.state === "crashed", String(e));
    assert.equal(crashedThisTurn("latch-gen"), undefined, "the old turn's send records nothing in the new turn");
    onSend = async () => { throw new Error("Receiving end does not exist"); };
});

// --- worker page read: a crash is named as a crash ---

test("a worker page read whose delegateSend rejects crashed rejects with the PageUnreachable crash, not refused or moved", async () => {
    crashedTab();
    frame = { documentId: "doc-1", url: "https://example.test/" };
    activeRuns.set(160, new Set(["read-crash"]));
    beginTurn("read-crash");
    const e = await workerPageTable("read-crash", 160, "current", false).then(() => null, (x) => x);
    assert.ok(e instanceof PageUnreachable, String(e));
    assert.equal(e.state, "crashed");
    assert.match(e.message, /crashed/);
    assert.notEqual(e.message, PAGE_READ_REFUSED);
    assert.notEqual(e.message, PAGE_READ_MOVED);
    assert.equal(crashedThisTurn("read-crash"), 160, "a worker page read is a page call, so it latches");
});

// --- the loop: the step's rest is not sent, and the turn ends ---

function makeDeps({ turns = [], runTool, pageCrashed } = {}) {
    let i = 0;
    const calls = { runTool: [], emits: [], model: 0, messages: [] };
    const deps = {
        callModel: async () => { calls.model++; return turns[i++] || { content: "" }; },
        runTool: async (name, args) => { calls.runTool.push(name); return runTool ? runTool(name, args) : { result: `ran:${name}` }; },
        approve: async () => true,
        autoApprove: () => null,
        buildMessages: (task) => { const m = [{ role: "user", content: task }]; calls.messages = m; return m; },
        pushAssistant: (m, msg) => m.push({ role: "assistant", ...msg }),
        pushToolResult: (m, call, result) => m.push({ role: "tool", tool_call_id: call.id, content: result }),
        emit: (ev) => calls.emits.push(ev),
    };
    if (pageCrashed) deps.pageCrashed = pageCrashed;
    return { deps, calls };
}
const three = { content: "", tool_calls: [{ id: "c1", name: "a", arguments: {} }, { id: "c2", name: "b", arguments: {} }, { id: "c3", name: "c", arguments: {} }] };
const reply = (content) => ({ content, tool_calls: [] });
const tools = [{ name: "a" }, { name: "b" }, { name: "c" }];
const SENT = "the page in this run's tab crashed: X";
const done = (calls, tool) => calls.emits.find((e) => e.tool === tool && !e.pending);

test("a crash under the step's first call: the other calls are not sent, the model is not asked again, and the turn settles as pageCrashed", async () => {
    let ran = false;
    const { deps, calls } = makeDeps({
        turns: [three, reply("SHOULD-NOT-REACH")],
        runTool: async (name) => { if (name === "a") ran = true; return { result: `ran:${name}` }; },
        pageCrashed: () => (ran ? SENT : null),
    });
    const res = await runAgentLoop("x", { tools }, deps);
    assert.deepEqual(calls.runTool, ["a"]);
    for (const t of ["b", "c"]) {
        const d = done(calls, t);
        assert.equal(d.result, CRASH_UNSENT_RESULT);
        assert.equal(d.approval, "skipped");
    }
    assert.equal(calls.model, 1);
    assert.equal(res.pageCrashed, true);
    assert.equal(res.summary, CRASH_SUMMARY);
    assert.equal(res.steps, 1);
});

test("the unsent call's sentence is exact and has no run of two spaces", () => {
    assert.equal(CRASH_UNSENT_RESULT, "Not run: this turn ended because the page in this run's tab crashed.");
    assert.doesNotMatch(CRASH_UNSENT_RESULT, / {2}/);
    assert.doesNotMatch(CRASH_SUMMARY, / {2}/);
});

test("a silent verify: the crash line is stapled to the tool message, which is where the next turn's history carries the crash", async () => {
    let ran = false;
    const { deps, calls } = makeDeps({
        turns: [three, reply("SHOULD-NOT-REACH")],
        runTool: async (name) => { if (name === "a") ran = true; return { result: `ran:${name}` }; },
        pageCrashed: () => (ran ? SENT : null),
    });
    await runAgentLoop("x", { tools }, deps);
    const toolMsg = calls.messages.find((m) => m.role === "tool" && m.tool_call_id === "c1");
    assert.ok(toolMsg.content.endsWith(`\n\n[${SENT}]`), toolMsg.content);
    const d = done(calls, "a");
    assert.equal(d.result, "ran:a");
    assert.ok(d.modelResult.includes(`[${SENT}]`), String(d.modelResult));
});

test("when the call's own result already contains the crash sentence, nothing is appended", async () => {
    let ran = false;
    const { deps, calls } = makeDeps({
        turns: [three],
        runTool: async (name) => { if (name === "a") ran = true; return { result: `Error: ${SENT}` }; },
        pageCrashed: () => (ran ? SENT : null),
    });
    await runAgentLoop("x", { tools }, deps);
    const toolMsg = calls.messages.find((m) => m.role === "tool" && m.tool_call_id === "c1");
    assert.equal(toolMsg.content, `Error: ${SENT}`);
    assert.equal(done(calls, "a").modelResult, undefined);
});

test("without the pageCrashed dep (a page-hosted loop) a three-call step runs all three and the model is asked again", async () => {
    const { deps, calls } = makeDeps({ turns: [three, reply("fin")] });
    const res = await runAgentLoop("x", { tools }, deps);
    assert.deepEqual(calls.runTool, ["a", "b", "c"]);
    assert.equal(calls.model, 2);
    assert.ok(!res.pageCrashed);
});
