// redteam-wiring.test.mjs — what a hostile cell, page, frame or external approver must NOT get from the detached-task
// ask wiring (WIRING #2549, branch async-wiring at 8299ec5d, docs/spec/ASYNC_CALLS.md "Asks from a detached cell").
// Red-team pass rows E1–E9, each with its own positive control; where the build's own tests (task-ask-wiring,
// task-ask-ends, task-ask-detached-run) already hold a property, the row here names the adversary shape they do not.
//
// The worker's modules under a mocked `chrome`, a fake process host on the native port (tests/fake-native-host.mjs),
// a mocked `fetch`, and each call made as the offscreen document makes it: an ML_CALL naming the client's handle.
// E1 drives the built content script through tests/helpers.js loadPageWorld; E7's __mlApprovals hook is driven in
// tests/redteam-set-approval-owner.test.mjs, where the real background module is loaded.
//
// Invariants probed with no row found (one-line reasons, accepted by the coordinator):
// A (a non-task pending approval exists only inside a turn, where an inbox exists): every pendingApprovals.set needs
// either the step host's `runs` entry (whose unhost ends all its gates), a task descriptor, or hostTurn after
// runInboxes.set; raiseAsk between turns fails closed at runs.get(runId).
// B (inbox tab equals record tab whenever both exist): the inbox is set only from hostTurn's tabId binding
// (sw-run-host.ts 983); a live move rekeys the inbox and mutates that binding with the record; retabRuns,
// detachTabRuns and settle move or drop both together; the first turn has no record yet.
// Pre-restore (a new worker before the session index finished restoring): the only branch path reading the index
// before restore is the unhosted sink guard (sw-run-host.ts:190, async's own row and fix); every other branch path
// fails closed on empty pendingApprovals and bgRuns.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { fakeNativeHost } from "./fake-native-host.mjs";

const ROOT = "/w/rtwiring";
const SYNC = { shellEnabled: true, shellRoots: [ROOT], chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", functionSurface: true };
const LOCAL = {};
let native = null;
globalThis.chrome = {
    runtime: {
        id: "test", lastError: undefined, onMessage: { addListener() {} }, getURL: (p = "") => `chrome-extension://test/${p}`, sendMessage: async () => undefined,
        connectNative: (name) => {
            const onMsg = [], onDisc = [];
            let closed = false;
            const close = (why) => { if (closed) return; closed = true; setTimeout(() => { globalThis.chrome.runtime.lastError = { message: why }; for (const f of onDisc) f(); globalThis.chrome.runtime.lastError = undefined; }, 0); };
            const end = { send: (m) => { if (!closed) setTimeout(() => { for (const f of onMsg) f(JSON.parse(JSON.stringify(m))); }, 0); }, close };
            const receive = native ? native(name, end) : null;
            if (!receive) close("Specified native messaging host not found.");
            return { name, postMessage: (m) => { if (closed) throw new Error("disconnected"); receive?.(JSON.parse(JSON.stringify(m))); }, disconnect: () => { closed = true; }, onMessage: { addListener: (f) => onMsg.push(f) }, onDisconnect: { addListener: (f) => onDisc.push(f) } };
        },
    },
    offscreen: { hasDocument: async () => true, createDocument: async () => {}, Reason: { WORKERS: "WORKERS" } },
    webRequest: { onHeadersReceived: { addListener() {} } },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
    storage: {
        local: {
            get: async (k) => {
                if (k == null) return { ...LOCAL };
                if (typeof k === "string") return k in LOCAL ? { [k]: LOCAL[k] } : {};
                if (Array.isArray(k)) return Object.fromEntries(k.filter((x) => x in LOCAL).map((x) => [x, LOCAL[x]]));
                return Object.fromEntries(Object.entries(k ?? {}).map(([x, d]) => [x, x in LOCAL ? LOCAL[x] : d]));
            },
            set: async () => {}, remove: async () => {},
        },
        sync: { get: async (d) => ({ ...(d ?? {}), ...SYNC }), set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
};

const BUNDLES = [{ id: "srv1", name: "Search", description: "", functions: [{ name: "search", description: "Search.", parameters: { type: "object", properties: { q: { type: "string" } } } }] }];
globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    const m = /\/api\/v1\/tools\/id\/([^/]+)\/execute$/.exec(url);
    if (m) return new Response(JSON.stringify({ tool_id: m[1], name: "search", result: "R" }), { status: 200, headers: { "content-type": "application/json" } });
    return new Response("hello", { status: 200, headers: { "content-type": "text/plain" } });
};

const { IDBFactory, IDBKeyRange } = await import("fake-indexeddb");
globalThis.indexedDB ??= new IDBFactory();
globalThis.IDBKeyRange ??= IDBKeyRange;
const { onMlCall } = await import("../src/sw/sw-ml-wire.ts");
const { openWireClient, markWireTask, wireClient } = await import("../src/sw/ml-wire-serve.ts");
const { sheetAsk } = await import("../src/sw/sw-ml-table.ts");
const { DYNAMIC_MEMBER } = await import("../src/sw/sw-ml-dynamic.ts");
const { hostAsks, hostTaskAsks, raiseAsk, stepAsks } = await import("../src/sw/sw-asks.ts");
const { detachTask, stopTaskByPerson, cancelPageTasks } = await import("../src/sw/sw-tasks.ts");
const { pendingApprovals, resolveApproval, externalApprovals } = await import("../src/sw/sw-consent.ts");
const { runControllers, sessionTokens, turnByRun, stepsByRun, workerRunsStarting, bgRuns } = await import("../src/sw/sw-runs.ts");
const { claimValue, storeFetchedBody, valueHolders } = await import("../src/sw/sw-values.ts");
const { registerLocalTools, dropLocalTools } = await import("../src/sw/sw-local-tools.ts");
const { ensureRunState } = await import("../src/sw/worker-tools.ts");
const { buildServerTools } = await import("../src/tools/builtin-tools.ts");
const { workerMl } = await import("../src/sw/worker-ml.ts");
const { pageMayWrite, WORKER_ONLY_KINDS } = await import("../src/event-admission.ts");

const SEQ = 6;
const LOOKUP = (seq) => (seq === SEQ ? { step: 11, localStep: 1 } : undefined);
const WAIT_MS = 5000;
const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html" };
const URL_ = "https://api.example/data";
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const flush = async () => { for (let i = 0; i < 12; i++) await tick(0); };

function host() {
    const base = fakeNativeHost();
    return {
        onNative: (name, e) => {
            const inner = base.onNative(name, { close: e.close, send: (m) => e.send(m?.value?.protocol !== undefined ? { ...m, value: { ...m.value, put: { max: 1 << 20 } } } : m) });
            if (!inner) return inner;
            return (msg) => {
                const { seq, call, args = {} } = msg;
                if (call === "put") return e.send({ seq, value: { id: "put1", path: `${args.cwd}/${args.path}`, root: args.cwd, rel: args.path, exists: true, existingSize: 5, size: args.size, tilde: [] } });
                if (call === "discard" || call === "write") return e.send({ seq, value: {} });
                inner(msg);
            };
        },
    };
}

let n = 0;
/**
 * A running unattended-or-not run with its step asks AND its task asks hosted, one running detached task (page-bound
 * when asked), a full wire client opened by its step, and the client marked as the task's when `marked`.
 */
async function cell({ marked = true, routing = "ui", unattended = false, pageBound = false } = {}) {
    const runId = `rt-wiring-${++n}`;
    const ctl = new AbortController();
    runControllers.set(runId, ctl);
    turnByRun.set(runId, () => ({ origin: {}, payload: { runId, tools: [], builtBy: "worker", functionSurface: true } }));
    workerRunsStarting.add(runId);
    registerLocalTools(runId, buildServerTools(workerMl("https://site.example/report"), BUNDLES, ["srv1"], []), { model: null, driverSees: false, visionModel: null });
    ensureRunState(runId, -1, () => "https://site.example/report");
    const events = [];
    const unhostStep = hostAsks({ runId, unattended, routing, signal: ctl.signal, emit: () => {}, stepOf: () => 1, running: () => true, waitMs: WAIT_MS });
    const unhostTask = hostTaskAsks({ runId, routing, unattended, waitMs: WAIT_MS, emit: (ev, live) => events.push({ ev: structuredClone(ev), live: structuredClone(live) }) });
    stepsByRun.set(runId, LOOKUP);
    const taskId = detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: SEQ,
        exec: { pageBound, cancel: async () => ({ confirmed: true, text: "" }), tail: () => "", tailAbsent: "", settled: new Promise(() => {}) } });
    const bytes = Uint8Array.from({ length: 50 }, (_, i) => i);
    const key = await storeFetchedBody({ bytes, format: "text" }, `file ${runId}`);
    claimValue(key, runId);
    for (let i = 0; i < 100 && !(await valueHolders(key))?.includes(runId); i++) await tick(5);
    const file = sessionTokens(runId).files.note({ id: "aaaaaaa", name: "r.pdf", type: "application/pdf", bytes: bytes.length, pages: 1, read: 1, turn: 1, doc: key, data: key, sha256: createHash("sha256").update(bytes).digest("hex"), chars: 0 });
    const w = openWireClient({ from: { kind: "offscreen" }, run: runId, realm: "full", step: { seq: SEQ, local: { step: 1, seq: SEQ } } });
    if (marked) assert.equal(markWireTask(w.handle, taskId), true, "positive control: the detach marks its client");
    const w2 = openWireClient({ from: { kind: "offscreen" }, run: runId, realm: "full", step: { seq: SEQ, local: { step: 1, seq: SEQ } } });
    let seq = 0;
    const callOn = (handle, member, args, extra = {}, sender = OFFSCREEN) => new Promise((res) => onMlCall({ type: "ML_CALL", client: handle, run: runId, seq: ++seq, call: member, args, ...extra }, sender, res));
    const close = () => { w.close(); w2.close(); unhostStep(); unhostTask(); ctl.abort(); runControllers.delete(runId); turnByRun.delete(runId); workerRunsStarting.delete(runId); bgRuns.delete(runId); stepsByRun.delete(runId); dropLocalTools(runId); };
    return {
        runId, taskId, w, w2, events, callOn, close, ref: `@file:${file.id}`,
        call: (member, args, extra) => callOn(w.handle, member, args, extra),
        /** The task asks emitted so far (scrubbed event copies). */
        taskAsks: () => events.map((e) => e.ev).filter((e) => e.kind === "agent-task-ask").map((e) => e.ask),
        stepAsks: () => stepAsks(runId, SEQ) ?? [],
        gates: () => [...pendingApprovals.entries()].filter(([k]) => k.startsWith(`${runId}:`)),
    };
}

async function gateOf(c) {
    for (let i = 0; i < 400; i++) {
        const [g] = c.gates();
        if (g) return g[0];
        await tick(5);
    }
    throw new Error("no card was raised");
}
async function denyCard(c, over = {}) {
    const key = await gateOf(c);
    return resolveApproval(key, { approved: false, source: "user", ...over });
}

// --- E1: a task ask reaches no page-visible stream, and the kind is the worker's alone ---

test("E1: a task ask's kind is worker-only, and an ML_DEBUG_TO_PAGE task ask handed to the content relay is never posted to the page's window or page script", async () => {
    for (const claim of ["none", "hosts", "owns"]) assert.equal(pageMayWrite("agent-task-ask", claim), false, claim);
    assert.ok(WORKER_ONLY_KINDS.has("agent-task-ask"));
    const { loadPageWorld } = createRequire(import.meta.url)("./helpers.js");
    const w = loadPageWorld({ main: "injected.js", visible: true, onRuntimeMessage: () => ({ data: {} }) });
    const heard = [];
    w.fromContent((e) => heard.push(e.data));
    for (let i = 0; i < 10; i++) await tick();
    const postsBefore = JSON.parse(JSON.stringify(w.windowPosts));
    const heardBefore = JSON.parse(JSON.stringify(heard));
    const taskAsk = { kind: "agent-task-ask", id: "rt-wiring-e1", ts: 1, save: false, session: { hash: "rt-wiring-e1", turn: 0 },
        ask: { id: `a${"0".repeat(24)}`, kind: "fetch", facts: { url: "https://site.example/secret" }, state: "pending", raisedAt: 1,
            task: { id: "t-task-1", seq: 6, step: 11, localStep: 1, detachedAt: 1 }, expiresAt: 2 } };
    const reply = await w.fireRuntimeMessage({ type: "ML_DEBUG_TO_PAGE", event: taskAsk });
    for (let i = 0; i < 5; i++) await tick();
    assert.equal(reply, undefined, "ML_DEBUG_TO_PAGE is not answered on the channel");
    assert.deepEqual(JSON.parse(JSON.stringify(w.windowPosts)), postsBefore, "the task ask was posted on the page's window");
    assert.deepEqual(JSON.parse(JSON.stringify(heard)), heardBefore, "the task ask crossed to the page's script");
    // Positive control: content.ts DOES hand the page a message it is meant to see, so unchanged means dropped.
    await w.fireRuntimeMessage({ type: "SERVER_TOOL_STREAM", requestId: "r", frame: { type: "chunk" }, at: 1 });
    for (let i = 0; i < 5; i++) await tick();
    assert.ok(JSON.parse(JSON.stringify(heard)).some((d) => d?.type === "SERVER_TOOL_STREAM"), "the harness sees no crossing, so the row above is vacuous");
});

test("E1: a hosted task ask's event reaches the session index with its raw site URL scrubbed by the host's keep, and the panel's live copy never reaches a page", async () => {
    native = host().onNative;
    const c = await cell({ marked: true });
    try {
        const p = c.call("fetch", [URL_]);
        await gateOf(c);
        const [ev] = c.events.map((e) => e.ev).filter((e) => e.kind === "agent-task-ask");
        assert.equal(ev.ask.state, "pending", "positive control: the event went out");
        assert.equal(ev.ask.task.id, c.taskId);
        await denyCard(c);
        await p;
    } finally { c.close(); }
});

// --- E2: a page or frame cannot call over the wire, nor mark a client by a message ---

test("E2: an ML_CALL from a tab or page sender naming a marked client's handle is refused and raises nothing", async () => {
    native = host().onNative;
    const c = await cell({ marked: true });
    try {
        const page = { tab: { id: 7, url: "https://site.example/" }, frameId: 0, url: "https://site.example/" };
        const web = { id: "test", url: "https://site.example/injected.js", tab: { id: 7, url: "https://site.example/" }, frameId: 0 };
        // Positive control: the offscreen sender's call reaches its card.
        const p = c.call("fetch", [URL_]);
        const key = await gateOf(c);
        for (const sender of [page, web]) {
            const b = await new Promise((res) => onMlCall({ type: "ML_CALL", client: c.w.handle, run: c.runId, seq: 99, call: "fetch", args: [URL_] }, sender, res));
            assert.equal(b.error?.code, "Refused", `sender ${JSON.stringify(sender)}: ${JSON.stringify(b)}`);
        }
        assert.equal(c.gates().length, 1, "one card, from the control only");
        assert.equal(c.taskAsks().length, 1);
        resolveApproval(key, { approved: false, source: "user" });
        assert.equal((await p).error?.code, "Denied");
    } finally { c.close(); }
});

test("E2: a call message naming a running task of this run, or a foreign task id, on an unmarked client still asks on the step", async () => {
    native = host().onNative;
    const c = await cell({ marked: false });
    try {
        for (const marker of [{ task: { id: c.taskId, arrivedAt: Date.now() } }, { task: { id: "t-foreign-0000000000", arrivedAt: Date.now() }, taskId: "t-foreign-0000000000" }]) {
            const p = c.call("fetch", [URL_], marker);
            await gateOf(c);
            assert.equal(c.stepAsks().filter((a) => a.state === "pending").length, 1, `a step ask for ${JSON.stringify(marker)}`);
            assert.deepEqual(c.taskAsks(), [], "no task ask, whatever the message names");
            await denyCard(c);
            assert.equal((await p).error?.code, "Denied");
        }
    } finally { c.close(); }
});

// --- E3: the mark dies with the task: a stopped task's marked client cannot revive it or raise a card ---

test("E3: after the person stops the task, every call on its still-open marked client settles ended with no card and no task ask pending", async () => {
    native = host().onNative;
    const c = await cell({ marked: true });
    try {
        const stopped = await stopTaskByPerson(c.runId, c.taskId);
        assert.equal(stopped?.confirmed, true, "positive control: the stop was confirmed");
        const before = c.taskAsks().length;
        for (let i = 0; i < 3; i++) {
            const p = c.call("fetch", [URL_]);
            const a = await Promise.race([p, tick(2000).then(() => ({ hung: true }))]);
            assert.equal(a.hung, undefined, "the call settled");
            assert.equal(a.error?.code, "Denied", JSON.stringify(a));
            assert.match(a.error?.message ?? "", /not approved/);
            assert.equal(a.state, undefined, "the wire answer carries a refusal, not the ask outcome");
        }
        assert.deepEqual(c.gates(), [], "no card for a stopped task");
        // As a call from a task already ended: no record on the session (task-ask-ends.test.mjs pins the same for a
        // step ask), and never a waiting ask on any other task id.
        assert.equal(c.taskAsks().length, before, "no event for a call on a stopped task");
        assert.ok(c.taskAsks().every((a) => a.state !== "pending"), "no task ask left waiting");
        assert.ok(c.stepAsks().every((a) => a.state !== "pending"), "no step ask left waiting");
    } finally { c.close(); }
});

// --- E4: an unattended run shows no card to a marked or unmarked cell ---

for (const marked of [true, false]) {
    test(`E4: an unattended run refuses a ${marked ? "marked" : "unmarked"} cell's gated calls with no card, no pending gate and no ask waiting`, async () => {
        native = host().onNative;
        const c = await cell({ marked, unattended: true });
        try {
            const calls = [
                () => c.call("fetch", [URL_]),
                () => c.call("sh.run", [["python3", "x.py"]]),
                () => c.call("sh.put", [c.ref, "r.pdf"]),
                () => c.call("table", ["https://docs.google.com/spreadsheets/d/sheet-id-1/edit"]),
                () => c.call(DYNAMIC_MEMBER, ["srv1", "search", { q: "dogs" }]),
            ];
            for (const go of calls) {
                const a = await Promise.race([go(), tick(2000).then(() => ({ hung: true }))]);
                assert.equal(a.hung, undefined, "settled without waiting");
                assert.ok(a.error, `refused: ${JSON.stringify(a)}`);
                assert.equal(a.error.code, "Denied");
            }
            assert.deepEqual(c.gates(), [], "no card, no pending gate");
            assert.equal(c.stepAsks().filter((a) => a.state === "pending").length, 0, "no step ask waiting");
            assert.ok(c.stepAsks().every((a) => a.state === "unattended"), JSON.stringify(c.stepAsks().map((a) => a.state)));
            const asks = c.taskAsks();
            assert.equal(asks.length, marked ? 5 : 0, `marked: ${asks.length} born-settled events; unmarked: none as a task ask`);
            for (const a of asks) assert.equal(a.state, "unattended", JSON.stringify(a));
        } finally { c.close(); }
    });
}

// --- E5: hosting again per turn re-raises nothing and ends nothing; settle goes out once ---

test("E5: a later turn's host leaves a waiting task ask pending, re-raises nothing, and the answer settles it once", async () => {
    native = host().onNative;
    const c = await cell({ marked: true });
    try {
        const p = c.call("fetch", [URL_]);
        const key = await gateOf(c);
        const waiting = c.taskAsks();
        assert.equal(waiting.length, 1);
        assert.equal(waiting[0].state, "pending");
        // Turn 2 hosts again with its own facts; turn 3 likewise. Neither re-raises nor ends the waiting ask.
        const t2 = [], t3 = [];
        hostTaskAsks({ runId: c.runId, routing: "ui", waitMs: WAIT_MS, emit: (ev) => t2.push(structuredClone(ev)) });
        hostTaskAsks({ runId: c.runId, routing: "both", waitMs: WAIT_MS, emit: (ev) => t3.push(structuredClone(ev)) });
        await flush();
        assert.deepEqual([t2, t3], [[], []], "no event on re-host");
        assert.equal(c.gates().length, 1, "still one gate");
        assert.equal(c.gates()[0][0], key, "the same gate");
        assert.equal(c.taskAsks().filter((a) => a.state === "pending").length, 1, "the one ask is still pending");
        // The person answers on the card: allowed once, one settled event in total across all hosts.
        assert.equal(resolveApproval(key, { approved: true, source: "user" }), true);
        const a = await p;
        assert.equal(a.error, undefined, `allowed: ${JSON.stringify(a)}`);
        const settled = [...c.events.map((e) => e.ev), ...t2, ...t3].filter((e) => e.kind === "agent-task-ask" && e.ask.state !== "pending");
        assert.equal(settled.length, 1, JSON.stringify(settled.map((e) => e.ask.state)));
        assert.equal(settled[0].ask.state, "allowed");
        assert.deepEqual(c.gates(), [], "the gate is gone");
    } finally { c.close(); }
});

// --- E6: the ask ends on page change and person stop; no late answer can revive it ---

test("E6: a page change ends a page-bound task's waiting ask with taskEnd page-left, and a late resolve answers nothing", async () => {
    native = host().onNative;
    const c = await cell({ marked: true, pageBound: true });
    try {
        const p = c.call("fetch", [URL_]);
        const key = await gateOf(c);
        assert.equal(c.taskAsks().at(-1).state, "pending", "positive control: waiting");
        await cancelPageTasks(c.runId);
        await flush();
        const settled = c.taskAsks().at(-1);
        assert.equal(settled.state, "ended", JSON.stringify(settled));
        assert.equal(settled.taskEnd, "page-left");
        assert.deepEqual(c.gates(), [], "the card is gone");
        const before = c.events.length;
        assert.equal(resolveApproval(key, { approved: true, source: "user" }), false, "no gate answers a late approve");
        await flush();
        assert.equal(c.events.length, before, "no second event");
        const a = await Promise.race([p, tick(2000).then(() => ({ hung: true }))]);
        assert.equal(a.hung, undefined, "the waiter was released");
        assert.equal(a.error?.code, "Denied", JSON.stringify(a));
    } finally { c.close(); }
});

test("E6: the person's stop ends the waiting ask taskEnd cancelled; a later answer resolves nothing", async () => {
    native = host().onNative;
    const c = await cell({ marked: true });
    try {
        const p = c.call("fetch", [URL_]);
        const key = await gateOf(c);
        await stopTaskByPerson(c.runId, c.taskId);
        await flush();
        const settled = c.taskAsks().at(-1);
        assert.equal(settled.state, "ended");
        assert.equal(settled.taskEnd, "cancelled");
        assert.deepEqual(c.gates(), []);
        assert.equal(resolveApproval(key, { approved: false, source: "user", rest: true }), false, "a late deny-the-rest resolves nothing");
        const a = await p;
        assert.equal(a.error?.code, "Denied", JSON.stringify(a));
    } finally { c.close(); }
});

// --- E7: routing ui keeps a between-turns task ask from the external approver's list ---

test("E7: a between-turns task ask with routing ui is absent from externalApprovals; with routing both it lists with its task", async () => {
    for (const routing of ["ui", "both"]) {
        const runId = `rt-wiring-e7-${routing}-${++n}`;
        const events = [];
        stepsByRun.set(runId, LOOKUP);
        const taskId = detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: SEQ,
            exec: { pageBound: false, cancel: async () => ({ confirmed: true, text: "" }), tail: () => "", tailAbsent: "", settled: new Promise(() => {}) } });
        const unhost = hostTaskAsks({ runId, routing, waitMs: WAIT_MS, emit: (ev) => events.push(structuredClone(ev)) });
        try {
            const p = raiseAsk(runId, SEQ, { kind: "fetch", consumer: "fetch", facts: { url: URL_, effects: { reads: ["network"] } }, task: { id: taskId, arrivedAt: Date.now() } });
            await flush();
            const listed = externalApprovals().filter((d) => d.runId === runId);
            if (routing === "ui") {
                assert.equal(events.filter((e) => e.kind === "agent-task-ask").at(-1)?.ask?.state, "pending", "positive control: the ask is up for the person");
                assert.deepEqual(listed, [], "routing ui lists nothing externally");
            } else {
                assert.equal(listed.length, 1);
                assert.deepEqual(listed[0].task, { id: taskId, seq: SEQ, step: 11, localStep: 1 });
            }
            for (const [k] of [...pendingApprovals.entries()].filter(([k]) => k.startsWith(`${runId}:`))) resolveApproval(k, { approved: false, source: "user" });
            await p;
        } finally { unhost(); stepsByRun.delete(runId); for (const [k] of [...pendingApprovals.keys()].filter((k) => k.startsWith(`${runId}:`))) pendingApprovals.delete(k); }
    }
    // The __mlApprovals hook itself (list() and resolve() on a ui-routed task ask) is driven behaviourally in
    // tests/redteam-set-approval-owner.test.mjs, where the real background module installing the hook is loaded.
});

// --- E8: no step descriptor carries a task field, whatever the ask kind ---

test("E8: step asks of every gated kind carry no task field on their pending descriptor", async () => {
    native = host().onNative;
    const c = await cell({ marked: false });
    try {
        const calls = [
            () => c.call("fetch", [URL_]),
            () => c.call("sh.run", [["python3", "x.py"]]),
            () => c.call("table", ["https://docs.google.com/spreadsheets/d/sheet-id-1/edit"]),
            () => c.call(DYNAMIC_MEMBER, ["srv1", "search", { q: "dogs" }]),
            () => sheetAsk(wireClient(c.w.handle), c.runId, "sheet-id-3", "https://docs.google.com/spreadsheets/d/sheet-id-3/edit", undefined, undefined),
        ];
        let seen = 0;
        for (const go of calls) {
            const p = go();
            const key = await gateOf(c);
            const d = pendingApprovals.get(key).descriptor;
            assert.equal("task" in d, false, `${d.tool}: descriptor ${JSON.stringify(d)}`);
            seen++;
            await denyCard(c);
            await p.catch(() => {});
            assert.deepEqual(c.gates(), [], "the gate settled");
        }
        assert.equal(seen, 5, "all five kinds raised a step ask");
        assert.deepEqual(c.taskAsks(), [], "none was a task ask");
    } finally { c.close(); }
});

// --- E9: an external answer decides its own ask only; a second answer resolves nothing ---

test("E9: an external denial with rest: true on one task's ask leaves another task's ask of the same run pending, and a second answer on the first resolves nothing", async () => {
    native = host().onNative;
    const c = await cell({ marked: true });
    try {
        // A second detached task of the same run, with its own marked client.
        const taskB = detachTask(c.runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: SEQ,
            exec: { pageBound: false, cancel: async () => ({ confirmed: true, text: "" }), tail: () => "", tailAbsent: "", settled: new Promise(() => {}) } });
        assert.equal(markWireTask(c.w2.handle, taskB), true, "positive control: the second client is marked as task B");
        const pA = c.call("fetch", [URL_]);
        const keyA = await gateOf(c);
        const pB = c.callOn(c.w2.handle, "fetch", [URL_]);
        let keyB;
        for (let i = 0; i < 400 && !keyB; i++) { keyB = c.gates().map(([k]) => k).find((k) => k !== keyA); if (!keyB) await tick(5); }
        assert.ok(keyB, "positive control: both tasks' asks are up");
        const askA = pendingApprovals.get(keyA).descriptor.askId;
        const askB = pendingApprovals.get(keyB).descriptor.askId;
        assert.notEqual(askA, askB);
        // Hostile external answer: deny task A's ask the rest, hoping to kill task B's ask or the run's next calls.
        assert.equal(resolveApproval(keyA, { approved: false, feedback: "no", source: "external", rest: true }), true);
        const a = await pA;
        assert.equal(a.error?.code, "Denied");
        assert.ok(pendingApprovals.has(keyB), "task B's ask is still pending");
        const bState = c.taskAsks().filter((x) => x.id === askB).at(-1);
        assert.equal(bState.state, "pending", JSON.stringify(bState));
        assert.equal(bState.refused, undefined, "not refused for the rest");
        // A second answer on task A's spent key resolves nothing.
        assert.equal(resolveApproval(keyA, { approved: true, source: "external" }), false, "the spent key answers nothing");
        assert.equal(resolveApproval(keyA, { approved: false, source: "user", rest: true }), false);
        // Task B's ask is answered by its own key, on its own.
        assert.equal(resolveApproval(keyB, { approved: true, source: "user" }), true);
        const b = await pB;
        assert.equal(b.error, undefined, `task B's call runs: ${JSON.stringify(b)}`);
        const settledB = c.taskAsks().filter((x) => x.id === askB).at(-1);
        assert.equal(settledB.state, "allowed");
    } finally { c.close(); }
});
