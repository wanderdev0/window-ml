// The limit a running step draws beside its time (src/agent/detach-limit.ts, src/sidebar/step-limit.ts): the rule per tool,
// the three tooltips, where no figure is drawn, and the figure on the real ToolStep.
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";

const require = createRequire(import.meta.url);

// A lease other than the shipped one, as `--define __PY_LEASE_MS__=7000` builds it: every figure below must follow it.
globalThis.__PY_LEASE_MS__ = 7000;

const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
const win = dom.window;
globalThis.window = win; globalThis.document = win.document; globalThis.Node = win.Node; globalThis.Element = win.Element; globalThis.HTMLElement = win.HTMLElement;
globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
globalThis.cancelAnimationFrame = clearTimeout;
globalThis.getComputedStyle = win.getComputedStyle.bind(win);
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.localStorage = win.localStorage;

const { h, render } = require("preact");
const { signal } = require("@preact/signals");
const services = await import("../src/sidebar/services.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");
const { ToolStep } = await import("../src/sidebar/transcript/agent-detail.tsx");
const { detachLimit } = await import("../src/agent/detach-limit.ts");
const { limitTip, stepLimit } = await import("../src/sidebar/step-limit.ts");
const { PY_LEASE_MS, PY_LEASE_MAX_MS } = await import("../src/python/py-lease.ts");
const { FETCH_LEASE_MS, FETCH_LEASE_MAX_MS } = await import("../src/agent/fetch-lease.ts");
const { hostServices } = await import("../src/chat/host-services.ts");
const { webPlatform } = await import("../src/chat/platform.ts");
const { fixtureTaskService } = await import("../src/chat/task-fixture.ts");
const { fmtAge } = await import("../src/sidebar/timestamps.ts");

const settle = (ms = 10) => new Promise((r) => setTimeout(r, ms));
async function waitFor(done, cap = 4000) { const end = Date.now() + cap; for (;;) { if (done()) return true; if (Date.now() >= end) return false; await settle(); } }

// --- the rule, per tool ------------------------------------------------------------------------------------------

test("python_exec: the model's figure, the default, and the most a call may block, under a non-default build", () => {
    assert.equal(PY_LEASE_MS, 7000);
    assert.deepEqual(detachLimit("python_exec", undefined), { ms: 7000, expected: null });
    assert.deepEqual(detachLimit("python_exec", 20_000, 60), { ms: 20_000, expected: 20_000 });
    assert.deepEqual(detachLimit("python_exec", 10 * PY_LEASE_MAX_MS, 60), { ms: PY_LEASE_MAX_MS, expected: 10 * PY_LEASE_MAX_MS });
});

test("python_exec: never past half the cap the person set, and without the setting only a limit no cap could lower", () => {
    assert.equal(detachLimit("python_exec", 100_000, 2).ms, 60_000);
    assert.equal(detachLimit("python_exec", 100_000), null);
    assert.equal(detachLimit("python_exec", 30_000).ms, 30_000);
});

test("fetch_url: its own lease and its own longest", () => {
    assert.deepEqual(detachLimit("fetch_url", undefined), { ms: FETCH_LEASE_MS, expected: null });
    assert.equal(detachLimit("fetch_url", 40_000).ms, 40_000);
    assert.equal(detachLimit("fetch_url", 10 * FETCH_LEASE_MAX_MS).ms, FETCH_LEASE_MAX_MS);
});

test("exec, ml.sh and any other tool: no limit", () => {
    for (const tool of ["exec", "ml.sh", "navigate", "look", undefined]) assert.equal(detachLimit(tool, 30_000, 60), null, String(tool));
});

test("an expect_ms that is no positive number counts as none", () => {
    for (const bad of [0, -5, "30000", Infinity, NaN, null]) assert.equal(detachLimit("fetch_url", bad).expected, null, String(bad));
});

// --- the three tooltips ------------------------------------------------------------------------------------------

test("the model gave a time", () => assert.equal(limitTip(30_000, 30_000), "The model expected about 30s. Past that, it moves to the background."));
test("it gave none", () => assert.equal(limitTip(PY_LEASE_MS, null), `No expected time was given. Past ${fmtAge(PY_LEASE_MS)}, it moves to the background.`));
test("it gave more than the most allowed", () => assert.equal(limitTip(150_000, 300_000), "The model expected about 5m. It moves to the background after 2m 30s, the longest a call can block the run."));

// --- where no figure is drawn ------------------------------------------------------------------------------------

const KEY = "laptop:aaaa0001";
const tools = (names = ["python_exec", "fetch_url"]) => names.map((name) => ({ name, requiresApproval: true, parameters: { type: "object", properties: { code: {}, expect_ms: { type: "number" } } } }));
const step = (over = {}) => ({ step: 1, seq: 2, ts: Date.now(), tool: "python_exec", arguments: { code: "x", expect_ms: 20_000 }, pending: true, ...over });
const session = (over = {}) => ({ hash: KEY, kind: "agent", status: "pending", model: "m", tag: "session", createdTs: 0, lastTs: 0, config: {}, turns: [], agentConfig: { tools: tools() }, ...over });
const own = () => services.installServices({ ...services.services(), detachClock: () => ({ capMin: 60 }) });
const none = { sign: false, run: null };
const limit = (s = {}, st = {}, tasks = none) => stepLimit(session(s), step(st), tasks);

test("a session on this browser's own runtime, a tool that offers expect_ms: a figure", () => {
    own();
    assert.equal(limit().ms, 20_000);
});

test("a remote runtime's session, or a surface that cannot tell: no figure", () => {
    services.installServices({ ...services.services(), detachClock: () => null });
    assert.equal(limit(), null);
    const store = { index: signal(new Map()), isLocal: (r) => r === "laptop" };
    services.installServices(hostServices(store, webPlatform));
    assert.ok(limit(), "the chat page's own runtime");
    assert.equal(limit({ hash: "lab:aaaa0001" }), null, "another one");
});

test("a run its page drives offers no expect_ms: no figure", () => {
    own();
    assert.equal(limit({ agentConfig: { tools: [{ name: "python_exec", parameters: { type: "object", properties: { code: {} } } }] } }), null);
    assert.equal(limit({ agentConfig: undefined }), null);
});

test("exec offers expect_ms and still draws none: a page-world one never detaches, and nothing says which this is", () => {
    own();
    assert.equal(limit({ agentConfig: { tools: tools(["exec"]) } }, { tool: "exec" }), null);
});

test("a finished step, a gate, a nested ask, and approvals answered outside the panel: no figure", () => {
    own();
    assert.equal(limit({}, { pending: false }), null);
    assert.equal(limit({}, { awaitingApproval: true }), null);
    assert.equal(limit({}, { asks: [{}] }), null);
    assert.equal(limit({ agentConfig: { tools: tools(), approvalRouting: "external" } }), null);
});

test("a python cell that may be queued behind a background one: no figure until that is ruled out", () => {
    own();
    const row = (over) => ({ id: "t1", kind: "python", status: "running", owner: { run: "aaaa0001", step: 1 }, ...over });
    assert.equal(limit({}, {}, { sign: true, run: null }), null, "a detached call, and the feed not read yet");
    assert.equal(limit({}, {}, { sign: true, run: [row()] }), null, "one holds the kernel");
    assert.equal(limit({}, {}, { sign: true, run: [row({ status: "done", end: { ms: Date.now() + 1000 } })] }), null, "one held it after this step began");
    assert.ok(limit({}, {}, { sign: true, run: [row({ status: "done", end: { ms: 1 } })] }), "it ended before this step");
    assert.ok(limit({}, {}, { sign: true, run: [row({ kind: "sh" })] }), "an ml.sh task holds no kernel");
    assert.ok(limit({ agentConfig: { tools: tools() } }, { tool: "fetch_url" }, { sign: true, run: [row()] }), "a fetch waits for no kernel");
});

// --- on the step -------------------------------------------------------------------------------------------------

const root = () => document.getElementById("root");
function show(st, { background, rows = [] } = {}) {
    render(null, root());
    sessionMap.clear();
    const summary = { id: { runtime: "laptop", hash: "aaaa0001" }, kind: "agent", status: "running", ...(background ? { background } : {}) };
    const store = { index: signal(new Map([[KEY, summary]])), isLocal: () => true };
    const feed = fixtureTaskService("laptop", rows);
    services.installServices(hostServices(store, webPlatform, { tasks: { runtime: "laptop", list: feed.list, cancel: feed.cancel } }));
    sessionMap.set(KEY, session({ steps: [st] }));
    render(h(ToolStep, { st, hash: KEY }), root());
    return { feed, store, summary };
}
const figures = () => [...root().querySelectorAll(".astep-elapsed")].map((e) => e.textContent.trim());

test("the figure is there on the first draw, before any time has passed, with its tooltip", () => {
    show(step());
    assert.deepEqual(figures(), ["(0s / 20s)"], "once");
    assert.equal(root().querySelector(".astep-preview .astep-elapsed") === null, true, "outside the preview, which a narrow row cuts off");
    assert.equal(root().querySelector(".astep-time.always .astep-elapsed").textContent.trim(), "(0s / 20s)");
});

test("a step with no limit keeps today's delay and today's format", async () => {
    show(step({ tool: "exec" }));
    assert.deepEqual(figures(), []);
    assert.ok(await waitFor(() => figures().length > 0));
    assert.match(figures()[0], /^\(\d+ms\)$|^\(\d\.\ds\)$/);
});

test("an open step draws it beside running…", async () => {
    show(step());
    root().querySelector(".astep-head").click();
    assert.ok(await waitFor(() => !!root().querySelector(".r-ranfor.live")));
    assert.equal(root().querySelector(".r-ranfor.live").textContent, "running… 0s / 20s");
});

test("when the call detaches the figure goes and the dot takes over", async () => {
    const st = step();
    const at = show(st);
    assert.ok(figures().length > 0);
    at.feed.rows = [{ id: "t1", kind: "python", status: "running", startedMs: st.ts, owner: { session: KEY, run: "aaaa0001", step: 2 } }];
    at.store.index.value = new Map([[KEY, { ...at.summary, background: { running: 1, waiting: 0 } }]]);
    const done = { ...st, pending: false, result: "python_exec is task t1" };
    sessionMap.get(KEY).steps = [done];
    render(h(ToolStep, { st: done, hash: KEY }), root());
    assert.ok(await waitFor(() => !!root().querySelector(".dot-btn .dot.pending")), root().innerHTML);
    assert.deepEqual(figures(), []);
});
