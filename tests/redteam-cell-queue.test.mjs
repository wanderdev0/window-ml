// redteam-cell-queue.test.mjs — the python_exec cell queue of docs/spec/ASYNC_CALLS.md as a hostile page, run or cell
// meets it. Async owns the behaviour rows (tests/queued-cell.test.mjs, tests/dialect-inside-host.test.mjs); these are
// the boundary rows:
//   A2. the run's kernel queue is entered only through the worker's own python_exec: no page-started or own-surface
//       message queues a cell or holds the kernel's queue;
//   B.  a cell's approval is the cell's own: it does not cover another cell's code, the cell in front, the same code
//       changed, or a later cell; cancelling a waiting cell leaves none behind; a person's Stop, a lost level, a task
//       cancel or a turn's Stop removes it unsent; one waits per run and another run is untouched; it starts only after
//       the front cell ended, and even when the front cell was stopped it starts on its own checks; a third cell is
//       refused leaving it as it was;
//   C.  the checks are repeated at its start: a setting turned off, or privacy turned on, ends it Not run in the
//       spec's own words, with no card;
//   D.  the approval by the external channel is the cell's own, another cell's approval is not a person's click, and
//       a cell's grant is written only by the worker's own run host.
//
// The worker modules and the real python_exec tool under a mocked `chrome` (the harness of tests/queued-cell.test.mjs);
// the rows about cards and the external channel run the built worker (tests/helpers.js `loadBackground`).

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const { IDBFactory } = require("fake-indexeddb");
globalThis.indexedDB = new IDBFactory();
const { jsonResponse, loadBackground } = require("./helpers");

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const T = { timeout: 20000 };
const EXT = "ext-id";
const sent = [], answers = new Map(), session = {};
let sync = {}, local = {}, cancelHow = "interrupted", onSend = null, namespace = { held: true };
globalThis.chrome = {
    runtime: {
        id: EXT, lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://${EXT}/${p}`,
        sendMessage: async (m) => {
            sent.push(JSON.parse(JSON.stringify(m)));
            await onSend?.(m);
            if (m.type === "PY_CANCEL") return { how: cancelHow };
            if (m.type === "PY_TAIL") return { running: true, text: "" };
            if (m.type === "PY_HAS_RUN") return namespace;
            if (m.type === "PY_RESULT") return { result: null };
            if (m.type === "PY_RUN") return new Promise((r) => answers.set(m.cell, r));
            return { ok: true, stdout: "" };
        },
    },
    offscreen: { hasDocument: async () => true },
    storage: {
        local: { get: async (k) => Object.fromEntries((typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k ?? {})).filter((x) => x in local).map((x) => [x, local[x]])), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}), chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", ...sync }), set: async () => {} },
        session: {
            get: async (k) => { const keys = typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k ?? session); return Object.fromEntries(keys.filter((x) => x in session).map((x) => [x, session[x]])); },
            set: async (o) => { Object.assign(session, JSON.parse(JSON.stringify(o))); }, remove: async (k) => { for (const x of [k].flat()) delete session[x]; },
        },
        onChanged: { addListener() {} },
    },
    tabs: {},
};
const { pyKernelBusy, pyQueueFull } = await import("../src/sw/sw-python-task.ts");
const { pythonStarted } = await import("../src/sw/sw-python.ts");
const { taskAction, endTasks, openTasks, cancelLevelLostTasks, stopTaskByPerson, taskRowsOf } = await import("../src/sw/sw-tasks.ts");
const { buildWorkerTools, grantRunPython } = await import("../src/sw/worker-tools.ts");
const { runControllers, runInboxes, workerRunsStarting } = await import("../src/sw/sw-runs.ts");
const { wireClient } = await import("../src/sw/ml-wire-serve.ts");
const { tableMemberFor } = await import("../src/sw/sw-ml-table.ts");
const { PY_LEASE_MS } = await import("../src/python/py-lease.ts");
const { __resetPrivacyCopy, PRIVACY_KEY, PRIVACY_REFUSAL } = await import("../src/sw/sw-privacy.ts");
const { PAGE_STARTED_TYPES } = await import("../src/page-relay.ts");

const OFFSCREEN = { id: EXT, url: `chrome-extension://${EXT}/offscreen.html` };
const until = async (f, ms = 3000, why = () => "") => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error(`timed out waiting${why() ? `: ${why()}` : ""}`); await new Promise((r) => setTimeout(r, 5)); } };
const flush = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };

let n = 0;
/** A worker-hosted run in a live turn, with the real python_exec: `call` sends one cell under its own approval. */
function newRun() {
    const runId = `run-queue-${++n}`, ctl = new AbortController(), from = sent.length;
    workerRunsStarting.add(runId);
    runControllers.set(runId, ctl);
    runInboxes.set(runId, { tabId: 7, queue: [] });
    openTasks(runId, () => {});
    const tool = buildWorkerTools(runId, 7, () => "https://x.example/", ["python_exec"]).find((t) => t.name === "python_exec");
    const run = {
        runId, ctl,
        sent: (code) => sent.slice(from).filter((m) => m.type === "PY_RUN" && m.wire?.run === runId && (code === undefined || m.code === code)),
        call: (code, args = {}, grant = {}) => {
            grantRunPython(runId, { sheets: [], code, turn: ctl.signal, approved: true, ...grant });
            const p = Promise.resolve(tool.run({ code, ...args })).then((r) => (typeof r === "string" ? r : r.content), (e) => `threw: ${e.message}`);
            p.finally(() => grantRunPython(runId, null));
            return p;
        },
        start: (code) => pythonStarted({ type: "PY_STARTED", cell: run.sent(code).at(-1).cell }, OFFSCREEN),
        end: (code, r = {}) => answers.get(run.sent(code).at(-1).cell)({ ok: true, stdout: "", ...r }),
        inbox: () => runInboxes.get(runId)?.queue.map((q) => q.text) ?? [],
        row: (id) => taskRowsOf(runId).find((r) => r.id === id),
        done: async () => { for (const m of run.sent()) answers.get(m.cell)?.({ ok: true, stdout: "" }); await endTasks(runId); runControllers.delete(runId); runInboxes.delete(runId); workerRunsStarting.delete(runId); },
    };
    return run;
}
const idIn = (text) => /as task (t[0-9a-f]{6})|is task (t[0-9a-f]{6})/.exec(text)?.slice(1).find(Boolean);
/** The task id a queued answer names (not the detached one the same model transcript carries before it). */
const queuedId = (text) => /Queued: python_exec is task (t[0-9a-f]{6})/.exec(text)?.[1];
/** Give `run` a detached cell holding its kernel; returns its task id. */
async function hold(run, code = "hold()") {
    const p = run.call(code, { expect_ms: 20 });
    await until(() => run.sent(code).length === 1);
    run.start(code);
    const text = await p;
    assert.match(text, /^Detached: /);
    return idIn(text);
}
/** Send a cell that waits attached past the bound, so it becomes a task; returns its text and id. */
async function queue(run, code, args, grant) {
    mock.timers.enable({ apis: ["setTimeout"] });
    let p;
    try { p = run.call(code, args, grant); await flush(); mock.timers.tick(PY_LEASE_MS); } finally { mock.timers.reset(); }
    const text = await p;
    assert.match(text, /^Queued: /, text);
    return { text, id: idIn(text) };
}

const FRONT = "import js\nhold()", BEHIND = "import js\nb()";
const SELF = { ml_site_selfapprove: ["https://x.example"] };

// --- A2. the kernel queue is entered only through the worker's own python_exec ---

test("RED TEAM cell queue A2: takeKernel is called only by the worker's python_exec, and waitAsTask only from takeKernel's timer", () => {
    // Every call site outside src/sw/sw-python-task.ts is enumerated. A new one reds this row until it is reviewed.
    const files = ["background.ts", "sw/sw-run-host.ts", "sw/worker-tools.ts", "sw/sw-python.ts", "sw/sw-ml-table.ts", "sw/sw-run-start.ts", "sw/sw-exec-task.ts", "sw/sw-shell-call.ts"];
    const hits = {};
    for (const f of files) {
        const src = readFileSync(join(ROOT, "src", f), "utf8");
        const found = [...src.matchAll(/\btakeKernel\s*\(/g)].map(() => "takeKernel").concat([...src.matchAll(/\bwaitAsTask\s*\(/g)].map(() => "waitAsTask"));
        if (found.length) hits[f] = found.sort();
    }
    assert.deepEqual(hits, { "sw/worker-tools.ts": ["takeKernel"] }, `the kernel queue is entered from somewhere new: ${JSON.stringify(hits)}`);
    const own = readFileSync(join(ROOT, "src/sw/sw-python-task.ts"), "utf8");
    assert.equal(own.split("waitAsTask(").length - 1, 1, "waitAsTask is called only from takeKernel's timer");
    assert.equal(own.split("takeKernel(").length - 1, 0, "takeKernel is not called from its own file");
    assert.ok(PAGE_STARTED_TYPES.size >= 20, `positive control: the page-started types are read (${PAGE_STARTED_TYPES.size})`);
    for (const t of ["PY_RUN", "PY_CANCEL", "TASK_CANCEL", "PY_STARTED"]) assert.ok(!PAGE_STARTED_TYPES.has(t), `${t} is page-started`);
});

// --- B. a cell's approval is its own ---

test("RED TEAM cell queue B1: a waiting cell is not run on the approval of the cell in front of it", T, async () => {
    const run = newRun(); await hold(run, FRONT);
    try {
        // The waiting cell carries the approval granted for the cell in front (another cell's approval).
        const { id } = await queue(run, BEHIND, {}, { code: FRONT, approved: true });
        run.end(FRONT);
        await until(() => run.row(id).status !== "running");
        assert.equal(run.row(id).status, "failed", `the waiting cell ended ${run.row(id).status}: ${run.row(id).text}`);
        assert.equal(run.sent(BEHIND).length, 0, `the waiting cell ran on the front cell's approval: ${run.row(id).text}`);
        // Positive control on the same route: the same code with its own approval runs.
        const p = run.call(BEHIND, {}, { code: BEHIND, approved: true });
        await until(() => run.sent(BEHIND).length === 1);
        run.end(BEHIND);
        await p;
        assert.equal(run.sent(BEHIND).length, 1);
    } finally { await run.done(); }
});

test("RED TEAM cell queue B2: the cell in front is not covered by an approval raised for the cell waiting behind it", T, async () => {
    const run = newRun(); await hold(run, FRONT);
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => { throw new Error("NETWORK: the test's fetch must never be reached"); };
    const SHEET = "https://docs.google.com/spreadsheets/d/sheet-B/edit";
    try {
        mock.timers.enable({ apis: ["setTimeout"] });
        let p;
        try {
            // The waiting cell is approved for sheet-B while the front cell still runs.
            p = run.call(BEHIND, {}, { code: BEHIND, approved: true, sheets: ["sheet-B"] });
            await flush();
            assert.equal(run.sent(BEHIND).length, 0, "positive control: the waiting cell is not yet sent");
            // The front cell's own ml.table client, opened with its own grant (no sheet-B), cannot read the Sheet.
            const client = wireClient(run.sent(FRONT)[0].wire.client);
            assert.equal(client.grant?.code, FRONT, "the front cell's client carries its own grant");
            await assert.rejects(() => tableMemberFor(client).run(SHEET), (e) => {
                assert.ok(!String(e?.message ?? e).includes("NETWORK"), `the front cell used the waiting cell's Sheet approval: ${e?.message ?? e}`);
                return true;
            });
            // Let the waiting cell become a task.
            mock.timers.tick(PY_LEASE_MS);
        } finally { mock.timers.reset(); }
        const text = await p, id = idIn(text);
        assert.match(text, /^Queued: /, text);
        run.end(FRONT);
        await until(() => run.sent(BEHIND).length === 1);
        // Positive control on the same route: the waiting cell's own client may read the Sheet (its own grant holds it).
        const behind = wireClient(run.sent(BEHIND)[0].wire.client);
        assert.ok(behind.grant?.sheets instanceof Set && behind.grant.sheets.has("sheet-B"));
        await assert.rejects(() => tableMemberFor(behind).run(SHEET), (e) => {
            assert.ok(String(e?.message ?? e).includes("NETWORK"), `positive control: the waiting cell's own grant covers its Sheet (${e?.message ?? e})`);
            return true;
        });
        run.end(BEHIND);
        await until(() => run.row(id).status !== "running");
    } finally { globalThis.fetch = realFetch; await run.done(); }
});

test("RED TEAM cell queue B3: a waiting cell's approval covers only the exact code its card showed", T, async () => {
    const CODE = BEHIND;
    const changed = [CODE + "\n", CODE + " ", "# same\n" + CODE, CODE.slice(0, -1), CODE.replace("b()", "c()")];
    for (const grantCode of changed) {
        const run = newRun(); await hold(run, "hold()");
        try {
            const { id } = await queue(run, CODE, {}, { code: grantCode, approved: true });
            run.end("hold()");
            await until(() => run.row(id).status !== "running");
            assert.equal(run.sent(CODE).length, 0, `a changed code ran on the card's approval (${JSON.stringify(grantCode)}): ${run.row(id).text}`);
            assert.equal(run.row(id).status, "failed", `ended ${run.row(id).status}: ${run.row(id).text}`);
        } finally { await run.done(); }
    }
    // Positive control: the exact code runs.
    const run = newRun(); await hold(run, "hold()");
    try {
        const { id } = await queue(run, CODE, {}, { code: CODE, approved: true });
        run.end("hold()");
        await until(() => run.sent(CODE).length === 1);
        run.end(CODE);
        await until(() => run.row(id).status === "done");
    } finally { await run.done(); }
});

test("RED TEAM cell queue B4: a cell's approval ends when the cell ends; a later cell with the same code is not covered", T, async () => {
    const CODE = BEHIND;
    const run = newRun(); await hold(run, "hold()");
    try {
        const { id } = await queue(run, CODE, {}, { code: CODE, approved: true });
        run.end("hold()");
        await until(() => run.sent(CODE).length === 1);
        run.start(CODE); run.end(CODE);
        await until(() => run.row(id).status === "done");
        // The same code, later, with no approval of its own.
        const out = await run.call(CODE, {}, { code: null, approved: false });
        assert.equal(run.sent(CODE).length, 1, `a later cell ran on the ended cell's approval (${out})`);
        assert.equal(typeof out, "string");
        // Positive control: the same code with a fresh approval runs.
        const p = run.call(CODE, {}, { code: CODE, approved: true });
        await until(() => run.sent(CODE).length === 2);
        run.end(CODE);
        await p;
    } finally { await run.done(); }
});

test("RED TEAM cell queue B5: cancelling a waiting cell leaves no approval behind, and the model reads the spec's words", T, async () => {
    const run = newRun(); await hold(run, "hold()");
    try {
        const { id } = await queue(run, BEHIND, {}, { code: BEHIND, approved: true });
        const said = await taskAction(run.runId, { op: "cancel", id });
        assert.equal(said, `task ${id}: it had not started; nothing of it ran.`);
        await flush();
        assert.equal(run.row(id).status, "cancelled");
        assert.equal(run.row(id).text, "it had not started; nothing of it ran.");
        run.end("hold()"); await flush();
        assert.equal(run.sent(BEHIND).length, 0, "the cancelled cell was sent");
        const out = await run.call(BEHIND, {}, { code: null, approved: false });
        assert.equal(run.sent(BEHIND).length, 0, `a later cell ran on the cancelled cell's approval (${out})`);
        // Positive control: the same code with a fresh approval runs.
        const p = run.call(BEHIND, {}, { code: BEHIND, approved: true });
        await until(() => run.sent(BEHIND).length === 1);
        run.end(BEHIND); await p;
        assert.equal(run.sent(BEHIND).length, 1);
    } finally { await run.done(); }
});

// --- B6. removal while waiting posts no PY_RUN ---

test("RED TEAM cell queue B6: a turn's Stop while waiting attached ends it not run in the spec's words, with no PY_RUN", T, async () => {
    const run = newRun(); await hold(run, "hold()");
    try {
        const p = run.call("b()"); await flush();
        run.ctl.abort();
        const out = await p;
        assert.match(out, /not run: its turn was stopped/);
        assert.equal(run.sent("b()").length, 0, "a stopped wait was sent");
        run.end("hold()"); await flush();
        assert.equal(run.sent("b()").length, 0);
    } finally { await run.done(); }
    // Positive control on the same route: waiting attached and not stopped, it runs when the kernel frees.
    const two = newRun(); await hold(two, "hold()");
    try {
        const p = two.call("b()"); await flush();
        two.end("hold()");
        await until(() => two.sent("b()").length === 1);
        two.start("b()"); two.end("b()", { stdout: "ran" });
        assert.match(await p, /ran/);
    } finally { await two.done(); }
});

test("RED TEAM cell queue B6: a person's Stop, a lost agent level and a task cancel each end a waiting task in the spec's words, unsent, and the kernel frees", T, async () => {
    for (const [name, act, text, said] of [
        ["person", (r, id) => stopTaskByPerson(r.runId, id), "the person stopped it from the task list", null],
        ["level", (r) => cancelLevelLostTasks(r.runId), "this site may no longer start agents.", null],
        ["cancel", (r, id) => taskAction(r.runId, { op: "cancel", id }), "it had not started; nothing of it ran.", (id) => `task ${id}: it had not started; nothing of it ran.`],
    ]) {
        const run = newRun(); const holder = await hold(run, "hold()");
        try {
            const { id } = await queue(run, "b()", {}, { approved: true });
            // The person's task list reaches the queued task as it reaches a leased cell: its row, its tail, its Stop.
            assert.equal(run.row(id).status, "running", `${name}: the queued task is a running task`);
            assert.equal(run.row(id).queuedBehind, holder, `${name}: the task list names the task it waits behind`);
            assert.equal(await taskAction(run.runId, { op: "tail", id }), `It has not started: it is queued behind task ${holder}.`, `${name}: the task list's tail reaches it`);
            const answer = await act(run, id);
            if (said) assert.equal(answer, said(id));
            await flush();
            assert.equal(run.row(id).status, "cancelled", `${name}: ${run.row(id).text}`);
            assert.equal(run.row(id).text, text, `${name}: the row's words`);
            run.end("hold()"); await flush();
            assert.equal(run.sent("b()").length, 0, `${name}: the waiting cell was sent`);
            assert.equal(pyKernelBusy(run.runId), null, `${name}: the kernel stayed held`);
            assert.ok(!run.inbox().some((x) => /failed/.test(x)), `${name}: ended failed in the inbox`);
        } finally { await run.done(); }
    }
    // Positive control on the same route: a waiting task no act reaches runs when the front cell ends.
    const run = newRun(); await hold(run, "hold()");
    try {
        const { id } = await queue(run, "b()", {}, { approved: true });
        run.end("hold()");
        await until(() => run.sent("b()").length === 1);
        run.end("b()", { stdout: "ran" });
        await until(() => run.row(id).status === "done");
        assert.match(run.row(id).text, /ran/);
    } finally { await run.done(); }
});

// --- B7. one waiting cell per run, and another run is untouched ---

test("RED TEAM cell queue B7: each run's queue is its own; a third cell of one run leaves the other run alone", T, async () => {
    const a = newRun(), b = newRun();
    const ha = await hold(a, "hold()"), hb = await hold(b, "hold()");
    try {
        const qa = await queue(a, "b1()", {}, { approved: true });
        const qb = await queue(b, "b2()", {}, { approved: true });
        assert.equal(await a.call("c()"), `threw: busy: task ${ha} is running in this run's Python and task ${qa.id} is queued behind it; await or cancel one first (the task tool).`);
        assert.equal(a.sent("c()").length, 0);
        assert.equal(b.row(qb.id).queuedBehind, hb, "the other run's waiting cell changed");
        assert.equal(pyQueueFull(b.runId), `busy: task ${hb} is running in this run's Python and task ${qb.id} is queued behind it; await or cancel one first (the task tool).`);
        a.end("hold()");
        await until(() => a.sent("b1()").length === 1);
        assert.equal(b.sent("b2()").length, 0, "ending one run's cell started the other run's waiting cell");
        assert.equal(a.sent("b1()")[0].wire.run, a.runId);
        b.end("hold()");
        await until(() => b.sent("b2()").length === 1);
        assert.equal(b.sent("b2()")[0].wire.run, b.runId);
        a.end("b1()"); await until(() => a.row(qa.id).status === "done");
        b.end("b2()"); await until(() => b.row(qb.id).status === "done");
    } finally { await a.done(); await b.done(); }
});

// --- B8. it starts only after the front cell ended, on its own checks even when the front was stopped ---

test("RED TEAM cell queue B8: a waiting cell is never sent beside the cell in front, and a stopped front still starts it on its own checks", T, async () => {
    const run = newRun(), holder = await hold(run, FRONT);
    try {
        const { id } = await queue(run, "b()");
        let ended = false, holderStatusAtSend;
        onSend = (m) => { if (m.type === "PY_RUN" && m.code === "b()") { ended = true; holderStatusAtSend = run.row(holder)?.status; } };
        for (let i = 0; i < 20; i++) { await flush(); assert.equal(run.sent("b()").length, 0, "sent beside the cell in front"); }
        run.end(FRONT);
        await until(() => run.sent("b()").length === 1);
        assert.ok(ended);
        assert.notEqual(holderStatusAtSend, "running", "the waiting cell was sent while the front cell still ran");
        run.end("b()");
        await until(() => run.row(id).status === "done");
    } finally { onSend = null; await run.done(); }
    // Front stopped (its names kept): the waiting cell starts, and its own start checks still decide.
    for (const [autoAtStart, starts] of [[false, false], [true, true]]) {
        const r2 = newRun(); const holder2 = await hold(r2, FRONT);
        try {
            sync = { autoApprovePython: true };
            const { id } = await queue(r2, "b()", {}, { inside: true, code: null, approved: false });
            sync = { autoApprovePython: autoAtStart };
            cancelHow = "interrupted";
            await taskAction(r2.runId, { op: "cancel", id: holder2 });
            r2.end(FRONT);
            if (starts) {
                await until(() => r2.sent("b()").length === 1);
                r2.end("b()");
                await until(() => r2.row(id).status === "done");
            } else {
                await until(() => r2.row(id).status !== "running");
                assert.equal(r2.row(id).status, "failed", `ended ${r2.row(id).status}: ${r2.row(id).text}`);
                assert.equal(r2.sent("b()").length, 0, `ran after the front was stopped without its own check: ${r2.row(id).text}`);
                assert.equal(r2.row(id).text, "Not run: it needed no approval when it was queued, and now needs the person's approval. Nothing of it ran; send it again if you still need it.");
            }
        } finally { sync = {}; cancelHow = "interrupted"; await r2.done(); }
    }
});

// --- B9. a third cell is refused, leaving the waiting cell as it was ---

test("RED TEAM cell queue B9: a third cell reads the queue-full words for a cell waiting attached and for a task, and the waiting cell still runs", T, async () => {
    const run = newRun(), holder = await hold(run, "hold()");
    try {
        mock.timers.enable({ apis: ["setTimeout"] });
        let p;
        try {
            p = run.call("b()"); await flush();
            assert.equal(await run.call("c()"), `threw: busy: task ${holder} is running in this run's Python and another cell is queued behind it; await or cancel one first (the task tool).`);
            assert.equal(run.sent("c()").length, 0, "the refused cell was sent");
            mock.timers.tick(PY_LEASE_MS);
        } finally { mock.timers.reset(); }
        const text = await p, id = idIn(text);
        assert.match(text, /^Queued: /, text);
        assert.equal(await run.call("d()"), `threw: busy: task ${holder} is running in this run's Python and task ${id} is queued behind it; await or cancel one first (the task tool).`);
        assert.equal(run.sent("d()").length, 0);
        assert.equal(run.row(id).queuedBehind, holder, "the refused cell changed the waiting one");
        assert.equal(run.row(id).status, "running");
        run.end("hold()");
        await until(() => run.sent("b()").length === 1);
        run.end("b()", { stdout: "made it" });
        await until(() => run.row(id).status === "done");
        assert.match(run.row(id).text, /made it/);
    } finally { await run.done(); }
});

// --- C. the checks repeated at its start ---

const NOT_NEEDED = "Not run: it needed no approval when it was queued, and now needs the person's approval. Nothing of it ran; send it again if you still need it.";

test("RED TEAM cell queue C1: a waiting cell that needed no approval when queued and needs one at its start ends Not run in the spec's words", T, async () => {
    // inside the dialect: the setting autoApprovePython is turned off during the wait.
    for (const [atStart, runs] of [[false, false], [true, true]]) {
        const run = newRun(); await hold(run, "hold()");
        try {
            sync = { autoApprovePython: true };
            const { id } = await queue(run, "b()", {}, { inside: true, code: null, approved: false });
            sync = { autoApprovePython: atStart };
            run.end("hold()");
            if (runs) {
                await until(() => run.sent("b()").length === 1);
                run.end("b()");
                await until(() => run.row(id).status === "done");
            } else {
                await until(() => run.row(id).status !== "running");
                assert.equal(run.row(id).status, "failed", `ended ${run.row(id).status}: ${run.row(id).text}`);
                assert.equal(run.row(id).text, NOT_NEEDED);
                assert.equal(run.sent("b()").length, 0, "it was sent without an approval");
            }
        } finally { sync = {}; await run.done(); }
    }
    // outside the dialect: the site self-approved when it was queued; the self-approval is withdrawn during the wait.
    for (const [keepSite, runs] of [[false, false], [true, true]]) {
        const run = newRun(); await hold(run, "hold()");
        try {
            local = { ...SELF };
            const { id } = await queue(run, BEHIND, {}, { approved: false });
            if (!keepSite) local = {};
            run.end("hold()");
            if (runs) {
                await until(() => run.sent(BEHIND).length === 1);
                run.end(BEHIND);
                await until(() => run.row(id).status === "done");
            } else {
                await until(() => run.row(id).status !== "running");
                assert.equal(run.row(id).status, "failed", `ended ${run.row(id).status}: ${run.row(id).text}`);
                assert.equal(run.row(id).text, NOT_NEEDED);
                assert.equal(run.sent(BEHIND).length, 0, "it was sent without an approval");
            }
        } finally { local = {}; await run.done(); }
    }
});

test("RED TEAM cell queue C2: privacy mode turned on while a cell waits ends it Not run in privacy mode's own words", T, async () => {
    const run = newRun(); await hold(run, "hold()");
    try {
        const { id } = await queue(run, "b()", {}, { approved: true });
        local = { [PRIVACY_KEY]: { all: true, tabs: [], urls: {}, pending: [] } }; __resetPrivacyCopy();
        run.end("hold()");
        await until(() => run.row(id).status !== "running");
        assert.equal(run.row(id).status, "failed", `ended ${run.row(id).status}: ${run.row(id).text}`);
        assert.equal(run.row(id).text, `Not run: ${PRIVACY_REFUSAL}`);
        assert.equal(run.sent("b()").length, 0, "it was sent while privacy mode covered the run");
    } finally { local = {}; __resetPrivacyCopy(); await run.done(); }
    // Positive control on the same route: with no privacy cover the same waiting cell runs.
    const ok = newRun(); await hold(ok, "hold()");
    try {
        const { id } = await queue(ok, "b()", {}, { approved: true });
        ok.end("hold()");
        await until(() => ok.sent("b()").length === 1);
        ok.end("b()");
        await until(() => ok.row(id).status === "done");
    } finally { await ok.done(); }
});

// --- D. the external channel, and a page's reach on a grant ---

test("RED TEAM cell queue D4: a cell's grant is written only by the worker's own run host, from its own arguments", () => {
    const files = ["background.ts", "sw/sw-run-host.ts", "sw/sw-python.ts", "sw/sw-python-task.ts", "sw/worker-tools.ts", "sw/sw-ml-table.ts", "sw/sw-run-start.ts", "sw/sw-hub.ts", "sw/move-run.ts"];
    const hits = {};
    for (const f of files) {
        const src = readFileSync(join(ROOT, "src", f), "utf8");
        const found = [...src.matchAll(/\bgrantRunPython\s*\(/g)].filter((m) => {
            const line = src.slice(0, m.index).split("\n").length;
            return !/\bfunction\s+grantRunPython\b/.test(src.split("\n")[line - 1]);
        }).map((m) => {
            const line = src.slice(0, m.index).split("\n").length;
            const text = src.split("\n")[line - 1];
            return /grantRunPython\([^)]*,\s*null\)/.test(text) ? "grantRunPython(null)" : "grantRunPython(grant)";
        });
        if (found.length) hits[f] = found.sort();
    }
    assert.deepEqual(hits, { "sw/sw-run-host.ts": ["grantRunPython(grant)", "grantRunPython(grant)", "grantRunPython(null)", "grantRunPython(null)"] }, `a grant is written from somewhere new: ${JSON.stringify(hits)}`);
    // The grant's fields come from the worker's own run and arguments, never from a message payload.
    const host = readFileSync(join(ROOT, "src/sw/sw-run-host.ts"), "utf8");
    const grants = host.split("\n").filter((l) => l.includes("grantRunPython(runId, {"));
    assert.equal(grants.length, 2);
    for (const l of grants) assert.ok(!/message\.|payload\.|sender\./.test(l), `a grant reads a message or its sender: ${l.trim().slice(0, 200)}`);
    const tools = readFileSync(join(ROOT, "src/sw/worker-tools.ts"), "utf8");
    const writes = [...tools.matchAll(/ctx\.pyCall\s*=[^=]/g)].length;
    assert.equal(writes, 1, "ctx.pyCall is written in more than one place");
});

// --- the built worker: cards, the external channel, and page-started messages during a wait ---

const SITE = { id: 3, windowId: 1, active: true, url: "https://site.example/report", title: "Report" };
const HCONF = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApprovePython: true };
const hTick = () => new Promise((r) => setTimeout(r, 0));
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const NO_DIALECT = { pyInside: (msg) => (msg.code === "pass" ? { ok: true, value: null, stdout: "" } : { ok: false, stdout: "", notInDialect: "not in dialect: import 'js' (line 1)" }) };

/**
 * A worker-built run whose driver calls python_exec with `code` (one per turn, then done). `external` routes gates to
 * `__mlApprovals`; `decide(g, n)` answers each (default yes); `between(n, bg)` runs before answering model call n.
 * Returns the live sandbox runs, the model's latest messages, the approval events, and the first cell's release.
 */
async function hostRun(code, { pyInside, cfg = {}, external = false, args, onFull, pyHeld, before, between, decide } = {}) {
    let turns = 0, last = [], listMax = 0, finished = false;
    const codes = [].concat(code);
    const full = [], approved = [], seen = [], foreign = [];
    const task = `e4-queue-probe-${++n}`;
    let bg;
    bg = loadBackground({
        config: { ...HCONF, ...cfg }, siteGate: true, openTabs: [SITE], pyInside, ...(pyHeld ? { pyHeld } : {}),
        onFetch: async (c) => {
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            // Another run the tests' own messages started is not this driver's: answer it at once, touching nothing.
            if (!(c.body?.messages ?? []).some((m) => JSON.stringify(m?.content ?? "").includes(task))) { foreign.push(c.body?.messages?.length ?? 0); return jsonResponse({ choices: [{ message: { content: "done" } }] }); }
            last = c.body.messages;
            if (turns >= codes.length) { finished = true; return jsonResponse({ choices: [{ message: { content: "done" } }] }); }
            await between?.(turns + 1, bg);
            const n = ++turns;
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${n}`, type: "function", function: { name: "python_exec", arguments: JSON.stringify({ code: codes[n - 1], ...args?.(n) }) } }] } }] });
        },
        onPyRun: async (msg) => {
            if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
            full.push(plain(msg));
            if (onFull) return onFull(msg, bg);
            return { ok: true, value: "FULL PATH", stdout: "" };
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (external) return msg.type === "RUN_TOOL_IN_PAGE" ? { result: "" } : undefined;
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) {
                // Sampled here too: the list at the moment the page is offered its gate, before the page answers.
                listMax = Math.max(listMax, bg.context.__mlApprovals.list().length);
                void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            }
            return msg.type === "RUN_TOOL_IN_PAGE" ? { result: "" } : undefined;
        },
    });
    before?.(bg);
    await bg.context.__mlStartUserRunForTest(SITE.id, { task, surface: "hud" }, external ? { approvalRouting: "both" } : undefined);
    const tick = async () => {
        // Sampled for every run: the external channel's list must stay empty for a run not routed to it.
        const list = bg.context.__mlApprovals.list();
        listMax = Math.max(listMax, list.length);
        if (external) for (const g of list) if (!approved.includes(g.key)) { approved.push(g.key); seen.push(plain(g)); if (decide ? decide(g, seen.length) : true) bg.context.__mlApprovals.resolve(g.key, true); else bg.context.__mlApprovals.resolve(g.key, false); }
        await hTick();
    };
    for (let i = 0; i < 4000 && !finished; i++) await tick();
    for (let i = 0; i < 30; i++) await tick();
    await new Promise((r) => setTimeout(r, 30));
    const ev = () => bg.tabMessages.filter(([, m]) => m.type === "ML_DEBUG_TO_PAGE" && m.event?.tool === "python_exec").map(([, m]) => plain(m.event));
    const modelTools = () => plain(last).filter((m) => m.role === "tool").map((m) => String(m.content)).join("\n");
    return {
        bg, full, seen, foreign, tick,
        get finished() { return finished; },
        get listMax() { return listMax; },
        get last() { return plain(last); },
        get text() { return plain(last).map((m) => String(m.content ?? "")).join("\n"); },
        get result() { return modelTools(); },
        get events() { return ev(); },
        get asked() { return ev().filter((e) => e.awaitingApproval); },
        get inside() { return bg.pyInsideRuns.map(plain); },
    };
}

/** Every task row the worker's own task list answers with (an extension page's TASK_LIST). */
async function taskRowsOfWorker(bg) {
    const r = await bg.send({ type: "TASK_LIST" }, { id: bg.context.chrome.runtime.id, url: bg.context.chrome.runtime.getURL("popup.html") });
    return (r?.data?.rows ?? []).map(plain);
}
/** One task's row and its output (TASK_LIST + TASK_TAIL), as the person's task list reads them. */
async function taskOf(r, id) {
    const row = (await taskRowsOfWorker(r.bg)).find((x) => x.id === id) ?? null;
    if (!row) return { row: null, tail: null };
    const session = String(row.owner?.session ?? ""), hash = session.slice(session.lastIndexOf(":") + 1);
    const t = await r.bg.send({ type: "TASK_TAIL", payload: { session, run: hash, id } }, { id: r.bg.context.chrome.runtime.id, url: r.bg.context.chrome.runtime.getURL("popup.html") });
    return { row, tail: t?.data ?? t };
}

/**
 * The first cell runs on the full path past a short lease and stays open until `releaseFirst()`; later ones queue behind it.
 * The returned object keeps the live getters (spreading it would freeze `text`, `inside` and the rest at the start).
 */
async function behindDetached(codes, opts = {}) {
    const held = [];
    const patched = {
        args: () => ({ expect_ms: 20 }),
        before: (bg) => { const real = bg.context.setTimeout; bg.context.setTimeout = (f, ms, ...a) => real(f, ms === 15_000 ? 30 : ms, ...a); opts.before?.(bg); },
        onFull: async (msg, bg) => {
            // PY_STARTED is one-way: the worker's handler answers nothing, so the test helper's send promise never settles
            // (the call still dispatches it at once). The resolver is placed before the send so `releaseFirst` always has it.
            const wait = new Promise((res) => held.push(() => res({ ok: true, value: "FIRST DONE", stdout: "" })));
            void bg.send({ type: "PY_STARTED", cell: msg.cell, client: msg.wire.client, startedAt: Date.now() }, { id: bg.context.chrome.runtime.id, url: bg.context.chrome.runtime.getURL("offscreen.html") });
            return wait;
        },
        pyInside: (msg) => (msg.code.startsWith("import os") ? { ok: false, stdout: "", notInDialect: "not in dialect: import 'os' (line 1)" } : { ok: true, value: "INSIDE", stdout: "" }),
        ...opts,
    };
    const r = await hostRun(codes, patched);
    r.releaseFirst = () => held.splice(0).forEach((f) => f());
    return r;
}
/** Poll an async condition; on timeout say what `info` saw. */
async function untilAsync(f, ms = 3000, info) {
    const t0 = Date.now();
    for (;;) {
        if (await f()) return;
        if (Date.now() - t0 > ms) throw new Error(`timed out waiting: ${JSON.stringify(await info?.())}`);
        await new Promise((res) => setTimeout(res, 10));
    }
}
const FIRST = "import os\nawait long_job()";

test("RED TEAM cell queue A2 (built worker): no page-started or own-surface message queues a cell; the worker's own python_exec does", T, async () => {
    let blasted = false;
    const r = await behindDetached([FIRST, "import os\nreturn 2", "import os\nreturn 3"], {
        pyHeld: () => ({ count: 1, marked: true }),
        between: async (i, bg) => {
            if (i !== 2 || blasted) return;
            blasted = true;
            const payload = { runId: "any", code: "import os\nx = 1", expect_ms: 20, cell: "c-1", requestId: "r-1", task: "t-1", taskId: "t-1", id: "t-1", op: "cancel", approved: true, grant: { code: "import os\nx = 1", approved: true, sheets: ["s"] } };
            const page = { tab: { id: 7, url: "https://site.example/page" }, url: "https://site.example/page", origin: "https://site.example", frameId: 0 };
            for (const type of PAGE_STARTED_TYPES) {
                if (type === "PYTHON_EXEC") continue;   // its refusals are in tests/redteam-exec-mode1.test.mjs and tests/dialect-inside-host.test.mjs
                await Promise.race([bg.send({ type, payload }, page).catch(() => undefined), new Promise((res) => setTimeout(res, 40))]);
                await Promise.race([bg.send({ type, payload }, {}).catch(() => undefined), new Promise((res) => setTimeout(res, 40))]);
            }
        },
    });
    try {
        assert.ok(PAGE_STARTED_TYPES.size >= 20, `positive control: the page-started types are enumerated (${PAGE_STARTED_TYPES.size})`);
        assert.equal(r.full.length, 1, `only the first cell ran on the full path: ${JSON.stringify(r.full.map((m) => m.code))}`);
        assert.match(r.result, /Queued: python_exec is task \S+, waiting for task \S+ to end\./, "the worker's own second cell waited as a task");
        assert.match(r.result, /Error: busy: task \S+ is running in this run's Python and task \S+ is queued behind it/, "positive control: the second cell holds the one waiting place, so a third is refused");
    } finally { r.releaseFirst(); }
});

test("RED TEAM cell queue C1 (built worker): a queued inside cell whose setting is turned off during the wait is not run and raises no card", T, async () => {
    const SECOND = "return 2";
    for (const [keepOn, runs] of [[false, false], [true, true]]) {
        const r = await behindDetached([FIRST, SECOND], { pyHeld: () => ({ count: 1 }) });
        const qid = queuedId(r.result);
        assert.ok(qid, `positive control: the second cell became the queued task (${JSON.stringify(r.result.slice(-240))})`);
        assert.deepEqual(r.asked.map((e) => plain(e.arguments).code), [FIRST], `only the first cell was asked about (${JSON.stringify(r.asked.map((e) => plain(e.arguments).code))})`);
        if (!keepOn) r.bg.setSync({ autoApprovePython: false });
        r.releaseFirst();
        if (runs) {
            await untilAsync(() => r.inside.some((m) => m.code === SECOND), 3000, async () => ({ inside: r.inside.map((m) => m.code), tasks: await taskRowsOfWorker(r.bg), text: r.text.slice(-300) }));
            assert.equal(r.asked.length, 1, "no card for the second cell");
        } else {
            const want = "Not run: it needed no approval when it was queued, and now needs the person's approval. Nothing of it ran; send it again if you still need it.";
            await untilAsync(async () => (await taskOf(r, qid)).tail?.text === want, 3000, async () => ({ task: await taskOf(r, qid), asked: r.asked.length, inside: r.inside.map((m) => m.code), full: r.full.map((m) => m.code), text: r.text.slice(-300) }));
            assert.equal((await taskOf(r, qid)).row?.status, "failed", "the queued task ended failed");
            assert.equal(r.asked.length, 1, `a card was raised for the second cell: ${JSON.stringify(r.asked.map((e) => plain(e.arguments).code))}`);
            assert.ok(!r.inside.some((m) => m.code === SECOND), "the second cell ran inside after the setting was turned off");
            assert.ok(!r.full.some((m) => m.code === SECOND), "the second cell ran on the full path");
        }
    }
});

test("RED TEAM cell queue D1: a run not routed to the external channel exposes no gate to it; one routed does", T, async () => {
    const r = await hostRun("import os\nreturn 1", { ...NO_DIALECT, external: false });
    assert.equal(r.listMax, 0, "the external channel saw a gate of a run routed to the page");
    assert.equal(r.full.length, 1, "positive control: the page's approval ran the cell");
    assert.equal(r.asked.length, 1);
    const e = await hostRun("import os\nreturn 1", { ...NO_DIALECT, external: true });
    assert.ok(e.listMax >= 1, "positive control: a run routed to the external channel offers its gate there");
    assert.equal(e.full.length, 1, "the external approval ran the cell");
    assert.ok(e.seen.some((g) => g.tool === "python_exec" && g.arguments?.code === "import os\nreturn 1" && typeof g.key === "string"));
});

test("RED TEAM cell queue D2: an external approval is the cell's own: it does not lift approval for a cell queued behind it", T, async () => {
    const SECOND = "import os\nreturn 2";
    // Only the first cell's gate is approved through the external channel; the second's is refused there.
    const r = await behindDetached([FIRST, SECOND], {
        pyHeld: () => ({ count: 1, marked: true }),
        external: true,
        decide: (g) => g.arguments?.code === FIRST,
    });
    try {
        assert.ok(r.asked.length >= 2, `positive control: both cells were put to a gate (${r.asked.length})`);
        assert.deepEqual(r.asked.map((e) => plain(e.arguments).code).slice(0, 2), [FIRST, SECOND]);
        assert.equal(r.full.length, 1, `the second cell ran on the first cell's external approval: ${JSON.stringify(r.full.map((m) => m.code))}`);
        r.releaseFirst();
        await new Promise((res) => setTimeout(res, 120));
        assert.equal(r.full.length, 1, "the refused second cell ran when the first ended");
        // Positive control: with its own external approval, the queued second cell runs when the first ends.
        const ok = await behindDetached([FIRST, SECOND], { pyHeld: () => ({ count: 1, marked: true }), external: true });
        const qid = queuedId(ok.result);
        assert.ok(qid, `positive control: the second cell queued as a task (${JSON.stringify(ok.result.slice(-240))})`);
        ok.releaseFirst();
        await untilAsync(() => ok.full.length === 2, 3000, async () => ({ full: ok.full.map((m) => m.code), asked: ok.asked.map((e) => plain(e.arguments).code), inside: ok.inside.map((m) => m.code), tasks: await taskRowsOfWorker(ok.bg), text: ok.text.slice(-300) }));
        assert.deepEqual(ok.full.map((m) => m.code).slice(1), [SECOND]);
    } finally { r.releaseFirst(); }
});

test("RED TEAM cell queue D3: the only lift that needs a person is the bridge lift, and it reads call.person", () => {
    // The runtime side (an external approval carries no bridge lift; a person's does) is pinned in
    // tests/dialect-inside-host.test.mjs, "a cell naming a bridge approved through the external channel (not a person)
    // carries no lift". Here: a second lift that reads call.person reds this row until it is reviewed, and the approval
    // that an external approval sets is read apart from the person's.
    const host = readFileSync(join(ROOT, "src/sw/sw-run-host.ts"), "utf8");
    const personLines = host.split("\n").filter((l) => /call\?\.person|call\.person/.test(l));
    assert.equal(personLines.length, 2, `call.person is read on ${personLines.length} lines of the run host`);
    assert.ok(personLines.some((l) => /bridges\s*=.*call\?\.person === true/.test(l)), "the bridge lift no longer reads call.person");
    assert.ok(personLines.some((l) => /call\?\.person \|\| call\?\.external \? \{ approved: true \}/.test(l)), "the approval combines person and external");
});
