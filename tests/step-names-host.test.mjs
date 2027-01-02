// step-names-host.test.mjs — which names a python_exec cell set, as the BUILT worker records them (docs/spec/CELL_FACTS.md, "The
// names a cell set"): on the DONE event of an attached cell, by one `agent-step-names` event for a detached one, and never
// in anything the model or a page's own cell reads. The built worker in node:vm; the offscreen document is played.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, runIdOf } = require("./helpers");
const { IDBFactory, IDBObjectStore } = require("fake-indexeddb");
const PAGE_RUN = runIdOf("page-run");

const T = { timeout: 30000 };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Waits until `seen()` holds, 10 s at most: the assertion after it says what was missing. */
const until = async (seen) => { for (let i = 0; i < 2000 && !seen(); i++) await sleep(5); };
const SITE = { id: 3, windowId: 1, active: true, url: "https://site.example/report", title: "Report" };
const CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApprovePython: true, autoApproveReadonly: true };
/** An extension page, as the browser stamps it. */
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const NS = "11111111-2222-3333-4444-555555555555";
const NAMES = { ns: NS, order: 0, set: ["zebra_total"], gone: [] };
const OUTSIDE = "import os\nzebra_total = 1";

/**
 * A worker-built run whose model makes `calls`, each a python_exec cell (or `{ tool, times }`, that many calls of another tool), then answers. `cell(msg, n)`
 * plays the full path's nth cell; `detach` keeps it past its lease until `whileHeld` is through; `store` keeps the
 * session in a store; `stopIn` presses the run's Stop while a cell runs, before it answers; `sent` waits for a detached
 * cell's names event, which a slow read of the store can hold for longer than any fixed wait.
 */
async function run(calls, { cell = () => ({}), detach = false, inside, local, whileHeld, store = false, stopIn = false, sent = false } = {}) {
    const bodies = [], events = [];
    let bg, n = 0, id, release, stopped = false;
    const held = new Promise((r) => { release = r; });
    bg = loadBackground({
        config: CONFIG, siteGate: true, openTabs: [SITE], ...(local ? { local } : {}), ...(store ? { indexedDB: new IDBFactory() } : {}),
        pyInside: (msg) => msg.code === "pass" ? { ok: true, value: null, stdout: "" } : inside?.(msg) ?? { ok: false, stdout: "", notInDialect: "import 'os'" },
        onFetch: (c) => {
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            bodies.push(JSON.stringify(c.body));
            if (store && bodies.length === 1) bg.context.__mlKeepSessionForTest(id);
            const call = calls[bodies.length - 1];
            return jsonResponse({ choices: [{ message: call ? { content: null, tool_calls: Array.from({ length: call.times ?? 1 }, (_, i) => ({ id: `c${bodies.length}-${i}`, type: "function", function: { name: call.tool ?? "python_exec", arguments: JSON.stringify(call.tool ? { i } : call) } })) } : { content: "done" } }] });
        },
        onPyRun: async (msg) => {
            if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
            if (detach) {
                void bg.send({ type: "PY_STARTED", cell: msg.cell, client: msg.wire.client, startedAt: Date.now() }, { id: bg.context.chrome.runtime.id, url: bg.context.chrome.runtime.getURL("offscreen.html") });
                await held;
            }
            if (stopIn) { await bg.send({ type: "CANCEL_RUN", payload: { runId: id } }, EXT); await sleep(30); stopped = true; }
            return { ok: true, value: "FULL", stdout: "", names: NAMES, ...cell(msg, n++) };
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE") {
                events.push(plain(msg.event)); id = msg.event.id;
                if (msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            }
            return msg.type === "RUN_TOOL_IN_PAGE" ? { result: "" } : undefined;
        },
    });
    await bg.context.__mlStartUserRunForTest(SITE.id, { task: "compute", surface: "hud" });
    for (let i = 0; i < 600 && bodies.length <= calls.length && !stopped; i++) await sleep(5);
    await sleep(20);
    if (detach) { const after = await whileHeld?.(bg, id, events); release(); await after?.(); if (sent) await until(() => events.some((e) => e.kind === "agent-step-names")); await sleep(sent ? 50 : 150); }
    const steps = events.filter((e) => e.kind === "agent-step" && e.tool === "python_exec" && !e.pending && e.result !== undefined);
    return { bg, id, events, steps, late: events.filter((e) => e.kind === "agent-step-names"), bodies, end: () => bg.context.__mlCancelAllRunsForTest() };
}

// --- an attached cell ---

test("an approved cell's names are on its step, and in nothing the model was sent", T, async () => {
    const r = await run([{ code: OUTSIDE }]);
    assert.deepEqual(r.steps.map((s) => s.names), [NAMES]);
    assert.deepEqual(r.late, [], "no event of its own");
    assert.ok(r.bodies.at(-1).includes("FULL"), "positive control: the model read the result");
    assert.ok(!r.bodies.some((b) => b.includes(NS) || b.includes('"names"')));
});

test("a cell tried inside keeps its names; one refused there and then approved has the approved run's alone", T, async () => {
    const inside = await run([{ code: "zebra_total = 1" }], { inside: () => ({ ok: true, value: 1, stdout: "", names: { ...NAMES, order: 5 } }) });
    assert.equal(inside.steps[0].names.order, 5);
    const twice = await run([{ code: OUTSIDE }], { inside: () => ({ ok: false, stdout: "", notInDialect: "import 'os'", names: { ...NAMES, order: 1 } }), cell: () => ({ names: { ...NAMES, order: 2 } }) });
    assert.deepEqual(twice.steps.map((s) => s.names?.order), [2]);
});

test("a cell that failed has its names; a record naming what its source does not hold is none", T, async () => {
    const r = await run([{ code: OUTSIDE }, { code: OUTSIDE }], { cell: (_m, n) => n === 0 ? { ok: false, error: "ValueError: x" } : { names: { ...NAMES, set: ["elsewhere"] } } });
    assert.deepEqual(r.steps.map((s) => s.names), [NAMES, undefined]);
});

test("a cell stopped while it runs has no names on its step, though its answer carried them", T, async () => {
    const r = await run([{ code: OUTSIDE }], { stopIn: true });
    const done = r.events.filter((e) => e.kind === "agent-step" && e.tool === "python_exec" && !e.pending && !e.awaitingApproval);
    assert.equal(done.at(-1)?.stoppedMidCall, true, `positive control: the call was stopped: ${JSON.stringify(done).slice(0, 400)}`);
    assert.deepEqual(r.events.filter((e) => "names" in e), []);
});

test("a cell tried inside, then approved and stopped while it runs, has no names on its step, the first try's neither", T, async () => {
    const r = await run([{ code: OUTSIDE }], { stopIn: true, inside: () => ({ ok: false, stdout: "", notInDialect: "import 'os'", names: { ...NAMES, order: 1 } }) });
    const done = r.events.filter((e) => e.kind === "agent-step" && e.tool === "python_exec" && !e.pending && !e.awaitingApproval);
    assert.equal(done.at(-1)?.stoppedMidCall, true, "positive control: the call was stopped");
    assert.deepEqual(r.events.filter((e) => "names" in e), []);
});

// --- a detached cell ---

test("a detached cell's names come once, by their own event, to its finished step", T, async () => {
    const r = await run([{ code: OUTSIDE, expect_ms: 20 }], { detach: true, sent: true });
    try {
        assert.match(r.steps[0].result, /Detached: python_exec/, "positive control: it detached");
        assert.equal("names" in r.steps[0], false);
        assert.deepEqual(r.late.map((e) => [e.step, e.names]), [[r.steps[0].seq, NAMES]]);
        assert.ok(!r.bodies.some((b) => b.includes(NS)), "the model reads nothing of it");
    } finally { await r.end(); }
});

test("a detached cell that failed sends its names; a cancelled one sends none", T, async () => {
    const failed = await run([{ code: OUTSIDE, expect_ms: 20 }], { detach: true, sent: true, cell: () => ({ ok: false, error: "ValueError: x" }) });
    try { assert.equal(failed.late.length, 1); } finally { await failed.end(); }
    const cancelled = await run([{ code: OUTSIDE, expect_ms: 20 }], { detach: true, whileHeld: async (bg, id, events) => {
        const task = /\btask (t[0-9a-f]{6})\b/.exec(JSON.stringify(events));
        void bg.send({ type: "TASK_CANCEL", payload: { session: `local:${id}`, run: id, id: task[1] } }, EXT);
        await sleep(50);
    } });
    assert.match(cancelled.steps[0].result, /Detached: python_exec/, "positive control: it detached");
    assert.deepEqual(cancelled.late, []);
});

test("a detached cell of a run privacy mode covers sends no names", T, async () => {
    const SALT = "a".repeat(64);
    const urls = { 77: createHash("sha256").update(`${SALT}\n${SITE.url}`).digest("hex") };
    const r = await run([{ code: OUTSIDE, expect_ms: 20 }], { detach: true, local: { privacyModeSalt: SALT }, whileHeld: async (bg) => { await bg.setLocal({ privacyMode: { all: false, tabs: [SITE.id], urls, pending: [] } }); await sleep(20); } });
    try {
        assert.match(r.steps[0].result, /Detached: python_exec/, "positive control: it detached");
        assert.deepEqual(r.late, []);
    } finally { await r.end(); }
});

// --- a detached cell whose step has left the worker's memory ---

/** More steps than the index holds events of one session (500), so every step before them leaves its ring. */
const PUSHES_OUT = { tool: "no_such_tool", times: 510 };
const LATE = [{ code: OUTSIDE, expect_ms: 20 }, PUSHES_OUT];

/** Holds the next read of a session's stored events: `begun` resolves once it is asked, `finish` lets it answer. */
function holdNextRead() {
    const real = IDBObjectStore.prototype.getAll;
    let begin, finish;
    const begun = new Promise((r) => { begin = r; }), gate = new Promise((r) => { finish = r; });
    const undo = () => { IDBObjectStore.prototype.getAll = real; };
    IDBObjectStore.prototype.getAll = function (...a) {
        const req = real.apply(this, a);
        if (this.name !== "events") return req;
        undo();
        const answer = { result: undefined, onsuccess: null, onerror: null };
        req.onsuccess = () => { begin(); void gate.then(() => { answer.result = req.result; answer.onsuccess?.(); }); };
        return answer;
    };
    return { begun, finish, undo };
}
/** Runs {@link LATE}, does `meanwhile(bg, id)` while the step is being read from the store, and lets the read finish. */
async function duringRead(meanwhile, sent = false) {
    let hold;
    try {
        return await run(LATE, { detach: true, store: true, sent, local: { privacyModeSalt: "a".repeat(64) }, whileHeld: async (bg, id) => {
            hold = holdNextRead();
            return async () => {
                await Promise.race([hold.begun, sleep(5000).then(() => { throw new Error("the step was never read from the store"); })]);
                await meanwhile(bg, id);
                hold.finish();
            };
        } });
    } finally { hold?.undo(); }
}

test("a detached cell whose step is no longer in memory gets its names once, from the stored step", T, async () => {
    const r = await run(LATE, { detach: true, store: true, sent: true });
    try { assert.deepEqual(r.late.map((e) => [e.step, e.names]), [[r.steps[0].seq, NAMES]]); } finally { await r.end(); }
});

test("a run covered, or a session deleted, while its step is read from the store is sent no names", T, async () => {
    const port = (bg) => { const p = bg.connect("ml-sessions", { url: EXT.url }); p.send({ type: "sessions" }); return p; };
    let control;
    const plainRead = await duringRead(async () => { control = true; }, true);
    try { assert.equal(control && plainRead.late.length, 1, "positive control: a held read alone changes nothing"); } finally { await plainRead.end(); }
    const urls = { 77: createHash("sha256").update(`${"a".repeat(64)}\n${SITE.url}`).digest("hex") };
    let page;
    const covered = await duringRead(async (bg) => { page = port(bg); await bg.setLocal({ privacyMode: { all: false, tabs: [SITE.id], urls, pending: [] } }); await sleep(20); });
    try {
        assert.deepEqual(covered.late, []);
        assert.ok(!JSON.stringify(page.messages).includes("agent-step-names"));
    } finally { await covered.end(); }
    let res;
    const gone = await duringRead(async (bg, id) => {
        page = port(bg);
        page.send({ type: "cmd", id: 1, command: { type: "session.delete", session: { runtime: "local", hash: id } } });
        for (let i = 0; i < 200 && !res; i++) { await sleep(5); res = page.messages.find((m) => m.type === "result" && m.id === 1)?.result; }
        assert.equal(res?.ok, true, `positive control: the session was deleted: ${JSON.stringify(res)}`);
    });
    try {
        assert.deepEqual(gone.late, []);
        assert.ok(!JSON.stringify(page.messages).includes("agent-step-names"));
    } finally { await gone.end(); }
});

// --- a document that loads in the run's tab ---

test("a detached cell's names are in the history a new document in the tab is sent, once", T, async () => {
    const r = await run([{ code: OUTSIDE, expect_ms: 20 }], { detach: true, sent: true, local: { ml_site_always: ["https://site.example"] } });
    try {
        assert.equal(r.late.length, 1, "positive control: the event was sent");
        const before = r.events.length;
        void r.bg.send({ type: "SHELL_LISTENING" }, { tab: { ...SITE }, url: SITE.url, origin: "https://site.example", frameId: 0, documentId: "doc-new" });
        await until(() => r.events.slice(before).some((e) => e.kind === "agent-step-names"));
        await sleep(50);
        const replayed = r.events.slice(before);
        assert.ok(replayed.some((e) => e.kind === "agent-step" && e.seq === r.late[0].step), "positive control: the history was sent");
        assert.deepEqual(replayed.filter((e) => e.kind === "agent-step-names").map((e) => [e.step, e.names]), [[r.late[0].step, NAMES]]);
    } finally { await r.end(); }
});

// --- what a page is answered ---

test("a page's own cell is answered without names", T, async () => {
    const bg = loadBackground({ config: CONFIG, siteGate: true, openTabs: [SITE], local: { ml_site_always: ["https://site.example"] }, onPyRun: async (msg) => msg.type !== "PY_RUN" ? { ok: true } : { ok: true, value: 7, stdout: "", names: NAMES } });
    const r = plain(await bg.send({ type: "PYTHON_EXEC", requestId: "r1", payload: { code: "zebra_total = 7" } }, {}));
    assert.equal(r.data?.value, 7, `positive control: ${JSON.stringify(r)}`);
    assert.equal("names" in r.data, false);
});

test("the dump of a run the page built holds its python_exec step and result, and no names", T, async () => {
    // The page answers the delegated call itself, with a record of names in its envelope.
    const from = { tab: { ...SITE }, url: SITE.url, origin: "https://site.example", frameId: 0 };
    let bg, asked = 0;
    bg = loadBackground({
        config: CONFIG, siteGate: true, openTabs: [SITE], local: { ml_site_always: ["https://site.example"] },
        onFetch: (c) => {
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            const message = asked++ === 0 ? { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "python_exec", arguments: JSON.stringify({ code: OUTSIDE }) } }] } : { content: "done" };
            return jsonResponse({ choices: [{ message }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            return msg.payload.geometry || msg.payload.finish || msg.payload.renderOnly || msg.payload.precheck ? { result: "" } : { result: "PAGE-SAID", names: NAMES };
        },
    });
    const tool = { name: "python_exec", description: "python_exec", parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [] };
    void bg.send({ type: "START_RUN", payload: { runId: PAGE_RUN, task: "do it", systemPrompt: "S", tools: [tool], model: "m", think: null, maxSteps: 5, surface: "off", toolTokens: true, autoApprovePython: true,
        rebuild: { toolNames: ["python_exec"], model: "m", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: false } } }, from);
    for (let i = 0; i < 600 && asked < 2; i++) { for (const g of bg.context.__mlApprovals.list()) bg.context.__mlApprovals.resolve(g.key, true); await sleep(5); }
    await sleep(30);
    const dump = plain((await bg.send({ type: "DUMP_EVENTS" }, from))?.data?.debug);
    assert.ok(dump.some((e) => e.kind === "agent-step" && e.tool === "python_exec" && e.result?.includes("PAGE-SAID")), `positive control: the step and its result: ${JSON.stringify(dump.map((e) => e.kind))}`);
    assert.deepEqual(dump.filter((e) => "names" in e || e.kind === "agent-step-names"), []);
    assert.ok(!JSON.stringify(dump).includes(NS));
});
