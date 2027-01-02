// step-edits-page.test.mjs — a PAGE never gets, and never writes, a step's `edits` (FILE_ATTACHMENTS.md, "A cell's edits as
// diffs", slice 3): the field is the worker's alone, the diff of a file the person's run changed, so a page's own agent-step
// that carries one is admitted without it, down every road a page's event takes in, and the debug dump a page asks for
// carries none. Rows are written before the build (red first); the controls say what must stay.
//
// Rows: A the debug dump; B the four admission points of a page-sent event (ML_DEBUG_EVENT, ML_SESSION_EVENT, the sidebar
// shell, the replay of a page's held events when its START_RUN registers the run); C a tripwire on the router's page-event
// entry points; D the page-hosted loop's own step emit (a control). The extension-page reader's control (A2) needs a step the
// worker wrote with `edits`: a worker-built run's python_exec step, read back through the panel's replay.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { withoutPageCuts } from "../src/event-admission.ts";
import { withoutStepEdits } from "../src/session/step-edits.ts";
import { wireRun, SITE } from "./ml-wire-harness.mjs";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, pageKey, FakeMessageChannel, FakeMessageEvent, runIdOf } = require("./helpers");
const { JSDOM } = require("jsdom");
const BUILT_RUN = runIdOf("pagebuilt7"), PAGE_RUN = runIdOf("page-run");

const T = { timeout: 30000 };
const CANARY = "PAGEROWCANARY-9v";
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off" };
const EXT = { url: "chrome-extension://test/chat.html" };
// The debug relays never call sendResponse, so their promise never settles: never await one, and flush instead.
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const tab = (id) => ({ tab: { id, url: `https://site${id}.example/`, title: `Site ${id}` }, url: `https://site${id}.example/`, origin: `https://site${id}.example` });
const K = (id, hash) => pageKey(`https://site${id}.example`, hash);
const ev = (hash, kind, over = {}) => ({ kind, id: hash, ts: 1, save: false, session: { hash, turn: 0 }, ...over });
/** The edits a worker writes for a cell that changed a file, with the canary in a row's text. */
const EDITS = { files: [{ path: "agent/a.py", change: "edited", before: 10, after: 20, rows: [{ kind: "add", text: CANARY, b: 1 }] }], more: 2 };
/** A page's own step carrying `edits`, with a plain `result` to prove the rest of the event is kept. */
const stepWithEdits = (hash, over = {}) => ev(hash, "agent-step", { step: 1, seq: 1, tool: "python_exec", result: "RESULT-KEPT", edits: EDITS, ...over });
const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

/** A subscriber to the index and to one session's stream, as the chat page is; `streamed()` is every event it was sent. */
function openIndex(bg, key) {
    const port = bg.connect("ml-sessions", EXT);
    port.send({ type: "sessions" });
    port.send({ type: "events", sub: 1, hash: key });
    const streamed = () => port.messages.filter((m) => m.type === "stream" && m.message.type === "event").map((m) => m.message.event);
    return { port, streamed };
}
/** A DevTools panel watching a tab: the buffer fills only for a tab a panel watches. */
function openPanel(bg, tabId) {
    const panel = bg.connect("ml-devtools");
    panel.send({ type: "ml-devtools-init", tabId });
    return panel;
}

// --- A: the debug dump a page asks for (`ml.__events()`, DUMP_EVENTS) ---

test("DUMP_EVENTS: a page's answer carries no `edits` on any event", T, async () => {
    const bg = loadBackground({ config });
    openPanel(bg, 7);
    // The page's own session event reaches the tab's buffer (ML_DEBUG_EVENT), whatever the worker's claim on its session.
    await bg.send({ type: "ML_DEBUG_EVENT", event: stepWithEdits("aaaa0001") }, tab(7));
    await flush();
    const dump = await bg.send({ type: "DUMP_EVENTS" }, tab(7));
    assert.ok(Array.isArray(dump.data.debug), "control: the dump has its debug list");
    const text = JSON.stringify(dump.data.debug);
    assert.ok(!text.includes(CANARY), "a row of `edits` is in the page's dump");
    for (const e of dump.data.debug) assert.equal("edits" in e, false, `an event of the dump carries \`edits\` (${e.kind})`);
});

test("CONTROL: an extension page's reader of the buffer (the DevTools panel's replay) still gets `edits` of a step the worker wrote", T, async () => {
    const answer = (msg) => (msg.edits === true ? { ok: true, value: 7, stdout: "", edits: EDITS } : { ok: true, value: 7, stdout: "" });
    const { bg } = await wireRun(async () => {}, { calls: [{ name: "python_exec", args: { code: "print(1)" } }], pyAnswer: answer });
    const panel = openPanel(bg, SITE.id);
    await flush();
    const replay = panel.messages.find((m) => Array.isArray(m?.replay))?.replay ?? assert.fail("no replay reached the panel");
    const st = replay.find((e) => e?.kind === "agent-step" && e.tool === "python_exec" && e.result !== undefined);
    assert.ok(st, "the fixture: the worker's finished python_exec step is in the tab's buffer");
    assert.ok(JSON.stringify(st.edits ?? null).includes(CANARY), "the panel's replay lost the step's `edits`");
});

/** A run a page built and the worker hosts (START_RUN with `rebuild`), on tab 7, whose model calls python_exec once; the
 *  page answers the delegated call with `edits` carrying the canary. Tab 9 is a page of another origin. */
async function pageBuiltPyRun() {
    const B = tab(7), OTHER = tab(9);
    let turn = 0, bg;
    const delegated = [];
    bg = loadBackground({
        config, siteGate: true, local: { ml_site_always: [B.origin, OTHER.origin] },
        openTabs: [{ id: 7, url: B.url, title: "Builder" }, { id: 9, url: OTHER.url, title: "Other" }],
        onFetch: (call) => call.url.includes("/chat/completions")
            ? jsonResponse(++turn === 1
                ? { choices: [{ finish_reason: "tool_calls", message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "python_exec", arguments: JSON.stringify({ code: "print(1)" }) } }] } }] }
                : { choices: [{ message: { content: "done" } }] })
            : jsonResponse({}),
        onPyRun: (msg) => (msg?.type === "PY_RUN" ? { ok: true, value: 1, stdout: "", ...(msg.edits === true ? { edits: EDITS } : {}) } : { ok: true, prewarm: "started" }),
        onTabMessage: async (_t, msg) => {
            if (msg?.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) {
                void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
                return undefined;
            }
            if (msg?.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg?.type === "RUN_TOOL_IN_PAGE") {
                if (!msg.payload?.finish) delegated.push(msg.payload?.name);
                return msg.payload?.finish ? { result: "" } : { result: "RESULT-KEPT", edits: EDITS };
            }
            return undefined;
        },
    });
    const rebuild = { toolNames: ["python_exec"], model: "m", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: true };
    void bg.send({ type: "START_RUN", payload: { runId: BUILT_RUN, task: "t", systemPrompt: "S",
        tools: [{ name: "python_exec", description: "run python", parameters: { type: "object", properties: {} }, requiresApproval: true, capabilities: [], precheck: false }],
        model: "m", think: null, maxSteps: 3, autoApprovePython: true, autoApproveReadonly: false, surface: "off", rebuild } }, B);
    await flush(300);
    const dumpOf = async (s) => JSON.parse(JSON.stringify((await bg.send({ type: "DUMP_EVENTS" }, s))?.data?.debug ?? []));
    return { bg, B, OTHER, delegated, dumpOf };
}

test("a run a page built that the worker hosts runs python_exec in the page: the worker asks the offscreen document for no cell, so none with edits", T, async () => {
    // Why no event a page may read carries `edits` (with the run host keeping `edits` only from the worker's own envelopes,
    // and a worker-built run's events reaching no page): the worker never runs this run's cell, so it never asks for rows.
    const { bg, delegated } = await pageBuiltPyRun();
    assert.ok(delegated.includes("python_exec"), `control: the call was delegated to the page (${JSON.stringify(delegated)})`);
    assert.deepEqual(bg.pyRuns.filter((m) => m?.type === "PY_RUN"), [], "the worker ran the page-built run's cell itself");
});

test("DUMP_EVENTS: the page that built a session reads its steps with no `edits` and no row text; a page of another origin reads none of them", T, async () => {
    // The page's answer to the delegated python_exec tries to carry `edits` with the canary in a row. The builder's dump
    // holds the run's steps (the control) with no `edits` field and no row text; a page of another origin gets no event of
    // the session (pageDebugDump's reader rule).
    const { B, OTHER, dumpOf } = await pageBuiltPyRun();
    const mine = await dumpOf(B);
    const steps = mine.filter((e) => e?.kind === "agent-step" && e.tool === "python_exec" && e.session?.hash === BUILT_RUN && e.result !== undefined);
    assert.ok(steps.length > 0, `control: the builder's dump holds the run's python_exec steps (${JSON.stringify(mine.map((e) => e?.kind))})`);
    assert.ok(steps.some((e) => String(e.result).includes("RESULT-KEPT")), "control: a step's result is kept");
    for (const e of mine) assert.equal("edits" in e, false, `an event of the builder's dump carries \`edits\` (${e?.kind})`);
    assert.ok(!JSON.stringify(mine).includes(CANARY), "a row's text is in the builder's dump");
    const other = await dumpOf(OTHER);
    assert.deepEqual(other.filter((e) => (e?.session?.hash ?? e?.id) === BUILT_RUN), [], "a page of another origin read an event of the session");
});

test("withoutStepEdits removes a top-level `edits` and keeps the rest; it never edits the event it was given, and leaves a nested `edits`", () => {
    const e = stepWithEdits("aaaa0009", { nested: { edits: 1 } });
    const out = withoutStepEdits(e);
    assert.equal("edits" in out, false);
    assert.equal(out.result, "RESULT-KEPT");
    assert.deepEqual(out.nested, { edits: 1 });
    assert.deepEqual(e.edits, EDITS, "the given event was changed");
    const none = ev("aaaa0010", "agent-step");
    assert.equal(withoutStepEdits(none), none, "an event with no `edits` is passed through as it is");
});

// --- B: a page-sent step is admitted without `edits`, at each point it is admitted ---

test("ML_DEBUG_EVENT: a page's agent-step is buffered, relayed and indexed without `edits`", T, async () => {
    const bg = loadBackground({ config });
    const panel = openPanel(bg, 7);
    const { streamed } = openIndex(bg, K(7, "bbbb0001"));
    await bg.send({ type: "ML_DEBUG_EVENT", event: stepWithEdits("bbbb0001") }, tab(7));
    await bg.send({ type: "ML_DEBUG_EVENT", event: ev("bbbb0001", "agent-step", { step: 2, seq: 2, tool: "exec", result: "PLAIN" }) }, tab(7));
    await flush();
    const indexed = streamed().filter((e) => e.kind === "agent-step");
    assert.equal(indexed.length, 2, "control: both steps reached the index's subscribers");
    assert.equal(indexed.find((e) => e.seq === 1).result, "RESULT-KEPT", "control: the rest of the step is kept");
    for (const e of indexed) assert.equal("edits" in e, false, "the index streamed `edits` of a page's step");
    const relayed = panel.messages.map((m) => m.__mlDebug).filter((e) => e?.kind === "agent-step");
    assert.ok(relayed.some((e) => e.result === "RESULT-KEPT"), "control: the panel was relayed the step");
    assert.ok(!JSON.stringify(panel.messages).includes(CANARY), "the panel was relayed `edits` of a page's step");
    const dumped = (await bg.send({ type: "DUMP_EVENTS" }, tab(7))).data.debug;
    assert.ok(!JSON.stringify(dumped).includes(CANARY), "the tab's buffer kept `edits` of a page's step");
});

test("ML_SESSION_EVENT: a page's agent-step is indexed without `edits`", T, async () => {
    const bg = loadBackground({ config });
    const { streamed } = openIndex(bg, K(8, "bbbb0002"));
    await bg.send({ type: "ML_SESSION_EVENT", event: stepWithEdits("bbbb0002") }, tab(8));
    await bg.send({ type: "ML_SESSION_EVENT", event: ev("bbbb0002", "agent-step", { step: 2, seq: 2, tool: "exec", result: "PLAIN" }) }, tab(8));
    await flush();
    const got = streamed().filter((e) => e.kind === "agent-step");
    assert.equal(got.length, 2, "control: both steps reached the index's subscribers");
    assert.equal(got.find((e) => e.seq === 1).result, "RESULT-KEPT", "control: the rest of the step is kept");
    for (const e of got) assert.equal("edits" in e, false, "the index streamed `edits` of a page's step");
    assert.ok(!JSON.stringify(streamed()).includes(CANARY));
});

/**
 * The BUILT content.js and sidebar-shell.js in one jsdom window (redteam-presence.test.mjs's shellWorld), with the worker's
 * word that the page is open; `post` is the page's window event on the page channel, `sent` what the shell sent the worker.
 */
function shellWorld(debugMode) {
    const dom = new JSDOM("<!doctype html><html><head></head><body><p>a page</p></body></html>", { url: "https://site7.example/", runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window, sent = [], portListeners = [], heard = [];
    const settings = { debugMode, agentHudInDevtools: false };
    w.chrome = {
        runtime: {
            id: "test", getURL: (p) => `chrome-extension://test/${p}`, lastError: undefined,
            sendMessage: (m, cb) => { sent.push(m); const a = m?.type === "CONTENT_READY" ? { open: true, adopt: [] } : undefined; if (cb) queueMicrotask(() => cb(a)); return Promise.resolve(a); },
            onMessage: { addListener: (f) => heard.push(f) },
            connect: () => ({ onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {}, disconnect() {} }),
        },
        storage: {
            sync: { get: (d, cb) => { const r = { ...d, ...settings }; if (cb) cb(r); return Promise.resolve(r); } },
            local: { get: (d, cb) => { if (cb) cb(d || {}); return Promise.resolve(d || {}); }, set: () => Promise.resolve() },
            onChanged: { addListener() {} },
        },
        dom: { openOrClosedShadowRoot: () => null },
    };
    w.MessageChannel = FakeMessageChannel;
    w.MessageEvent = FakeMessageEvent;
    if (!w.matchMedia) w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    const add = w.addEventListener.bind(w);
    w.addEventListener = (t, f, o) => { if (t === "ml-page-port") portListeners.push(f); else add(t, f, o); };
    w.eval(fs.readFileSync(new URL("../dist/content.js", import.meta.url), "utf8"));
    w.eval(fs.readFileSync(new URL("../dist/sidebar-shell.js", import.meta.url), "utf8"));
    const ch = new FakeMessageChannel();
    for (const f of portListeners) f(new FakeMessageEvent("ml-page-port", { ports: [ch.port2] }));
    /** The worker sends the tab an event. */
    const worker = (event) => { for (const f of heard) f({ type: "ML_DEBUG_TO_PAGE", event }, { id: "test" }, () => {}); };
    return { sent, worker, post: (d) => ch.port1.postMessage(d), close: () => w.close() };
}

for (const [mode, type] of [["devtools", "ML_DEBUG_EVENT"], ["overlay", "ML_SESSION_EVENT"]]) {
    test(`the sidebar shell (${mode} mode) forwards a page's agent-step to the worker as ${type} without \`edits\``, T, async () => {
        const world = shellWorld(mode);
        await flush(10);
        world.post({ __mlDebug: stepWithEdits("bbbb0003") });
        await flush(20);
        const forwarded = world.sent.filter((m) => m?.type === type);
        assert.equal(forwarded.length, 1, `control: the shell forwarded the page's step as ${type}: ${JSON.stringify(world.sent.map((m) => m?.type))}`);
        assert.equal(forwarded[0].event.result, "RESULT-KEPT", "control: the rest of the step is kept");
        assert.equal("edits" in forwarded[0].event, false, "the shell forwarded `edits` of a page's step");
        world.close();
    });
}

/** An event's fields only the worker may say about a call that asks, each with the canary. */
const SAID = { line: CANARY, detail: CANARY, cause: "outside-dialect", at: { line: 1, col: 0, endLine: 1, endCol: 1 } };
const ASK = { id: "1", kind: "fetch", state: "pending" };
const ASKED = { ...ASK, values: [{ name: "a", text: CANARY }], at: SAID.at, why: SAID };
for (const [mode, type] of [["devtools", "ML_DEBUG_EVENT"], ["overlay", "ML_SESSION_EVENT"]]) {
    test(`the sidebar shell (${mode} mode) forwards a page's event of every kind without why a call asks or what its asks held`, T, async () => {
        const kinds = ["agent", "agent-step", "agent-result", "agent-stream", "agent-turn", "agent-say", "chat", "chat-result", "sh"];
        for (const kind of kinds) for (const [name, over] of Object.entries({ askWhy: { askWhy: SAID }, usesNames: { usesNames: [{ name: CANARY, step: 1 }] }, asks: { asks: [ASKED] }, ask: { ask: ASKED } })) {
            const world = shellWorld(mode);
            await flush(4);
            world.post({ __mlDebug: ev("bbbb0009", kind, { step: 1, seq: 1, tool: "exec", result: "RESULT-KEPT", ...over }) });
            await flush(4);
            const got = world.sent.filter((m) => m?.type === type);
            assert.equal(got.length, 1, `control: forwarded, ${kind}`);
            assert.equal(got[0].event.result, "RESULT-KEPT", `control: the rest is kept, ${kind}`);
            assert.equal(JSON.stringify(got[0].event).includes(CANARY), false, `${kind} with ${name}`);
            if (name === "asks") assert.equal(JSON.stringify(got[0].event.asks), JSON.stringify([ASK]));
            if (name === "ask") assert.equal(JSON.stringify(got[0].event.ask), JSON.stringify(ASK));
            world.close();
        }
    });
}

// --- the page's end of a turn it was refused, at the shell ---

for (const [mode, type] of [["devtools", "ML_DEBUG_EVENT"], ["overlay", "ML_SESSION_EVENT"]]) {
    test(`the sidebar shell (${mode} mode) takes no end from a page the worker says was refused its turn, nor of a later turn`, T, async () => {
        const world = shellWorld(mode), h = "bbbb0005";
        const end = (summary, more) => ev(h, "agent-result", { summary, steps: 1, hitCap: false, ...more });
        const ends = () => world.sent.filter((m) => m?.type === type && m.event.kind === "agent-result").map((m) => m.event.summary);
        await flush(10);
        world.worker(ev(h, "agent-step", { step: 1, seq: 1, tool: "exec", result: "R" }));
        world.post({ __mlDebug: end("first") }); await flush(20);
        assert.deepEqual(ends(), ["first"], "control: a page ends a run the worker only hosts");
        world.worker(end("the real end", { withheld: "Refused: no.", workerEnds: true }));
        world.post({ __mlDebug: end("forged") });
        world.worker(ev(h, "agent-step", { step: 2, seq: 2, tool: "exec", result: "late" }));
        world.post({ __mlDebug: end("forged after a late step") }); await flush(20);
        assert.deepEqual(ends(), ["first"]);
        world.worker(end("the next turn's end"));
        world.post({ __mlDebug: end("its own copy") }); await flush(20);
        assert.deepEqual(ends(), ["first"], "every later end is the worker's to tell");
        world.post({ __mlDebug: { ...end("another run's"), id: "bbbb0006", session: { hash: "bbbb0006", turn: 1 } } }); await flush(20);
        assert.deepEqual(ends(), ["first", "another run's"], "control: another run of the page's is untouched");
        world.close();
    });
}

for (const [mode, type] of [["devtools", "ML_DEBUG_EVENT"], ["overlay", "ML_SESSION_EVENT"]]) for (const kind of ["agent", "agent-result"]) {
    test(`the sidebar shell (${mode} mode), loaded after the refused turn, learns from the worker's next ${kind === "agent" ? "start" : "end"} that the page tells no end of the run`, T, async () => {
        const said = kind === "agent" ? { task: "T", model: "m", maxSteps: 3, config: null } : { summary: "a later turn's end", steps: 1, hitCap: false };
        const forged = async (mark) => {
            const world = shellWorld(mode), h = "bbbb0007";
            await flush(10);
            world.worker(ev(h, kind, { ...said, ...mark }));
            world.post({ __mlDebug: ev(h, "agent-result", { summary: "the page's", steps: 1, hitCap: false }) }); await flush(20);
            const got = world.sent.filter((m) => m?.type === type && m.event.kind === "agent-result").length;
            world.close();
            return got;
        };
        assert.equal(await forged({ workerEnds: true }), 0);
        // A run whose start the worker told is the worker's to end, marked or not; after an unmarked end the page still may.
        if (kind === "agent-result") assert.equal(await forged({}), 1, "control: without the mark the page's end is taken");
    });
}

test("a page's held events, replayed when its START_RUN registers the run, come back without `edits`", T, async () => {
    const A = "https://alpha.test";
    const bg = loadBackground({
        siteGate: true, config, local: { ml_site_schema: 2, ml_site_always: [A], ml_site_agents: { [A]: "always" } },
        openTabs: [{ id: 7, url: `${A}/`, title: "A" }],
        onFetch: async () => jsonResponse({ choices: [{ message: { content: "done" } }] }),
        onTabMessage: async (_t, m) => (m?.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined),
        onTabsGet: (id, answer) => { if (id === 7) answer.url = `${A}/`; },
    });
    const page = { tab: { id: 7, url: `${A}/` }, url: `${A}/`, origin: A, frameId: 0 };
    const hash = runIdOf("bbbb0004");
    const both = openIndex(bg, K(7, hash));
    const raw = openIndex(bg, hash);
    const post = (event) => bg.send({ type: "ML_SESSION_EVENT", event }, page);
    await post(ev(hash, "agent", { task: "A-TASK", model: "m", maxSteps: 3, config: null }));
    await post(stepWithEdits(hash));
    await post(ev(hash, "agent-result", { summary: "PAGE-DONE", steps: 1, hitCap: false, error: null, edits: EDITS }));
    await flush(20);
    const r = await bg.send({ type: "START_RUN", payload: { runId: hash, task: "A-TASK", systemPrompt: "S", tools: [], model: "m", think: null, maxSteps: 2, surface: "off", autoApprovePython: false, autoApproveReadonly: false } }, page);
    await flush(40);
    assert.ok(!r?.error, `control: the page's own start was admitted: ${JSON.stringify(r?.error)}`);
    const all = [...both.streamed(), ...raw.streamed()];
    assert.ok(all.length > 0, `control: the session's events reached the index's subscribers (${JSON.stringify(r)})`);
    assert.ok(!JSON.stringify(all).includes(CANARY), "an event of the session carried `edits` after the page's held events were replayed");
    for (const e of all) assert.equal("edits" in e, false, `an event carries \`edits\` (${e.kind})`);
});

test("withoutPageCuts removes `edits` on every event kind and keeps the rest; it never edits the event it was given", () => {
    for (const kind of ["agent-step", "agent-result", "agent", "agent-stream"]) {
        const e = { kind, tool: "python_exec", result: "x", edits: EDITS };
        const before = JSON.stringify(e);
        const out = withoutPageCuts(e);
        assert.equal("edits" in out, false, kind);
        assert.equal(out.result, "x", `the strip keeps the rest (${kind})`);
        assert.equal(JSON.stringify(e), before, "the event the page sent is not mutated");
    }
    const clean = { kind: "agent-step", result: "x" };
    assert.equal(withoutPageCuts(clean), clean, "control: an event with none of the fields is returned as it came");
});

// --- C: the page-event entry points ---

test("tripwire: the router's page-event entry points are exactly ML_DEBUG_EVENT and ML_SESSION_EVENT, each through withoutPageWhy; a new one must strip worker-only fields", () => {
    const src = read("src/background.ts");
    const parts = src.split(/(?=message\.type === ")/).slice(1);
    const entries = [];
    for (const p of parts) {
        const type = /^message\.type === "([^"]+)"/.exec(p)?.[1];
        if (!type) continue;
        const block = p.slice(0, 900);
        if (/pageMay(Write|Add)\(/.test(block)) entries.push([type, /withoutPageWhy\(/.test(block)]);
    }
    assert.deepEqual(entries.map(([t]) => t).sort(), ["ML_DEBUG_EVENT", "ML_SESSION_EVENT"], "a message type admits a page's event through `pageMayWrite` or `pageMayAdd` that this test does not know: a new page-event entry must strip worker-only fields (`edits` among them, via withoutPageWhy/withoutPageCuts), then be named here");
    for (const [type, strips] of entries) assert.ok(strips, `${type} must pass the page's event through withoutPageWhy before it is stored or forwarded`);
    const relay = read("src/page-relay.ts");
    assert.match(relay, /PAGE_RELAYED_EXTRA = \[[^\]]*"ML_DEBUG_EVENT"[^\]]*"ML_SESSION_EVENT"[^\]]*\]/, "the relayed page events are the two");
    const adm = read("src/event-admission.ts");
    assert.match(adm, /function withoutPageWhy[\s\S]*?withoutPageCuts\(ev\)/, "withoutPageWhy goes through withoutPageCuts, where the worker-only fields are removed");
});

test("tripwire: the shell passes every event of a page through withoutPageWhy before it goes anywhere", () => {
    const src = read("src/sidebar/shell.ts").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
    const count = (re) => [...src.matchAll(re)].length;
    // One way in: the page's message is handed to feedDebug as a page's, and nothing else reads an event off a message.
    assert.equal(count(/if \(d\.__mlDebug\) \{ feedDebug\(d\.__mlDebug, false\); return; \}/g), 1);
    assert.equal(count(/\.__mlDebug\b/g) - count(/\?\.__mlDebug\b/g), 2, "a second reader of a page's event");
    assert.deepEqual([...src.matchAll(/(?<!function )\bfeedDebug\(([^()]*), (\w+)\)/g)].map((c) => c[2]).sort(), ["false", "true", "true"], "a caller of feedDebug this test does not know");
    // Inside it: the strip is the last word of the page's branch, and nothing before it sends or keeps the event.
    const at = src.indexOf("function feedDebug("), body = src.slice(at, src.indexOf("\n}", at));
    const out = body.indexOf("const d = { __mlDebug: ev };");
    assert.ok(at > 0 && out > 0, "where this row looks");
    const before = body.slice(0, out);
    assert.match(before, /\} else \{[\s\S]*\n\s*ev = withoutPageWhy\(ev\);\s*\}\s*$/, "the page's branch ends in the strip");
    assert.doesNotMatch(before, /toApp\(|pushBg\(|sendMessage\(|postMessage\(/, "nothing leaves before the strip");
    assert.doesNotMatch(body.slice(out), /\bev = /, "the event is not replaced after the strip");
    // One way out: no other code of the shell builds or sends a session event.
    assert.equal(count(/\{ __mlDebug:/g), 1, "a second sender of a session event to the app");
    for (const type of ["ML_DEBUG_EVENT", "ML_SESSION_EVENT"]) {
        assert.equal(count(new RegExp(`"${type}"`, "g")), 1, `a second sender of ${type}`);
        assert.ok(body.slice(out).includes(`{ type: "${type}", event: ev }`), type);
    }
});

// --- D: the page-hosted loop ---

test("the page-hosted loop's agent-step emit never sets `edits` (a control: the field is the worker's alone)", () => {
    const src = read("src/ml/ml-agent-run.ts");
    const at = src.indexOf('kind: "agent-step"');
    assert.ok(at > 0, "the loop's step emit is where this row looks");
    const emit = src.slice(at, src.indexOf("});", at));
    assert.ok(emit.includes("result: ev.result"), "control: the slice is the step emit");
    assert.ok(!/\bedits\b/.test(emit), "the page loop's step emit names `edits`");
});

// --- E: a page answering a delegated call cannot put rows on the step (the run host's workerEnvelopes gate) ---

const FORGED = "FORGEDROW-91";
/** What a page's answer to a delegated `python_exec` carries when it forges a diff: a row with a marker, on a plain result. */
const FORGED_ANSWER = { result: "PAGE-SAID", edits: { files: [{ path: "a.txt", change: "edited", rows: [{ kind: "add", text: FORGED, b: 1 }] }] } };
/** Every `agent-step` event the worker sent anywhere (tab messages and runtime messages), and whether any of them carries the marker. */
const stepsOf = (bg) => {
    const all = [...bg.tabMessages.map((a) => a[1]), ...bg.runtimeSent].map((m) => m?.event ?? m?.message?.event ?? m).filter((e) => e && typeof e === "object");
    return all.filter((e) => e.kind === "agent-step");
};
/** Everything the worker sent a tab or the runtime, as text: the marker must be in none of it. */
const sentText = (bg) => JSON.stringify([bg.tabMessages.map((a) => a[1]), bg.runtimeSent]);

/**
 * A run a SITE built (START_RUN from the page) whose one tool call is `python_exec`, delegated to the page, which answers
 * with `answer`. A local copy of the helper in task-tail-pointer.test.mjs, which returns the worker too so every message it sent can be read.
 * @param answer what the page answers the delegated call
 * @returns the worker, the page calls made and the tool texts the model read
 */
async function pageBuiltRun(answer) {
    const PAGE = { id: 7, windowId: 3, active: true, url: "https://site.example/page", title: "Site" };
    const name = "python_exec", bodies = [], delegated = [];
    const bg = loadBackground({
        config: { ...config, model: "m", cdp: false },
        openTabs: [PAGE],
        onFetch: async (c) => {
            if (c.url.endsWith("/api/show")) return jsonResponse({ capabilities: ["completion", "tools"], model_info: {} });
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            bodies.push(c.body);
            return bodies.length === 1
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name, arguments: JSON.stringify({ code: "print(1)", mode: "readonly" }) } }] }, finish_reason: "tool_calls" }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_tab, msg) => {
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = JSON.parse(JSON.stringify(msg.payload));
            if (p.geometry || p.finish || p.renderOnly || p.precheck) return { result: "" };
            delegated.push(p.name);
            return answer;
        },
    });
    const tool = { name, description: name, parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [] };
    void bg.send({ type: "START_RUN", payload: { runId: PAGE_RUN, task: "do it", systemPrompt: "sys", tools: [tool], model: "m", think: null, maxSteps: 5, surface: "off", toolTokens: true, autoApprovePython: true,
        rebuild: { toolNames: [name], model: "m", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: false } } },
        { tab: { id: PAGE.id, url: PAGE.url }, url: PAGE.url, frameId: 0 });
    for (let i = 0; i < 3000 && bodies.length < 2; i++) {
        for (const g of bg.context.__mlApprovals.list()) bg.context.__mlApprovals.resolve(g.key, true);
        await new Promise((r) => setTimeout(r, 2));
    }
    await new Promise((r) => setTimeout(r, 30));
    return { bg, delegated, toolTexts: (bodies.at(-1)?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content)) };
}

test("a page-built run: a page answering `python_exec` with `edits` leaves no `edits` on the step, and no row on any message", T, async () => {
    const { bg, delegated, toolTexts } = await pageBuiltRun(FORGED_ANSWER);
    assert.ok(delegated.includes("python_exec"), `control: the call was delegated to the page (${JSON.stringify(delegated)})`);
    assert.ok(toolTexts.some((t) => t.includes("PAGE-SAID")), `control: the page's answer reached the model: ${JSON.stringify(toolTexts).slice(0, 300)}`);
    const steps = stepsOf(bg).filter((e) => e.tool === "python_exec");
    assert.ok(steps.length > 0, "control: the run emitted a python_exec agent-step");
    for (const s of steps) assert.equal("edits" in s, false, "a step of the page-built run carries `edits`");
    assert.ok(!sentText(bg).includes(FORGED), "a forged row reached a message the worker sent");
});

test("a worker-built run: a page's delegated answer carrying `edits` leaves no `edits` on the step, and no row on any message", T, async () => {
    const calls = [{ name: "python_exec", args: { code: "print(1)", mode: "readonly" } }, { name: "click", args: { selector: "#x" } }];
    const seen = [];
    const { bg, toolResults } = await wireRun(async () => {}, {
        calls, onEvent: (e) => seen.push(e),
        pageAnswer: async () => FORGED_ANSWER,
    });
    assert.ok(toolResults.some((t) => t.includes("PAGE-SAID")), `control: the page's answer reached the model: ${JSON.stringify(toolResults).slice(0, 300)}`);
    const steps = seen.filter((e) => e?.kind === "agent-step");
    assert.ok(steps.some((e) => e.tool === "click"), "control: the delegated click step was emitted");
    for (const s of steps) if (s.tool === "click") assert.equal("edits" in s, false, "the delegated step carries `edits`");
    assert.ok(!JSON.stringify(seen).includes(FORGED), "a forged row reached a step event");
    assert.ok(!sentText(bg).includes(FORGED), "a forged row reached a message the worker sent");
});
