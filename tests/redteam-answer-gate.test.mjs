// redteam-answer-gate.test.mjs — what a hostile page must NOT get from the turn-end answer gate
// (src/sw/sw-answer-gate.ts): a steer's gates re-asked when its answer leaves, and a refused turn's end not replaced
// on our own surfaces.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { WORKER_RUN_REFUSED } from "../src/sw/page-session-map.ts";
import { START_REFUSED } from "../src/agent-start.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, runIdOf } = require("./helpers");

const T = { timeout: 30000 };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { for (let i = 0; i < ms / 5; i++) { if (fn()) return true; await sleep(5); } return false; };
const SITE = "https://builder.example", HOME = `${SITE}/start`;

/** A page on tab 7 whose run `page-run` takes turns, with a read counter on the site lists so a test can change the
 *  lists at a chosen read (the worker has not heard the change, as after a storage write in another context). */
function session({ surface = "off", local = { ml_site_always: [SITE], ml_site_agents: { [SITE]: "always" }, ml_site_schema: 2 }, extraTabs = [], noDocument = false } = {}) {
    let seqBase = 0, stepBase = 0, failing = false, docN = 1, script = [], final = "", atAnswer = null, current = null;
    const sent = [];
    const s = {};
    s.bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "text-driver", apiFormat: "openai", debugMode: "off", cdp: false },
        siteGate: true, local,
        openTabs: [{ id: 7, windowId: 3, active: true, url: HOME, title: "Builder", ...(noDocument ? { noDocument: true } : {}) }, ...extraTabs],
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "text-driver" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const next = script.shift();
            if (failing || next?.fail) { failing = true; return jsonResponse({ error: "boom" }, 400); }
            await next?.before?.(s);
            current = next;
            if (next) return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${Math.random()}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.args) } }] }, finish_reason: "tool_calls" }] });
            await atAnswer?.(s);
            return jsonResponse({ choices: [{ message: { content: final } }] });
        },
        onTabMessage: async (_tabId, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = plain(msg.payload);
            if (p.finish || p.renderOnly || p.precheck || p.readonlyTry || !p.name) return { result: "" };
            sent.push(p.args.code);
            await current?.during?.(s);
            return { result: p.args.code, renderOut: { type: "code", text: p.args.code } };
        },
    });
    s.sender = () => ({ tab: { id: 7, windowId: 3, url: HOME }, url: HOME, origin: SITE, frameId: 0, documentId: `doc-${docN}` });
    if (!noDocument) s.bg.commit(7, { documentId: "doc-1", url: HOME });
    s.reload = () => { docN++; s.bg.commit(7, { documentId: `doc-${docN}`, url: HOME }); };
    s.sent = sent;
    s.results = () => s.bg.tabMessages.filter(([, m]) => m.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result").map(([, m]) => plain(m.event));
    s.says = () => s.bg.tabMessages.filter(([, m]) => m.type === "ML_DEBUG_TO_PAGE" && (m.event?.kind === "agent-site-say" || m.event?.kind === "agent-say")).map(([, m]) => plain(m.event));
    s.turn = async (calls, answer, { during = null, type = "START_RUN", task = "do it", sender = s.sender(), runId = runIdOf("page-run") } = {}) => {
        script = [...calls]; final = answer; atAnswer = during; failing = false;
        let reply;
        const tools = [{ name: "site_tool", description: "site_tool", parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [] }];
        const payload = type === "START_RUN"
            ? { runId, task, systemPrompt: "sys", tools, model: "text-driver", think: null, maxSteps: 20, surface, crossOrigin: true, toolTokens: true, seqBase, stepBase, approvalRouting: "both",
                rebuild: { toolNames: ["site_tool"], model: "text-driver", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: true } }
            : { runId, task };
        void s.bg.send({ type, payload }, sender).then((r) => { reply = plain(r) ?? {}; });
        for (let i = 0; i < 5000 && !reply; i++) {
            for (const g of s.bg.context.__mlApprovals.list()) s.bg.context.__mlApprovals.resolve(g.key, true);
            await sleep(2);
        }
        assert.ok(reply, "the turn was answered");
        await sleep(20);
        seqBase += reply.seqCount ?? 0; stepBase += reply.stepCount ?? 0;
        return reply;
    };
    /**
     * Send a page's steer of the live run while its tool call is running; on the `at`-th read of the site lists (the
     * worker reads them once for the origin gate, once for the agent-level gate on arrival, then in the turn gate)
     * run `onRead`. Resolves to the steer's reply, and records whether the steer was accepted into the run (a say).
     */
    s.steer = async ({ at, onRead, text = "steer now" }) => {
        const local = s.bg.context.chrome.storage.local, get = local.get.bind(local);
        let n = 0, fired = false;
        local.get = async (keys, ...rest) => {
            const got = await get(keys, ...rest);
            if (Array.isArray(keys) && keys.includes("ml_site_always") && ++n === at && !fired) { fired = true; onRead(s); }
            return got;
        };
        let reply;
        void s.bg.send({ type: "INJECT_MESSAGE", payload: { runId: runIdOf("page-run"), text } }, s.sender()).then((r) => { reply = plain(r) ?? {}; });
        for (let i = 0; i < 5000 && !reply; i++) await sleep(1);
        assert.ok(reply, "the steer was answered");
        await sleep(20);
        return reply;
    };
    return s;
}
const call = (code, extra) => ({ name: "site_tool", args: { code }, ...extra });
const has = (x, word) => JSON.stringify(x).includes(word);

// --- a steer's gates, asked again when its answer leaves ---

test("RED TEAM answer gate: a page's steer whose site's agent level goes off while the worker holds it is answered the gate's refusal and nothing of the steer", T, async () => {
    const s = session(); await s.turn([call("BEFORE")], "first");
    let steered = null, saysAt = null;
    const turn = await s.turn([call("ONE", { during: async () => { steered = await s.steer({ at: 3, onRead: (s) => { s.bg.localStore.ml_site_agents = { [SITE]: "off" }; } }); saysAt = s.says().length; } })], "THE-ANSWER");
    assert.match(String(turn.error), /not start agents/, "the turn's own answer is refused by the same gate");
    assert.ok(steered, "the steer was answered");
    assert.ok(saysAt >= 1, `the steer reached the run's gate and was taken in before the level changed: ${JSON.stringify(s.says())}`);
    // The sentence the agent-level gate gives a steer that arrives now.
    const arriving = plain(await s.bg.send({ type: "INJECT_MESSAGE", payload: { runId: runIdOf("page-run"), text: "x" } }, s.sender()));
    assert.match(String(arriving.error), /may not start agents|not allowed|^Refused:/i, "the arriving steer is refused by the agent-level gate");
    assert.deepEqual(steered, { error: arriving.error }, `the steer's reply: ${JSON.stringify(steered)}`);
    for (const w of ["steer now", "ONE", "THE-ANSWER"]) assert.ok(!has(steered, w), w);
});

test("RED TEAM answer gate: a page's steer answered after the tab holds another document gives the asking document nothing of the steer", T, async () => {
    const s = session(); await s.turn([call("BEFORE")], "first");
    let steered = null;
    const turn = await s.turn([call("ONE", { during: async () => { steered = await s.steer({ at: 3, onRead: (s) => s.reload() }); } })], "THE-ANSWER");
    assert.ok(steered, "the steer was answered");
    assert.deepEqual(steered, { error: WORKER_RUN_REFUSED }, `the steer's reply: ${JSON.stringify(steered)} (turn: ${JSON.stringify(turn).slice(0, 200)})`);
});

test("RED TEAM answer gate: a page's steer naming another site's run is answered as one naming no run", T, async () => {
    const OTHER_SITE = "https://other.example", OTHER_HOME = `${OTHER_SITE}/app`;
    const s = session({
        local: { ml_site_always: [SITE, OTHER_SITE], ml_site_agents: { [SITE]: "always", [OTHER_SITE]: "always" }, ml_site_schema: 2 },
        extraTabs: [{ id: 8, windowId: 3, active: false, url: OTHER_HOME, title: "Other" }],
    });
    const sender8 = { tab: { id: 8, windowId: 3, url: OTHER_HOME }, url: OTHER_HOME, origin: OTHER_SITE, frameId: 0, documentId: "doc-8" };
    s.bg.commit(8, { documentId: "doc-8", url: OTHER_HOME });
    // The other site's run is live on tab 8, held at its tool call while tab 7 asks about it.
    let release; const held = new Promise((r) => { release = r; });
    const otherTurn = s.turn([{ name: "site_tool", args: { code: "HOLD" }, during: () => held }], "other done", { sender: sender8, runId: runIdOf("other-run") });
    assert.ok(await until(() => s.sent.includes("HOLD")), "the other site's run is live and held at its tool call");
    try {
        const steer = (runId) => s.bg.send({ type: "INJECT_MESSAGE", payload: { runId, text: "steer other" } }, s.sender()).then(plain);
        const named = await steer(runIdOf("other-run"));
        const unknown = await steer(runIdOf("no-such-run-1234"));
        assert.deepEqual(named, { data: false }, `a steer naming another site's run: ${JSON.stringify(named)}`);
        assert.deepEqual(named, unknown, `another site's run answers as an unknown one: named=${JSON.stringify(named)} unknown=${JSON.stringify(unknown)}`);
        const waitNamed = await s.bg.send({ type: "INJECT_MESSAGE", payload: { runId: runIdOf("other-run"), text: "steer other", waitForPerson: "hi" } }, s.sender()).then(plain);
        const waitUnknown = await s.bg.send({ type: "INJECT_MESSAGE", payload: { runId: runIdOf("no-such-run-1234"), text: "steer other", waitForPerson: "hi" } }, s.sender()).then(plain);
        assert.deepEqual(waitNamed, { data: false }, `a wait naming another site's run: ${JSON.stringify(waitNamed)}`);
        assert.deepEqual(waitNamed, waitUnknown, `a wait naming another site's run answers as an unknown one: named=${JSON.stringify(waitNamed)} unknown=${JSON.stringify(waitUnknown)}`);
    } finally {
        release();
    }
    const done = await otherTurn;
    assert.ok(has(done, "other done"), "the other site's own run still finishes");
});

// --- a refused turn's end, not replaced by the page on our surfaces ---

/** The run's turn ended refused: the worker's withheld end is emitted, and the session's event stream is open. */
async function refusedEnd() {
    const s = session({ surface: "overlay" });
    const answered = await s.turn([call("EARLIER")], "first");
    assert.ok(has(answered, "EARLIER") && has(answered, "first"), "the control: the page is given its turn");
    const reply = await s.turn([call("INTURN")], "THE-ANSWER", { during: (s) => { s.bg.localStore.ml_site_agents = { [SITE]: "off" }; } });
    assert.deepEqual(Object.keys(reply), ["error"], "the page is refused its turn");
    assert.ok(s.results().some((e) => e.withheld === reply.error), `the worker emits its withheld end on our surfaces: ${JSON.stringify(s.results())}`);
    const port = s.bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    port.send({ type: "events", sub: 1, hash: runIdOf("page-run") });
    await sleep(30);
    const ends = () => port.messages.filter((m) => m.type === "stream" && m.message?.type === "event" && m.message.event?.kind === "agent-result").map((m) => plain(m.message.event));
    assert.ok(ends().some((e) => e.withheld === reply.error), `the session's events hold the worker's withheld end: ${JSON.stringify(ends())}`);
    const before = ends();
    const copy = { kind: "agent-result", id: runIdOf("page-run"), ts: Date.now(), save: false, session: { hash: runIdOf("page-run"), turn: 0 }, summary: "", steps: 0, hitCap: false, error: reply.error };
    return { s, reply, ends, before, copy };
}

test("RED TEAM answer gate: the page's own copy of its refused turn's end adds nothing to the run's events", T, async () => {
    const { s, ends, before, copy } = await refusedEnd();
    await s.bg.send({ type: "ML_DEBUG_EVENT", event: copy }, s.sender());
    await sleep(50);
    assert.deepEqual(ends(), before, `the page's copy of the refused end is not added to the run's events: ${JSON.stringify(ends())}`);
});

/** A DevTools panel on tab 7: the events the worker relays to it. */
function panel(bg) {
    const port = bg.connect("ml-devtools");
    port.send({ type: "ml-devtools-init", tabId: 7 });
    return () => port.messages.map((m) => plain(m?.__mlDebug)).filter((e) => e && typeof e === "object");
}
/** The run's row as a session list hears it. */
function row(bg) {
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    port.send({ type: "sessions" });
    return () => port.messages.map((m) => (m?.type !== "index" ? null : m.update.type === "upsert" ? m.update.session : (m.update.sessions ?? []).find((x) => x.id.hash === runIdOf("page-run")))).filter((x) => x?.id.hash === runIdOf("page-run")).at(-1);
}
const pageEnd = (over) => ({ kind: "agent-result", id: runIdOf("page-run"), ts: Date.now(), save: false, session: { hash: runIdOf("page-run"), turn: 1 }, summary: "the page's end", steps: 1, hitCap: false, ...over });
const postEnd = async (s, event) => { for (const type of ["ML_DEBUG_EVENT", "ML_SESSION_EVENT"]) await s.bg.send({ type, event }, s.sender()); await sleep(20); };

test("RED TEAM answer gate: during and after a later turn of the run, the page's end is refused whichever turn it claims", T, async () => {
    const { s, ends } = await refusedEnd();
    const listed = row(s.bg);
    s.bg.localStore.ml_site_agents = { [SITE]: "always" };
    const before = ends().length;
    const during = [];
    const pageTries = async () => {
        await postEnd(s, pageEnd({ session: { hash: runIdOf("page-run"), turn: 1 }, summary: "PAGE END CLAIMING THE REFUSED TURN", steps: 1, error: "" }));
        await postEnd(s, pageEnd({ session: { hash: runIdOf("page-run"), turn: 2 }, summary: "PAGE END CLAIMING THE NEXT TURN", steps: 2, error: "" }));
        during.push(...ends().slice(before).map((e) => e.summary));
    };
    const next = await s.turn([call("NEXT", { during: pageTries })], "NEXT-ANSWER");
    assert.ok(has(next, "NEXT") && has(next, "NEXT-ANSWER"), `control: the next turn runs and answers: ${JSON.stringify(next).slice(0, 200)}`);
    const afterTurn = ends().slice(before);
    assert.equal(afterTurn.length, 1, `the run's events hold exactly one end for the next turn: ${JSON.stringify(afterTurn)}`);
    assert.equal(afterTurn[0].summary, "NEXT-ANSWER", "the one end is the worker's");
    assert.equal(afterTurn[0].withheld, undefined, "the worker's end of the answered turn carries no withheld text");
    assert.equal(afterTurn[0].error ?? "", "", "the worker's end is the answer, with no error");
    assert.deepEqual(during, [], `no page end was taken while the next turn ran: ${JSON.stringify(during)}`);
    const settled = ends(), rowSettled = listed();
    await postEnd(s, pageEnd({ summary: "PAGE END AFTER THE TURN", steps: 3, error: "" }));
    await postEnd(s, pageEnd({ session: { hash: runIdOf("page-run"), turn: 2 }, summary: "PAGE END AFTER THE TURN", steps: 3, error: "" }));
    assert.deepEqual(ends(), settled, `no page end is taken after the next turn: ${JSON.stringify(ends().slice(before))}`);
    assert.deepEqual(listed(), rowSettled, "the card's row stays the worker's");
});

test("RED TEAM answer gate: a page refused its turn's answer cannot put another end of that turn in place of the worker's withheld one", T, async () => {
    const { s, ends, before, copy } = await refusedEnd();
    // The same turn's end with different fields, as a page that was refused its answer would send it.
    const forged = { ...copy, ts: Date.now(), summary: "PAGE FORGED END", steps: 9, error: "forged end" };
    await s.bg.send({ type: "ML_DEBUG_EVENT", event: forged }, s.sender());
    await sleep(50);
    assert.deepEqual(ends(), before, `the run's events keep only the worker's withheld end: ${JSON.stringify(ends())}`);
});

test("RED TEAM answer gate: a new worker over the same storage still refuses the page an end of the run it was refused, the waking event included", T, async () => {
    const { s } = await refusedEnd();
    const local = structuredClone(plain(s.bg.localStore)), kept = structuredClone(plain(s.bg.sessionStore));
    assert.deepEqual(kept.ml_ends_withheld, [runIdOf("page-run")], `the mark is in storage.session under ml_ends_withheld: ${JSON.stringify(kept.ml_ends_withheld)}`);
    const cold = (stored) => {
        const bg = loadBackground({
            config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "text-driver", apiFormat: "openai", debugMode: "off", cdp: false },
            siteGate: true, local, session: stored,
            openTabs: [{ id: 7, windowId: 3, active: true, url: HOME, title: "Builder", documentId: "doc-1" }],
            onFetch: async () => jsonResponse({}),
        });
        return { bg, told: panel(bg) };
    };
    const fresh = cold(kept);
    // Sent at once: nothing has let the new worker read its storage yet.
    void fresh.bg.send({ type: "ML_DEBUG_EVENT", event: pageEnd({ summary: "PAGE END AFTER EVICTION" }) }, s.sender());
    void fresh.bg.send({ type: "ML_DEBUG_EVENT", event: pageEnd({ id: runIdOf("other-run"), session: { hash: runIdOf("other-run"), turn: 1 }, summary: "ANOTHER RUN'S PAGE END" }) }, s.sender());
    await sleep(100);
    const told = fresh.told().map((e) => e.summary);
    assert.ok(told.includes("ANOTHER RUN'S PAGE END"), `control: a run never refused takes its page's end: ${JSON.stringify(told)}`);
    assert.ok(!told.includes("PAGE END AFTER EVICTION"), `the refused run takes no page end from a new worker: ${JSON.stringify(told)}`);
    // The control for the mark itself: without it the same worker takes the page's end.
    const { ml_ends_withheld: _record, ...without } = kept;
    const blank = cold(without);
    await sleep(50);
    await blank.bg.send({ type: "ML_DEBUG_EVENT", event: pageEnd({ summary: "PAGE END AFTER EVICTION" }) }, s.sender());
    await sleep(50);
    assert.ok(blank.told().some((e) => e.summary === "PAGE END AFTER EVICTION"), `without the mark, nothing refuses it: ${JSON.stringify(blank.told().map((e) => e.summary))}`);
});

test("RED TEAM answer gate: control: a refused run's page agent event is judged as before, and a run never refused takes its page's end", T, async () => {
    const { s } = await refusedEnd();
    const told = panel(s.bg);
    const start = { kind: "agent", id: runIdOf("page-run"), ts: Date.now(), save: false, session: { hash: runIdOf("page-run"), turn: 0 }, task: "do it", model: "m", maxSteps: 3 };
    const before = told().filter((e) => e.kind === "agent").length;
    await s.bg.send({ type: "ML_DEBUG_EVENT", event: start }, s.sender());
    await sleep(50);
    assert.equal(told().filter((e) => e.kind === "agent").length, before + 1, `the refused run's page agent event is still taken: ${JSON.stringify(told().map((e) => e.kind))}`);
    const c = session({ surface: "overlay" }), cTold = panel(c.bg);
    const answered = await c.turn([call("ONE")], "first");
    assert.ok(has(answered, "ONE") && has(answered, "first"), "control: the page is given its turn");
    await c.bg.send({ type: "ML_DEBUG_EVENT", event: pageEnd({ summary: "PAGE END NEVER REFUSED" }) }, c.sender());
    await sleep(50);
    assert.deepEqual(cTold().filter((e) => e.kind === "agent-result").map((e) => e.summary), ["PAGE END NEVER REFUSED"], "a run whose page was never refused still takes its page's end");
});

// --- the tab's document, the other gates, and the refused later start ---

// Guard for the rule: a tab the browser reports no document for is not refused by its document; the agent level, the run's site and the other gates still refuse it. Holds on the base and at head (never seen red).
test("RED TEAM answer gate: a tab the browser reports no document for is not refused by its document, and the agent level and the run's site still refuse it", T, async () => {
    const OTHER_SITE = "https://other.example", OTHER_HOME = `${OTHER_SITE}/app`;
    const s = session({
        noDocument: true,
        local: { ml_site_always: [SITE, OTHER_SITE], ml_site_agents: { [SITE]: "always", [OTHER_SITE]: "always" }, ml_site_schema: 2 },
        extraTabs: [{ id: 8, windowId: 3, active: false, url: OTHER_HOME, title: "Other" }],
    });
    const sender8 = { tab: { id: 8, windowId: 3, url: OTHER_HOME }, url: OTHER_HOME, origin: OTHER_SITE, frameId: 0, documentId: "doc-8" };
    s.bg.commit(8, { documentId: "doc-8", url: OTHER_HOME });
    const ok = await s.turn([call("NO-DOC")], "no-doc answer");
    assert.ok(has(ok, "NO-DOC") && has(ok, "no-doc answer"), `control: a page on a tab with no document is given its turn: ${JSON.stringify(ok).slice(0, 200)}`);
    // The agent level still refuses it, with the level's own text.
    s.bg.localStore.ml_site_agents = { [SITE]: "off", [OTHER_SITE]: "always" };
    const off = await s.turn([], "unused");
    assert.deepEqual(off, { error: START_REFUSED.noLevelStart(SITE) }, `the agent level refuses the no-document tab's start: ${JSON.stringify(off)}`);
    // A run another site's page started is still not this page's to continue.
    s.bg.localStore.ml_site_agents = { [SITE]: "always", [OTHER_SITE]: "always" };
    let release; const held = new Promise((r) => { release = r; });
    const otherTurn = s.turn([{ name: "site_tool", args: { code: "HOLD" }, during: () => held }], "other done", { sender: sender8, runId: runIdOf("other-run") });
    assert.ok(await until(() => s.sent.includes("HOLD")), "the other site's run is live and held at its tool call");
    const claim = await s.bg.send({ type: "RESUME_RUN", payload: { runId: runIdOf("other-run"), task: "steal" } }, s.sender()).then(plain);
    release();
    const done = await otherTurn;
    assert.ok(has(done, "other done"), "the other site's own run still finishes");
    assert.deepEqual(claim, { error: WORKER_RUN_REFUSED }, `a run another site's page started is refused the no-document tab: ${JSON.stringify(claim)}`);
});

// Guard for the rule: a later start that is refused before the worker hosts the run is answered as the refused start and adds no end of the earlier run. Holds on the base and at head (never seen red).
test("RED TEAM answer gate: a later start of the run that is refused before the worker hosts it answers the refused start and adds no end of the earlier run", T, async () => {
    const { s, ends, reply } = await refusedEnd();
    const listed = row(s.bg), told = panel(s.bg);
    const listedBefore = listed(), resultsBefore = s.results();
    const endsBefore = ends();
    assert.ok(endsBefore.some((e) => e.withheld === reply.error), "control: the run holds its earlier withheld end");
    assert.equal(reply.error, START_REFUSED.noLevelStart(SITE));
    // The site's level is off: the later start is refused on arrival, before the worker hosts it.
    const later = await s.turn([], "unused");
    assert.deepEqual(later, { error: START_REFUSED.noLevelStart(SITE) }, `the later start is answered the refused start: ${JSON.stringify(later)}`);
    await sleep(50);
    assert.deepEqual(ends(), endsBefore, `the later refused start adds no end to the run's events: ${JSON.stringify(ends())}`);
    assert.deepEqual(s.results(), resultsBefore, `the later refused start is told to no page as an end: ${JSON.stringify(s.results())}`);
    assert.deepEqual(listed(), listedBefore, "the run's row is unchanged");
    assert.deepEqual(told().filter((e) => e.kind === "agent-result"), [], `no end is told on the panel for the refused later start: ${JSON.stringify(told().filter((e) => e.kind === "agent-result"))}`);
});
