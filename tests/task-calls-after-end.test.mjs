// task-calls-after-end.test.mjs — a call from a detached task whose row is not `running`, or whose end is decided, is
// refused on every path, a policy's allow included, with `TASK_NOT_RUNNING`, and reaches no network and no host
// (docs/spec/ASYNC_CALLS.md). Where each check sits: the wire (`onMlCall`) where a python cell's call arrives; the isolated
// exec's served-call guard; and, just before the effect, ml.sh's process start and version probe, ml.sh.put's writes and
// commit, and ml.fetch's request.
//
// Every refusal row runs under a policy that ALLOWS the call, so no card is involved: the only thing that can refuse it is
// the task's state. Part one is the worker's modules under a mocked `chrome` with a fake process host and a mocked `fetch`,
// each call made as the offscreen document makes it (an ML_CALL naming the client's handle). Part two is the built worker
// in node:vm with a REAL isolated exec (the debugger holds its evaluate, so it detaches), its calls posted as the world's
// own binding posts them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fakeNativeHost } from "./fake-native-host.mjs";

const ROOT = "/w/taskend";
const SYNC = { shellEnabled: true, shellRoots: [ROOT], chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", functionSurface: true };
const LOCAL = {};
/** What the session storage holds for a key a row sets (a task table as an earlier worker wrote it): read back by `hydrateTasks`. */
const STORED = {};
let native = null;
/** When set, the next read of the synced settings waits for it (the wire reads them between a call's arrival and its serving). */
let syncGate = null;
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
        sync: { get: async (d) => { const g = syncGate; syncGate = null; if (g) await g; return { ...(d ?? {}), ...SYNC }; }, set: async () => {} },
        session: { get: async (k) => Object.fromEntries([k].flat().filter((x) => x in STORED).map((x) => [x, structuredClone(STORED[x])])), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
};

/** The URLs that reached the network. */
const fetched = [];
globalThis.fetch = async (input) => {
    fetched.push(typeof input === "string" ? input : input.url);
    return new Response("hello", { status: 200, headers: { "content-type": "text/plain" } });
};

const { IDBFactory, IDBKeyRange } = await import("fake-indexeddb");
globalThis.indexedDB ??= new IDBFactory();
globalThis.IDBKeyRange ??= IDBKeyRange;
const { onMlCall } = await import("../src/sw/sw-ml-wire.ts");
const { openWireClient, markWireTask } = await import("../src/sw/ml-wire-serve.ts");
const { hostAsks, hostTaskAsks } = await import("../src/sw/sw-asks.ts");
const { detachTask, dropAllTaskMemory, hydrateTasks, stopTaskByPerson, taskAction, taskRowsOf, TASK_NOT_RUNNING } = await import("../src/sw/sw-tasks.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
const { runControllers, sessionTokens, turnByRun, stepsByRun, workerRunsStarting, bgRuns } = await import("../src/sw/sw-runs.ts");
const { claimValue, storeFetchedBody, valueHolders } = await import("../src/sw/sw-values.ts");
const { addGlobalPolicy, removePolicy, policiesReady } = await import("../src/sw/sw-policies.ts");
const { registerLocalTools, dropLocalTools } = await import("../src/sw/sw-local-tools.ts");
const { ensureRunState } = await import("../src/sw/worker-tools.ts");
const { buildServerTools } = await import("../src/tools/builtin-tools.ts");
const { workerMl } = await import("../src/sw/worker-ml.ts");
// A policy added before the store's read judges nothing yet (it fails closed): every row starts after it.
await policiesReady;

const SEQ = 6;
const WAIT_MS = 5000;
const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html" };
const URL_ = "https://api.example/data";
const ENDED = "was not approved (the run is not running here)";
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 5000) => { const t0 = Date.now(); while (!(await f())) { if (Date.now() - t0 > ms) throw new Error("timed out waiting"); await tick(5); } return true; };
/** A wait of at most `n` turns of the event loop, which throws with `why`. */
const bounded = (p, why, n = 2000) => Promise.race([p, (async () => { for (let i = 0; i < n; i++) await tick(1); throw new Error(why); })()]);

/** Whether the fake host's put reports a file already there (which always asks, whatever a policy says). */
let putExists = false;
/**
 * The fake process host, which also takes a put, recording every call it is sent. `hold` names calls whose answer waits for
 * `release(call)`: the host's side of a call the worker is in the middle of.
 */
function host() {
    const base = fakeNativeHost();
    const held = new Map();
    const holding = new Map();   // call name -> which occurrence (1-based, counted from the last reset) is held
    const seen = new Map();
    const calls = [];
    return {
        /** Forget what the host was sent and what it holds, between rows (the worker keeps one connection to it). */
        reset: () => { calls.length = 0; held.clear(); holding.clear(); seen.clear(); },
        count: (name) => calls.filter((c) => c.call === name).length,
        hold: (name, nth = 1) => holding.set(name, nth),
        /** Let the held answer of `name` go (waiting until the worker has sent it). */
        release: async (name) => { await until(() => held.has(name)); const go = held.get(name); held.delete(name); go(); },
        sent: (name) => held.has(name),
        onNative: (name, e) => {
            const inner = base.onNative(name, { close: e.close, send: (m) => e.send(m?.value?.protocol !== undefined ? { ...m, value: { ...m.value, put: { max: 1 << 20 } } } : m) });
            if (!inner) return inner;
            return (msg) => {
                calls.push(msg);
                const run = () => {
                    const { seq, call, args = {} } = msg;
                    if (call === "put") return e.send({ seq, value: { id: "put1", path: `${args.cwd}/${args.path}`, root: args.cwd, rel: args.path, exists: putExists, ...(putExists ? { existingSize: 5 } : {}), size: args.size, tilde: [] } });
                    if (call === "discard") return e.send({ seq, value: {} });
                    if (call === "write") return e.send({ seq, value: {} });
                    if (call === "commit") return e.send({ seq, value: { path: `${ROOT}/r.pdf`, rel: "r.pdf", size: 50, sha256: "0".repeat(64) } });
                    inner(msg);
                };
                seen.set(msg.call, (seen.get(msg.call) ?? 0) + 1);
                if (holding.get(msg.call) === seen.get(msg.call)) { held.set(msg.call, run); return; }
                run();
            };
        },
    };
}

let n = 0;
/**
 * A running run with one file held for it and one detached task (made at step SEQ), whose wire client is marked as the
 * task's, as a python cell's is at its detach. `cancel` is the task's executor cancel (default: answers at once);
 * `settled` is what ends it on its own.
 */
async function cell({ cancel = async () => ({ confirmed: true, text: "" }), settled = new Promise(() => {}) } = {}) {
    const runId = `task-end-${++n}`;
    const ctl = new AbortController();
    runControllers.set(runId, ctl);
    turnByRun.set(runId, () => ({ origin: {}, payload: { runId, tools: [], builtBy: "worker", functionSurface: true } }));
    workerRunsStarting.add(runId);
    registerLocalTools(runId, buildServerTools(workerMl("https://site.example/report"), [], [], []), { model: null, driverSees: false, visionModel: null });
    ensureRunState(runId, -1, () => "https://site.example/report");
    const unhostStep = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, emit: () => {}, stepOf: () => 1, running: () => true, waitMs: WAIT_MS });
    const unhostTask = hostTaskAsks({ runId, routing: "ui", waitMs: WAIT_MS, emit: () => {} });
    stepsByRun.set(runId, (seq) => (seq === SEQ ? { step: 11, localStep: 1 } : undefined));
    const taskId = detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: SEQ,
        exec: { pageBound: false, cancel, tail: () => "", tailAbsent: "", settled } });
    const bytes = Uint8Array.from({ length: 50 }, (_, i) => i);
    const key = await storeFetchedBody({ bytes, format: "text" }, `file ${runId}`);
    claimValue(key, runId);
    await until(async () => (await valueHolders(key))?.includes(runId));
    const file = sessionTokens(runId).files.note({ id: "aaaaaaa", name: "r.pdf", type: "application/pdf", bytes: bytes.length, pages: 1, read: 1, turn: 1, doc: key, data: key, sha256: createHash("sha256").update(bytes).digest("hex"), chars: 0 });
    const w = openWireClient({ from: { kind: "offscreen" }, run: runId, realm: "full", step: { seq: SEQ, local: { step: 1, seq: SEQ } } });
    assert.equal(markWireTask(w.handle, taskId), true, "positive control: the detach marks its client");
    let seq = 0;
    const close = () => { w.close(); unhostStep(); unhostTask(); ctl.abort(); runControllers.delete(runId); turnByRun.delete(runId); workerRunsStarting.delete(runId); bgRuns.delete(runId); stepsByRun.delete(runId); dropLocalTools(runId); };
    return {
        runId, taskId, close, ref: `@file:${file.id}`,
        call: (member, args) => new Promise((res) => onMlCall({ type: "ML_CALL", client: w.handle, run: runId, seq: ++seq, call: member, args }, OFFSCREEN, res)),
        status: () => taskRowsOf(runId).find((t) => t.id === taskId)?.status,
    };
}

/** A cancel the executor has not answered yet: `answer()` lets it. */
function heldCancel() {
    let answer;
    const p = new Promise((r) => { answer = () => r({ confirmed: true, text: "" }); });
    return { cancel: () => p, answer };
}

/** The member and its arguments for each call a row makes: ml.sh run, ml.sh.put and ml.fetch. */
const MEMBERS = [
    ["sh.run", () => [["python3", "x.py"]], "sh"],
    ["sh.put", (c) => [c.ref, "r.pdf"], "sh"],
    ["fetch", () => [URL_], "fetch"],
];
/** What a refused call must not have done: no request, and no process, write or commit on the host. */
function assertNoEffect(h, why) {
    assert.deepEqual(fetched, [], `${why}: no request reached the network`);
    for (const name of ["start", "write", "commit"]) assert.equal(h.count(name), 0, `${why}: the host was sent no ${name}`);
}
/** A global allow policy for the length of `fn`: the call is judged free, so no card is raised. */
async function allowing(fn) {
    const made = [addGlobalPolicy({ consumer: "sh", effect: "allow", source: "() => true", label: "allow sh" }), addGlobalPolicy({ consumer: "fetch", effect: "allow", source: "() => true", label: "allow fetch" })];
    try { return await fn(); } finally { for (const m of made) removePolicy(m.id); }
}
/** The one host every row talks to: the worker keeps its connection to it from the first call on. */
const shared = host();
native = shared.onNative;
/** One row: a fresh cell, allow policies, and `body(c, h)`; everything is torn down after it. */
async function row(opts, body) {
    const h = shared;
    h.reset();
    fetched.length = 0;
    const c = await cell(opts);
    try { await allowing(() => body(c, h)); } finally { putExists = false; c.close(); }
}
/** The refusal's whole text, as the call's own path words it: the card path's form, `<what> was not approved (the run is not running here)`. */
const refusedExactly = (a, message, what) => {
    assert.equal(a.error?.code, "Denied", `${what}: ${JSON.stringify(a)}`);
    assert.equal(a.error.message, message, what);
};
const refusedAsEnded = (a, what) => {
    assert.equal(a.error?.code, "Denied", `${what}: ${JSON.stringify(a)}`);
    assert.ok(a.error.message.includes(TASK_NOT_RUNNING), `${what}: ${JSON.stringify(a)}`);
};

// --- control: the same policy-allowed call from a running task is served ---

for (const [member, argsOf] of MEMBERS) {
    test(`a policy-allowed ${member} from a task that is running is served`, async () => {
        await row({}, async (c, h) => {
            const a = await c.call(member, argsOf(c));
            assert.equal(a.error, undefined, JSON.stringify(a));
            if (member === "fetch") assert.deepEqual(fetched, [URL_], "the request was made");
            if (member === "sh.run") assert.equal(h.count("start"), 1, "the process was started");
            if (member === "sh.put") assert.equal(h.count("commit"), 1, "the file was committed");
        });
    });
}

// --- a task the person stopped, the model cancelled, or that ended: its later calls are refused at the wire ---

for (const [member, argsOf] of MEMBERS) {
    test(`a policy-allowed ${member} from a task the person stopped is refused and reaches no network and no host`, async () => {
        const hc = heldCancel();
        await row({ cancel: hc.cancel }, async (c, h) => {
            void stopTaskByPerson(c.runId, c.taskId);
            await until(() => taskRowsOf(c.runId).length > 0 && c.status() !== undefined);
            await tick(20);
            refusedAsEnded(await c.call(member, argsOf(c)), member);
            assertNoEffect(h, member);
            hc.answer();
        });
    });

    test(`a policy-allowed ${member} from a task the model cancelled is refused while the executor's cancel has not answered`, async () => {
        const hc = heldCancel();
        await row({ cancel: hc.cancel }, async (c, h) => {
            let answered = false;
            void taskAction(c.runId, { op: "cancel", id: c.taskId }).then(() => { answered = true; });
            await tick(50);
            assert.equal(answered, false, "positive control: the executor's cancel is still open");
            assert.equal(c.status(), "running", "positive control: the row still reads running");
            refusedAsEnded(await c.call(member, argsOf(c)), member);
            assertNoEffect(h, member);
            hc.answer();
        });
    });

    test(`a policy-allowed ${member} from a task that ended on its own is refused and reaches no network and no host`, async () => {
        let end;
        const settled = new Promise((r) => { end = r; });
        await row({ settled }, async (c, h) => {
            end({ status: "done", text: "finished", result: null });
            await until(() => c.status() !== "running");
            refusedAsEnded(await c.call(member, argsOf(c)), member);
            assertNoEffect(h, member);
        });
    });
}

// --- members with no effect of their own to check later: the wire's refusal is the only one ---

const WIRE_ONLY = [["config", () => []], ["sh.read", () => ["@tool:none"]]];

test("a read-only ml.config call from a task that is running is served", async () => {
    await row({}, async (c) => {
        const a = await c.call("config", []);
        assert.equal(a.error, undefined, JSON.stringify(a));
    });
});

for (const [member, argsOf] of WIRE_ONLY) {
    test(`a ${member} call from a task the person stopped is refused at the wire`, async () => {
        const hc = heldCancel();
        await row({ cancel: hc.cancel }, async (c, h) => {
            void stopTaskByPerson(c.runId, c.taskId);
            await tick(20);
            refusedAsEnded(await c.call(member, argsOf()), member);
            assertNoEffect(h, member);
            hc.answer();
        });
    });
}

// --- the refusal's text, and a task the table cannot vouch for: a row read back ended, a missing row, a client with no run ---

/** What the wire's own refusal says for each member, before the call reaches any path of its own. */
for (const [member, argsOf] of MEMBERS) {
    test(`a policy-allowed ${member} from a task the person stopped is refused at the wire with the exact text`, async () => {
        const hc = heldCancel();
        await row({ cancel: hc.cancel }, async (c, h) => {
            void stopTaskByPerson(c.runId, c.taskId);
            await tick(20);
            refusedExactly(await c.call(member, argsOf(c)), `this call ${ENDED}`, member);
            assertNoEffect(h, member);
            hc.answer();
        });
    });
}

/** A call on a client other than the cell's, as the offscreen document makes it. */
const callOn = (handle, run, member, args) => new Promise((res) => onMlCall({ type: "ML_CALL", client: handle, run, seq: 1, call: member, args }, OFFSCREEN, res));

for (const status of ["done", "failed", "cancelled"]) {
    for (const [member, argsOf] of MEMBERS) {
        test(`a policy-allowed ${member} from a task whose row was read back ${status}, with no end flag, is refused and reaches no network and no host`, async () => {
            await row({}, async (c, h) => {
                dropAllTaskMemory();
                STORED[`ml_tasks:${c.runId}`] = [{ v: 1, id: c.taskId, tool: "python_exec", startedMs: Date.now() - 1000, leaseMs: 1, expectMs: null, status, result: null, text: "it ended", delivered: false, endedMs: Date.now() - 500, code: null }];
                try { await hydrateTasks(c.runId); } finally { delete STORED[`ml_tasks:${c.runId}`]; }
                assert.equal(c.status(), status, "positive control: the row is in the table as it was stored, not running");
                refusedAsEnded(await c.call(member, argsOf(c)), member);
                assertNoEffect(h, member);
            });
        });
    }
}

for (const [member, argsOf] of MEMBERS) {
    test(`a policy-allowed ${member} from a client marked for a task the run's table does not hold is refused and reaches no network and no host`, async () => {
        await row({}, async (c, h) => {
            const w = openWireClient({ from: { kind: "offscreen" }, run: c.runId, realm: "full", step: { seq: SEQ, local: { step: 1, seq: SEQ } } });
            try {
                assert.equal(markWireTask(w.handle, "tsk-never-made"), true, "positive control: the client is marked");
                assert.equal(taskRowsOf(c.runId).some((t) => t.id === "tsk-never-made"), false, "positive control: the table has no such row");
                refusedExactly(await callOn(w.handle, c.runId, member, argsOf(c)), `this call ${ENDED}`, member);
                assertNoEffect(h, member);
            } finally { w.close(); }
        });
    });

    test(`a policy-allowed ${member} from a task whose memory the worker dropped is refused and reaches no network and no host`, async () => {
        await row({}, async (c, h) => {
            dropAllTaskMemory();
            assert.equal(taskRowsOf(c.runId).length, 0, "positive control: the table holds nothing");
            refusedExactly(await c.call(member, argsOf(c)), `this call ${ENDED}`, member);
            assertNoEffect(h, member);
        });
    });
}

test("a policy-allowed call from a client marked as a task's, with no run, is refused and reaches no network and no host", async () => {
    await row({}, async (c, h) => {
        const w = openWireClient({ from: { kind: "offscreen" }, run: null, realm: "full" });
        try {
            assert.equal(markWireTask(w.handle, c.taskId), true, "positive control: a client with no run is marked");
            for (const [member, argsOf] of MEMBERS) refusedExactly(await callOn(w.handle, null, member, argsOf(c)), `this call ${ENDED}`, member);
            assertNoEffect(h, "no run");
        } finally { w.close(); }
    });
});

// --- a task that ends while its call is being judged: nothing starts, nothing is written, nothing is requested ---

test("a policy-allowed ml.sh.run from a task the person stops while the call is judged is refused and starts no process", async () => {
    await row({}, async (c, h) => {
        h.hold("spawn");
        const p = c.call("sh.run", [["python3", "x.py"]]);
        await until(() => h.sent("spawn"));
        assert.equal(c.status(), "running", "positive control: the call is in flight on a running task");
        await stopTaskByPerson(c.runId, c.taskId);
        await h.release("spawn");
        refusedExactly(await p, `ml.sh ${ENDED}`, "sh.run");
        assertNoEffect(h, "sh.run");
    });
});

test("a policy-allowed ml.sh.run from a task whose row is read back done while the call is judged is refused and starts no process", async () => {
    await row({}, async (c, h) => {
        h.hold("spawn");
        const p = c.call("sh.run", [["python3", "x.py"]]);
        await until(() => h.sent("spawn"));
        assert.equal(c.status(), "running", "positive control: the call is in flight on a running task");
        dropAllTaskMemory();
        STORED[`ml_tasks:${c.runId}`] = [{ v: 1, id: c.taskId, tool: "python_exec", startedMs: Date.now() - 1000, leaseMs: 1, expectMs: null, status: "done", result: null, text: "it ended", delivered: false, endedMs: Date.now() - 500, code: null }];
        try { await hydrateTasks(c.runId); } finally { delete STORED[`ml_tasks:${c.runId}`]; }
        assert.equal(c.status(), "done", "positive control: the row reads back done");
        await h.release("spawn");
        refusedExactly(await p, `ml.sh ${ENDED}`, "sh.run");
        assertNoEffect(h, "sh.run");
    });
});

test("a policy-allowed ml.sh.run from a task dropped from the table while the call is judged is refused and starts no process", async () => {
    await row({}, async (c, h) => {
        h.hold("spawn");
        const p = c.call("sh.run", [["python3", "x.py"]]);
        await until(() => h.sent("spawn"));
        assert.equal(c.status(), "running", "positive control: the call is in flight on a running task");
        dropAllTaskMemory();
        assert.equal(taskRowsOf(c.runId).length, 0, "positive control: the table holds nothing");
        await h.release("spawn");
        refusedExactly(await p, `ml.sh ${ENDED}`, "sh.run");
        assertNoEffect(h, "sh.run");
    });
});

test("a policy-allowed ml.sh.run from a task the model cancels while the call is judged is refused and starts no process", async () => {
    const hc = heldCancel();
    await row({ cancel: hc.cancel }, async (c, h) => {
        h.hold("spawn");
        const p = c.call("sh.run", [["python3", "x.py"]]);
        await until(() => h.sent("spawn"));
        void taskAction(c.runId, { op: "cancel", id: c.taskId });
        await tick(50);
        assert.equal(c.status(), "running", "positive control: the executor's cancel has not answered");
        await h.release("spawn");
        refusedAsEnded(await p, "sh.run");
        assertNoEffect(h, "sh.run");
        hc.answer();
    });
});

test("a policy-allowed ml.sh.put from a task the person stops while the call is judged is refused and writes nothing", async () => {
    await row({}, async (c, h) => {
        h.hold("put");
        const p = c.call("sh.put", [c.ref, "r.pdf"]);
        await until(() => h.sent("put"));
        await stopTaskByPerson(c.runId, c.taskId);
        await h.release("put");
        const a = await p;
        refusedExactly(a, `ml.sh.put ${ENDED}; nothing was written`, "sh.put");
        assertNoEffect(h, "sh.put");
    });
});

test("a policy-allowed ml.sh.put from a task the person stops while its bytes are being written is refused at the commit", async () => {
    await row({}, async (c, h) => {
        h.hold("write");
        const p = c.call("sh.put", [c.ref, "r.pdf"]);
        await until(() => h.sent("write"));
        await stopTaskByPerson(c.runId, c.taskId);
        await h.release("write");
        const a = await p;
        refusedAsEnded(a, "sh.put");
        assert.match(a.error.message, /nothing was written/);
        assert.equal(h.count("commit"), 0, "the host was sent no commit");
        assert.equal(h.count("discard"), 1, "the put was discarded");
    });
});

test("a policy-allowed ml.fetch from a task the person stops while the call is judged is refused and makes no request", async () => {
    await row({}, async (c, h) => {
        let release;
        syncGate = new Promise((r) => { release = r; });
        const p = c.call("fetch", [URL_]);
        await tick(30);
        assert.equal(syncGate, null, "positive control: the call is waiting on the settings read");
        await stopTaskByPerson(c.runId, c.taskId);
        release();
        refusedExactly(await p, `ml.fetch(${JSON.stringify(URL_)}) ${ENDED}`, "fetch");
        assertNoEffect(h, "fetch");
    });
});

test("a policy-allowed ml.fetch from a task the model cancels while the call is judged is refused and makes no request", async () => {
    const hc = heldCancel();
    await row({ cancel: hc.cancel }, async (c, h) => {
        let release;
        syncGate = new Promise((r) => { release = r; });
        const p = c.call("fetch", [URL_]);
        await tick(30);
        void taskAction(c.runId, { op: "cancel", id: c.taskId });
        await tick(50);
        assert.equal(c.status(), "running", "positive control: the executor's cancel has not answered");
        release();
        refusedAsEnded(await p, "fetch");
        assertNoEffect(h, "fetch");
        hc.answer();
    });
});

// --- the version probe: it starts only for a task that is still running ---
//
// `jq --version` has a version range, so the first call of a jq raises a probe (a second spawn and start) before the call's
// own; its answer is kept per program file, so the refusal rows come before the one row that lets a probe run.

test("a policy-allowed ml.sh.run from a task the person stops before its version is read is refused and spawns no probe", async () => {
    await row({}, async (c, h) => {
        h.hold("spawn");
        const p = c.call("sh.run", [["jq", "--version"]]);
        await until(() => h.sent("spawn"));
        await stopTaskByPerson(c.runId, c.taskId);
        await h.release("spawn");
        refusedAsEnded(await p, "sh.run");
        assert.equal(h.count("spawn"), 1, "only the call's own spawn was sent: no probe");
        assertNoEffect(h, "sh.run");
    });
});

test("a policy-allowed ml.sh.run from a task the person stops while its version probe is spawned is refused and starts no process", async () => {
    await row({}, async (c, h) => {
        h.hold("spawn", 2);
        const p = c.call("sh.run", [["jq", "--version"]]);
        await until(() => h.sent("spawn"));
        assert.equal(h.count("spawn"), 2, "positive control: the probe's spawn is the one in flight");
        await stopTaskByPerson(c.runId, c.taskId);
        await h.release("spawn");
        refusedAsEnded(await p, "sh.run");
        assertNoEffect(h, "sh.run");
    });
});

test("a policy-allowed ml.sh.run from a task that is running reads the version with a probe and then runs the call", async () => {
    await row({}, async (c, h) => {
        const a = await c.call("sh.run", [["jq", "--version"]]);
        assert.equal(a.error, undefined, JSON.stringify(a));
        assert.equal(h.count("start"), 2, "the probe and the call both started");
    });
});

// --- a call waiting on the person's card when the model cancels its task: the card closes at once, a late Approve runs nothing ---

/** One row with no policy, so the call asks: `body(c, h)` as {@link row} gives it. */
async function askingRow(opts, body) {
    shared.reset();
    fetched.length = 0;
    const c = await cell(opts);
    try { await body(c, shared); } finally { c.close(); }
}
/** The run's cards showing now, by their keys. */
const cardsOf = (runId) => [...pendingApprovals.keys()].filter((k) => k.startsWith(`${runId}:`));

for (const [member, argsOf] of MEMBERS) {
    test(`control: an approved ${member} from a task that is running is served`, async () => {
        await askingRow({}, async (c, h) => {
            const p = c.call(member, argsOf(c));
            await until(() => cardsOf(c.runId).length === 1);
            resolveApproval(cardsOf(c.runId)[0], { approved: true, source: "user" });
            const a = await p;
            assert.equal(a.error, undefined, JSON.stringify(a));
            assert.equal(member === "fetch" ? fetched.length : h.count(member === "sh.run" ? "start" : "commit"), 1, "the call had its effect once");
        });
    });

    test(`the model cancels a task whose ${member} waits on a card, the executor's cancel still open: the card closes at once`, async () => {
        const hc = heldCancel();
        await askingRow({ cancel: hc.cancel }, async (c, h) => {
            const p = c.call(member, argsOf(c));
            await until(() => cardsOf(c.runId).length === 1);
            void taskAction(c.runId, { op: "cancel", id: c.taskId });
            await tick(50);
            assert.equal(c.status(), "running", "positive control: the executor's cancel has not answered");
            assert.deepEqual(cardsOf(c.runId), [], "no card is left");
            refusedAsEnded(await p, member);
            assertNoEffect(h, member);
            hc.answer();
        });
    });

    test(`an Approve sent after the model cancelled the task, before the executor's cancel answered, runs nothing: ${member}`, async () => {
        const hc = heldCancel();
        await askingRow({ cancel: hc.cancel }, async (c, h) => {
            const p = c.call(member, argsOf(c));
            await until(() => cardsOf(c.runId).length === 1);
            const key = cardsOf(c.runId)[0];
            void taskAction(c.runId, { op: "cancel", id: c.taskId });
            await tick(50);
            resolveApproval(key, { approved: true, source: "user" });
            refusedAsEnded(await p, member);
            assertNoEffect(h, member);
            hc.answer();
        });
    });
}

// --- an isolated exec that detached as a task: its served calls are refused once the task is not running ---

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const IDB = require("fake-indexeddb");

const T = { timeout: 60000 };
const CTX = 11;
const SITE_URL = "https://site.example/page";
const iso = { config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", debugMode: "off", autoApproveReadonly: false, cdp: true, shellEnabled: true, shellRoots: ["/w/proj"] },
    allowLs: { id: "allow-ls", scope: "global", consumer: "sh", effect: "allow", source: '(c) => c.argv[0] === "ls"', label: "allow-ls", origin: "person", created: 1760000000000 } };
const SH_RUN = { op: "sh", call: "run", args: [["ls"]] };
const modelCall = (name, args) => ({ content: null, tool_calls: [{ id: `c-${name}-${Math.random()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });

/**
 * A run on tab 7 whose model calls `exec` once (a script naming ml.sh, so it runs in an isolated world), the debugger
 * holding the script's evaluate so the exec detaches after 30 ms. The model's answer after the exec waits for `endTurn()`.
 * `post(req)` posts one request as the script would, over the world's binding; the worker's answers into the world are
 * kept in `answers`. An `ls` call is allowed by a stored policy, so no card is raised.
 * `allKinds`: the model fetches a table first and its script names that table's pointer and ml.fs too, so the world may ask for each;
 * `fsCalls` is what the offscreen document was asked of the session's files.
 */
async function isolatedRun({ allKinds = false } = {}) {
    const DATA = "https://data.example/rows.csv", fsCalls = [];
    let turns = 0, bg, nonce;
    let openTurn; const turnHeld = new Promise((res) => { openTurn = res; });
    const releases = [], answers = [];
    const h = host();
    bg = loadBackground({
        config: iso.config, openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" }], indexedDB: new IDB.IDBFactory(),
        onFsCall: (m) => { fsCalls.push(m); return { ok: { size: 3 } }; },
        onNative: h.onNative, local: { ml_site_always: ["https://site.example"], ml_policies_global: [iso.allowLs] },
        onDebuggerCommand: (method, params) => {
            if (method === "Runtime.evaluate") {
                const expr = String(params?.expression ?? "");
                if (expr.includes("__mlIsoAnswer(")) { answers.push(expr); return undefined; }
                nonce = /__mlIsoStarted = "([^"]+)"/.exec(expr)?.[1];
                return new Promise((res) => releases.push(res));
            }
            if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "frame-1" } } };
            if (method === "Page.createIsolatedWorld") return { executionContextId: CTX };
            return undefined;
        },
        onFetch: async (c) => {
            if (c.url === DATA) return new Response("region,total\nnorth,12\nsouth,30\n", { status: 200, headers: { "content-type": "text/csv" } });
            if (c.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            const n = turns++ + (allKinds ? 0 : 1);
            if (n === 0) return jsonResponse({ choices: [{ message: modelCall("fetch_url", { url: DATA, token: "orders" }) }] });
            if (n === 1) {
                const id = allKinds && /@tool:([0-9a-f]{7})/.exec((c.body?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content)).join("\n"))?.[1];
                if (allKinds && !id) throw new Error(`no pointer in what the model read: ${JSON.stringify(c.body?.messages?.at(-1))}`);
                const js = allKinds ? `const t = @tool:${id}; await ml.fs.promises.stat("/session"); return await ml.sh.run(["ls"])` : `return await ml.sh.run(["ls"])`;
                return jsonResponse({ choices: [{ message: modelCall("exec", { js, expect_ms: 30 }) }] });
            }
            await turnHeld;
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE") {
                const e = msg.event;
                if (e?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: e.seq, decision: true } });
                return undefined;
            }
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish) return { result: "" };
            if (msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return { result: "FROM THE PAGE" };
        },
    });
    // The helper's chrome has no removeListener on onDetach, which the exec's debugger hold calls when its task ends.
    bg.context.chrome.debugger.onDetach.removeListener ??= () => {};
    bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "run it", hud: "quiet", surface: "hud", maxSteps: 5 }, { approvalRouting: "both" });
    const EXT = { id: "test", url: "chrome-extension://test/sidebar/chat.html" };
    const rows = async () => (await bg.send({ type: "TASK_LIST" }, EXT)).data.rows.filter((x) => x.owner.run === hash);
    const run = {
        bg, hash, answers, rows, host: h, fsCalls,
        held: () => releases.length > 0 && nonce !== undefined,
        post: (req) => bg.emitDebuggerEvent({ tabId: 7 }, "Runtime.bindingCalled", { name: "__mlIsoStream", executionContextId: CTX, payload: JSON.stringify({ nonce, ask: 1, req }) }),
        /** Post a request and return the worker's answer to it. */
        ask: async (req) => { const before = answers.length; run.post(req); await until(() => answers.length > before); return answers.at(-1); },
        stop: (id) => bg.send({ type: "TASK_CANCEL", payload: { session: `local:${hash}`, run: hash, id } }, { id: "test", url: "chrome-extension://test/chat.html" }),
        endTurn: () => openTurn(),
        /** Send the person's Stop of the turn and call `then` in the step its abort lands, before anything the abort sets off. */
        stopTurn: async (then) => {
            const abort = AbortController.prototype.abort;
            let landed; const did = new Promise((res) => { landed = res; });
            AbortController.prototype.abort = function (...a) { AbortController.prototype.abort = abort; abort.apply(this, a); landed(then()); };
            try {
                void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, EXT);
                return await bounded(did, "the Stop's abort never landed");
            } finally { AbortController.prototype.abort = abort; }
        },
        release: async () => { openTurn(); for (const res of releases) res(undefined); await bg.context.__mlCancelAllRunsForTest(); },
    };
    await until(() => run.held());
    await until(async () => (await rows()).some((x) => x.kind === "exec" && x.status === "running"));
    run.id = (await rows()).find((x) => x.kind === "exec").id;
    return run;
}

test("a policy-allowed ml.sh call served to a detached isolated exec that is running is served", T, async () => {
    const r = await isolatedRun();
    try {
        const a = await r.ask(SH_RUN);
        assert.ok(!a.includes(TASK_NOT_RUNNING), a);
        assert.equal(r.host.count("start"), 1, "the process was started");
    } finally { await r.release(); }
});

test("a policy-allowed ml.sh call served to a detached isolated exec the person stopped is refused and starts no process", T, async () => {
    const r = await isolatedRun();
    try {
        await r.stop(r.id);
        await until(async () => (await r.rows()).find((x) => x.kind === "exec")?.status !== "running");
        const a = await r.ask(SH_RUN);
        assert.match(a, /"error":/, a);
        assert.equal(r.host.count("start"), 0, "no process was started");
        assert.equal(r.host.count("spawn"), 0, "the host was sent nothing of the call");
    } finally { await r.release(); }
});

test("a policy-allowed ml.sh call served to a detached isolated exec whose turn ended is refused and starts no process", T, async () => {
    const r = await isolatedRun();
    try {
        r.endTurn();
        await until(async () => (await r.rows()).find((x) => x.kind === "exec")?.status !== "running");
        const a = await r.ask(SH_RUN);
        assert.match(a, /"error":/, a);
        assert.equal(r.host.count("start"), 0, "no process was started");
        assert.equal(r.host.count("spawn"), 0, "the host was sent nothing of the call");
    } finally { await r.release(); }
});

// --- a turn's Stop and what its detached exec asks for ---

/** What the lease's guard answers for every kind (sw-exec-task.ts `REFUSED`), so another error, a closed channel's say, is no pass. */
const EXEC_REFUSED = "This exec's task was cancelled, so its ml.* calls now fail.";

/** Each kind of call an approved script can make over its world's channel, and what serving one reaches. */
const KINDS = [
    { kind: "ml.sh", req: SH_RUN, reached: (r) => r.host.count("start") + r.host.count("spawn") },
    { kind: "ml.fs", req: { op: "fs", call: "stat", args: ["/session"] }, reached: (r) => r.fsCalls.filter((m) => m.type === "FS_CALL").length },
    { kind: "a pointer read", req: { op: "pipe", i: 0, stages: ["head -n 2"] }, reached: (r) => r.answers.filter((a) => a.includes("north")).length },
];

for (const { kind, req, reached } of KINDS) {
    test(`control: with no Stop, a detached isolated exec's call is served: ${kind}`, T, async () => {
        const r = await isolatedRun({ allKinds: true });
        try {
            const a = await r.ask(req);
            assert.ok(!/"error":/.test(a), a);
            assert.ok(reached(r) > 0, "it reached what serves it");
        } finally { await r.release(); }
    });

    for (const k of [0, 1, 2, 4, 8]) test(`after a turn's Stop, its detached isolated exec's call is refused: ${kind}, ${k} microtasks on`, T, async () => {
        const r = await isolatedRun({ allKinds: true });
        try {
            const before = r.answers.length;
            await r.stopTurn(async () => { for (let i = 0; i < k; i++) await Promise.resolve(); r.post(req); });
            await bounded(until(() => r.answers.length > before), "the call was never answered");
            assert.ok(r.answers.at(-1).includes(EXEC_REFUSED), r.answers.at(-1));
            assert.equal(reached(r), 0, "it reached nothing");
        } finally { await r.release(); }
    });
}
