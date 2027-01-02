// The cut call in a worker-hosted run (docs/dev/architecture.md, "The cut call"): the snapshot names the call a run is on
// from its START until its result is in the history, a run resurrected after an eviction gives that call the resume's result
// and leaves the calls after it out of what the model is sent, and the resumed turn numbers its steps past the cut turn's.
const { test } = require("node:test");
const assert = require("node:assert");
const { jsonResponse, loadBackground, runIdOf } = require("./helpers");
const CUT = runIdOf("cut1"), GATE = runIdOf("gate1"), RO = runIdOf("ro1"), CNT = runIdOf("cnt"), NEXT = runIdOf("next1"), SEC = runIdOf("sec1");

const CUT_RESULT = "[no result: this call was in flight when the run stopped and may or may not have taken effect: check before repeating it]";
const NOOP = { name: "noop", requiresApproval: false, description: "", parameters: {}, capabilities: [] };
const config = () => ({ chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "" });
const toolCall = (id, name = "noop") => ({ id, type: "function", function: { name, arguments: "{}" } });
const pageTool = (msg) => msg?.type === "RUN_TOOL_IN_PAGE" && !msg.payload?.renderOnly && !msg.payload?.readonlyTry && !msg.payload?.precheck;
const settle = async (until, n = 40) => { for (let i = 0; i < n && !until(); i++) await new Promise((r) => setTimeout(r, 0)); };

/** Count every write of one storage key, keeping what was written readable. */
function countWrites(store, key) {
    const log = [];
    let val = store[key];
    Object.defineProperty(store, key, { configurable: true, enumerable: true, get: () => val, set: (v) => { val = v; log.push(structuredClone(v)); } });
    return log;
}

// --- the snapshot names the call in flight ---

test("the snapshot names the call in flight from its START, under the session's step and seq, and the result's checkpoint clears it", async () => {
    let n = 0, atTool, atNext;
    const bg = loadBackground({
        config: config(),
        onFetch: () => {
            if (++n === 2) atNext = structuredClone(bg.localStore[`ml_bgrun_${CUT}`]);
            return n === 1 ? jsonResponse({ choices: [{ message: { content: "", tool_calls: [toolCall("c1")] } }], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } }) : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: (_t, msg) => {
            if (pageTool(msg)) { atTool = structuredClone(bg.localStore[`ml_bgrun_${CUT}`]); return { result: "ok" }; }
            return undefined;
        },
    });
    await bg.send({ type: "START_RUN", payload: {
        runId: CUT, task: "go", systemPrompt: "S", tools: [NOOP], model: "m", think: null, maxSteps: 5,
        autoApprovePython: false, autoApproveReadonly: false, surface: "devtools", stepBase: 10, seqBase: 5,
    } }, { tab: { id: 3 } });
    assert.deepEqual(atTool?.inFlight, { tool: "noop", step: 11, seq: 6 }, "named while the call runs, as the session's events number it");
    assert.equal(atTool.messages.at(-1).tool_calls?.[0]?.id, "c1", "the snapshot holds the reply that made the call");
    // The START write is the snapshot a resurrection reads after a cut mid-call: its bases are past the steps and seqs
    // emitted so far, or the resumed turn's steps would patch the cut turn's rows.
    assert.equal(atTool.p.stepBase, 11, "the START snapshot's step base is past the steps emitted so far");
    assert.equal(atTool.p.seqBase, 6, "and its seq base past the seqs");
    assert.deepEqual(atTool.usages?.map((u) => [u.promptTokens, u.completionTokens]), [[100, 10]], "it holds the usage of the turn's calls so far, for a turn cut while the tool runs");
    assert.ok(atNext, "a snapshot exists at the next model call");
    assert.equal(atNext.inFlight, undefined, "the result's checkpoint clears the mark");
    assert.ok(atNext.messages.some((m) => m.role === "tool" && m.tool_call_id === "c1"), "and holds the result");
    assert.equal(atNext.p.stepBase, 11, "a mid-turn snapshot's step base is past the steps emitted so far");
    assert.equal(atNext.p.seqBase, 6, "and its seq base past the seqs");
});

test("a call waiting at its approval gate is not in flight: the mark is written once the gate lets it run", async () => {
    // Cut while the card shows, the call cannot have taken effect: a resume leaves it out as never started, and never
    // tells the model it may have run.
    const GATED = { ...NOOP, name: "poke", requiresApproval: true };
    let n = 0, atTool;
    const bg = loadBackground({
        config: config(),
        onFetch: () => (++n === 1 ? jsonResponse({ choices: [{ message: { content: "", tool_calls: [toolCall("c1", "poke")] } }] }) : jsonResponse({ choices: [{ message: { content: "done" } }] })),
        onTabMessage: (_t, msg) => {
            if (pageTool(msg)) { atTool = structuredClone(bg.localStore[`ml_bgrun_${GATE}`]); return { result: "ok" }; }
            return undefined;
        },
    });
    const done = bg.send({ type: "START_RUN", payload: {
        runId: GATE, task: "go", systemPrompt: "S", tools: [GATED], model: "m", think: null, maxSteps: 5,
        autoApprovePython: false, autoApproveReadonly: false, surface: "devtools", approvalRouting: "external",
    } }, { tab: { id: 3 } });
    await settle(() => bg.context.__mlApprovals.list().length > 0, 400);
    const gates = bg.context.__mlApprovals.list();
    assert.equal(gates.length, 1, "the call waits at its gate");
    const atGate = structuredClone(bg.localStore[`ml_bgrun_${GATE}`]);
    assert.equal(atGate.inFlight, undefined, "no mark while the gate is open");
    // Nothing is written between the step's thought and the call's run, so the snapshot is from before the reply: a
    // resume from it asks the model again, as on main.
    assert.ok(!atGate.messages.some((m) => m.tool_calls?.some((c) => c.id === "c1")), "the reply is not in it yet");
    bg.context.__mlApprovals.resolve(gates[0].key, true);
    await done;
    assert.equal(atTool?.inFlight?.tool, "poke", "the mark once the call runs");
});

test("a call the read-only try answers is never in flight: no snapshot write names it", async () => {
    // The dialect's answer is read-only by construction, so a cut while it runs leaves nothing that may have taken effect:
    // a resume leaves the call out as never started.
    const EXEC = { name: "exec", requiresApproval: true, description: "", parameters: {}, capabilities: [] };
    let n = 0, full = 0, tried = 0;
    const bg = loadBackground({
        config: config(),
        onFetch: () => (++n === 1
            ? jsonResponse({ choices: [{ message: { content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "exec", arguments: JSON.stringify({ js: "document.title" }) } }] } }] })
            : jsonResponse({ choices: [{ message: { content: "done" } }] })),
        onTabMessage: (_t, msg) => {
            if (msg?.type === "RUN_TOOL_IN_PAGE" && msg.payload?.readonlyTry) { tried++; return { readonly: true, result: "a title" }; }
            if (pageTool(msg)) { full++; return { result: "ran" }; }
            return undefined;
        },
    });
    const log = countWrites(bg.localStore, `ml_bgrun_${RO}`);
    await bg.send({ type: "START_RUN", payload: {
        runId: RO, task: "go", systemPrompt: "S", tools: [EXEC], model: "m", think: null, maxSteps: 5,
        autoApprovePython: false, autoApproveReadonly: true, surface: "devtools",
    } }, { tab: { id: 3 } });
    assert.equal(tried, 1, "the read-only try ran");
    assert.equal(full, 0, "and answered the call: it never ran in the page");
    assert.ok(log.some((s) => s.messages.some((m) => m.role === "tool" && m.tool_call_id === "c1")), "its result was checkpointed");
    assert.deepEqual(log.filter((s) => s.inFlight).map((s) => s.inFlight), [], "no write names the call");
});

test("storage writes of the run's snapshot per step: turn start, the call's START, its result", async () => {
    let n = 0, log;
    const bg = loadBackground({
        config: config(),
        onFetch: () => (++n === 1 ? jsonResponse({ choices: [{ message: { content: "", tool_calls: [toolCall("c1")] } }] }) : jsonResponse({ choices: [{ message: { content: "done" } }] })),
        onTabMessage: (_t, msg) => (pageTool(msg) ? { result: "ok" } : undefined),
    });
    log = countWrites(bg.localStore, `ml_bgrun_${CNT}`);
    await bg.send({ type: "START_RUN", payload: {
        runId: CNT, task: "go", systemPrompt: "S", tools: [NOOP], model: "m", think: null, maxSteps: 5,
        autoApprovePython: false, autoApproveReadonly: false, surface: "devtools",
    } }, { tab: { id: 3 } });
    const marks = log.map((s) => (s.inFlight ? "start" : s.messages.at(-1)?.role ?? "none"));
    // One write at the turn's start (a first turn: its user message alone), one naming the call at its START, one after its result.
    // A reply with text adds one at its thought. Before the cut call: the turn start, the thought, the DONE (without the
    // result) and one per streamed-output chunk.
    assert.deepEqual(marks, ["user", "start", "tool"], JSON.stringify(marks));
    assert.deepEqual(log[0].messages.map((m) => m.role), ["user"], "the turn's start stores the turn's message, and no system prompt");
    assert.match(log[0].messages[0].content, /: go$/, "it is the task");
    assert.deepEqual(log[0].messages, log.at(-1).messages.filter((m) => m.role === "user"), "as the history the model was sent holds it");
    assert.equal(log.filter((s) => s.inFlight).length, 1, "exactly one write names the call");
});

// --- a run resurrected after an eviction ---

const snap = (runId, tabId, over = {}) => ({
    version: "9.9.9", ts: Date.now(), tabId,
    messages: [{ role: "user", content: "read the page" }, { role: "assistant", content: "", tool_calls: [{ id: "c1", name: "noop", arguments: {} }, { id: "c2", name: "noop", arguments: {} }] }],
    p: {
        runId, task: "read the page", tools: [NOOP], model: "m", think: null, maxSteps: 5, systemPrompt: "s", surface: "devtools",
        autoApprovePython: false, autoApproveReadonly: false, rebuild: { tools: ["noop"] }, crossPage: true, stepBase: 3, seqBase: 4,
    },
    ...over,
});

/** Resurrect `runId` from its seeded snapshot and let it run to its result; the requests the model got and every event fanned. */
async function resurrect(seed) {
    const events = [], bodies = [];
    const bg = loadBackground({
        config: config(), manifestVersion: "9.9.9",
        onFetch: (call) => { bodies.push(call.body); return jsonResponse({ choices: [{ message: { content: "resumed and finished" } }] }); },
        onTabMessage: (_t, msg) => { if (msg?.type === "ML_DEBUG_TO_PAGE") events.push(msg.event); },
        local: { [`ml_bgrun_${seed.p.runId}`]: seed },
    });
    await bg.send({ type: "CONTENT_READY", payload: {} }, { tab: { id: seed.tabId } });
    void bg.send({ type: "RUN_READOPTED", payload: { runId: seed.p.runId } }, { tab: { id: seed.tabId } });
    await settle(() => events.some((e) => e?.kind === "agent-result"));
    return { bg, events, bodies };
}

test("a run evicted while a call ran: the model is sent the resume's result for it, and the call after it is left out", async () => {
    const { events, bodies } = await resurrect(snap("ev1", 7, { inFlight: { tool: "noop", step: 3, seq: 4 } }));
    assert.equal(bodies.length, 1);
    const sent = bodies[0].messages;
    const asst = sent.find((m) => m.role === "assistant" && m.tool_calls);
    assert.deepEqual(asst.tool_calls.map((c) => c.id), ["c1"], "the never-started call is not sent");
    const results = sent.filter((m) => m.role === "tool");
    assert.deepEqual(results.map((m) => [m.tool_call_id, m.content]), [["c1", CUT_RESULT]], "the resume's result, once, for the call in flight");
    // The cut call's row: the resume's result in place of "running", under the step and seq its START had.
    const row = events.find((e) => e?.kind === "agent-step" && e.resumeResult);
    assert.ok(row, "the cut call's row is re-emitted");
    assert.deepEqual([row.step, row.seq, row.tool, row.result, row.neverStarted], [3, 4, "noop", CUT_RESULT, ["noop"]]);
    assert.equal(row.pending, undefined, "the row is no longer running");
    // The resumed turn numbers its steps past the cut turn's: nothing it emits patches the cut turn's rows.
    const later = events.filter((e) => e?.kind === "agent-step" && !e.resumeResult);
    assert.ok(later.every((e) => e.step > 3 && (e.seq == null || e.seq > 4)), JSON.stringify(later.map((e) => [e.step, e.seq])));
});

const META = { name: "chat_metadata", requiresApproval: false, description: "", parameters: {}, capabilities: ["meta"] };
/** A turn cut after one model call, resurrected: its next call asks for chat_metadata. What the tool said, and the snapshot stored when the call after it went out. */
async function metaAfterEviction(runId, over) {
    const seed = snap(runId, 7, over);
    seed.p.tools = [NOOP, META];
    const events = [];
    let n = 0, said, stored;
    const bg = loadBackground({
        config: config(), manifestVersion: "9.9.9", local: { [`ml_bgrun_${runId}`]: seed },
        onFetch: (call) => {
            if (++n === 1) return jsonResponse({ choices: [{ message: { content: "", tool_calls: [toolCall("m1", "chat_metadata")] } }], usage: { prompt_tokens: 150, completion_tokens: 30, total_tokens: 180 } });
            said = call.body.messages.find((m) => m.role === "tool" && m.tool_call_id === "m1")?.content;
            stored = structuredClone(bg.localStore[`ml_bgrun_${runId}`]);
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: (_t, msg) => { if (msg?.type === "ML_DEBUG_TO_PAGE") events.push(msg.event); },
    });
    await bg.send({ type: "CONTENT_READY", payload: {} }, { tab: { id: 7 } });
    void bg.send({ type: "RUN_READOPTED", payload: { runId } }, { tab: { id: 7 } });
    await settle(() => events.some((e) => e?.kind === "agent-result"));
    return { said, stored };
}

test("a turn cut by an eviction goes on counting where it was: the calls stored with it are in the turn's figures, and stored again", async () => {
    const { said, stored } = await metaAfterEviction("ev-usage", { usages: [{ promptTokens: 100, completionTokens: 10, totalTokens: 110 }] });
    assert.match(said, /generated this turn: 40 tokens over 2 model calls/);
    assert.match(said, /cumulative tokens this turn: 250 in \+ 40 out/);
    assert.deepEqual(stored.usages.map((u) => [u.promptTokens, u.completionTokens]), [[100, 10], [150, 30]], "a second eviction loses neither");
});

test("a person's next message after a turn that ended starts the counts again: only its own call and tokens", async () => {
    let n = 0, said;
    const usage = (p, c) => ({ prompt_tokens: p, completion_tokens: c, total_tokens: p + c });
    const bg = loadBackground({
        config: config(),
        onFetch: (call) => {
            if (++n === 1) return jsonResponse({ choices: [{ message: { content: "first answer" } }], usage: usage(100, 10) });
            if (n === 2) return jsonResponse({ choices: [{ message: { content: "", tool_calls: [toolCall("m1", "chat_metadata")] } }], usage: usage(150, 30) });
            said = call.body.messages.find((m) => m.role === "tool" && m.tool_call_id === "m1")?.content;
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
    });
    await bg.send({ type: "START_RUN", payload: {
        runId: NEXT, task: "go", systemPrompt: "S", tools: [META], model: "m", think: null, maxSteps: 5,
        autoApprovePython: false, autoApproveReadonly: false, surface: "devtools",
    } }, { tab: { id: 9 } });
    await bg.send({ type: "RESUME_RUN", payload: { runId: NEXT, task: "and now?" } }, { tab: { id: 9 } });
    assert.match(said, /generated this turn: 30 tokens over 1 model call /);
    assert.match(said, /cumulative tokens this turn: 150 in \+ 30 out/);
});

test("UPGRADE: a cut turn stored without its calls' usage says its tokens are unknown, never the sum since the eviction", async () => {
    const { said } = await metaAfterEviction("ev-usage-old");
    assert.match(said, /tokens this turn: unknown \(2 model calls, not all with a reported count\)/);
    assert.doesNotMatch(said, /generated this turn|cumulative tokens/);
});

test("the resume's result is stored with the history, and the mark is not: a second eviction writes nothing again", async () => {
    let during;
    const events = [];
    const seed = snap("ev2", 7, { inFlight: { tool: "noop", step: 3, seq: 4 } });
    const bg = loadBackground({
        config: config(), manifestVersion: "9.9.9",
        onFetch: () => { during = structuredClone(bg.localStore.ml_bgrun_ev2); return jsonResponse({ choices: [{ message: { content: "resumed and finished" } }] }); },
        onTabMessage: (_t, msg) => { if (msg?.type === "ML_DEBUG_TO_PAGE") events.push(msg.event); },
        local: { ml_bgrun_ev2: seed },
    });
    await bg.send({ type: "CONTENT_READY", payload: {} }, { tab: { id: 7 } });
    void bg.send({ type: "RUN_READOPTED", payload: { runId: "ev2" } }, { tab: { id: 7 } });
    await settle(() => events.some((e) => e?.kind === "agent-result"));
    assert.ok(during, "the resumed turn's snapshot, as the model call sees it");
    assert.equal(during.inFlight, undefined, "the mark is used once");
    assert.deepEqual(during.messages.filter((m) => m.role === "tool").map((m) => [m.tool_call_id, m.content]), [["c1", CUT_RESULT]]);
});

test("upgrade: a snapshot written before the in-flight mark resumes with no result written; its unanswered calls are left out and named", async () => {
    const { events, bodies } = await resurrect(snap("old1", 7));
    const sent = bodies[0].messages;
    assert.ok(!sent.some((m) => m.content === CUT_RESULT), "no result is invented without the mark");
    assert.ok(!sent.some((m) => m.role === "assistant" && m.tool_calls?.length), "every unanswered call is left out");
    const row = events.find((e) => e?.kind === "agent-step" && e.neverStarted);
    assert.deepEqual(row?.neverStarted, ["noop", "noop"]);
    assert.equal(row.seq, undefined, "on a row of its own, patching no call's row");
});

test("a tool whose name the stored scrub would change: the mark names it as the history does, and the resume still writes the result", async () => {
    // A tool named like a secret: `forStored` would write `[REDACTED:…]` (or, with the secrets unreadable, the withheld
    // text), never the name the history's call carries, and the resume would then send a started call as never started.
    const NAME = "sk-cutcall-secret-tool-0123456789";
    const tool = { ...NOOP, name: NAME };
    let atTool;
    const bg = loadBackground({
        config: { ...config(), apiKey: NAME },
        onFetch: () => jsonResponse({ choices: [{ message: { content: "", tool_calls: [toolCall("c1", NAME)] } }] }),
        onTabMessage: (_t, msg) => {
            if (pageTool(msg)) { atTool ??= structuredClone(bg.localStore[`ml_bgrun_${SEC}`]); return { result: "ok" }; }
            return undefined;
        },
    });
    await bg.send({ type: "START_RUN", payload: {
        runId: SEC, task: "go", systemPrompt: "S", tools: [tool], model: "m", think: null, maxSteps: 1,
        autoApprovePython: false, autoApproveReadonly: false, surface: "devtools",
    } }, { tab: { id: 7 } });
    assert.ok(atTool, "the snapshot at the call's START");
    assert.equal(atTool.inFlight?.tool, NAME, "the mark names the call as the history does");
    // The worker is evicted there: a resurrection reads that snapshot.
    const { events, bodies } = await resurrect({ ...atTool, p: { ...atTool.p, tools: [tool], rebuild: { tools: [NAME] }, crossPage: true } });
    const results = bodies[0].messages.filter((m) => m.role === "tool");
    assert.deepEqual(results.map((m) => [m.tool_call_id, m.content]), [["c1", CUT_RESULT]], "the started call gets the resume's result");
    assert.ok(events.some((e) => e?.kind === "agent-step" && e.resumeResult), "and its row is the resume's");
    assert.ok(!events.some((e) => e?.neverStarted?.length), "nothing is named never started");
});

test("a malformed mark from storage is ignored: no result is written, and the calls are left out", async () => {
    for (const inFlight of [{ tool: "noop" }, { tool: "noop", step: -1, seq: 4 }, "noop", { tool: "", step: 3, seq: 4 }]) {
        const { events, bodies } = await resurrect(snap("bad1", 7, { inFlight }));
        assert.ok(!bodies[0].messages.some((m) => m.content === CUT_RESULT), JSON.stringify(inFlight));
        assert.ok(!events.some((e) => e?.resumeResult), JSON.stringify(inFlight));
    }
});

test("a mark naming a different tool than the call the run was on writes no result", async () => {
    const { bodies } = await resurrect(snap("oth1", 7, { inFlight: { tool: "navigate", step: 3, seq: 4 } }));
    assert.ok(!bodies[0].messages.some((m) => m.content === CUT_RESULT));
});

// --- a cancel is not a cut: the stopped calls' results are stored ---

const STOPPED_RUNNING = "Error: the user cancelled the run while this call was running, so its result was not waited for; it may not have stopped. Stop here and wait for their next instructions — do not retry this call.";
const CANCELLED_RESULT = "The user cancelled the run. Stop here and wait for their next instructions — do not retry this call.";
const SITE = "https://site.example/page";

/** Every message of a session's stored history, in position order (the `history` store, keyed `[hash, pos]`). */
async function storedHistory(idb, hash) {
    if (!(await idb.databases()).some((d) => d.name === "ml-saved-sessions")) return [];
    const { IDBKeyRange } = require("fake-indexeddb");
    return new Promise((resolve, reject) => {
        const open = idb.open("ml-saved-sessions");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const db = open.result;
            if (!db.objectStoreNames.contains("history")) { db.close(); resolve([]); return; }
            const req = db.transaction("history", "readonly").objectStore("history").getAll(IDBKeyRange.bound([hash, 0], [hash, Infinity]));
            req.onsuccess = () => { db.close(); resolve(req.result); };
            req.onerror = () => { db.close(); reject(req.error); };
        };
    });
}

test("a cancel while a page tool hangs: the snapshot and the saved history hold the stopped call's result and the cancelled one's, and the next request leaves nothing out", async () => {
    const { IDBFactory } = require("fake-indexeddb");
    const indexedDB = new IDBFactory();
    let n = 0, hung = 0;
    const bodies = [];
    const bg = loadBackground({
        config: config(), indexedDB,
        openTabs: [{ id: 3, windowId: 1, active: true, url: SITE, title: "Site" }],
        onFetch: (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({ data: [{ id: "default-model" }] });
            bodies.push(call.body);
            return ++n === 1
                ? jsonResponse({ choices: [{ message: { content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "click", arguments: "{\"selector\":\"#a\"}" } }, { id: "c2", type: "function", function: { name: "click", arguments: "{\"selector\":\"#b\"}" } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: (_t, msg) => {
            if (msg?.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            // The person approves each card as it shows (a click is gated).
            if (msg?.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } }, { tab: { id: 3, url: SITE }, url: SITE, origin: "https://site.example", frameId: 0 });
            if (!pageTool(msg) || msg.payload?.finish) return msg?.type === "RUN_TOOL_IN_PAGE" ? {} : undefined;
            hung++;
            return new Promise(() => { /* the page never answers */ });
        },
    });
    bg.commit?.(3, { documentId: "doc-3", url: SITE });
    const { hash } = await bg.context.__mlStartUserRunForTest(3, { task: "go", surface: "hud", maxSteps: 5 }, { keep: true });
    const snaps = countWrites(bg.localStore, `ml_bgrun_${hash}`);
    await settle(() => hung > 0, 2000);
    assert.equal(hung, 1, "the first click hangs on the page");
    void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, { url: "chrome-extension://test/popup.html" });
    const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
    await settle(() => !live(), 4000);
    assert.ok(!live(), "the cancelled turn ends");
    const want = [["c1", STOPPED_RUNNING], ["c2", CANCELLED_RESULT]];
    const results = (msgs) => msgs.filter((m) => m.role === "tool").map((m) => [m.tool_call_id, m.content]);
    const lastSnap = snaps.filter((s) => s && s.messages).at(-1);
    assert.ok(lastSnap, "a snapshot was written during the turn");
    assert.deepEqual(results(lastSnap.messages), want, "the snapshot's last write holds both results");
    let history = [];
    for (let i = 0; i < 80 && results(history).length < 2; i++) { history = await storedHistory(indexedDB, hash); await new Promise((r) => setTimeout(r, 25)); }
    assert.deepEqual(results(history), want, "the saved history holds both results");
    const asst = history.find((m) => m.role === "assistant" && m.tool_calls?.length);
    assert.deepEqual(asst?.tool_calls.map((c) => c.id), ["c1", "c2"], "and the reply that made both calls");
    // The next turn: the request built from that history sends both calls and both results.
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/sidebar/chat.html" });
    port.send({ type: "sessions" });
    port.send({ type: "cmd", id: 1, command: { type: "session.send", session: { runtime: "local", hash }, text: "go on" } });
    await settle(() => bodies.length >= 2, 4000);
    await settle(() => !live(), 4000);
    const sent = bodies.at(-1).messages;
    const sentAsst = sent.find((m) => m.role === "assistant" && m.tool_calls?.length);
    assert.deepEqual(sentAsst?.tool_calls.map((c) => c.id), ["c1", "c2"], "the request keeps both calls");
    assert.deepEqual(results(sent), want, "and both results");
});

test("storage writes per step for a reply WITH text: the thought's snapshot, and the saved history's writes", async () => {
    const { IDBFactory, IDBObjectStore } = require("fake-indexeddb");
    const indexedDB = new IDBFactory();
    let n = 0;
    const bg = loadBackground({
        config: config(), indexedDB,
        openTabs: [{ id: 3, windowId: 1, active: true, url: SITE, title: "Site" }],
        onFetch: (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({ data: [{ id: "default-model" }] });
            return ++n === 1
                ? jsonResponse({ choices: [{ message: { content: "Reading it first.", tool_calls: [{ id: "c1", type: "function", function: { name: "findByText", arguments: "{\"text\":\"a\"}" } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: (_t, msg) => {
            if (msg?.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg?.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (!pageTool(msg) || msg.payload?.finish) return {};
            return { result: "ok" };
        },
    });
    bg.commit?.(3, { documentId: "doc-3", url: SITE });
    const events = [];
    const local = bg.context.chrome.storage.local;
    const set = local.set.bind(local);
    local.set = (items, ...rest) => {
        for (const [k, v] of Object.entries(items ?? {})) if (k.startsWith("ml_bgrun_")) events.push(`snap:${v.inFlight ? "start" : v.messages?.at(-1)?.role ?? "none"}@${n}`);
        return set(items, ...rest);
    };
    // The prototype is the whole process's: only this run's positions are kept (another row's store may still flush).
    let hash;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (v, k, ...rest) {
        if (this.name === "history" && hash && k?.[0] === hash) events.push(`hput:${k[1]}:${v?.role}`);
        return put.call(this, v, k, ...rest);
    };
    try {
        ({ hash } = await bg.context.__mlStartUserRunForTest(3, { task: "go", surface: "hud", maxSteps: 5 }, { keep: true }));
        const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
        await settle(() => n >= 2 && !live(), 4000);
        await new Promise((r) => setTimeout(r, 200));
        // The snapshot: the turn's start, the step's thought (a reply with text; before the reply is pushed, so the history
        // still ends at the task), the call's START, and its result. Nothing per streamed chunk, nothing at DONE.
        assert.deepEqual(events.filter((e) => e.startsWith("snap:")), ["snap:user@0", "snap:user@1", "snap:start@1", "snap:tool@1"], JSON.stringify(events));
        // The saved history: each position put once, in order, and none put again.
        assert.deepEqual(events.filter((e) => e.startsWith("hput:")), ["hput:0:system", "hput:1:user", "hput:2:assistant", "hput:3:tool", "hput:4:assistant"], JSON.stringify(events));
    } finally { IDBObjectStore.prototype.put = put; }
});
