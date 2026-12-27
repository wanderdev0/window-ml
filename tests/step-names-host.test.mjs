// step-names-host.test.mjs — which names a python_exec cell set, as the BUILT worker records them (docs/spec/CELL_FACTS.md, "The
// names a cell set"): on the DONE event of an attached cell, by one `agent-step-names` event for a detached one, and never
// in anything the model or a page's own cell reads. The built worker in node:vm; the offscreen document is played.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const T = { timeout: 30000 };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SITE = { id: 3, windowId: 1, active: true, url: "https://site.example/report", title: "Report" };
const CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApprovePython: true, autoApproveReadonly: true };
/** An extension page, as the browser stamps it. */
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const NS = "11111111-2222-3333-4444-555555555555";
const NAMES = { ns: NS, order: 0, set: ["zebra_total"], gone: [] };
const OUTSIDE = "import os\nzebra_total = 1";

/**
 * A worker-built run whose model makes `calls`, each a python_exec cell, then answers. `cell(msg, n)` plays the full path's
 * nth cell; `detach` keeps it past its lease until `end()`.
 */
async function run(calls, { cell = () => ({}), detach = false, inside, local, whileHeld } = {}) {
    const bodies = [], events = [];
    let bg, n = 0, id, release;
    const held = new Promise((r) => { release = r; });
    bg = loadBackground({
        config: CONFIG, siteGate: true, openTabs: [SITE], ...(local ? { local } : {}),
        pyInside: (msg) => msg.code === "pass" ? { ok: true, value: null, stdout: "" } : inside?.(msg) ?? { ok: false, stdout: "", notInDialect: "import 'os'" },
        onFetch: (c) => {
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            bodies.push(JSON.stringify(c.body));
            const call = calls[bodies.length - 1];
            return jsonResponse({ choices: [{ message: call ? { content: null, tool_calls: [{ id: `c${bodies.length}`, type: "function", function: { name: "python_exec", arguments: JSON.stringify(call) } }] } : { content: "done" } }] });
        },
        onPyRun: async (msg) => {
            if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
            if (detach) {
                void bg.send({ type: "PY_STARTED", cell: msg.cell, client: msg.wire.client, startedAt: Date.now() }, { id: bg.context.chrome.runtime.id, url: bg.context.chrome.runtime.getURL("offscreen.html") });
                await held;
            }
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
    for (let i = 0; i < 600 && bodies.length <= calls.length; i++) await sleep(5);
    await sleep(20);
    if (detach) { await whileHeld?.(bg, id, events); release(); await sleep(150); }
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

// --- a detached cell ---

test("a detached cell's names come once, by their own event, to its finished step", T, async () => {
    const r = await run([{ code: OUTSIDE, expect_ms: 20 }], { detach: true });
    try {
        assert.match(r.steps[0].result, /Detached: python_exec/, "positive control: it detached");
        assert.equal("names" in r.steps[0], false);
        assert.deepEqual(r.late.map((e) => [e.step, e.names]), [[r.steps[0].seq, NAMES]]);
        assert.ok(!r.bodies.some((b) => b.includes(NS)), "the model reads nothing of it");
    } finally { await r.end(); }
});

test("a detached cell that failed sends its names; a cancelled one sends none", T, async () => {
    const failed = await run([{ code: OUTSIDE, expect_ms: 20 }], { detach: true, cell: () => ({ ok: false, error: "ValueError: x" }) });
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

// --- what a page is answered ---

test("a page's own cell is answered without names", T, async () => {
    const bg = loadBackground({ config: CONFIG, siteGate: true, openTabs: [SITE], local: { ml_site_always: ["https://site.example"] }, onPyRun: async (msg) => msg.type !== "PY_RUN" ? { ok: true } : { ok: true, value: 7, stdout: "", names: NAMES } });
    const r = plain(await bg.send({ type: "PYTHON_EXEC", requestId: "r1", payload: { code: "zebra_total = 7" } }, {}));
    assert.equal(r.data?.value, 7, `positive control: ${JSON.stringify(r)}`);
    assert.equal("names" in r.data, false);
});
