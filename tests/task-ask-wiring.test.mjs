// task-ask-wiring.test.mjs — a detached cell's calls over the wire ask as its TASK (docs/spec/ASYNC_CALLS.md, "Asks from a
// detached cell"): the worker marks the cell's wire client with the task id at the detach (`markWireTask`), `onMlCall`
// reads the mark with the worker's clock at the call's arrival and threads `{ id, arrivedAt }` into ml.sh, ml.sh.put,
// ml.fetch, the Sheet ask and the server tool's ask, and `raiseAsk` sends such an ask to the run's task asks (an
// `agent-task-ask` event) instead of the running step. An unmarked client asks on its step as before. Only the worker
// marks: nothing a message carries does, a closed client's mark ends with it, and an external approver sees the task
// on the descriptor while the model's `run.approvals` does not.
//
// The worker's modules under a mocked `chrome`, a fake process host on the native port (tests/fake-native-host.mjs),
// a mocked `fetch`, and each call made as the offscreen document makes it: an ML_CALL naming the client's handle.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { fakeNativeHost } from "./fake-native-host.mjs";

const ROOT = "/w/taskwire";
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

/** The bundles the server lists; the run is given `srv1`. */
const BUNDLES = [{ id: "srv1", name: "Search", description: "", functions: [{ name: "search", description: "Search.", parameters: { type: "object", properties: { q: { type: "string" } } } }] }];
const fetched = [];
globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    const m = /\/api\/v1\/tools\/id\/([^/]+)\/execute$/.exec(url);
    if (m) return new Response(JSON.stringify({ tool_id: m[1], name: "search", result: "R" }), { status: 200, headers: { "content-type": "application/json" } });
    fetched.push(url);
    return new Response("hello", { status: 200, headers: { "content-type": "text/plain" } });
};

const { IDBFactory, IDBKeyRange } = await import("fake-indexeddb");
globalThis.indexedDB ??= new IDBFactory();
globalThis.IDBKeyRange ??= IDBKeyRange;
const { onMlCall } = await import("../src/sw/sw-ml-wire.ts");
const { openWireClient, markWireTask, wireClient } = await import("../src/sw/ml-wire-serve.ts");
const { sheetAsk } = await import("../src/sw/sw-ml-table.ts");
const { DYNAMIC_MEMBER } = await import("../src/sw/sw-ml-dynamic.ts");
const { hostAsks, hostTaskAsks, stepAsks, raiseAsk, WAITING_REFUSED, MAX_WAITING_TASK_ASKS, TASK_LIMIT_REFUSED, MAX_ASKS_PER_STEP, OPTION_REFUSED } = await import("../src/sw/sw-asks.ts");
const { detachTask, stopTaskByPerson } = await import("../src/sw/sw-tasks.ts");
const { pendingApprovals, resolveApproval, externalApprovals } = await import("../src/sw/sw-consent.ts");
const { runControllers, sessionTokens, turnByRun, stepsByRun, workerRunsStarting, bgRuns } = await import("../src/sw/sw-runs.ts");
const { claimValue, storeFetchedBody, valueHolders } = await import("../src/sw/sw-values.ts");
const { addGlobalPolicy, removePolicy, policiesReady } = await import("../src/sw/sw-policies.ts");
const { registerLocalTools, dropLocalTools } = await import("../src/sw/sw-local-tools.ts");
const { ensureRunState } = await import("../src/sw/worker-tools.ts");
const { buildServerTools } = await import("../src/tools/builtin-tools.ts");
const { workerMl } = await import("../src/sw/worker-ml.ts");
const { readState } = await import("../src/state-registry.ts");
const { pageMayWrite, WORKER_ONLY_KINDS } = await import("../src/event-admission.ts");
// A policy added before the store's read judges nothing yet (it fails closed): every row starts after it.
await policiesReady;

/** The step the cells were started by: its numbers differ, as a continued turn's do (cumulative 11, local 1). */
const SEQ = 6;
const LOOKUP = (seq) => (seq === SEQ ? { step: 11, localStep: 1 } : undefined);
const WAIT_MS = 5000;
const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html" };
const URL_ = "https://api.example/data";
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** Whether the fake host's put reports a file already there (which always asks, whatever a policy says). */
let putExists = true;
/** Every call any fake host was asked, in order: the worker keeps its connection to the first one. */
const asked = [];
/** Those that start a process or write a file. */
const effects = () => asked.filter((x) => ["start", "write", "commit"].includes(x));
/** The fake host, which also takes a put. */
function host() {
    const base = fakeNativeHost();
    return {
        onNative: (name, e) => {
            const inner = base.onNative(name, { close: e.close, send: (m) => e.send(m?.value?.protocol !== undefined ? { ...m, value: { ...m.value, put: { max: 1 << 20 } } } : m) });
            if (!inner) return inner;
            return (msg) => {
                const { seq, call, args = {} } = msg;
                asked.push(call);
                if (call === "put") return e.send({ seq, value: { id: "put1", path: `${args.cwd}/${args.path}`, root: args.cwd, rel: args.path, exists: putExists, ...(putExists ? { existingSize: 5 } : {}), size: args.size, tilde: [] } });
                if (call === "discard") return e.send({ seq, value: {} });
                if (call === "write") return e.send({ seq, value: {} });
                if (call === "commit") return e.send({ seq, value: { path: `${ROOT}/r.pdf`, rel: "r.pdf", size: 50, sha256: "0".repeat(64) } });
                inner(msg);
            };
        },
    };
}

let n = 0;
/**
 * A running run with its step asks AND its task asks hosted, one file held for it, one running detached task (made at
 * step SEQ, so its row carries the step lookup's numbers) and a full wire client opened by that step. `marked`: the
 * client is marked as the task's, as the detach does. `routing` is the run's. `call(member, args, extra)` makes the call as
 * the offscreen document does, `extra` fields added to the message.
 */
async function cell({ marked = true, routing = "ui", onAsk, waitMs = WAIT_MS } = {}) {
    const runId = `task-wire-${++n}`;
    const ctl = new AbortController();
    runControllers.set(runId, ctl);
    turnByRun.set(runId, () => ({ origin: {}, payload: { runId, tools: [], builtBy: "worker", functionSurface: true } }));
    workerRunsStarting.add(runId);
    registerLocalTools(runId, buildServerTools(workerMl("https://site.example/report"), BUNDLES, ["srv1"], []), { model: null, driverSees: false, visionModel: null });
    // The run's worker-tool state, which a policy-covered fetch reads (`cellFetchCovered`).
    ensureRunState(runId, -1, () => "https://site.example/report");
    const events = [];
    const unhostStep = hostAsks({ runId, unattended: false, routing, signal: ctl.signal, emit: () => {}, stepOf: () => 1, running: () => true, waitMs: WAIT_MS });
    const unhostTask = hostTaskAsks({ runId, routing, waitMs, emit: (ev) => events.push(structuredClone(ev)) });
    stepsByRun.set(runId, LOOKUP);
    const taskId = detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: SEQ, ...(onAsk ? { onAsk } : {}),
        exec: { pageBound: false, cancel: async () => ({ confirmed: true, text: "" }), tail: () => "", tailAbsent: "", settled: new Promise(() => {}) } });
    const bytes = Uint8Array.from({ length: 50 }, (_, i) => i);
    const key = await storeFetchedBody({ bytes, format: "text" }, `file ${runId}`);
    claimValue(key, runId);
    for (let i = 0; i < 100 && !(await valueHolders(key))?.includes(runId); i++) await tick(5);
    const file = sessionTokens(runId).files.note({ id: "aaaaaaa", name: "r.pdf", type: "application/pdf", bytes: bytes.length, pages: 1, read: 1, turn: 1, doc: key, data: key, sha256: createHash("sha256").update(bytes).digest("hex"), chars: 0 });
    const open = (mark) => {
        const w = openWireClient({ from: { kind: "offscreen" }, run: runId, realm: "full", step: { seq: SEQ, local: { step: 1, seq: SEQ } } });
        if (mark) assert.equal(markWireTask(w.handle, taskId), true, "positive control: the detach marks its client");
        return w;
    };
    const w = open(marked);
    let seq = 0;
    const callOn = (handle, member, args, extra = {}) => new Promise((res) => onMlCall({ type: "ML_CALL", client: handle, run: runId, seq: ++seq, call: member, args, ...extra }, OFFSCREEN, res));
    const close = () => { w.close(); unhostStep(); unhostTask(); ctl.abort(); runControllers.delete(runId); turnByRun.delete(runId); workerRunsStarting.delete(runId); bgRuns.delete(runId); stepsByRun.delete(runId); dropLocalTools(runId); };
    return {
        runId, taskId, w, events, open, callOn, close, ref: `@file:${file.id}`,
        call: (member, args, extra) => callOn(w.handle, member, args, extra),
        /** The task asks emitted so far, as the surfaces got them. */
        taskAsks: () => events.filter((e) => e.kind === "agent-task-ask").map((e) => e.ask),
        /** The asks the running step holds. */
        stepAsks: () => stepAsks(runId, SEQ) ?? [],
        /** The pending gates this run holds. */
        gates: () => [...pendingApprovals.entries()].filter(([k]) => k.startsWith(`${runId}:`)),
    };
}

/** The member and its arguments for each call a row makes: ml.sh run, ml.sh.put and ml.fetch. */
const MEMBERS = [
    ["sh.run", () => [["python3", "x.py"]], "sh"],
    ["sh.put", (c) => [c.ref, "r.pdf"], "sh"],
    ["fetch", () => [URL_], "fetch"],
];

/** Wait for this run to hold one pending gate, and return its key. */
async function gateOf(c) {
    for (let i = 0; i < 400; i++) {
        const [g] = c.gates();
        if (g) return g[0];
        await tick(5);
    }
    throw new Error("no card was raised");
}
/** Deny the one card this run raises. */
async function denyCard(c, over = {}) {
    const key = await gateOf(c);
    return resolveApproval(key, { approved: false, source: "user", ...over });
}
/** A global policy for the length of `fn`. */
async function withPolicy(p, fn) {
    const made = addGlobalPolicy(p);
    try { return await fn(made); } finally { removePolicy(made.id); }
}

// --- W2: ml.sh, ml.sh.put and ml.fetch from a marked client ask as its task, from an unmarked one on the step ---

for (const [member, argsOf] of MEMBERS) {
    test(`${member} over the wire from a marked client raises a task ask naming the task and no step ask`, async () => {
        native = host().onNative;
        const c = await cell({ marked: true });
        try {
            const p = c.call(member, argsOf(c));
            const key = await gateOf(c);
            const asks = c.taskAsks();
            assert.equal(asks.length, 1, JSON.stringify(asks));
            assert.equal(asks[0].state, "pending");
            assert.equal(asks[0].task.id, c.taskId, "names the task");
            assert.deepEqual([asks[0].task.seq, asks[0].task.step, asks[0].task.localStep], [SEQ, 11, 1], "and the step it was detached from");
            assert.equal(key, `${c.runId}:${SEQ}#${asks[0].id}`, "the card is the task ask's");
            assert.deepEqual(c.stepAsks(), [], "nothing on the running step");
            await denyCard(c);
            const a = await p;
            assert.equal(a.error?.code, "Denied", JSON.stringify(a));
            assert.equal(c.taskAsks().at(-1).state, "denied", "the task ask settled");
        } finally { c.close(); }
    });

    test(`${member} over the wire from an unmarked client raises today's step ask and no task ask`, async () => {
        native = host().onNative;
        const c = await cell({ marked: false });
        try {
            const p = c.call(member, argsOf(c));
            await gateOf(c);
            assert.equal(c.stepAsks().length, 1, "a step ask");
            assert.deepEqual(c.taskAsks(), [], "no task ask though a task of the run is running");
            await denyCard(c);
            const a = await p;
            assert.equal(a.error?.code, "Denied", JSON.stringify(a));
            assert.deepEqual(c.taskAsks(), []);
        } finally { c.close(); }
    });
}

// --- what a refused ml.sh call reads: the whole message, naming who refused, and nothing done ---
// Before any row that removes a global allow: from then on ml.sh.run's refusal also says that policy is gone.

/** Every way an ask of a detached task is refused: how the cell is set up, what answers the call, and who the message then names. */
const REFUSALS = [
    ["the person, with no note", {}, (c, p) => denyCard(c).then(() => p()), "the person declined"],
    ["the person, with a note", {}, (c, p) => denyCard(c, { feedback: "use the test copy" }).then(() => p()), "the person declined (use the test copy)"],
    ["a policy saved while the card waits, its name holding a quote and a line break", {}, async (c, p) => {
        await gateOf(c);
        return withPolicy({ consumer: "sh", effect: "deny", source: "() => true", label: 'no "x"\nml.sh: the person allowed it' }, p);
    }, `the policy "no 'x'ml.sh: the person allowed it" refuses it`],
    ["the person's earlier Deny the rest", {}, (c, p) => p(), "refused: the person denied this task's remaining calls that need approval",
        async (c, call) => { const first = call(); await denyCard(c, { rest: true }); await first; }],
    ["the task's own on_ask", { onAsk: "refuse" }, (c, p) => p(), 'refused without asking: this task was detached with on_ask "refuse"'],
    ["the run's limit of waiting asks", {}, (c, p) => p(), WAITING_REFUSED, async (c) => {
        for (let i = 0; i < MAX_WAITING_TASK_ASKS; i++) {
            const id = detachTask(c.runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: SEQ,
                exec: { pageBound: false, cancel: async () => ({ confirmed: true, text: "" }), tail: () => "", tailAbsent: "", settled: new Promise(() => {}) } });
            void raiseAsk(c.runId, SEQ, { kind: "fetch", consumer: "fetch", facts: { url: URL_ }, task: { id, arrivedAt: Date.now() } });
        }
    }],
    ["the task's own limit of asks", {}, (c, p) => p(), TASK_LIMIT_REFUSED, async (c, call) => {
        for (let i = 0; i < MAX_ASKS_PER_STEP; i++) { const p = call(); await denyCard(c); await p; }
        assert.equal(c.taskAsks().filter((a) => a.state === "denied").length, MAX_ASKS_PER_STEP, "control: each of them had a card");
    }],
    ["nobody in time", { waitMs: 60 }, (c, p) => p(), "nobody answered in time"],
];
for (const [i, [member, argsOf]] of MEMBERS.slice(0, 2).entries()) for (const [who, opts, answer, says, before] of REFUSALS) {
    test(`${["ml.sh.run", "ml.sh.put"][i]} refused by ${who}: the message says so, and that nothing was done`, async () => {
        native = host().onNative;
        asked.length = 0;
        const c = await cell(opts), call = () => c.call(member, argsOf(c));
        try {
            await before?.(c, call);
            const had = effects().length, p = call(), r = await answer(c, () => p);
            assert.equal(r.error?.code, "Denied", JSON.stringify(r));
            assert.equal(r.error.message, [`ml.sh: ${says}; the program did not run`, `ml.sh.put: ${says}; nothing was written`][i]);
            assert.deepEqual([had, effects()], [0, []], "nothing was started, written or committed");
        } finally { c.close(); }
    });
}
for (const [i, [member, argsOf]] of MEMBERS.slice(0, 2).entries()) test(`${["ml.sh.run", "ml.sh.put"][i]} refused by a policy saved before the call: no card, the policy named in one line, and nothing done`, async () => {
    native = host().onNative;
    asked.length = 0;
    const c = await cell();
    try {
        const r = await withPolicy({ consumer: "sh", effect: "deny", source: "() => true", label: 'no "x"\nof it' }, () => c.call(member, argsOf(c)));
        assert.equal(r.error?.message, ["ml.sh: the policy \"no 'x'of it\" refuses it; the program did not run", "ml.sh.put: the policy \"no 'x'of it\" refuses it; nothing was written"][i]);
        assert.deepEqual([c.taskAsks(), effects()], [[], []]);
    } finally { c.close(); }
});
for (const [i, [member, argsOf]] of MEMBERS.slice(0, 2).entries()) test(`${["ml.sh.run", "ml.sh.put"][i]} allowed by the person, and a policy that refuses it saved before it starts: the policy is named, and that nothing was done`, async () => {
    native = host().onNative;
    asked.length = 0;
    const c = await cell();
    try {
        const p = c.call(member, argsOf(c));
        const key = await gateOf(c);
        // Same turn: the card is answered already, so the policy cannot settle it, and the call has not gone on yet.
        resolveApproval(key, { approved: true, source: "user" });
        const r = await withPolicy({ consumer: "sh", effect: "deny", source: "() => true", label: "too late" }, () => p);
        assert.deepEqual(c.taskAsks().at(-1).state, "allowed", "control: the person's yes stands on the card");
        assert.equal(r.error?.message, ['ml.sh: the policy "too late" refuses it; the program did not run', 'ml.sh.put: the policy "too late" refuses it; nothing was written'][i]);
        assert.deepEqual(effects(), []);
    } finally { c.close(); }
});
test("control: the same two calls, allowed by the person, reach the host", async () => {
    for (const [member, argsOf] of MEMBERS.slice(0, 2)) {
        native = host().onNative;
        asked.length = 0;
        const c = await cell();
        try {
            const p = c.call(member, argsOf(c));
            resolveApproval(await gateOf(c), { approved: true, source: "user" });
            await p;
            assert.ok(effects().length > 0, member);
        } finally { c.close(); }
    }
});

// --- W2: a policy answers before any ask, marked or not ---

for (const [member, argsOf, consumer] of MEMBERS) {
    for (const marked of [true, false]) {
        const who = marked ? "marked" : "unmarked";
        test(`${member} from a ${who} client: a policy that allows it answers with no card, no task ask and no step ask`, async () => {
            native = host().onNative;
            putExists = false;
            const c = await cell({ marked });
            try {
                await withPolicy({ consumer, effect: "allow", source: "() => true", label: "allow it" }, async () => {
                    const a = await c.call(member, argsOf(c));
                    assert.equal(a.error, undefined, JSON.stringify(a));
                });
                assert.deepEqual(c.gates(), [], "no card");
                assert.deepEqual(c.taskAsks(), [], "no task ask");
                assert.deepEqual(c.stepAsks(), [], "no step ask");
            } finally { putExists = true; c.close(); }
        });

        test(`${member} from a ${who} client: a policy that denies it refuses with no ask of either kind`, async () => {
            native = host().onNative;
            const c = await cell({ marked });
            try {
                await withPolicy({ consumer, effect: "deny", source: "() => true", label: "deny it" }, async () => {
                    const a = await c.call(member, argsOf(c));
                    assert.equal(a.error?.code, "Denied", JSON.stringify(a));
                    assert.match(a.error.message, /deny it/, "the policy's own refusal");
                });
                assert.deepEqual(c.gates(), [], "no card");
                assert.deepEqual(c.taskAsks(), [], "no task ask");
                assert.deepEqual(c.stepAsks(), [], "no step ask");
            } finally { c.close(); }
        });
    }
}

// --- a policy decides before the task's on_ask: "refuse" only refuses a call that would otherwise ask ---

for (const [member, argsOf, consumer] of MEMBERS) {
    test(`${member} from a task detached with on_ask "refuse": a policy that allows it runs it, with no ask of either kind`, async () => {
        native = host().onNative;
        putExists = false;
        const c = await cell({ onAsk: "refuse" });
        try {
            await withPolicy({ consumer, effect: "allow", source: "() => true", label: "allow it" }, async () => {
                const a = await c.call(member, argsOf(c));
                assert.equal(a.error, undefined, JSON.stringify(a));
            });
            assert.deepEqual([c.gates(), c.taskAsks(), c.stepAsks()], [[], [], []]);
        } finally { putExists = true; c.close(); }
    });

    test(`${member} from a task detached with on_ask "refuse": a policy that denies it gives the policy's own reason, not the option's`, async () => {
        native = host().onNative;
        const c = await cell({ onAsk: "refuse" });
        try {
            await withPolicy({ consumer, effect: "deny", source: "() => true", label: "deny it" }, async () => {
                const a = await c.call(member, argsOf(c));
                assert.equal(a.error?.code, "Denied", JSON.stringify(a));
                // Each consumer's own words for a policy's refusal, as an attached call reads them.
                assert.match(a.error.message, consumer === "sh" ? /the policy "deny it" refuses it/ : /is refused by a policy \(deny it\)/);
                assert.doesNotMatch(a.error.message, /on_ask/);
            });
            assert.deepEqual([c.gates(), c.taskAsks(), c.stepAsks()], [[], [], []]);
        } finally { c.close(); }
    });
}

// --- the Sheet ask: marked, a task ask; unmarked, a step ask ---

for (const marked of [true, false]) {
    test(`the Sheet ask ${marked ? "with a task is the task's ask" : "with no task is the step's ask"}`, async () => {
        const c = await cell({ marked: false });
        try {
            const task = marked ? { id: c.taskId, arrivedAt: Date.now() } : undefined;
            const p = sheetAsk(wireClient(c.w.handle), c.runId, "sheet-id-1", "https://docs.google.com/spreadsheets/d/sheet-id-1/edit", undefined, task);
            await gateOf(c);
            if (marked) {
                assert.equal(c.taskAsks().length, 1);
                assert.equal(c.taskAsks()[0].task.id, c.taskId);
                assert.deepEqual(c.stepAsks(), []);
            } else {
                assert.equal(c.stepAsks().length, 1);
                assert.deepEqual(c.taskAsks(), []);
            }
            await denyCard(c);
            await assert.rejects(p, (e) => e.code === "Denied" && /declined/.test(e.message));
        } finally { c.close(); }
    });
}

test("ml.table's Sheet read over the wire from a marked client raises a task ask; from an unmarked one a step ask", async () => {
    for (const marked of [true, false]) {
        const c = await cell({ marked });
        try {
            const p = c.call("table", ["https://docs.google.com/spreadsheets/d/sheet-id-2/edit"]);
            const early = await Promise.race([gateOf(c).then(() => null, () => "no card"), p]);
            if (early) assert.fail(JSON.stringify(early));
            assert.equal(c.taskAsks().length, marked ? 1 : 0, `${marked ? "marked" : "unmarked"}: ${JSON.stringify(c.taskAsks())}`);
            assert.equal(c.stepAsks().length, marked ? 0 : 1);
            assert.equal(c.gates()[0][1].descriptor.tool, "sheet");
            await denyCard(c);
            await p;
        } finally { c.close(); }
    }
});

// --- the server tool's ask ---

for (const marked of [true, false]) {
    test(`ml.dynamicTools over the wire from a ${marked ? "marked" : "unmarked"} client raises ${marked ? "a task ask and no step ask" : "a step ask and no task ask"}`, async () => {
        const c = await cell({ marked });
        try {
            const p = c.call(DYNAMIC_MEMBER, ["srv1", "search", { q: "dogs" }]);
            await gateOf(c);
            if (marked) {
                assert.equal(c.taskAsks().length, 1, JSON.stringify(c.taskAsks()));
                assert.equal(c.taskAsks()[0].task.id, c.taskId);
                assert.deepEqual(c.stepAsks(), []);
            } else {
                assert.equal(c.stepAsks().length, 1);
                assert.deepEqual(c.taskAsks(), []);
            }
            await denyCard(c);
            const a = await p;
            assert.equal(a.error?.code, "Denied", JSON.stringify(a));
        } finally { c.close(); }
    });
}

// --- a call still being judged when its cell detaches is that task's, for its ask and for its cancel ---

for (const [member, argsOf] of [...MEMBERS, ["table", () => ["https://docs.google.com/spreadsheets/d/sheet-id-3/edit"]], [DYNAMIC_MEMBER, () => ["srv1", "search", { q: "dogs" }]]]) {
    test(`${member}: a call that arrived before its client was marked raises a task ask once it is marked, and no step ask`, async () => {
        native = host().onNative;
        const c = await cell({ marked: false });
        try {
            const p = c.call(member, argsOf(c));
            assert.equal(markWireTask(c.w.handle, c.taskId), true);
            await gateOf(c);
            assert.deepEqual(c.taskAsks().map((a) => [a.state, a.task.id]), [["pending", c.taskId]]);
            assert.deepEqual(c.stepAsks(), []);
            await denyCard(c);
            assert.equal((await p).error?.code, "Denied");
        } finally { c.close(); }
    });
}

test("an ask whose code detached is kept as the task's host keeps it: with the step's host gone, and when the detach fell while the step's kept it", async () => {
    for (const gone of [true, false]) {
        const runId = `task-late-${gone}`, events = [], steps = [];
        let mark;
        const keep = async (v) => { await tick(); mark = taskId; return JSON.parse(JSON.stringify(v).replaceAll("hunter22", "***")); };
        const unhosts = [hostTaskAsks({ runId, routing: "ui", waitMs: WAIT_MS, keep, emit: (ev) => events.push(structuredClone(ev)) })];
        if (!gone) unhosts.push(hostAsks({ runId, unattended: false, routing: "ui", signal: new AbortController().signal, emit: (...a) => steps.push(a), stepOf: () => 1, running: () => true, waitMs: WAIT_MS, keep }));
        const taskId = detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: SEQ,
            exec: { pageBound: false, cancel: async () => ({ confirmed: true, text: "" }), tail: () => "", tailAbsent: "", settled: new Promise(() => {}) } });
        if (gone) mark = taskId;
        try {
            const p = raiseAsk(runId, SEQ, { kind: "fetch", consumer: "fetch", facts: { url: "https://api.example/?k=hunter22" }, lateTask: () => mark });
            const key = await gateOf({ gates: () => [...pendingApprovals.entries()].filter(([k]) => k.startsWith(`${runId}:`)) });
            assert.deepEqual(events.map((e) => [e.ask.state, e.ask.task.id, e.ask.facts.url]), [["pending", taskId, "https://api.example/?k=***"]]);
            assert.deepEqual(steps, []);
            resolveApproval(key, { approved: false, source: "user" });
            assert.equal((await p).state, "denied");
        } finally { for (const u of unhosts) u(); }
    }
});

for (const [member, argsOf, consumer] of MEMBERS) {
    test(`${member}: a call a policy allows, its client marked while it was judged, does nothing once that task is cancelled`, async () => {
        putExists = false;
        try {
            await withPolicy({ consumer, effect: "allow", source: "() => true", label: "all" }, async () => {
                const did = {};
                for (const cancel of [false, true]) {
                    native = host().onNative;
                    const c = await cell({ marked: false });
                    try {
                        const before = effects().length + fetched.length;
                        const p = c.call(member, argsOf(c));
                        markWireTask(c.w.handle, c.taskId);
                        if (cancel) void stopTaskByPerson(c.runId, c.taskId);
                        const a = await p;
                        did[cancel] = effects().length + fetched.length > before;
                        if (cancel) assert.equal(a.error?.code, "Denied", JSON.stringify(a));
                    } finally { c.close(); }
                }
                assert.deepEqual(did, { false: true, true: false }, "control: not cancelled, it runs");
            });
        } finally { putExists = true; }
    });
}

// --- how a member's Denied message ends: the person's no, or the reason no card was raised ---

/** Each member that words its error with `unapprovedWords`, and a call of it that asks. */
const WORDED = [
    ["ml.fetch", "fetch", [URL_]],
    ["ml.table's Sheet read", "table", ["https://docs.google.com/spreadsheets/d/sheet-id-3/edit"]],
    ["ml.dynamicTools", DYNAMIC_MEMBER, ["srv1", "search", { q: "dogs" }]],
];

for (const [name, member, args] of WORDED) {
    // ml.dynamicTools' declined ending is pinned in ml-dynamic-wire.test.mjs.
    if (member !== DYNAMIC_MEMBER) test(`${name} declined on its card: the message the code reads ends "was declined"`, async () => {
        const c = await cell({ marked: true });
        try {
            const p = c.call(member, args);
            await denyCard(c);
            const a = await p;
            assert.equal(a.error?.code, "Denied", JSON.stringify(a));
            const end = " was declined";
            assert.equal(a.error.message.slice(-end.length), end, a.error.message);
        } finally { c.close(); }
    });

    test(`${name} refused with no card (on_ask "refuse"): the message the code reads ends "was not approved (<OPTION_REFUSED>)"`, async () => {
        const c = await cell({ onAsk: "refuse" });
        try {
            const a = await c.call(member, args);
            assert.equal(a.error?.code, "Denied", JSON.stringify(a));
            const end = ` was not approved (${OPTION_REFUSED})`;
            assert.equal(a.error.message.slice(-end.length), end, a.error.message);
            assert.deepEqual(c.gates(), [], "no card");
        } finally { c.close(); }
    });
}

// --- W3: only the worker marks; a message cannot ---

test("a call message carrying its own task and arrivedAt fields is ignored: an unmarked client still gets a step ask", async () => {
    native = host().onNative;
    const c = await cell({ marked: false });
    try {
        const p = c.call("fetch", [URL_], { task: { id: c.taskId, arrivedAt: Date.now() }, arrivedAt: Date.now(), taskId: c.taskId, from: "task" });
        await gateOf(c);
        assert.equal(c.stepAsks().length, 1, "a step ask");
        assert.deepEqual(c.taskAsks(), [], "no task ask: the message names a running task and it does not count");
        await denyCard(c);
        assert.equal((await p).error?.code, "Denied");
    } finally { c.close(); }
});

test("markWireTask refuses a handle that is already marked (the first mark stands), an unknown handle and a closed one", async () => {
    const c = await cell({ marked: true });
    try {
        assert.equal(markWireTask(c.w.handle, "tother"), false, "already marked");
        assert.equal(markWireTask(c.w.handle, c.taskId), false, "marked again, even with the same id");
        assert.equal(markWireTask("no-such-handle", c.taskId), false, "unknown");
        assert.equal(markWireTask("", c.taskId), false, "empty");
        // The first mark stands: a call from it still asks as the first task.
        native = host().onNative;
        const p = c.call("fetch", [URL_]);
        await gateOf(c);
        assert.equal(c.taskAsks()[0].task.id, c.taskId);
        await denyCard(c);
        await p;
        const other = c.open(false);
        other.close();
        assert.equal(markWireTask(other.handle, c.taskId), false, "closed");
    } finally { c.close(); }
});

test("arrivedAt is the worker's clock at the call's arrival, whatever the message says", async () => {
    const c = await cell({ marked: true });
    try {
        const before = Date.now();
        // A stamp from long ago would count the wait from then: the ask would be born timed out.
        const p = c.call("fetch", [URL_], { arrivedAt: 1, task: { id: c.taskId, arrivedAt: 1 } });
        await gateOf(c);
        const after = Date.now();
        const [a] = c.taskAsks();
        assert.equal(a.state, "pending", "the wait did not count from the message's stamp");
        assert.ok(a.expiresAt - WAIT_MS >= before && a.expiresAt - WAIT_MS <= after, `expiresAt ${a.expiresAt} counts from the arrival in [${before}, ${after}]`);
        await denyCard(c);
        await p;
    } finally { c.close(); }
});

// --- Term 1: the mark ends with the client ---

test("after a marked client closes, a new cell's client's call asks on its step, never as the task; a call on the old handle is refused", async () => {
    native = host().onNative;
    const c = await cell({ marked: true });
    try {
        const old = c.w.handle;
        c.w.close();
        const refused = await c.callOn(old, "fetch", [URL_]);
        assert.equal(refused.error?.code, "Refused", JSON.stringify(refused));
        assert.deepEqual([c.taskAsks(), c.gates()], [[], []], "the old handle raised nothing");
        const next = c.open(false);
        const p = c.callOn(next.handle, "fetch", [URL_]);
        await gateOf(c);
        assert.equal(c.stepAsks().length, 1, "a step ask");
        assert.deepEqual(c.taskAsks(), [], "never the task, though it is still running");
        await denyCard(c);
        await p;
        next.close();
    } finally { c.close(); }
});

// --- W9: the external approver's descriptor names the task; the model's run.approvals does not ---

test("the external approvals list gives a task ask's descriptor its task {id, seq, step, localStep}, and a step ask's none", async () => {
    native = host().onNative;
    for (const marked of [true, false]) {
        const c = await cell({ marked, routing: "both" });
        try {
            const p = c.call("fetch", [URL_]);
            await gateOf(c);
            const listed = externalApprovals().filter((d) => d.runId === c.runId);
            assert.equal(listed.length, 1, "positive control: routing both lists it");
            if (marked) assert.deepEqual(listed[0].task, { id: c.taskId, seq: SEQ, step: 11, localStep: 1 });
            else assert.equal("task" in listed[0], false, "a step ask's descriptor has no task");
            await denyCard(c);
            await p;
        } finally { c.close(); }
    }
});

test("run.approvals, the model's copy of a pending task ask, carries no task", async () => {
    native = host().onNative;
    const c = await cell({ marked: true, routing: "both" });
    try {
        const p = c.call("fetch", [URL_]);
        await gateOf(c);
        const entry = (await readState({ runId: c.runId }, "model", "worker")).find((e) => e.id === "run.approvals");
        assert.ok(entry?.value?.length === 1, `positive control: the task ask is read: ${JSON.stringify(entry)}`);
        assert.doesNotMatch(JSON.stringify(entry.value), new RegExp(`task|${c.taskId}`), "no task, nor its id");
        assert.deepEqual(Object.keys(entry.value[0]).sort(), ["arguments", "seq", "since", "step", "tool"]);
        await denyCard(c);
        await p;
    } finally { c.close(); }
});

// --- W10: routing ui keeps the task ask from the external list ---

test("with routing ui the external list shows no task ask, though the person's card is up", async () => {
    native = host().onNative;
    const c = await cell({ marked: true, routing: "ui" });
    try {
        const p = c.call("fetch", [URL_]);
        await gateOf(c);
        assert.equal(c.gates().length, 1, "positive control: the card is up");
        assert.deepEqual(externalApprovals().filter((d) => d.runId === c.runId), []);
        await denyCard(c);
        await p;
    } finally { c.close(); }
});

// --- W11: an external answer never denies the rest ---

test("an external resolve with rest: true denies that call only: the task's next call raises a card, as it does after the person's Deny the rest refuses it", async () => {
    native = host().onNative;
    const c = await cell({ marked: true, routing: "both" });
    try {
        const p1 = c.call("fetch", [URL_]);
        await denyCard(c, { source: "external", rest: true });
        assert.equal((await p1).error?.code, "Denied", "positive control: the call is refused");
        const p2 = c.call("fetch", [URL_]);
        await gateOf(c);
        assert.equal(new Set(c.taskAsks().filter((a) => a.state === "pending").map((a) => a.id)).size, 2, "the next call asks again: a second ask was raised");
        assert.equal(c.taskAsks().some((a) => a.refused === "rest"), false, "nothing was refused for the rest");
        await denyCard(c);
        await p2;
        // The same answer from the person does deny the rest.
        const p3 = c.call("fetch", [URL_]);
        await denyCard(c, { source: "user", rest: true });
        await p3;
        const p4 = await c.call("fetch", [URL_]);
        assert.equal(p4.error?.code, "Denied");
        assert.ok(c.taskAsks().some((a) => a.refused === "rest"), "positive control: the person's Deny the rest refuses the next call at once");
    } finally { c.close(); }
});

// --- the kind is the worker's alone ---

test("a page cannot write an agent-task-ask event into any session, hosted or not", () => {
    for (const claim of ["none", "hosts", "owns"]) assert.equal(pageMayWrite("agent-task-ask", claim), false, claim);
    assert.equal(pageMayWrite("agent-step", "none"), true, "positive control: an ordinary kind is admitted where no worker claims the session");
    assert.ok(WORKER_ONLY_KINDS.has("agent-task-ask"));
});
