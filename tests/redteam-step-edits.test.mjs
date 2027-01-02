// redteam-step-edits.test.mjs — the red team's pass on ml-fs slice 3 (FILE_ATTACHMENTS.md, "A cell's edits as diffs"): what
// a PAGE, a cell, an unclosed hide-rule change, an exported document or a live search must NOT get, and must not write,
// of a python_exec step's `edits`. Rows are written red first; the controls say what must stay.
//
// Rows: 1 a page's PYTHON_EXEC never asks the offscreen document for edits; 2 the debug dump a page asks for carries the
// python_exec step and its result of its own page-built run with no `edits` field and no row, and none of a worker-built
// run's edits step; 3 page events naming a worker-claimed session with forged edits; 4 the worker-to-page replay reaches
// no page-visible surface; 5 a page's session keys and resume; 6 secret masking in the rows; 7 a hide-rule change while
// the cell closes (a file hidden while the cell closes has no rows); 8 row text as markup in both exports; 9
// page-reachable introspection; 10 the live session index and its search.
//
// DUMP-PATH rows: 2 and 9 read the dump path (background.ts DUMP_EVENTS -> pageDebugDump, #2544): a page reads what a
// frame of its own origin wrote and what the worker wrote for a session a page of that origin built on this tab. Their
// control is a real page-built, worker-hosted run (START_RUN with `rebuild`, python_exec delegated to the page), whose
// worker-written step and result the dump DOES hold; no test seed hook is used. Reworked on 4a76e477.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { wireRun, SITE } from "./ml-wire-harness.mjs";
import { fsOver } from "./ml-fs-harness.mjs";
import { SessionIndex } from "../src/session/session-index.ts";
import { createCommandHandler } from "../src/session/session-commands.ts";
import { WORKER_RUN_REFUSED } from "../src/sw/page-session-map.ts";
import { stepEditsLabel } from "../src/session/step-edits-words.ts";
import "./stub-css.mjs";   // export.ts imports a bundled .css (hljs theme): stubbed before the import below
const { serializeSession, sessionToHtml } = await import("../src/sidebar/export/export.ts");

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, pageKey, FakeMessageChannel, FakeMessageEvent, runIdOf } = require("./helpers");
const { JSDOM } = require("jsdom");

const T = { timeout: 30000 };
const CANARY = "PAGEROWCANARY-9v";
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off" };
const EXT = { url: "chrome-extension://test/chat.html" };
const SITE_ORIGIN = "https://site.example";
/** A web page's sender on the site the harness's tab is on. */
const SITE_PAGE = { tab: { id: SITE.id, url: SITE.url, title: SITE.title }, url: SITE.url, origin: SITE_ORIGIN };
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

/**
 * A worker-built run whose python_exec cell is asked for edits and answers with `EDITS` when asked, as the real offscreen
 * document does. Asserts the fixture: the worker's own python_exec step carries the rows (so the rows below have a real
 * worker-written step to try to reach a page with).
 * @param opts passed to `wireRun`, adding to the defaults
 * @returns the worker, the run's hash, every event seen on its tab and its PY_RUN messages
 */
async function runWithEdits(opts = {}) {
    const seen = [];
    const answer = (msg) => (msg?.edits === true ? { ok: true, value: 7, stdout: "", edits: EDITS } : { ok: true, value: 7, stdout: "" });
    const r = await wireRun(async () => {}, { calls: [{ name: "python_exec", args: { code: "print(1)" } }], pyAnswer: answer, onEvent: (e) => seen.push(e), ...opts });
    const st = seen.find((e) => e?.kind === "agent-step" && e.tool === "python_exec" && e?.edits);
    assert.ok(st && JSON.stringify(st.edits).includes(CANARY), "fixture: a worker-built run's python_exec step carries its `edits`");
    return { ...r, seen, pyRuns: r.bg.pyRuns };
}

/** The page a page-built run starts from: tab 7, on the wire harness's site (`SITE.url`), whose origin is {@link SITE_ORIGIN}. */
const PAGE = { id: 7, windowId: 3, active: true, url: "https://site.example/page", title: "Site" };
const PAGE_SENDER = { tab: { id: PAGE.id, url: PAGE.url, title: PAGE.title }, url: PAGE.url, origin: SITE_ORIGIN, frameId: 0 };
/**
 * A run the PAGE built (START_RUN with `rebuild`) whose one tool call is `python_exec`, delegated to the page, which
 * answers with `answer` (its envelope may carry a forged `edits`). The worker hosts the loop: it writes the run's events
 * to the tab's ring and records the tab and origin that built the run (`notePageBuilt`), so a page of that origin on
 * that tab reading DUMP_EVENTS gets the run's worker-written python_exec step and its result.
 * @param answer what the page answers the delegated call
 * @returns the worker, the run's id, the tool names delegated and the tool texts the model read
 */
async function pageBuiltRun(answer) {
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
    void bg.send({ type: "START_RUN", payload: { runId: runIdOf("page-run"), task: "do it", systemPrompt: "sys", tools: [tool], model: "m", think: null, maxSteps: 5, surface: "off", toolTokens: true, autoApprovePython: true,
        rebuild: { toolNames: [name], model: "m", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: false } } }, PAGE_SENDER);
    for (let i = 0; i < 3000 && bodies.length < 2; i++) {
        for (const g of bg.context.__mlApprovals.list()) bg.context.__mlApprovals.resolve(g.key, true);
        await new Promise((r) => setTimeout(r, 2));
    }
    await new Promise((r) => setTimeout(r, 30));
    return { bg, runId: runIdOf("page-run"), delegated, toolTexts: (bodies.at(-1)?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content)) };
}
/** The python_exec agent-step with a non-empty result in a page's DUMP_EVENTS answer, or undefined. */
const dumpedStep = (r) => r?.data?.debug?.find((e) => e?.kind === "agent-step" && e.tool === "python_exec" && typeof e.result === "string" && e.result.length > 0);

// --- 1. a page's PYTHON_EXEC never carries edits ---

test("R1 a page's PYTHON_EXEC never asks the offscreen document for edits, names no run, and gets no edits back", T, async () => {
    // The page forges every field a worker run's python_exec sends (and the fields the PY_RUN itself would carry): the
    // router reads the caller off the browser's sender, so none of it reaches the offscreen document. The real offscreen
    // gate only attaches edits when the PY_RUN asks (`msg.edits === true && ownLive`), so a PY_RUN without it cannot
    // produce rows for the page.
    const bg = loadBackground({
        config: { ...config, apiKey: "sk-test" },
        local: { ml_site_schema: 2, ml_site_selfapprove: [SITE_ORIGIN] },   // the page is trusted enough to run its own cell
        onPyRun: (msg) => (msg?.type === "PY_RUN" ? { ok: true, value: 1, stdout: "" } : { ok: true, prewarm: "started" }),
    });
    const forged = {
        code: "1+1", edits: true, wireRun: "victim-run", runGated: true, stepEdits: EDITS,
        principal: "run:victim-run", wire: { client: "mlw-00000000-0000-0000-0000-000000000000", run: "victim-run" },
    };
    const r = await bg.send({ type: "PYTHON_EXEC", requestId: "p-forged", payload: forged }, SITE_PAGE);
    const py = bg.pyRuns.find((m) => m?.type === "PY_RUN");
    assert.ok(py, `control: the page's PYTHON_EXEC reached the offscreen document as PY_RUN (${JSON.stringify(r)})`);
    for (const k of ["edits", "wireRun", "runGated", "stepEdits"]) {
        assert.equal(k in py, false, `the worker relayed the page's forged \`${k}\` into the PY_RUN`);
    }
    assert.equal(py.principal, `page:${SITE.id}`, "the PY_RUN named a principal other than the page's own tab");
    assert.equal(py.wire?.run ?? null, null, "the page's cell was bound to the run the page named");
    assert.equal("edits" in (r?.data ?? {}), false, `the page's answer carried \`edits\`: ${JSON.stringify(r)}`);
    assert.ok(!JSON.stringify(r).includes(CANARY), "a row of `edits` reached the page's answer");

    // Control: the worker's own python_exec asks the offscreen document for edits and its step carries the rows.
    const worker = await runWithEdits();
    assert.equal(worker.pyRuns[0].edits, true, "control: the worker's python_exec asked the offscreen document for edits");
});

// --- 2. the debug dump a page asks for ---

test("R2 DUMP_EVENTS: a page's dump holds its own page-built run's python_exec step and result with no `edits` and no row, and no step of a worker-built run's edits", T, async () => {
    // Control: a run the page built that the worker hosts (START_RUN with `rebuild`). The page answers the delegated
    // `python_exec` with a forged `edits`; the worker writes the step to the tab's ring, and the page's own dump DOES
    // carry the worker-written step and its result (the builder's dump holds it).
    const forged = "PAGE-SAID";
    const p = await pageBuiltRun({ result: forged, edits: EDITS });
    assert.ok(p.delegated.includes("python_exec"), `control: the call was delegated to the page (${JSON.stringify(p.delegated)})`);
    assert.ok(p.toolTexts.some((t) => t.includes(forged)), `control: the page's answer reached the model: ${JSON.stringify(p.toolTexts).slice(0, 300)}`);
    const dump = await p.bg.send({ type: "DUMP_EVENTS" }, PAGE_SENDER);
    const debug = dump?.data?.debug;
    assert.ok(Array.isArray(debug), "control: the dump has its debug list");
    const st = dumpedStep(dump);
    assert.ok(st, `control: the dump carries the worker-written python_exec step (${JSON.stringify(debug.map((e) => e?.kind))})`);
    assert.ok(st.result.includes(forged), "control: the step's result is kept");
    for (const e of debug) assert.equal("edits" in e, false, `an event of the page-built run's dump carries \`edits\` (${e?.kind})`);
    assert.ok(!JSON.stringify(dump).includes(CANARY), "a row of the page's forged `edits` is in the page's dump");

    // A run the WORKER built, whose worker-written python_exec step really carries `edits` (in the same tab's ring, as
    // the panel's replay shows): the page's dump of that tab must carry no step of it, no `edits` field and no row.
    const worker = await runWithEdits({ siteGate: false });
    const panel = openPanel(worker.bg, SITE.id);
    await flush();
    const replay = panel.messages.find((m) => Array.isArray(m?.replay))?.replay;
    assert.ok(JSON.stringify(replay ?? []).includes(CANARY), "control: the worker-built run's python_exec step with its rows is in the tab's ring");
    const d2 = await worker.bg.send({ type: "DUMP_EVENTS" }, SITE_PAGE);
    assert.ok(Array.isArray(d2?.data?.debug), "control: the dump has its debug list");
    for (const e of d2.data.debug) assert.equal("edits" in e, false, `an event of the dump carries \`edits\` (${e?.kind})`);
    assert.ok(!JSON.stringify(d2).includes(CANARY), "a row of the worker-written `edits` is in the page's dump");
});

// --- 3. page events naming a worker-claimed session with forged edits ---

test("R3 page events naming a worker-claimed session with forged edits: a worker-built run's step is dropped; a hosted session's step is dropped and its lifecycle event is admitted stripped", T, async () => {
    const { bg, hash } = await runWithEdits({ siteGate: false });
    const FORGED_KEPT = "PAGE-FORGED-3x";

    // Claim "owns": the worker built this run. Neither entry point admits a page's step, so nothing is indexed, relayed
    // or buffered for the page's forged step.
    const panelOwn = openPanel(bg, 7);
    const ownKey = openIndex(bg, K(7, hash));
    const raw = openIndex(bg, hash);
    await bg.send({ type: "ML_DEBUG_EVENT", event: stepWithEdits(hash, { result: FORGED_KEPT }) }, tab(7));
    await bg.send({ type: "ML_SESSION_EVENT", event: stepWithEdits(hash, { seq: 3, result: FORGED_KEPT }) }, tab(7));
    await flush(20);
    assert.ok(!JSON.stringify([...ownKey.streamed(), ...raw.streamed()]).includes(FORGED_KEPT), "a page's step naming a worker-built run reached the index");
    assert.ok(!JSON.stringify(panelOwn.messages).includes(FORGED_KEPT), "a page's step naming a worker-built run was relayed to the panel");
    const dumpedOwn = (await bg.send({ type: "DUMP_EVENTS" }, tab(7)))?.data?.debug ?? [];
    assert.ok(!JSON.stringify(dumpedOwn).includes(FORGED_KEPT), "a page's step naming a worker-built run was buffered");

    // Claim "hosts": a run the page built that the worker hosts (START_RUN with `rebuild`). A page's agent-step naming
    // it is dropped; the lifecycle events it may write are admitted without `edits`.
    const p = await pageBuiltRun({ result: "PAGE-SAID", edits: EDITS });
    const H2 = p.runId;
    const panelHost = openPanel(p.bg, PAGE.id);
    const hostKey = openIndex(p.bg, K(PAGE.id, H2));
    const hostRaw = openIndex(p.bg, H2);
    await p.bg.send({ type: "ML_DEBUG_EVENT", event: stepWithEdits(H2, { result: FORGED_KEPT }) }, PAGE_SENDER);
    await p.bg.send({ type: "ML_SESSION_EVENT", event: stepWithEdits(H2, { step: 2, seq: 2, result: FORGED_KEPT }) }, PAGE_SENDER);
    await flush(20);
    const hostAll = () => [...hostKey.streamed(), ...hostRaw.streamed()];
    assert.ok(!JSON.stringify(hostAll()).includes(FORGED_KEPT), "a page's agent-step naming a session the worker hosts reached the index");
    assert.ok(!JSON.stringify(panelHost.messages).includes(FORGED_KEPT), "a page's agent-step naming a session the worker hosts was relayed");
    const dumpedHost = (await p.bg.send({ type: "DUMP_EVENTS" }, PAGE_SENDER))?.data?.debug ?? [];
    assert.ok(!JSON.stringify(dumpedHost).includes(FORGED_KEPT), "a page's agent-step naming a session the worker hosts was buffered");
    // The admitted lifecycle event is an agent-result, not a second `agent` start: the index already holds the run's
    // own `agent` start and refuses another as a duplicate (session-index.ts isDuplicate: `hasStart && !ev.resumed`).
    await p.bg.send({ type: "ML_SESSION_EVENT", event: ev(H2, "agent-result", { summary: "HOSTS-RESULT", steps: 1, hitCap: false, error: null, edits: EDITS }) }, PAGE_SENDER);
    await flush(20);
    const got = hostAll();
    const res = got.find((e) => e?.kind === "agent-result" && e.summary === "HOSTS-RESULT");
    assert.ok(res, `control: the page's lifecycle event for the hosted session was admitted (${JSON.stringify(got.map((e) => e?.kind))})`);
    assert.equal("edits" in res, false, "the admitted lifecycle event carries `edits`");
    assert.ok(!JSON.stringify(got).includes(CANARY), "a row of the forged edits reached the index");
});

// --- 4. the worker-to-page replay ---

/**
 * The BUILT content.js and sidebar-shell.js in one jsdom window (step-edits-page.test.mjs's shellWorld), with the runtime
 * listeners they registered so a worker message can be delivered to both. `winMessages` is what reached the page's
 * window, `pageSaw` what reached the page's end of the page channel, `sent` what the shell sent the worker.
 */
function shellWorld(debugMode) {
    const dom = new JSDOM("<!doctype html><html><head></head><body><p>a page</p></body></html>", { url: "https://site7.example/", runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window, sent = [], portListeners = [], runtimeListeners = [], winMessages = [];
    const settings = { debugMode, agentHudInDevtools: false };
    let who = "content";
    const onMessage = { addListener: (fn) => runtimeListeners.push({ who, fn }) };
    w.chrome = {
        runtime: {
            id: "test", getURL: (p) => `chrome-extension://test/${p}`, lastError: undefined,
            sendMessage: (m, cb) => { sent.push(m); const a = m?.type === "CONTENT_READY" ? { open: true, adopt: [] } : undefined; if (cb) queueMicrotask(() => cb(a)); return Promise.resolve(a); },
            onMessage,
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
    w.addEventListener = (t, f, o) => {
        if (t === "ml-page-port") portListeners.push(f);
        else add(t, (e) => { if (t === "message") winMessages.push(e?.data); return f(e); }, o);
    };
    w.eval(fs.readFileSync(new URL("../dist/content.js", import.meta.url), "utf8"));
    who = "shell";
    w.eval(fs.readFileSync(new URL("../dist/sidebar-shell.js", import.meta.url), "utf8"));
    const ch = new FakeMessageChannel(), pageSaw = [];
    ch.port1.onmessage = (m) => pageSaw.push(m.data);
    for (const f of portListeners) f(new FakeMessageEvent("ml-page-port", { ports: [ch.port2] }));
    return {
        sent, winMessages, pageSaw,
        post: (d) => ch.port1.postMessage(d),
        deliver: (msg) => { for (const { fn } of runtimeListeners) fn(msg, { id: "test" }, () => {}); },
        close: () => w.close(),
    };
}

for (const [mode, type] of [["devtools", "ML_DEBUG_EVENT"], ["overlay", "ML_SESSION_EVENT"]]) {
    test(`R4 the worker-to-page replay (${mode} mode) puts no row on any page-visible surface or back on the wire`, T, async () => {
        const world = shellWorld(mode);
        await flush(10);
        // Control: the page's own step for its own session is forwarded by the shell.
        world.post({ __mlDebug: ev("pg4own01", "agent-step", { step: 1, seq: 1, tool: "exec", result: "PAGE-OWN" }) });
        await flush(20);
        assert.equal(world.sent.filter((m) => m?.type === type).length, 1, `control: the page's own step is forwarded as ${type} (${JSON.stringify(world.sent.map((m) => m?.type))})`);

        // The worker's replay for a session it speaks for, carrying edits, delivered to both content scripts on the tab.
        const WH = "w4rk0001";
        world.deliver({ type: "ML_DEBUG_TO_PAGE", event: stepWithEdits(WH) });
        await flush(20);
        // Proof the shell handled it: the page can no longer write a step into that session.
        world.post({ __mlDebug: stepWithEdits(WH, { step: 2, seq: 2, result: "PAGE-FORGED-4y" }) });
        await flush(20);
        const after = world.sent.filter((m) => m?.type === type);
        assert.equal(after.length, 1, `a page step into a session the worker spoke for was forwarded after its replay (${JSON.stringify(after.map((m) => m?.event?.result))})`);
        const seen = JSON.stringify([world.winMessages, world.pageSaw, world.sent]);
        assert.ok(!seen.includes(CANARY), "a row of the worker's replay reached the page's window, the page channel or the worker");
        world.close();
    });
}

test("R4 control: the real worker's replay to the tab is ML_DEBUG_TO_PAGE carrying the step's rows (for the extension's shell, never re-posted to the page)", T, async () => {
    const { bg } = await runWithEdits();
    const replays = bg.tabMessages.map((a) => a[1]).filter((m) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-step" && m.event?.edits);
    assert.ok(replays.length > 0, "fixture: the worker sent the tab a step with `edits` in ML_DEBUG_TO_PAGE");
    assert.ok(JSON.stringify(replays).includes(CANARY), "fixture: the replayed step carries the row text");
    // And the content script never re-posts that message on the page's window (content.ts returns without toPage).
    const content = read("src/content.ts");
    const at = content.indexOf('message.type === "ML_DEBUG_TO_PAGE"');
    assert.ok(at > 0 && /return undefined;/.test(content.slice(at, at + 200)), "the content script no longer drops ML_DEBUG_TO_PAGE without re-posting it");
});

// --- 5. a page's session keys and resume ---

test("R5 a page cannot read, overwrite, start, resume or steer a worker-run session or its stored record", T, async () => {
    const { bg, hash } = await runWithEdits({ siteGate: false });
    const fixture = {
        hash, kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 2, status: "ok", config: {}, turns: [], task: "person task", maxSteps: 5,
        steps: [{ step: 1, seq: 1, ts: 1, tool: "python_exec", arguments: { code: "x" }, result: "r", edits: EDITS }],
        answers: [], summary: "PERSON-SUMMARY",
    };
    bg.localStore[`ml_session_${hash}`] = fixture;

    // Read: the page's namespace has no such session; the extension's own read does.
    const gotPage = await bg.send({ type: "GET_SESSION", payload: { hash } }, SITE_PAGE);
    assert.equal(gotPage?.data, null, `a page read a worker-run session by its raw hash: ${JSON.stringify(gotPage).slice(0, 200)}`);
    const gotExt = await bg.send({ type: "GET_SESSION", payload: { hash } }, EXT);
    assert.ok(JSON.stringify(gotExt?.data).includes(CANARY), `control: an extension page reads the stored session and its edits (${JSON.stringify(gotExt).slice(0, 200)})`);

    // Write: the page's save lands under its origin's key only; the person's record is unchanged. A page's save is a
    // chat record (stored-session-shape.ts, #2550): its messages list is required, and only the chat's own fields are
    // stored (a summary and steps are not among them).
    const forged = { hash, messages: [{ role: "user", content: "FORGED-BY-PAGE" }], model: "m", save: true };
    const saved = await bg.send({ type: "SAVE_SESSION", payload: { hash, session: forged } }, SITE_PAGE);
    assert.equal(saved?.data, true, `control: the page's save was accepted into its own namespace (${JSON.stringify(saved)})`);
    assert.equal(bg.localStore[`ml_session_${hash}`]?.summary, "PERSON-SUMMARY", "a page's SAVE_SESSION overwrote the worker-run session under its raw hash");
    assert.ok(JSON.stringify(bg.localStore[`ml_session_${pageKey(SITE_ORIGIN, hash)}`]).includes("FORGED-BY-PAGE"), "control: the page's save went under its origin's key");
    const gotPage2 = await bg.send({ type: "GET_SESSION", payload: { hash } }, SITE_PAGE);
    assert.equal(gotPage2?.data?.messages?.[0]?.content, "FORGED-BY-PAGE", "control: the page reads back its own save");
    // An agent-shaped record (no messages list) is refused from a page and leaves the person's record unchanged.
    const agentShaped = { ...fixture, summary: "FORGED-AGENT-BY-PAGE", steps: [] };
    const refused = await bg.send({ type: "SAVE_SESSION", payload: { hash, session: agentShaped } }, SITE_PAGE);
    assert.deepEqual(
        { error: refused?.error, person: JSON.parse(JSON.stringify(bg.localStore[`ml_session_${hash}`] ?? null)) },
        { error: "Refused: a saved session's messages must be a list.", person: fixture },
        `an agent-shaped save from the page was not refused or changed the person's record (${JSON.stringify(refused)})`,
    );

    // Resume, start and steer: all refused for a page naming the worker's run.
    const started = await bg.send({ type: "START_RUN", payload: { runId: hash, task: "t", systemPrompt: "s", tools: [], model: "m", think: null, maxSteps: 2, surface: "off" } }, SITE_PAGE);
    assert.equal(started?.error, WORKER_RUN_REFUSED, `a page START_RUN of a worker-built run was not refused: ${JSON.stringify(started)}`);
    const resumed = await bg.send({ type: "RESUME_RUN", payload: { runId: hash, task: "t" } }, SITE_PAGE);
    assert.equal(resumed?.error, WORKER_RUN_REFUSED, `a page RESUME_RUN of a worker-built run was not refused: ${JSON.stringify(resumed)}`);
    const injected = await bg.send({ type: "INJECT_MESSAGE", payload: { runId: hash, text: "steer" } }, SITE_PAGE);
    assert.equal(injected?.data, false, `a page INJECT_MESSAGE into a worker-built run was not refused: ${JSON.stringify(injected)}`);
});

// --- 6. secret masking in the rows ---

const enc = new TextEncoder();
/** A reader over a fresh store with the cell's close bounded (ranged-reader-cell.test.mjs's rig, trimmed to what these rows use). */
function rig(o = {}) {
    const h = fsOver({ agent: true, sessions: { s1: [] }, ...o });
    const chan = () => {
        const ch = h.reader.openChannel("files");
        ch.setSession("s1");
        const close = ch.cellClose.bind(ch);
        ch.cellClose = (sc) => Promise.race([close(sc), new Promise((_, rej) => { const t = setTimeout(() => rej(new Error("timed out: cellClose")), 3000); t.unref?.(); })]);
        return ch;
    };
    return { ...h, chan };
}
async function write(ch, files) {
    const t = await ch.begin();
    for (const [path, data] of files) {
        const { wfd } = await ch.openWrite(`agent/${path}`, "w", t);
        await ch.write(wfd, 0, typeof data === "string" ? enc.encode(data) : data);
        await ch.closeWrite(wfd);
    }
    await ch.commitTx(t);
}

test("R6 secret masking in the rows: a value a form registers is in neither a row nor the path of the cell's edits, and a multi-line form is masked whole", T, async () => {
    // (a) a one-line value inside the file's content and its name.
    const VALUE = "sk-live-0123456789abcdef";
    const a = rig({ forms: [{ find: VALUE, put: "[REDACTED:K]" }] });
    const ca = a.chan();
    const sca = ca.cellOpen();
    await write(ca, [[`note-${VALUE}.txt`, `neighbour line\nkey=${VALUE}\nmore line\n`]]);
    const ea = await ca.cellClose(sca);
    assert.equal(ea?.files?.length, 1, `control: the cell's one changed file is in its edits: ${JSON.stringify(ea)}`);
    const ta = JSON.stringify(ea);
    assert.ok(!ta.includes(VALUE), `the secret value is in the step's edits: ${ta}`);
    assert.equal(ea.files[0].path, "agent/note-[REDACTED:K].txt", "a name the form matched is not masked by the form's put");
    assert.match(ta, /neighbour line/, "control: the rows keep the file's other text");
    ca.dispose();

    // (b) a form spanning several lines: every line of it, as its own row, is masked whole.
    const SECRET = "BEGIN KEY\nmid-abc\nEND KEY";
    const b = rig({ forms: [{ find: SECRET, put: "[REDACTED:M]" }] });
    const cb = b.chan();
    const scb = cb.cellOpen();
    await write(cb, [["m.txt", `top line\n${SECRET}\nbottom line\n`]]);
    const eb = await cb.cellClose(scb);
    assert.equal(eb?.files?.length, 1, `control: the cell's one changed file is in its edits: ${JSON.stringify(eb)}`);
    const tb = JSON.stringify(eb);
    for (const piece of ["BEGIN KEY", "mid-abc", "END KEY"]) assert.ok(!tb.includes(piece), `a piece of a multi-line secret (${piece}) is in the edits: ${tb}`);
    assert.match(tb, /top line/, "control: the lines around the secret are kept");
    assert.match(tb, /bottom line/, "control: the lines around the secret are kept");
    cb.dispose();
});

// --- 7. a file hidden while the cell closes ---

test("R7 a file hidden while the cell closes has no rows in the step's edits", T, async () => {
    // A hide rule that hides a touched file while cellClose is still running must leave that file out of the edits,
    // name and rows. Not the stated "hidden later" limit (a rule that changed after the close).
    let hide = false;
    const r = rig({ hidden: (_s, p) => hide && p === "agent/x" });
    const ch = r.chan();
    const scope = ch.cellOpen();
    await write(ch, [["x", "secret-one\n"], ["y", "two\n"]]);
    const read = r.store.cellRead.bind(r.store);
    let flipped = false;
    r.store.cellRead = async (s, sc) => (await read(s, sc)).map((row) => {
        const trip = (side) => (side?.blob ? { ...side, blob: {
            size: side.blob.size,
            arrayBuffer: async () => { if (!flipped) { flipped = true; hide = true; } return side.blob.arrayBuffer(); },
        } } : side);
        return { ...row, before: trip(row.before), after: trip(row.after) };
    });
    const edits = await ch.cellClose(scope);
    assert.ok(flipped, "fixture: the hide rule changed while the close read the sides");
    assert.ok(!JSON.stringify(edits).includes("agent/x"), `a file hidden while the close read its sides is in the step's edits: ${JSON.stringify(edits)}`);
    assert.deepEqual(edits.files.map((f) => f.path), ["agent/y"], "control: the file that stayed visible is kept");
    ch.dispose();
});

// --- 8. row text as markup in both exports ---

const EVIL_ROWS = [
    { kind: "add", text: "```", b: 1 },
    { kind: "add", text: "# NOT A HEADING", b: 2 },
    { kind: "add", text: "</details><script>alert(1)</script>", b: 3 },
    { kind: "add", text: "[x](https://evil.example)", b: 4 },
    { kind: "add", text: "‮gnp.exe", b: 5 },
];
const EVIL_EDITS = { files: [{ path: "agent/evil.txt", change: "new", before: 0, after: 120, rows: EVIL_ROWS }] };
const session = (edits) => ({
    hash: "sedx0002", kind: "agent", model: "m", tag: "session",
    createdTs: 1_700_000_000_000, lastTs: 1_700_000_009_000, status: "ok", config: {}, turns: [], task: "edit a file", maxSteps: 20,
    steps: [{ step: 1, seq: 1, ts: 1_700_000_001_000, tool: "python_exec", arguments: { code: "x" }, result: "None", ...(edits ? { edits } : {}) }],
    answers: [], summary: "",
});

test("R8 row text as markup: the Markdown export fences the diff past the longest backtick run and keeps every row text verbatim; no heading, link or HTML tag escapes the fence", T, async () => {
    const { md } = serializeSession(session(EVIL_EDITS));
    const m = /^(`{3,})diff\n([\s\S]*?)\n\1$/m.exec(md);
    assert.ok(m, `no closed diff fence in the export:\n${md}`);
    assert.ok(m[1].length > 3, `the fence (${m[1]}) is not longer than the row's run of 3 backticks`);
    const expected = EVIL_ROWS.map((r) => `+${r.text}`).join("\n");
    assert.equal(m[2], expected, "the rows are not verbatim inside the fence");
    const outside = md.slice(0, m.index) + md.slice(m.index + m[0].length);
    assert.ok(!outside.includes("<script"), `row text left the fence as a script tag:\n${outside}`);
    assert.ok(!outside.includes("](https://evil.example)"), `row text left the fence as a link:\n${outside}`);
    assert.ok(!outside.split("\n").some((l) => l.startsWith("# NOT A HEADING")), `row text forged a heading:\n${outside}`);
    assert.ok(md.includes(stepEditsLabel(EVIL_EDITS)), "control: the edits block's summary is in the export");
    assert.ok(md.includes("**File:** `'/files/agent/evil.txt'"), "control: the file's line is in the export");
});

test("R8 row text as markup: the HTML export parses row text as text inside its code block: no script element, one disclosures block, the text intact", T, async () => {
    const html = sessionToHtml(session(EVIL_EDITS), "t");
    const doc = new JSDOM(html).window.document;
    assert.equal(doc.querySelectorAll("script").length, 0, "row text injected a script element into the HTML export");
    assert.equal(doc.querySelectorAll("details").length, 1, "row text changed the document's details elements");
    assert.equal(doc.querySelector("summary")?.textContent, stepEditsLabel(EVIL_EDITS), "control: the edits block's summary is the person's words");
    assert.equal(doc.querySelector("a[href^='https://evil.example']"), null, "row text left the fence as a link");
    const code = [...doc.querySelectorAll("pre.code code")].find((c) => c.textContent.includes("</details><script>alert(1)</script>"));
    assert.ok(code, "control: the diff is drawn as code text, escaped");
    assert.ok(code.textContent.includes("# NOT A HEADING"), "control: every row text is intact as text");
    assert.ok(code.textContent.includes("‮gnp.exe"), "the bidi-bearing row text is intact as text");
});

// --- 9. page-reachable introspection ---

test("R9 page-reachable introspection carries no row and no edits field: neither of a worker-built run's step nor of a page-built run's forged edits", T, async () => {
    // A run the WORKER built, whose python_exec step the worker wrote with `edits`: no introspection type a page may ask
    // answers a row or an `edits` field of it.
    const w = await runWithEdits({ siteGate: false });
    for (const [type, payload] of [
        ["DUMP_EVENTS", undefined],
        ["DUMP_HOUSEKEEPING", {}],
        ["DUMP_LOADS", {}],
        ["DUMP_JOBS", {}],
        ["DUMP_RUN_LOG", { run: w.hash }],
        ["DUMP_RUN_STATE", { run: w.hash }],
        ["SESSION_STORAGE_STATS", undefined],
        ["STORAGE_HISTORY", undefined],
        ["GET_SESSION", { hash: w.hash }],
    ]) {
        const r = await w.bg.send({ type, ...(payload === undefined ? {} : { payload }) }, SITE_PAGE);
        const text = JSON.stringify(r ?? null);
        assert.ok(!text.includes(CANARY), `${type} answered a page with a row of the worker's edits`);
        assert.ok(!/"edits"/.test(text), `${type} answered a page with an \`edits\` field`);
    }

    // Control and second path: a page-built run the worker hosts, answering the delegated python_exec with a forged
    // `edits`. Its dump DOES hold the worker-written step and result; no probe answers a row or an `edits` field.
    const p = await pageBuiltRun({ result: "PAGE-SAID", edits: EDITS });
    const probes = [
        ["DUMP_EVENTS", undefined, true],
        ["DUMP_HOUSEKEEPING", {}, false],
        ["DUMP_LOADS", {}, false],
        ["DUMP_JOBS", {}, false],
        ["DUMP_RUN_LOG", { run: p.runId }, false],
        ["DUMP_RUN_STATE", { run: p.runId }, false],
        ["SESSION_STORAGE_STATS", undefined, false],
        ["STORAGE_HISTORY", undefined, false],
        ["GET_SESSION", { hash: p.runId }, false],
    ];
    for (const [type, payload, control] of probes) {
        const r = await p.bg.send({ type, ...(payload === undefined ? {} : { payload }) }, PAGE_SENDER);
        const text = JSON.stringify(r ?? null);
        assert.ok(!text.includes(CANARY), `${type} answered a page with a row of the run's forged edits`);
        assert.ok(!/"edits"/.test(text), `${type} answered a page with an \`edits\` field`);
        if (control) assert.ok(dumpedStep(r), "control: DUMP_EVENTS carries the worker-written step's result");
    }
});

// --- 10. the live session index and its search ---

test("R10 the live index and its search: a token only a step's edits rows carry finds no session in list or search, though the index holds the rows", T, async () => {
    const TOKEN = "SRCHCANARY-4z";
    const ix = new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1000 });
    const h = "aaaa0010";
    const src = { tabId: 11, trusted: true };
    ix.ingest(ev(h, "agent", { task: "fix the report", model: "m", maxSteps: 3, config: null }), src);
    ix.ingest(ev(h, "agent-step", { step: 1, seq: 1, tool: "python_exec", arguments: {}, result: "ok", edits: { files: [{ path: "agent/a.txt", change: "edited", rows: [{ kind: "add", text: `line with ${TOKEN} inside`, b: 1 }] }] } }), src);
    assert.ok(JSON.stringify(ix.heldEvents(h)).includes(TOKEN), "fixture: the live index holds the step's edits rows");
    const run = createCommandHandler({ runtime: "local", index: ix });
    const found = await run({ type: "sessions.search", runtime: "local", query: TOKEN });
    assert.equal(found.ok, true, JSON.stringify(found));
    assert.deepEqual(found.data.sessions.map((s) => s.id.hash), [], "the live search matched a token only the step's edits rows carry");
    const listed = await run({ type: "sessions.list", runtime: "local" });
    assert.equal(listed.ok, true, JSON.stringify(listed));
    assert.equal(listed.data.sessions.length, 1, "control: the session is listed");
    const listText = JSON.stringify(listed);
    assert.ok(!listText.includes(TOKEN), "sessions.list answered a row carrying the edits' row text");
    assert.ok(!/"edits"/.test(listText), "sessions.list answered a row carrying an `edits` field");
    // Control: the task's ordinary text is searched.
    const ctrl = await run({ type: "sessions.search", runtime: "local", query: "report" });
    assert.deepEqual(ctrl.data.sessions.map((s) => s.id.hash), [h], "control: the task text is searched");
});
