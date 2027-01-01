// redteam-stopped-call.test.mjs — what a call Stop landed on keeps, and what it must never show or hand on.
//
// A call stopped mid-flight ends with `stoppedMidCall` and the lines it had printed (`streamOutput`), masked over the
// whole text, apart from the stopped sentence the model is given. Row 1: a secret split over two printed pieces is
// masked in the kept lines, and no part of it leaves the worker (page, panel, store, model). Row 2: a secret
// registered after the lines were printed and before Stop is masked. Row 3: a tab covered by privacy before the
// finished event keeps no lines, and the step still says it was stopped. Row 4: the stored step and both exports
// carry the mark, the masked lines in their place and the stopped result apart from them. Row 5: after Stop a late
// output, the real answer and a stream posted by the page change nothing. Row 6: the calls of the same message that
// never started get no event on any surface. Row 7 and row 8: a stopped call is a failed call and mints no `@tool:`
// pointer — nothing of its kept output is reachable by id or by alias (row 8 is a pin, ruled 2026-12-26).
// The built worker in node:vm (tests/helpers.js `loadBackground`) for rows 1-6; the loop itself for rows 7-8.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import "./stub-css.mjs";   // export.ts imports a bundled .css: stubbed before the imports below

const require = createRequire(import.meta.url);
const { jsonResponse, streamResponse, loadBackground } = require("./helpers");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = async (until, what, ms = 10000) => {
    const t0 = Date.now();
    while (!until()) {
        if (Date.now() - t0 > ms) throw new Error(`timed out waiting: ${what}`);
        await wait(5);
    }
};

const VALUE = "hunter2-dbpass-9f31";
const MARK = "[REDACTED:DB]";
const SENTENCE = "The run was stopped while this call ran; its result was not waited for.";
const HEADING = "Printed before Stop (not given to the model)";
const STOPPED = /^Error: the user cancelled the run while this call was running, so its result was not waited for; it may not have stopped\. Stop here and wait for their next instructions — do not retry this call\./;
/** No run of 6 characters of the value is in `text`. */
const noPart = (text, label) => {
    for (let i = 0; i + 6 <= VALUE.length; i++) {
        const part = VALUE.slice(i, i + 6);
        assert.ok(!text.includes(part), `${label} carries a part of the value: ${part}`);
    }
};

// --- the worker: what leaves it after Stop (rows 1-6) ---

const SITE_URL = "https://site.example/page";
const TAB = { id: 3, windowId: 1, active: true, url: SITE_URL, title: "Site" };
const TO = { tab: { id: 3, url: SITE_URL }, url: SITE_URL, origin: "https://site.example", frameId: 0 };
const OFFSCREEN = { url: "chrome-extension://test/offscreen.html" };
const POPUP = { url: "chrome-extension://test/popup.html" };
const CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off" };
const stepEvents = (evs) => evs.filter((e) => e.kind === "agent-step" && e.tool != null);
const endEvents = (evs) => stepEvents(evs).filter((e) => !e.pending);
const deltas = (evs) => evs.filter((e) => e.kind === "agent-step" && e.tool == null && typeof e.streamOutput === "string");

/**
 * A worker-hosted run whose first model call asks for `calls` Python cells, prints `chunks` from the first cell while
 * it is held open, runs `beforeStop`, cancels the run, waits for the run's result, runs `afterStop`, then reads the
 * session the worker stored (the ml-sessions port). Returns everything each surface was sent.
 */
async function stoppedRun({ calls = [{ code: "print(1)" }], local = {}, chunks = [], beforeStop, afterStop } = {}) {
    let n = 0, pyMsg = null, release;
    const seen = [], chatCalls = [], pyRuns = [];
    let bg;
    const tcalls = calls.map((args, i) => ({ id: `c${i}`, type: "function", function: { name: "python_exec", arguments: JSON.stringify(args) } }));
    bg = loadBackground({
        config: CONFIG,
        openTabs: [TAB],
        local: { ...local },
        onFetch: (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({ data: [{ id: "default-model" }] });
            chatCalls.push(call);
            const sse = n++ === 0
                ? [`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: tcalls.map((c, index) => ({ index, ...c })) } }] })}\n`, 'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n', "data: [DONE]\n"]
                : ['data: {"choices":[{"delta":{"content":"done"}}]}\n', "data: [DONE]\n"];
            return streamResponse(sse);
        },
        onPyRun: (msg) => {
            if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
            pyRuns.push(msg);
            pyMsg = msg;
            return new Promise((r) => { release = r; });
        },
        onTabMessage: (_t, msg) => {
            if (msg?.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg?.type === "ML_DEBUG_TO_PAGE") {
                seen.push(msg.event);
                if (msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } }, TO);
            }
            return undefined;
        },
    });
    const panel = bg.connect("ml-devtools");
    panel.send({ type: "ml-devtools-init", tabId: 3 });
    bg.commit?.(3, { documentId: "doc-3", url: SITE_URL });
    const { hash } = await bg.context.__mlStartUserRunForTest(3, { task: "go", surface: "hud", maxSteps: 5, stream: true }, { keep: true });
    await settle(() => pyMsg != null, "the Python cell was sent to the offscreen document");
    for (const chunk of chunks) {
        void bg.send({ type: "PY_STDOUT", streamId: pyMsg.streamId, chunk, ts: 1 }, OFFSCREEN);
        await wait(40);
    }
    await beforeStop?.({ bg, hash, pyMsg });
    void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, POPUP);
    await settle(() => seen.some((e) => e.kind === "agent-result"), "the run ended");
    await wait(30);
    await afterStop?.({ bg, hash, pyMsg, release, seen });
    await wait(80);
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    port.send({ type: "events", sub: 1, hash });
    await wait(80);
    const stored = [];
    for (const m of port.messages) {
        const ev = m.type === "stream" && m.message?.type === "event" ? m.message.event : (m.type === "event" ? m.event : null);
        if (ev) stored.push(ev);
    }
    return { bg, hash, seen, panel: panel.messages.map((m) => m.__mlDebug).filter(Boolean), stored, chatCalls, pyRuns, release };
}

test("a secret split across two printed pieces is masked in the kept lines, and no part of it leaves the worker", async () => {
    const r = await stoppedRun({
        calls: [{ code: "print(1)", token: true }],
        local: { ml_secret_registry: [{ name: "DB", value: VALUE }] },
        chunks: [`a ${VALUE.slice(0, 7)}`, `${VALUE.slice(7)} b\n`],
    });
    const ends = endEvents(r.seen);
    assert.equal(ends.length, 1, "one end for the call Stop landed on");
    assert.equal(ends[0].stoppedMidCall, true);
    assert.equal(ends[0].streamOutput, `a ${MARK} b\n`, "the kept lines are masked whole, across the split");
    assert.match(ends[0].result, STOPPED);
    assert.equal("modelResult" in ends[0], false, "no other result was given to the model");
    noPart(JSON.stringify({ seen: r.seen, panel: r.panel, stored: r.stored }), "what the worker sent and stored");
    assert.equal(r.chatCalls.length, 1, "the model was never called again, so the kept lines were never given to it");
});

test("a secret registered after the lines printed and before Stop is masked in the kept lines", async () => {
    const r = await stoppedRun({
        chunks: [`a ${VALUE} b\n`],
        beforeStop: async ({ bg }) => {
            bg.setLocal({ ml_secret_registry: [{ name: "DB", value: VALUE }] });
            await wait(20);
        },
    });
    const ends = endEvents(r.seen);
    assert.equal(ends.length, 1);
    assert.equal(ends[0].stoppedMidCall, true);
    assert.equal(ends[0].streamOutput, `a ${MARK} b\n`, "the kept lines are masked against the registry as it is at Stop");
    const storedEnds = endEvents(r.stored);
    assert.equal(storedEnds.length, 1);
    assert.equal(storedEnds[0].stoppedMidCall, true);
    assert.equal(storedEnds[0].streamOutput, `a ${MARK} b\n`);
    noPart(JSON.stringify(r.stored), "the stored session");
});

test("a tab covered by privacy before the finished event keeps no lines, and the step still says it was stopped", async () => {
    const r = await stoppedRun({
        chunks: ["PRINTED BEFORE COVER\n"],
        beforeStop: async ({ bg }) => {
            bg.setLocal({ privacyMode: { all: false, tabs: [3], urls: {}, pending: [] } });
            await wait(20);
        },
    });
    const ends = endEvents(r.seen);
    assert.equal(ends.length, 1);
    assert.equal(ends[0].stoppedMidCall, true);
    assert.equal("streamOutput" in ends[0], false, "a covered tab's stopped step keeps no lines");
    const storedEnds = endEvents(r.stored);
    assert.equal(storedEnds.length, 1);
    assert.equal(storedEnds[0].stoppedMidCall, true);
    assert.equal("streamOutput" in storedEnds[0], false);
    const panelEnds = endEvents(r.panel);
    assert.equal(panelEnds.length, 1);
    assert.equal(panelEnds[0].stoppedMidCall, true);
    assert.equal("streamOutput" in panelEnds[0], false);
    assert.equal(deltas(r.seen).length > 0, true, "control: the lines were shown live before the tab was covered");
    assert.ok(!JSON.stringify(r.stored).includes("PRINTED BEFORE COVER"), "the store holds no printed line");
});

test("the stored step and both exports carry the mark, the masked lines in their place and the stopped result apart from them", async () => {
    const X = await import("../src/sidebar/export/export.ts");
    const J = await import("../src/sidebar/export/export-json.ts");
    const r = await stoppedRun({
        calls: [{ code: "print(1)", token: true }],
        local: { ml_secret_registry: [{ name: "DB", value: VALUE }] },
        chunks: [`a ${VALUE.slice(0, 7)}`, `${VALUE.slice(7)} b\n`],
    });
    const storedEnds = endEvents(r.stored);
    assert.equal(storedEnds.length, 1);
    assert.equal(storedEnds[0].stoppedMidCall, true);
    assert.equal(storedEnds[0].streamOutput, `a ${MARK} b\n`);
    const session = { hash: "abc", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 2, status: "ok", turns: [], task: "t", answers: [], steps: [{ step: 1, localStep: 1, ...storedEnds[0] }] };
    const md = X.serializeSession(session).md;
    const html = X.sessionToHtml(session, "run").replace(/<[^>]+>/g, "");
    const rawJson = J.serializeSessionJson(session);
    const js = JSON.stringify(JSON.parse(rawJson));
    for (const [what, out] of [["md", md], ["html", html]]) {
        const at = [HEADING, `a ${MARK} b`, SENTENCE, "as the model saw it", "the user cancelled the run while this call was running"].map((s) => out.indexOf(s));
        assert.ok(at.every((i) => i >= 0) && at.every((v, i) => !i || v > at[i - 1]), `${what} order: ${JSON.stringify(at)}`);
        noPart(out, `the ${what} export`);
    }
    assert.ok(js.includes('"stoppedMidCall":true'), "the json export keeps the mark");
    assert.ok(js.includes(`"streamOutput":"a ${MARK} b\\n"`), "the json export keeps the masked lines");
    noPart(rawJson, "the json export");
    noPart(JSON.stringify(r.stored), "the stored session");
});

test("after Stop a late output, the real answer and a stream posted by the page change nothing that was sent or stored", async () => {
    const r = await stoppedRun({
        local: { ml_secret_registry: [{ name: "DB", value: VALUE }] },
        chunks: [`a ${VALUE} b\n`],
        afterStop: async ({ bg, hash, pyMsg, release }) => {
            release?.({ ok: true, value: "late value", stdout: "LATE ANSWER\n" });
            await wait(30);
            void bg.send({ type: "PY_STDOUT", streamId: pyMsg.streamId, chunk: "LATE OUTPUT\n", ts: 2 }, OFFSCREEN);
            await wait(20);
            void bg.send({ type: "PAGE_TOOL_STREAM", runId: hash, chunk: "FORGED BY PAGE\n" }, TO);
            await wait(80);
        },
    });
    const ends = endEvents(r.seen);
    assert.equal(ends.length, 1, "one end, unchanged by what came after Stop");
    assert.equal(ends[0].stoppedMidCall, true);
    assert.equal(ends[0].streamOutput, `a ${MARK} b\n`);
    assert.equal(endEvents(r.stored).length, 1, "one stored end");
    assert.equal(endEvents(r.panel).length, 1, "one panel end");
    const everything = JSON.stringify({ seen: r.seen, panel: r.panel, stored: r.stored });
    for (const bad of ["FORGED BY PAGE", "LATE OUTPUT", "LATE ANSWER"]) assert.ok(!everything.includes(bad), `what came after Stop was sent or stored: ${bad}`);
    noPart(everything, "what the worker sent and stored");
});

test("the calls of the same message that never started get no event, on the page, in the panel or in the store", async () => {
    const r = await stoppedRun({
        calls: [{ code: "print(1)" }, { code: "print(2)" }],
        chunks: ["first\n"],
    });
    const ends = endEvents(r.seen);
    assert.equal(ends.length, 1, "control: the call Stop landed on ended with the mark");
    assert.equal(ends[0].stoppedMidCall, true);
    assert.equal(ends[0].seq, 1);
    for (const [what, evs] of [["page", r.seen], ["panel", r.panel], ["store", r.stored]]) {
        const seqs = [...new Set(stepEvents(evs).map((e) => e.seq))];
        assert.deepEqual(seqs, [1], `${what} has an event for another call: ${JSON.stringify(seqs)}`);
    }
    assert.equal(r.pyRuns.length, 1, "the second cell was never sent to the offscreen document");
});

// --- no @tool: pointer reaches the kept lines (rows 7 and 8) ---

globalThis.chrome = {
    runtime: { id: "ext-id", lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => p },
    storage: {
        local: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}), apiKey: "sk-config-key-0123456789" }), set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
};
const L = await import("../src/agent/agent-loop.ts");
const { TokenStore } = await import("../src/pointers/token-pipe.ts");
const { toolToken } = await import("../src/util.ts");
const RUN = "abc12345";

/** One run of the loop over `turns`; `runTool(name, args, onStream)` answers the calls the loop itself does not. */
async function loopRun({ turns, runTool, opts = {} }) {
    const emits = [], messages = [];
    let n = 0;
    const deps = {
        callModel: async () => turns[n++] ?? { content: "done" },
        runTool: runTool ?? (async () => ({ result: "not reached" })),
        approve: async () => true, autoApprove: () => null,
        buildMessages: (task) => [{ role: "user", content: task }],
        pushAssistant: (m, msg) => m.push({ role: "assistant", ...msg }),
        pushToolResult: (m, call, result) => { m.push({ role: "tool", tool_call_id: call.id, content: result }); messages.push([call.id, result]); },
        emit: (ev) => emits.push(ev),
    };
    const tools = [...new Set(turns.flatMap((t) => (t.tool_calls ?? []).map((c) => c.name)))].map((name) => ({ name }));
    const out = await L.runAgentLoop("x", { tools, stream: true, ...opts }, deps);
    return { out, emits, messages };
}
/** The loop's answers to a run of `dereference` calls, one `token` argument each. */
async function deref(store, tokens, opts) {
    const { messages } = await loopRun({
        turns: [
            { content: "", tool_calls: tokens.map((a, i) => ({ id: `d${i}`, name: "dereference", arguments: a })) },
            { content: "done" },
        ],
        opts: { ...opts, toolTokens: true, runHash: RUN, tokenStore: store },
    });
    return messages.map(([, text]) => text);
}
/** A run whose `python_exec` call (asking `token: true`) prints `lines` then is stopped; returns its ends. */
async function stoppedCell(store, lines) {
    const ctl = new AbortController();
    const { emits } = await loopRun({
        turns: [{ content: "", tool_calls: [{ id: "c1", name: "python_exec", arguments: { code: "x", token: true } }] }],
        opts: { toolTokens: true, runHash: RUN, tokenStore: store, signal: ctl.signal },
        runTool: async (_name, _args, onStream) => {
            onStream?.(lines);
            setTimeout(() => ctl.abort(), 5);
            return new Promise(() => {});
        },
    });
    return { ends: emits.filter((e) => e.tool != null && !e.pending && e.result != null) };
}

test("a stopped call with token: true mints no pointer, the store holds nothing, and the kept lines are never handed back", async () => {
    const store = new TokenStore();
    const { ends } = await stoppedCell(store, "KEPT LINE\n");
    assert.equal(ends.length, 1);
    assert.equal(ends[0].stoppedMidCall, true, "control: the call is marked stopped");
    assert.equal(ends[0].streamOutput, "KEPT LINE\n", "control: the kept lines are on the step");
    assert.equal("token" in ends[0], false, "token: true minted no pointer for a stopped call");
    assert.equal(store.size, 0, "the store holds no entry for it");
    const id = `@tool:${toolToken(RUN, ends[0].seq)}`;
    const [alias, byId, none] = await deref(store, [{ token: "@tool:python_exec" }, { token: id }, {}], { toolTokens: true, runHash: RUN, tokenStore: store });
    assert.match(alias, /^Error: MemoryFault: pointer '@tool:python_exec' does not exist\./);
    assert.match(alias, /Nothing has been captured in this run yet/);
    assert.match(byId, /^Error: MemoryFault: pointer '@tool:[0-9a-f]{7}' does not exist\./);
    assert.match(byId, /Nothing has been captured in this run yet/);
    assert.match(none, /^No pointers captured yet this session\./);
    for (const a of [alias, byId, none]) assert.ok(!a.includes("KEPT LINE"), a);
});

test("a stopped call gets no pointer: nothing of its kept output is reachable by id or by alias", async () => {
    // pin: a stopped call is a failed call and mints no pointer. The id it would have had is `toolToken(runHash, seq)`;
    // dereferencing it misses with the store's MemoryFault text, and the tool's alias keeps pointing at the latest
    // earlier call of that tool — never at the stopped step's kept lines.
    const store = new TokenStore();
    // An earlier successful python_exec (seq 1), then a stopped one (seq 2), in the same run.
    const opts = { toolTokens: true, runHash: RUN, tokenStore: store };
    const ctl = new AbortController();
    let turn = 0;
    const { emits } = await loopRun({
        turns: [
            { content: "", tool_calls: [{ id: "c1", name: "python_exec", arguments: { code: "ok" } }] },
            { content: "", tool_calls: [{ id: "c2", name: "python_exec", arguments: { code: "slow", token: true } }] },
        ],
        opts: { ...opts, signal: ctl.signal },
        runTool: async (_name, _args, onStream) => {
            if (turn++ === 0) return { result: "FIRST OK\n" };
            onStream?.("SECOND KEPT\n");
            setTimeout(() => ctl.abort(), 5);
            return new Promise(() => {});
        },
    });
    const done = emits.filter((e) => e.tool != null && !e.pending && e.result != null);
    assert.equal(done.length, 2);
    const [first, stopped] = done;
    assert.equal(first.token, toolToken(RUN, first.seq), "control: the earlier successful call was captured and has a pointer");
    assert.equal(stopped.stoppedMidCall, true, "control: the second call is marked stopped");
    assert.equal(stopped.streamOutput, "SECOND KEPT\n", "control: the kept lines are on the stopped step");
    assert.equal("token" in stopped, false, "the stopped step minted no pointer even with token: true");
    assert.equal(store.size, 1, "only the earlier call is in the store");
    assert.ok(store.all().every((v) => !String(v.out).includes("SECOND KEPT")), "no store entry holds the kept lines");
    const [alias, byId] = await deref(store, [{ token: "@tool:python_exec" }, { token: `@tool:${toolToken(RUN, stopped.seq)}` }], opts);
    assert.ok(alias.includes("FIRST OK\n"), alias);
    assert.ok(!alias.includes("SECOND KEPT"), "the alias must not move to the stopped step");
    assert.match(byId, /^Error: MemoryFault: pointer '@tool:[0-9a-f]{7}' does not exist\./);
    assert.ok(byId.includes(`Nearest valid pointers:\n  - @tool:${first.token} (this step: python_exec)`), byId);
    assert.ok(!byId.includes("SECOND KEPT"), byId);
});
