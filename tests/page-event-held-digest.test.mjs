// page-event-held-digest.test.mjs — a page's event is keyed by an async digest, and what comes after the event may overtake it. Each row has both orders and one outcome.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { digestHold, jsonResponse, loadBackground, pageKey, runIdOf } = createRequire(import.meta.url)("./helpers");

const T = { timeout: 20000 };
const ORIGIN = "https://site.example", SITE = `${ORIGIN}/page`, OWN = runIdOf("page0001"), KEY = pageKey(ORIGIN, OWN);
const page = { tab: { id: 7, url: SITE, title: "Site title" }, url: SITE, origin: ORIGIN, frameId: 0 };
const ev = (hash, kind, over) => ({ kind, id: hash, ts: 1, save: false, session: { hash, turn: 0 }, ...over });
const start = ev(OWN, "agent", { task: "the page's own", model: "m", maxSteps: 5, config: null });
const end = ev(OWN, "agent-result", { summary: "the page's answer", steps: 1, hitCap: false });

/** Read `check` after each macrotask until it holds; fails naming `what` when it never does. */
async function until(check, what) {
    for (const by = Date.now() + 5000; !check();) {
        if (Date.now() > by) assert.fail(`${what} never happened`);
        await new Promise((r) => setTimeout(r, 0));
    }
}

/** A worker with the page open on tab 7, its approved site, and an extension page reading the session index. */
function world({ onPresence } = {}) {
    const digests = digestHold();
    const bg = loadBackground({
        digests, siteGate: true,
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        local: { ml_site_schema: 2, ml_site_always: [ORIGIN], ml_site_agents: { [ORIGIN]: "always" } },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE, title: "Site title" }],
        onFetch: (call) => jsonResponse(call.url.includes("/chat/completions") ? { choices: [{ message: { content: "the real answer" } }] } : {}),
        onTabMessage: async (_t, m) => {
            if (m.type === "PRESENCE_CHECK") await onPresence?.();
            return m.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : m.type === "RUN_TOOL_IN_PAGE" && m.payload.finish ? { result: "" } : undefined;
        },
    });
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    port.send({ type: "sessions" });
    /** Every copy of a session's row that was sent, oldest first. */
    const sent = (hash) => port.messages.filter((m) => m.type === "index")
        .flatMap(({ update: u }) => (u.type === "snapshot" ? u.sessions : u.type === "upsert" ? [u.session] : [])).filter((s) => s.id.hash === hash);
    const row = (hash) => sent(hash).at(-1);
    /** Send the page's own first event, its key's digest held or not. */
    const announce = async (type, overtaken) => {
        if (overtaken) digests.next((text) => text === `${ORIGIN}\n${OWN}`);
        void bg.send({ type, event: start }, page);
        await until(overtaken ? digests.held : () => row(KEY), overtaken ? "the digest being held" : "the page's own row");
    };
    return { bg, port, digests, sent, row, announce };
}

for (const type of ["ML_DEBUG_EVENT", "ML_SESSION_EVENT"]) for (const overtaken of [false, true]) {
    const order = overtaken ? "sent while its first event's digest is held" : "sent after its first event is indexed";
    // The path of "a page's events for a run the worker built reach neither the index nor a DevTools panel" (run-start).
    test(`${type}: a page's later events, ${order}: its own session reads start then end, and the worker's run gets none`, T, async () => {
        const { bg, port, digests, row, announce } = world();
        const panel = bg.connect("ml-devtools");
        panel.send({ type: "ml-devtools-init", tabId: 7 });
        const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "first", surface: "hud" });
        await until(() => row(hash)?.status === "done", "the run's end");
        port.send({ type: "events", sub: 1, hash: KEY });
        await announce(type, overtaken);
        void bg.send({ type, event: ev(hash, "agent-step", { step: 9, seq: 9, tool: "exec", result: "FORGED STEP" }) }, page);
        void bg.send({ type, event: ev(hash, "agent-result", { summary: "FORGED ANSWER", steps: 9, hitCap: false }) }, page);
        void bg.send({ type, event: end }, page);
        if (overtaken) {
            for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
            assert.equal(row(KEY), undefined, "the later event waits for the first");
            digests.release();
        }
        await until(() => row(KEY)?.status === "done", "the page's own end");
        assert.equal(row(KEY).task, "the page's own");
        const own = port.messages.filter((m) => m.type === "stream" && m.message.type === "event").map((m) => m.message.event.kind);
        assert.deepEqual(own, ["agent", "agent-result"]);
        assert.equal(row(hash).status, "done");
        const dump = await bg.send({ type: "DUMP_EVENTS" }, page);
        for (const seen of [panel.messages, port.messages, dump]) assert.ok(!JSON.stringify(seen).includes("FORGED"), "a forged event got in");
    });
}

for (const type of ["ML_DEBUG_EVENT", "ML_SESSION_EVENT"]) for (const overtaken of [false, true]) {
    const order = overtaken ? "sent while its session's first event is held" : "sent after its session is indexed";
    // Of the red-team paths behind this digest, the one where a later event carries the forgery: a step that says where
    // the scrub cut. It must lose that and keep its place whichever of the two is ready first.
    test(`${type}: a page's step with forged cuts, ${order}: it lands after the start, with its text and no cuts`, T, async () => {
        const { bg, port, digests, row, announce } = world();
        port.send({ type: "events", sub: 1, hash: KEY });
        await announce(type, overtaken);
        const text = "printed [REDACTED:PLUG_PASSWORD] itself", cuts = [[8, "PLUG_PASSWORD"]];
        void bg.send({ type, event: ev(OWN, "agent-step", { step: 1, seq: 1, tool: "exec", result: text, redactions: cuts, display: { typed: text, context: [], cuts } }) }, page);
        void bg.send({ type, event: end }, page);
        if (overtaken) {
            for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
            assert.equal(row(KEY), undefined, "the step waits for the start");
            digests.release();
        }
        await until(() => row(KEY)?.status === "done", "the page's own end");
        const own = port.messages.filter((m) => m.type === "stream" && m.message.type === "event").map((m) => m.message.event);
        assert.deepEqual(own.map((e) => e.kind), ["agent", "agent-step", "agent-result"]);
        assert.equal(own[1].result, text);
        assert.equal(own[1].display?.typed, text);
        assert.doesNotMatch(JSON.stringify(own), /"(redactions|cuts)"/);
    });
}

test("a page's events whose run the worker takes while they are held go to that run, within its bounds, and make no session of their own", T, async () => {
    // guards: src/background.ts indexPageEvent, `const now = workerClaimOf(ev)`
    const PARENT = runIdOf("page0002");
    // The run's start is being judged here, so the worker has no claim on its hash yet. The start names a fork's parent:
    // its own hash was digested for the START_RUN, so the parent's digest is the one left to hold.
    const onPresence = async () => {
        if (w.digests.held()) return;
        w.digests.next((text) => text === `${ORIGIN}\n${PARENT}`);
        const send = (event) => void w.bg.send({ type: "ML_SESSION_EVENT", event }, page);
        send({ ...start, session: { ...start.session, forkOf: PARENT } });
        send(ev(OWN, "agent-step", { step: 9, seq: 9, tool: "exec", result: "FORGED STEP" }));
        send(end);
        await until(w.digests.held, "the digest being held");
        assert.equal(w.row(OWN), undefined, "precondition: the worker has not taken the run");
    };
    const w = world({ onPresence });
    w.port.send({ type: "events", sub: 1, hash: OWN });
    const events = () => w.port.messages.filter((m) => m.type === "stream" && m.message.type === "event").map((m) => m.message.event);
    void w.bg.send({ type: "START_RUN", payload: { runId: OWN, task: "the run's own", systemPrompt: "S", tools: [], model: "m", think: null, maxSteps: 2, surface: "off", autoApprovePython: false, autoApproveReadonly: false } }, page);
    await until(() => w.row(OWN)?.status === "done", "the run's end");
    assert.ok(w.digests.held(), "precondition: the worker took the run while the events were held");
    assert.ok(!events().some((e) => e.summary === end.summary));
    w.digests.release();
    await until(() => events().some((e) => e.summary === end.summary), "the page's result in its run");
    for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
    assert.equal(w.row(KEY), undefined, "a second session was made for the run");
    assert.equal(events().filter((e) => e.kind === "agent").length, 1, "the run has one start");
    assert.ok(!JSON.stringify(w.port.messages).includes("FORGED"), "a step the run never took got in");
    assert.equal(w.row(OWN).task, "the run's own");
});
