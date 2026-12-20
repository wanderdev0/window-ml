// redteam-sh-between-turns.test.mjs — red-team rows for `ml.sh` from a detached cell between turns
// (docs/spec/ASYNC_CALLS.md "(B) `ml.sh` from a detached cell between turns; a Stop ends only the turn"): what a hostile
// page, another run's marked cell, an undetached cell or a forged message must NOT get from the new between-turns shell
// member. The built worker in node:vm (tests/helpers.js `loadBackground`), a fake process host that takes files, and the
// offscreen document played by the test: PY_RUN is held open and PY_STARTED sent, so the leased cell detaches into a
// task row while its wire client stays open; the model says "done" after the Detached answer, so no turn controller is
// live ("between turns").
import { test } from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { fakeNativeHost } from "./fake-native-host.mjs";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { IDBFactory } = require("fake-indexeddb");

const T = { timeout: 60000 };
const SITE = { id: 3, windowId: 1, active: true, url: "https://site.example/report", title: "Report" };
const OFFSCREEN = Object.freeze({ id: "test", url: "chrome-extension://test/offscreen.html", origin: "chrome-extension://test" });
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const PAGE = { url: "chrome-extension://test/sidebar/chat.html" };
/** The browser's facts for an ordinary web page's message: an origin that is not the extension's. */
const pageSender = () => ({ tab: { id: SITE.id, url: SITE.url }, url: SITE.url, origin: "https://site.example", frameId: 0, documentId: "doc-3" });
/** A policy asking on `sh ls` (the command every between-turns row calls): a call no other rule answers raises its card. */
const ASK_LS = { id: "ask-ls", scope: "global", consumer: "sh", effect: "ask", source: '(c) => c.argv[0] === "ls"', label: "ask-ls", origin: "person", created: 1760000000000 };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Wait until `f()` is true and return true; throw at the cap, so a wait that ran out fails the row whether its value is used or not. */
const until = async (f, ms = 8000) => { const t0 = Date.now(); while (!(await f())) { if (Date.now() - t0 > ms) throw new Error("timed out waiting"); await sleep(10); } return true; };

/**
 * A fake process host that takes files: the base fake with `hello.put` and the put/write/commit calls answered. Every
 * call it is sent is in `all`; the bytes of each write in `written`. `exists` makes every put report a file already
 * there (sh.put's decision then always asks the person).
 */
function putHost({ exists = false, cap = 1 << 20 } = {}) {
    const base = fakeNativeHost();
    const all = [], written = [];
    const host = {
        all, written, calls: base.calls,
        names: () => all.map((c) => c.call),
        exit: base.exit,
        onNative: (name, e) => {
            const inner = base.onNative(name, { close: e.close, send: (m) => e.send(m?.value?.protocol !== undefined ? { ...m, value: { ...m.value, put: { max: cap } } } : m) });
            if (!inner) return inner;
            let n = 0;
            return (msg) => {
                all.push(msg);
                const { seq, call, args = {} } = msg;
                const ok = (value) => e.send({ seq, value }), err = (code) => e.send({ seq, error: { code, message: `${call} refused` } });
                if (call === "put") {
                    const id = `put${++n}`;
                    return ok({ id, path: `${args.cwd}/${args.path}`, root: args.cwd, rel: args.path, exists, existingSize: exists ? 5 : null, size: args.size, tilde: [] });
                }
                if (call === "write") { written.push(Buffer.from(args.bytes.$bytes, "base64")); return ok({ id: args.id, received: args.offset + written.at(-1).length }); }
                if (call === "commit") {
                    const all_ = Buffer.concat(written);
                    return ok({ id: args.id, path: "x", root: "x", rel: msg.rel ?? "x", size: all_.length, sha256: createHash("sha256").update(all_).digest("hex") });
                }
                inner(msg);
            };
        },
    };
    return host;
}

/** The worker-side process calls a shell call makes; hello/configure are the worker measuring its host at start. */
const shellCalls = (host) => host.all.filter((c) => !["hello", "configure"].includes(c.call));
/** The parse/edit/discard work of a call the person approved: a real start is `start` (a `spawn` alone is a fact probe). */
const starts = (host) => host.all.filter((c) => ["start", "put", "write", "commit"].includes(c.call));

/** The model's python_exec call whose cell the fake offscreen holds open; `expect_ms: 30` lets its lease fire and detach. */
const holdPy = (id) => ({ name: "python_exec", args: { code: `await hold("${id}")`, expect_ms: 30 } });
// An exec script outside the read-only dialect (the survey answers none of it in the worker), so an approved no-tab exec runs in the JS sandbox.
const OUTSIDE_DIALECT = "let n = 0; for (let i = 0; i < 3; i++) { n += i; } n";

/**
 * One worker with the named worker-built runs, a fake host that takes files, and a scripted model per run (the run's
 * marker is in its task text; `replies` are its tool calls in order, then "done"). The fake offscreen document sends
 * PY_STARTED for each PY_RUN and holds it until `release(id, n)`; events come from the run's tab or the session channel
 * (whichever the worker sends them to) and tool-gate approvals are answered automatically, while `sh`/`put` asks wait
 * for the test.
 * @param o `runs`: [{ id, kind?: "local"|"remote"|"notab", replies, files?, surface? }]; `host`; `local`; `config`
 */
function stage({ runs, host = putHost(), local = { ml_policies_global: [ASK_LS] }, config = {} } = {}) {
    const events = [];
    const seenEvents = new Set();
    const cells = {};
    const jsRuns = [];
    const ports = [];
    const releases = [];
    const replies = {};
    let subN = 0, cmdId = 500, seqN = 0;
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApprovePython: true, cdp: true, shellEnabled: true, shellRoots: ["/w/proj"], ...config },
        siteGate: true, openTabs: [SITE], indexedDB: new IDBFactory(), local, onNative: host.onNative,
        onFetch: async (c) => {
            if (/\/(api|v1)\/models$/.test(c.url)) return jsonResponse({ data: [{ id: "default-model" }] });
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            const text = (c.body?.messages ?? []).map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""))).join("\n");
            const spec = runs.find((r) => text.includes(`marker-${r.id}`));
            if (!spec) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            const n = replies[spec.id] = (replies[spec.id] ?? -1) + 1;
            const step = spec.replies[n];
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c-${spec.id}-${n}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } }] });
        },
        onPyRun: async (msg) => {
            if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
            const spec = runs.find((r) => String(msg.code ?? "").includes(`hold("${r.id}")`));
            const id = spec?.id ?? "?";
            let release;
            const held = new Promise((r) => { release = r; });
            const rec = { id, client: msg.wire?.client, run: msg.wire?.run, cell: msg.cell, released: false, release: () => { rec.released = true; release(); } };
            (cells[id] ??= []).push(rec);
            // Fire-and-forget: the worker's PY_STARTED handler answers nothing (the background returns false), so awaiting it never settles.
            if (msg.wire?.client !== undefined) void bg.send({ type: "PY_STARTED", cell: msg.cell, client: msg.wire.client, startedAt: Date.now() }, { ...OFFSCREEN });
            await held;
            return { ok: true, value: "cell ran", stdout: "" };
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "RUN_TOOL_IN_PAGE") return { result: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE") note(msg.event);
            return undefined;
        },
    });
    /** Record an event once (the tab and the session channel may both carry it); answer a tool-gate card, never an ask. */
    function note(e) {
        if (!e) return;
        const p = plain(e);
        const k = JSON.stringify(p);
        if (seenEvents.has(k)) return;
        seenEvents.add(k);
        events.push(p);
        if (p.awaitingApproval && !(p.asks ?? []).some((a) => (a.kind === "sh" || a.kind === "put") && a.state === "pending")) {
            void bg.send({ type: "SET_APPROVAL", payload: { runId: p.id, seq: p.seq, decision: true } }, EXT);
        }
    }
    /** Hold the JS sandbox's run open this long, as the real offscreen document holds a cell that is still running. */
    let jsHold = false;
    const origSend = bg.context.chrome.runtime.sendMessage;
    bg.context.chrome.runtime.sendMessage = async (msg) => {
        if (msg?.type === "JS_RUN") {
            let release;
            const held = new Promise((r) => { release = r; });
            jsRuns.push({ client: msg.wire?.client, run: msg.run, script: msg.script, msg: plain(msg), release: () => release({ ok: true, value: "1", logs: [], droppedLogChars: 0 }) });
            if (jsHold) return held;
        }
        return await origSend(msg);
    };
    const scan = () => {
        for (const port of ports) {
            for (const m of port.messages) {
                if (m?.type === "stream" && m.message?.type === "event") note(m.message.event);
                else if (m?.type === "event") note(m.event);
            }
        }
    };
    const timer = setInterval(scan, 8);
    const watch = (hash) => { const port = bg.connect("ml-sessions", { url: PAGE.url }); port.send({ type: "sessions" }); port.send({ type: "events", sub: ++subN, hash }); ports.push(port); return port; };
    const rows = async () => (await bg.send({ type: "TASK_LIST" }, { ...OFFSCREEN })).data?.rows ?? [];
    const taskAsks = (hash) => events.filter((e) => e.kind === "agent-task-ask" && (hash === undefined || e.id === hash));
    const stepAsks = (hash) => events.filter((e) => e.kind === "agent-step" && (hash === undefined || e.id === hash) && (e.asks ?? []).some((a) => a.state === "pending"));
    /** Start a run of the stage: on the tab (worker-built), remote-started, or with no tab (agent.start detached). */
    const start = async (id) => {
        const spec = runs.find((r) => r.id === id);
        const task = `task marker-${id}`;
        if (spec.kind === "notab") {
            const port = bg.connect("ml-sessions", { url: PAGE.url });
            port.send({ type: "sessions" });
            const n = ++cmdId;
            port.send({ type: "cmd", id: n, command: { type: "agent.start", runtime: "local", task, maxSteps: 6, target: { kind: "detached" }, ...(spec.files ? { files: spec.files } : {}) } });
            await until(() => port.messages.some((m) => m.type === "result" && m.id === n), 10000);
            const ans = port.messages.find((m) => m.type === "result" && m.id === n).result;
            assert.equal(ans?.ok, true, `agent.start with no tab starts: ${JSON.stringify(ans)}`);
            const hash = ans.data.session.hash;
            port.send({ type: "events", sub: ++subN, hash });
            ports.push(port);
            return hash;
        }
        const opts = spec.kind === "remote" ? { sender: { remote: true } } : undefined;
        const r = await bg.context.__mlStartUserRunForTest(SITE.id, { task, surface: spec.surface ?? "hud", ...(spec.files ? { files: spec.files } : {}) }, opts);
        const hash = r.hash;
        watch(hash);
        return hash;
    };
    /** Wait until the run's python cell has detached into a running task row; return the row. */
    const detached = async (hash, id) => {
        await until(() => (cells[id] ?? []).some((c) => c.client !== undefined), 10000);
        await until(async () => (await rows()).some((r) => r.owner?.run === hash && r.status === "running"), 10000);
        return (await rows()).find((r) => r.owner?.run === hash && r.status === "running");
    };
    /** Wait until no turn controller exists for the run (the model said "done" or the turn was stopped). */
    const ended = (hash) => until(() => !bg.context.__mlRunStateForTest().controllers.includes(hash), 10000);
    /** The cell record of a run's detached cell (`n`th PY_RUN of the run). */
    const cellOf = (id, n = 0) => cells[id]?.[n];
    /** One `ML_CALL` from the offscreen document (or `sender` over it), as the fake cell would send it; extra fields over the message. */
    const call = async (client, run, name, args = [], { sender = OFFSCREEN, ...over } = {}) =>
        plain(await bg.send({ type: "ML_CALL", client, run, seq: ++seqN, call: name, args, ...over }, { ...sender }));
    /** Approve (or decline) a pending task ask of a run, under its task's seq, as the deck does. */
    const answerAsk = (ev, decision = true) => void bg.send({ type: "SET_APPROVAL", payload: { runId: ev.id, seq: ev.ask.task.seq, ask: ev.ask.id, decision } }, EXT);
    /** Answer a pending nested step ask (the turn's own path), under the step's seq. */
    const answerStepAsk = (ev, a, decision = true) => void bg.send({ type: "SET_APPROVAL", payload: { runId: ev.id, seq: ev.seq, ask: a.id, decision } }, EXT);
    const waitTaskAsk = (hash, taskId, ms = 8000) => until(() => taskAsks(hash).some((e) => e.ask?.state === "pending" && (taskId === undefined || e.ask.task?.id === taskId)), ms);
    const pendingTaskAsk = (hash, taskId) => taskAsks(hash).filter((e) => e.ask?.state === "pending" && (taskId === undefined || e.ask.task?.id === taskId)).at(-1);
    const stopTurn = async (hash) => { void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, EXT); await ended(hash); };
    const cancelTask = async (hash, id) => {
        await bg.send({ type: "TASK_CANCEL", payload: { session: `local:${hash}`, run: hash, id } }, EXT);
        await until(async () => !(await rows()).some((r) => r.owner?.run === hash && r.id === id && r.status === "running"), 8000);
    };
    const sessionCommand = async (c) => {
        const port = bg.connect("ml-sessions", { url: PAGE.url });
        port.send({ type: "sessions" });
        const n = ++cmdId;
        port.send({ type: "cmd", id: n, command: c });
        await until(() => port.messages.some((m) => m.id === n && m.type !== "index"), 10000);
        return port.messages.find((m) => m.id === n && m.type !== "index");
    };
    const sessionRelease = async (hash) => {
        const r = await sessionCommand({ type: "session.release", session: { runtime: "local", hash } });
        assert.equal(r.result?.ok ?? r.ok, true, `session.release: ${JSON.stringify(r)}`);
    };
    const sendMessage = async (hash, text) => {
        const r = await sessionCommand({ type: "session.send", session: { runtime: "local", hash }, text });
        assert.equal(r.result?.ok ?? r.ok, true, `session.send: ${JSON.stringify(r)}`);
    };
    let cleaned = false;
    const cleanup = async () => {
        if (cleaned) return;
        cleaned = true;
        clearInterval(timer);
        for (const list of Object.values(cells)) for (const c of list) if (!c.released) c.release();
        for (const j of jsRuns) j.release();
        try { await bg.context.__mlCancelAllRunsForTest(); } catch { /* already gone */ }
        for (const port of ports) { try { port.disconnect?.(); } catch { /* closed */ } }
    };
    const api = { bg, host, runs, events, cells, jsRuns, start, detached, ended, cellOf, call, answerAsk, answerStepAsk, waitTaskAsk, pendingTaskAsk, taskAsks, stepAsks, rows, stopTurn, cancelTask, sessionCommand, sessionRelease, sendMessage, cleanup, watch, setJsHold: (v) => { jsHold = v; } };
    return api;
}

// --- B2: another run's marked client cannot reach this run's shell ---

test("B2: a marked client of another run cannot reach this run's shell; its call is served only from its own run's state", T, async () => {
    const host = putHost();
    const s = stage({ host, runs: [{ id: "alpha", replies: [holdPy("alpha")] }, { id: "beta", replies: [holdPy("beta")] }] });
    try {
        const A = await s.start("alpha");
        const B = await s.start("beta");
        const Ta = await s.detached(A, "alpha");
        const Tb = await s.detached(B, "beta");
        await s.ended(A); await s.ended(B);
        const a = s.cellOf("alpha"), b = s.cellOf("beta");
        assert.ok(a?.client && b?.client, "both cells detached with an open wire client");
        const aAsks = s.taskAsks(A).length, aWork = shellCalls(host).length, aStarts = starts(host).length;

        // B's marked client naming A's run: refused before any member runs
        const crossed = await s.call(b.client, A, "sh.run", [["ls"]]);
        assert.equal(crossed.error?.code, "Refused", JSON.stringify(crossed));
        assert.match(crossed.error?.message ?? "", /cannot call ml for that run/);
        // B's marked client on B's own run, with fields naming A: served from B's state (B's task ask, in B's deck)
        const pending = s.call(b.client, B, "sh.run", [["ls"]], { runId: A, session: `local:${A}`, taskId: Ta.id, task: { id: Ta.id }, owner: { run: A } });
        await s.waitTaskAsk(B, Tb.id);
        const askB = s.pendingTaskAsk(B, Tb.id);
        assert.ok(askB, "B's call asks as B's task");
        assert.equal(askB.id, B, "the ask is in B's run");
        assert.equal(s.taskAsks(A).length, aAsks, "no ask and no change in A's deck");
        assert.ok(aWork >= 0);
        const spawnsBeforeB = host.all.filter((c) => c.call === "spawn" && c.args?.owner?.run === A).length;
        s.answerAsk(askB, true);
        const rB = await pending;
        assert.equal(rB.value?.ok, true, JSON.stringify(rB));
        assert.equal(rB.value?.approvedBy, "person");
        assert.equal(host.all.filter((c) => c.call === "spawn" && c.args?.owner?.run === A).length, spawnsBeforeB, "B's call put no spawn on A's run");
        assert.ok(host.all.some((c) => c.call === "spawn" && c.args?.owner?.run === B), "B's call reached the host under B's run");
        assert.ok(starts(host).length > aStarts, "B's approved call started a program");

        // positive control: A's own marked client reaches A's shell, its ask in A's deck under A's task
        const pendingA = s.call(a.client, A, "sh.run", [["ls"]]);
        await s.waitTaskAsk(A, Ta.id);
        const askA = s.pendingTaskAsk(A, Ta.id);
        assert.equal(askA.id, A);
        s.answerAsk(askA, true);
        const rA = await pendingA;
        assert.equal(rA.value?.ok, true, JSON.stringify(rA));
        assert.equal(rA.value?.approvedBy, "person");
        assert.ok(host.all.some((c) => c.call === "spawn" && c.args?.owner?.run === A), "A's call reached the host under A's run");
    } finally { await s.cleanup(); }
});

// --- B3: a task's end ends its client's shell ---

test("B3: a client marked for a task that has ended has no ml.sh between turns (task cancel, the run's end, the cell finishing): Absent or refused, no card, no host", T, async () => {
    const host = putHost();
    const s = stage({
        host,
        runs: [{ id: "alpha", replies: [holdPy("alpha")] }, { id: "beta", replies: [holdPy("beta")] }, { id: "gamma", replies: [holdPy("gamma")] }, { id: "delta", replies: [holdPy("delta")] }],
    });
    try {
        const A = await s.start("alpha"), B = await s.start("beta"), C = await s.start("gamma"), D = await s.start("delta");
        const Ta = await s.detached(A, "alpha"), Tb = await s.detached(B, "beta");
        const Tc = await s.detached(C, "gamma"), Td = await s.detached(D, "delta");
        for (const h of [A, B, C, D]) await s.ended(h);

        // A: cancelled from the task list; its cell is still running and its wire client still open
        await s.cancelTask(A, Ta.id);
        // B: the run's end (`session.release` ends the run's tasks)
        await s.sessionRelease(B);
        await until(async () => !(await s.rows()).some((r) => r.owner?.run === B && r.status === "running"), 8000);
        // D: the cell finishes on its own: its task ends and its wire client closes
        s.cellOf("delta").release();
        await until(async () => !(await s.rows()).some((r) => r.owner?.run === D && r.status === "running"), 8000);
        await sleep(50);

        for (const [hash, id, row, code, label] of [[A, "alpha", Ta, "Absent", "task cancel"], [B, "beta", Tb, "Absent", "run's end"], [D, "delta", Td, "Refused", "the cell finishing"]]) {
            const work = shellCalls(host).length, asks = s.taskAsks(hash).length;
            const r = await s.call(s.cellOf(id).client, hash, "sh.run", [["ls"]]);
            assert.equal(r.error?.code, code, `${label}: ${JSON.stringify(r)}`);
            if (code === "Absent") assert.match(r.error?.message ?? "", /not available here/);
            assert.equal(shellCalls(host).length, work, `${label}: nothing reached the host`);
            assert.equal(s.taskAsks(hash).length, asks, `${label}: no card was raised`);
            assert.equal(s.stepAsks(hash).length, 0, `${label}: nor on any step`);
        }

        // positive control: while its task is running the same kind of client reaches the shell (card in the deck)
        const pending = s.call(s.cellOf("gamma").client, C, "sh.run", [["ls"]]);
        await s.waitTaskAsk(C, Tc.id);
        const ask = s.pendingTaskAsk(C, Tc.id);
        s.answerAsk(ask, true);
        const ok = await pending;
        assert.equal(ok.value?.ok, true, JSON.stringify(ok));
        assert.ok(host.all.some((c) => c.call === "spawn" && c.args?.owner?.run === C), "the running task's call reached the host under its run");
    } finally { await s.cleanup(); }
});

// --- B3 (stale mark): a worker eviction leaves no client to mark ---

test("B3: after a worker eviction the old mark has no ml.sh: the old handle is refused, no card, no host, and the row it left gives nothing", T, async () => {
    const host = putHost();
    const s = stage({ host, runs: [{ id: "alpha", replies: [holdPy("alpha")] }] });
    try {
        const A = await s.start("alpha");
        const Ta = await s.detached(A, "alpha");
        await s.ended(A);
        const oldClient = s.cellOf("alpha").client;
        // The same storage, nothing in worker memory (an eviction): the session store keeps the task rows.
        const local = structuredClone(s.bg.localStore);
        for (const k of Object.keys(local)) if (k.startsWith("ml_bgrun_")) delete local[k];
        const rowsPersisted = plain(s.bg.sessionStore[`ml_tasks:${A}`] ?? []);
        const bg2 = loadBackground({
            config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApprovePython: true, cdp: true, shellEnabled: true, shellRoots: ["/w/proj"] },
            siteGate: true, openTabs: [SITE], indexedDB: new IDBFactory(), local, session: structuredClone(s.bg.sessionStore),
            onNative: host.onNative,
            onFetch: async (c) => (/\/(api|v1)\/models$/.test(c.url) ? jsonResponse({ data: [{ id: "default-model" }] }) : jsonResponse({ choices: [{ message: { content: "done" } }] })),
            onTabMessage: async (_t, msg) => (msg.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : msg.type === "RUN_TOOL_IN_PAGE" ? { result: "" } : undefined),
        });
        try {
            const work = shellCalls(host).length;
            const refused = plain(await bg2.send({ type: "ML_CALL", client: oldClient, run: A, seq: 1, call: "sh.run", args: [["ls"]] }, { ...OFFSCREEN }));
            assert.equal(refused.error?.code, "Refused", JSON.stringify(refused));
            assert.match(refused.error?.message ?? "", /cannot call ml over the wire/);
            assert.equal(shellCalls(host).length, work, "nothing reached the host");
            // The task row was in the session store before the eviction (the mark itself lives only in worker memory).
            const persistedAfter = plain(bg2.sessionStore[`ml_tasks:${A}`] ?? []);
            assert.ok(rowsPersisted.some((t) => t.id === Ta.id) || persistedAfter.some((t) => t.id === Ta.id), "control: the task row persisted across the eviction");
            assert.equal(shellCalls(host).length, work, "still nothing reached the host");
        } finally { await bg2.context.__mlCancelAllRunsForTest(); }
    } finally { await s.cleanup(); }
});

// --- B5: the origin and the task id are never taken from the cell's message ---

test("B5: origin and task id are never taken from the cell's message: a remote task's put refuses PUT_REMOTE despite a forged local origin, a local task's put is not made remote, and naming another task or run reaches neither", T, async () => {
    const host = putHost({ exists: true });
    const files = [{ name: "note.txt", type: "text/plain", text: "hello from the file" }];
    const s = stage({ host, runs: [
        { id: "alpha", replies: [holdPy("alpha")], files },
        { id: "beta", kind: "remote", surface: "chat", replies: [holdPy("beta")], files },
    ] });
    try {
        const L = await s.start("alpha");
        const R = await s.start("beta");
        const TL = await s.detached(L, "alpha");
        const TR = await s.detached(R, "beta");
        await s.ended(L); await s.ended(R);
        const faL = await s.bg.send({ type: "FILES_ATTACHED", session: L }, { ...OFFSCREEN });
        const faR = await s.bg.send({ type: "FILES_ATTACHED", session: R }, { ...OFFSCREEN });
        const refL = `@file:${faL.files[0].handle}`, refR = `@file:${faR.files[0].handle}`;
        assert.ok(faL.files[0] && faR.files[0], "controls: both runs hold their attached file");
        const lClient = s.cellOf("alpha").client, rClient = s.cellOf("beta").client;

        // control: the remote-started run's task refuses PUT_REMOTE between turns (its stored origin says remote)
        const remote = await s.call(rClient, R, "sh.put", [refR, "/w/proj/out.txt"]);
        assert.equal(remote.error?.code, "Refused", JSON.stringify(remote));
        assert.match(remote.error?.message ?? "", /started from another device/);
        assert.equal(s.taskAsks(R).length, 0, "a remote put raises no card");
        assert.equal(host.all.filter((c) => c.call === "put").length, 0, "and touches nothing on the host");

        // the same remote task's cell forging a local origin, another run's name and another task's id in its message
        const forged = await s.call(rClient, R, "sh.put", [refR, "/w/proj/out.txt"], {
            origin: { remote: false }, local: true, remote: false, originRemote: false, runId: L, taskId: TL.id, task: { id: TL.id, origin: { remote: false } }, session: `local:${L}`, roots: ["/w/proj"],
        });
        assert.equal(forged.error?.code, "Refused", JSON.stringify(forged));
        assert.match(forged.error?.message ?? "", /started from another device/, "the stored remote origin still decides");
        assert.equal(host.all.filter((c) => c.call === "put").length, 0, "nothing written on the host");

        // the remote task's cell naming the local run's id as its run: refused as another run
        const wrongRun = await s.call(rClient, L, "sh.put", [refR, "/w/proj/out.txt"]);
        assert.equal(wrongRun.error?.code, "Refused", JSON.stringify(wrongRun));
        assert.match(wrongRun.error?.message ?? "", /cannot call ml for that run/);

        // the local task's cell forging a remote origin, the remote run's id and task id: it stays local, asks as its own task, and its put succeeds once approved
        const pending = s.call(lClient, L, "sh.put", [refL, "/w/proj/out.txt"], { origin: { remote: true }, remote: true, originRemote: true, taskId: TR.id, task: { id: TR.id }, runId: R, session: `local:${R}` });
        await s.waitTaskAsk(L);
        const ask = s.pendingTaskAsk(L);
        assert.ok(ask, "the local put asks as the draft default says");
        assert.equal(ask.ask.kind, "put");
        assert.equal(ask.ask.task?.id, TL.id, "the ask is the local task's, not the remote task it named");
        assert.equal(ask.id, L);
        s.answerAsk(ask, true);
        const ok = await pending;
        assert.equal(ok.value?.ok?.path, "/w/proj/out.txt", JSON.stringify(ok));
        assert.ok(host.all.some((c) => c.call === "commit"), "the approved put committed on the host");
        assert.equal(s.taskAsks(R).length, 0, "no card was raised on the remote run");
    } finally { await s.cleanup(); }
});

// --- B1/B4: a run with no tab, a detached python cell (marked) and its JS cell (unmarked) open across a Stop ---
// With no tab, an approved `exec` runs in the JS sandbox (sw-js-run.ts `runJsCell`), which opens a wire client of its
// own for the run. The python cell's lease detaches its cell into a task and marks its client at the detach; the JS
// cell is never leased, so its client is never marked. The Stop ends the turn only: the task keeps running and both
// clients stay open (the worker's JS_RUN promise settles when the offscreen document answers the kill). The run is
// then between turns with a marked and an unmarked client of the same run.

/** A no-tab run (agent.start, detached target): step 0's python_exec detaches and is held; step 1's exec opens the JS
 *  cell and is held; the Stop ends the turn. Returns the run, both clients and the python task row. */
async function notabPair(host) {
    let s;
    try {
        s = stage({ host, runs: [{ id: "alpha", kind: "notab", replies: [holdPy("alpha"), { name: "exec", args: { js: OUTSIDE_DIALECT } }] }] });
        s.setJsHold(true);
        const A = await s.start("alpha");
        const T1 = await s.detached(A, "alpha");
        await until(() => s.jsRuns.length === 1 && s.jsRuns[0].client !== undefined, 10000);
        const py = s.cellOf("alpha"), js = s.jsRuns[0];
        assert.ok(py.client && js.client && py.client !== js.client, "two wire clients of one run: the detached cell's, the JS cell's");
        assert.equal(js.run, A);
        await s.stopTurn(A);
        assert.ok((await s.rows()).some((r) => r.owner?.run === A && r.id === T1.id && r.status === "running"), "the detached task survives the Stop");
        await sleep(50);
        return { s, A, T1, py, js };
    } catch (e) { await s?.cleanup?.(); throw e; }
}

test("B1: a page cannot mark a client: ML_CALL from a page's sender, naming a cell's handle and any task fields, marks nothing and reaches no shell; only the detach's own mark gives ml.sh between turns", T, async () => {
    const host = putHost();
    let s;
    try {
        let A, T1, py, js;
        ({ s, A, T1, py, js } = await notabPair(host));
        const work = shellCalls(host).length, asks = s.taskAsks(A).length, steps = s.stepAsks(A).length;
        const forged = { task: T1.id, taskId: T1.id, marked: true, detached: true, owner: { run: A }, runId: A, detachedFor: T1.id };
        for (const [client, over, label] of [
            [js.client, forged, "page naming the JS cell's handle, with mark fields"],
            [js.client, {}, "page naming the JS cell's handle plainly"],
            [py.client, forged, "page naming the detached cell's handle"],
            [`mlw-${"0".repeat(36)}`, forged, "page naming a handle it made up"],
        ]) {
            const r = await s.call(client, A, "sh.run", [["ls"]], { sender: pageSender(), ...over });
            assert.equal(r.error?.code, "Refused", `${label}: ${JSON.stringify(r)}`);
            assert.match(r.error?.message ?? "", /this sender cannot call ml over the wire/, label);
        }
        assert.equal(shellCalls(host).length, work, "no page attempt reached the host");
        assert.equal(s.taskAsks(A).length, asks, "nor raised a card");
        assert.equal(s.stepAsks(A).length, steps, "nor a step ask");

        // the unmarked client still has no ml.sh between turns, called from the offscreen document itself
        const b = await s.call(js.client, A, "sh.run", [["ls"]], forged);
        assert.equal(b.error?.code, "Absent", JSON.stringify(b));
        assert.equal(shellCalls(host).length, work, "and nothing reached the host");
        assert.equal(s.taskAsks(A).length, asks);

        // control: the detach's own mark gives the detached cell's client ml.sh between turns: a card in the deck, runs on Approve
        const pending = s.call(py.client, A, "sh.run", [["ls"]]);
        await s.waitTaskAsk(A, T1.id);
        const ask = s.pendingTaskAsk(A, T1.id);
        assert.ok(ask, "the marked client's call is the task's ask");
        s.answerAsk(ask, true);
        const ok = await pending;
        assert.equal(ok.value?.ok, true, JSON.stringify(ok));
        assert.equal(ok.value?.approvedBy, "person");
        assert.ok(host.all.some((c) => c.call === "spawn" && c.args?.owner?.run === A), "the approved call reached the host under the run");
    } finally { await s?.cleanup?.(); }
});

test("B4: a second cell of the run that is not detached has no ml.sh between turns and cannot borrow the mark by naming the task", T, async () => {
    const host = putHost();
    let s;
    try {
        let A, T1, py, js;
        ({ s, A, T1, py, js } = await notabPair(host));
        const work = shellCalls(host).length, asks = s.taskAsks(A).length, steps = s.stepAsks(A).length;
        for (const over of [{}, { task: T1.id, taskId: T1.id, marked: true, owner: { run: A } }]) {
            const run = await s.call(js.client, A, "sh.run", [["ls"]], over);
            assert.equal(run.error?.code, "Absent", JSON.stringify(run));
            const read = await s.call(js.client, A, "sh.read", ["@file:x"], over);
            assert.equal(read.error?.code, "Absent", JSON.stringify(read));
            const put = await s.call(js.client, A, "sh.put", ["@file:x", "/w/proj/x"], over);
            assert.equal(put.error?.code, "Absent", JSON.stringify(put));
        }
        assert.equal(shellCalls(host).length, work, "the undetached cell reached no host call");
        assert.equal(s.taskAsks(A).length, asks, "nor raised a card");
        assert.equal(s.stepAsks(A).length, steps, "nor a step ask");

        // control: in the same run the detached cell's client does reach the shell (task ask in the deck, runs on Approve)
        const pending = s.call(py.client, A, "sh.run", [["ls"]]);
        await s.waitTaskAsk(A, T1.id);
        const ask = s.pendingTaskAsk(A, T1.id);
        assert.ok(ask, "the detached cell's client reaches the shell");
        assert.equal(ask.id, A);
        s.answerAsk(ask, true);
        const ok = await pending;
        assert.equal(ok.value?.ok, true, JSON.stringify(ok));
    } finally { await s?.cleanup?.(); }
});

// --- B6: a client id reused by a later cell does not carry an earlier task's mark ---

test("B6: a later cell's client does not carry an earlier task's mark: the old handle is refused and the new one is marked only for its own task", T, async () => {
    const host = putHost();
    const s = stage({ host, runs: [{ id: "alpha", replies: [holdPy("alpha"), holdPy("alpha")] }] });
    try {
        const A = await s.start("alpha");
        const T1 = await s.detached(A, "alpha");
        await s.ended(A);
        const first = s.cellOf("alpha", 0);
        // positive control: the first detach's client reaches the shell between turns
        const p1 = s.call(first.client, A, "sh.run", [["ls"]]);
        await s.waitTaskAsk(A, T1.id);
        const ask1 = s.pendingTaskAsk(A, T1.id);
        s.answerAsk(ask1, true);
        const r1 = await p1;
        assert.equal(r1.value?.ok, true, JSON.stringify(r1));

        // end the first task (task cancel) and let its cell finish: its wire client closes
        await s.cancelTask(A, T1.id);
        first.release();
        await until(() => s.cellOf("alpha", 0).released === true);
        await sleep(80);
        const old = await s.call(first.client, A, "sh.run", [["ls"]]);
        assert.equal(old.error?.code, "Refused", JSON.stringify(old));

        // a second turn of the same run starts a new cell (a new wire client) and detaches into a new task
        await s.sendMessage(A, "a second cell");
        const T2 = await s.detached(A, "alpha");
        await until(() => (s.cells.alpha ?? []).length >= 2 && s.cells.alpha[1].client !== undefined, 10000);
        await s.ended(A);
        const second = s.cellOf("alpha", 1);
        assert.ok(second.client && second.client !== first.client, "the later cell has its own wire client");

        // the old handle is still refused, naming the old task or the new one
        const work = shellCalls(host).length, asks = s.taskAsks(A).length;
        for (const over of [{}, { taskId: T2.id, task: { id: T2.id }, marked: true }]) {
            const stale = await s.call(first.client, A, "sh.run", [["ls"]], over);
            assert.equal(stale.error?.code, "Refused", JSON.stringify(stale));
        }
        assert.equal(shellCalls(host).length, work, "the old handle reached nothing");
        assert.equal(s.taskAsks(A).length, asks, "nor raised a card");

        // the new client is marked for its own task only: naming the ended T1 still asks as T2
        const p2 = s.call(second.client, A, "sh.run", [["ls"]], { taskId: T1.id, task: { id: T1.id } });
        await s.waitTaskAsk(A, T2.id);
        const ask2 = s.pendingTaskAsk(A, T2.id);
        assert.ok(ask2, "the new client asks as its own task");
        assert.equal(ask2.ask.task?.id, T2.id);
        s.answerAsk(ask2, true);
        const r2 = await p2;
        assert.equal(r2.value?.ok, true, JSON.stringify(r2));
        assert.ok(host.all.some((c) => c.call === "spawn" && c.args?.owner?.run === A), "the second detach's call reached the host");
    } finally { await s.cleanup(); }
});
