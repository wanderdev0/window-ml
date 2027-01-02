// answer-gate-turns.test.mjs — a page's turn of a run, when the site or the tab changes while the turn runs: what the page
// is answered, what our own surfaces keep, and where the next turn's steps start (src/sw/sw-answer-gate.ts,
// docs/dev/site-access.md, "Asked again at the answer").
//
// The built worker in node:vm (tests/helpers.js `loadBackground`, with the real origin gate). The page starts each turn;
// its tools are played by `onTabMessage`, where a script's text comes back as its output.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, runIdOf } = require("./helpers");
const PAGE_RUN = runIdOf("page-run");

const T = { timeout: 30000 };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SITE = "https://builder.example", HOME = `${SITE}/start`;
const UNAPPROVED = `Refused: ${SITE} is not approved to use window.ml. Allow it from the extension's toolbar button.`;

/** What changes while a turn runs. `quiet` ones reach the store with no storage event, as when the worker has not heard it. */
const cover = (s) => s.bg.setLocal({ privacyMode: { all: true, tabs: [], urls: {}, pending: [] } });
const removed = (s) => s.bg.setLocal({ ml_site_always: [] });
const removedQuiet = (s) => { s.bg.localStore.ml_site_always = []; };
const levelOff = (s) => s.bg.setLocal({ ml_site_agents: { [SITE]: "off" } });
const levelOffQuiet = (s) => { s.bg.localStore.ml_site_agents = { [SITE]: "off" }; };

/** A page on tab 7 whose run `page-run` takes turns. A scripted call may carry `before` (run as the model answers) and
 *  `during` (run as the page's tool runs). The page sends the bases its own handle holds: only an answer moves them. */
function session({ surface = "off", tabs = [], session: stored, sessionFails } = {}) {
    let seqBase = 0, stepBase = 0, failing = false, thrown = null, docN = 1, script = [], final = "", atAnswer = null, current = null;
    const sent = [];
    const s = {};
    s.bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-turns-key-123456", model: "text-driver", apiFormat: "openai", debugMode: "off", cdp: false },
        siteGate: true, local: { ml_site_always: [SITE], ml_site_agents: { [SITE]: "always" }, ml_site_schema: 2 },
        ...(stored ? { session: stored } : {}), ...(sessionFails ? { sessionFails } : {}),
        openTabs: [{ id: 7, windowId: 3, active: true, url: HOME, title: "Builder" }, ...tabs],
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "text-driver" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const next = script.shift();
            if (next?.throws) thrown = next.throws;   // and every retry of it
            if (thrown) throw new Error(thrown);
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
    s.bg.commit(7, { documentId: "doc-1", url: HOME });
    /** The tab's document is replaced by another load of the same page. */
    s.reload = () => { docN++; s.bg.commit(7, { documentId: `doc-${docN}`, url: HOME }); };
    /** The scripts that reached the page as calls. */
    s.sent = sent;
    /** The `agent-result`s our own surfaces were handed by the worker, with the tab each was for. */
    s.results = () => s.bg.tabMessages.filter(([, m]) => m.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result").map(([, m]) => plain(m.event));
    /** [step, seq, first line of the result] of every finished tool step the worker drew. */
    s.steps = () => s.bg.tabMessages.filter(([, m]) => m.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-step" && m.event.tool && !m.event.pending).map(([, m]) => [m.event.step, m.event.seq, String(m.event.result).split("\n")[0]]);
    /** One turn from the page: `calls`, then `answer`. Resolves to what the page is answered. */
    s.turn = async (calls, answer, { during = null, type = "START_RUN", task = "do it", wait = null } = {}) => {
        script = [...calls]; final = answer; atAnswer = during; failing = false; thrown = null;
        let reply;
        const tools = [{ name: "site_tool", description: "site_tool", parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [] }];
        const payload = type === "START_RUN"
            ? { runId: PAGE_RUN, task, systemPrompt: "sys", tools, model: "text-driver", think: null, maxSteps: 20, surface, crossOrigin: true, toolTokens: true, seqBase, stepBase, approvalRouting: "both",
                rebuild: { toolNames: ["site_tool"], model: "text-driver", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: true } }
            : { runId: PAGE_RUN, task };
        void s.bg.send({ type, payload }, s.sender()).then((r) => { reply = plain(r) ?? {}; });
        for (let i = 0; i < 5000 && !reply; i++) {
            if (wait && s.results().length) { await sleep(40); wait(); wait = null; }   // the turn's end is told; what the answer still waits for is let go
            for (const g of s.bg.context.__mlApprovals.list()) s.bg.context.__mlApprovals.resolve(g.key, true);
            await sleep(2);
        }
        assert.ok(reply, "the turn was answered");
        await sleep(20);
        seqBase += reply.seqCount ?? 0; stepBase += reply.stepCount ?? 0;   // as the page's handle does
        return reply;
    };
    /** Put the site and the tab back as they were. */
    s.restore = () => s.bg.setLocal({ ml_site_always: [SITE], ml_site_agents: { [SITE]: "always" }, privacyMode: { all: false, tabs: [], urls: {}, pending: [] } });
    return s;
}
const call = (code, extra) => ({ name: "site_tool", args: { code }, ...extra });
const has = (x, word) => JSON.stringify(x).includes(word);
const NOTHING = ["EARLIER", "INTURN", "THE-ANSWER"];

// --- what the page is answered ---

test("the control: nothing changes, and the page is answered its turn", T, async () => {
    const s = session(); await s.turn([call("EARLIER")], "first");
    const reply = await s.turn([call("INTURN")], "THE-ANSWER");
    assert.equal(reply.error, undefined);
    for (const w of NOTHING) assert.ok(has(reply, w), w);
});
for (const type of ["START_RUN", "RESUME_RUN"]) for (const [what, change, refusal] of [
    ["privacy mode covers the tab", cover, () => UNAPPROVED],
    ["the agent level goes off", levelOff, null],
    ["the agent level goes off and the worker has not heard it", levelOffQuiet, null],
]) test(`${type}: ${what} while the model answers, and the page gets the gate's refusal and nothing of the run`, T, async () => {
    const s = session(); await s.turn([call("EARLIER")], "first");
    const reply = await s.turn([call("INTURN")], "THE-ANSWER", { during: change, type });
    // The sentence the same gate gives a message that arrives now.
    const arriving = plain(await s.bg.send({ type, payload: { runId: PAGE_RUN, task: "x", tools: [] } }, s.sender()));
    assert.deepEqual(reply, { error: refusal ? refusal() : arriving.error });
    assert.match(reply.error, /^Refused: |may not start agents|not allowed/i);
    for (const w of NOTHING) assert.ok(!has(reply, w), w);
});
for (const [what, change] of [["with its storage event", removed], ["and the worker has not heard it", removedQuiet]])
    test(`guard, held before the re-ask too: approval removed ${what}, and the page gets nothing of the run`, T, async () => {
        const s = session(); await s.turn([call("EARLIER")], "first");
        const reply = await s.turn([call("INTURN")], "THE-ANSWER", { during: change });
        assert.deepEqual(Object.keys(reply), ["error"]);
        for (const w of NOTHING) assert.ok(!has(reply, w), w);
    });
test("the tab holds another document when the turn ends: the one that asked gets nothing of the run", T, async () => {
    const s = session(); await s.turn([call("EARLIER")], "first");
    const reply = await s.turn([call("INTURN")], "THE-ANSWER", { during: () => s.reload() });
    assert.deepEqual(Object.keys(reply), ["error"]);
    for (const w of NOTHING) assert.ok(!has(reply, w), w);
});

/** From now on the browser names no document for any tab, as for one that has closed. */
const noDocumentNow = (s) => { s.bg.context.chrome.webNavigation.getFrame = async () => null; };
test("the browser names no document for the tab when the turn ends: with the site as it was, the page is answered (the control)", T, async () => {
    const s = session(); await s.turn([call("EARLIER")], "first");
    const reply = await s.turn([call("INTURN")], "THE-ANSWER", { during: noDocumentNow });
    assert.equal(reply.error, undefined);
    assert.ok(has(reply, "THE-ANSWER"));
});
for (const [what, change] of [["the site's approval is gone", removedQuiet], ["its agent level is off", levelOffQuiet], ["privacy mode covers the tab", cover]])
    test(`the browser names no document for the tab when the turn ends, and ${what}: the other gates still refuse the page`, T, async () => {
        const s = session(); await s.turn([call("EARLIER")], "first");
        const reply = await s.turn([call("INTURN")], "THE-ANSWER", { during: (x) => { noDocumentNow(x); change(x); } });
        assert.deepEqual(Object.keys(reply), ["error"]);
        for (const w of NOTHING) assert.ok(!has(reply, w), w);
    });

// --- what our own surfaces keep of a turn the page was refused ---

// --- what a page's steer of its running run is answered ---

/** Steer `page-run` while its tool runs; `change` runs on the third read of the site's lists, after both gates let the
 *  steer in and before it is answered. Resolves to the steer's reply. */
async function steered(s, change, sender = s.sender(), runId = PAGE_RUN) {
    let out;
    await s.turn([call("ONE", { during: async () => {
        const local = s.bg.context.chrome.storage.local, get = local.get;
        let reads = 0;
        local.get = async (keys, ...rest) => {
            const got = await get.call(local, keys, ...rest);
            if (Array.isArray(keys) && keys.includes("ml_site_always") && ++reads === 3) change?.(s);
            return got;
        };
        try { out = plain(await s.bg.send({ type: "INJECT_MESSAGE", payload: { runId, text: "steer" } }, sender)); } finally { local.get = get; }
    } })], "done");
    return out;
}
test("a steer, nothing changing, is answered that the run took it (the control)", T, async () => {
    const s = session(); await s.turn([call("EARLIER")], "first");
    assert.deepEqual(await steered(s), { data: true });
});
test("a steer whose site loses the agent level before it is answered gets the refusal a steer arriving now would", T, async () => {
    const s = session(); await s.turn([call("EARLIER")], "first");
    const got = await steered(s, levelOffQuiet);
    const arriving = plain(await s.bg.send({ type: "INJECT_MESSAGE", payload: { runId: PAGE_RUN, text: "x" } }, s.sender()));
    assert.match(String(arriving.error), /may not start agents|not start agents/);
    assert.deepEqual(got, { error: arriving.error });
});
test("a steer whose tab holds another document by its answer tells the one that asked nothing of it", T, async () => {
    const s = session(); await s.turn([call("EARLIER")], "first");
    const got = await steered(s, () => s.reload());
    assert.deepEqual(Object.keys(got), ["error"]);
    assert.match(got.error, /^Refused: /);
});
test("a steer naming another site's run is answered as one naming no run at all", T, async () => {
    const OTHER = "https://friend.example", s = session(); await s.turn([call("EARLIER")], "first");
    s.bg.setLocal({ ml_site_always: [SITE, OTHER], ml_site_agents: { [SITE]: "always", [OTHER]: "always" } });
    const friend = { tab: { id: 7, windowId: 3, url: `${OTHER}/x` }, url: `${OTHER}/x`, origin: OTHER, frameId: 0, documentId: "doc-1" };
    assert.deepEqual(await steered(s, null, friend), { data: false });
    assert.deepEqual(await steered(s, null, friend, "no-such-run"), { data: false });
});

test("a refused turn is in the run's stored history, and the run's next turn continues it", T, async () => {
    const s = session(); await s.turn([call("EARLIER")], "first");
    assert.ok((await s.turn([call("INTURN")], "THE-ANSWER", { during: cover })).error);
    s.restore();
    const next = await s.turn([], "after");
    assert.equal(next.error, undefined);
    for (const w of NOTHING) assert.ok(has(next.messages, w), w);
});
/** A DevTools panel on tab 7: the `agent-result`s the worker sent it. */
function panel(bg) {
    const port = bg.connect("ml-devtools");
    port.send({ type: "ml-devtools-init", tabId: 7 });
    return () => port.messages.map((m) => plain(m?.__mlDebug)).filter((e) => e?.kind === "agent-result");
}
/** The run's row as a session list hears it. */
function row(bg) {
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    port.send({ type: "sessions" });
    return () => port.messages.map((m) => (m?.type !== "index" ? null : m.update.type === "upsert" ? m.update.session : (m.update.sessions ?? []).find((x) => x.id.hash === PAGE_RUN))).filter((x) => x?.id.hash === PAGE_RUN).at(-1);
}
for (const [what, change] of [["privacy mode covers the tab", cover], ["the agent level goes off unheard", levelOffQuiet]])
    test(`${what}: the worker tells our surfaces the turn's real end, once, and the page's own later copy of it does not replace it`, T, async () => {
        // The control, on the same page: with a surface, an answered page tells the end itself, so the worker does not.
        const s = session({ surface: "overlay" }), told = panel(s.bg), listed = row(s.bg);
        const answered = await s.turn([call("EARLIER")], "first");
        assert.ok(has(answered, "EARLIER") && has(answered, "first"), "the control: the page is given its turn");
        assert.deepEqual(told(), [], "the control: the worker says nothing of a turn the page was given");
        const reply = await s.turn([call("INTURN")], "THE-ANSWER", { during: change });
        assert.deepEqual(Object.keys(reply), ["error"], "nothing of the turn reaches the page");
        for (const got of [told(), s.results()]) {
            assert.equal(got.length, 1, "told once");
            assert.equal(got[0].summary, "THE-ANSWER");
            assert.equal(got[0].withheld, reply.error, "with what the page was told instead");
            assert.equal(got[0].workerEnds, true, "and that the worker tells the run's ends from now on");
        }
        const before = listed();
        assert.ok(before, "the run is listed");
        // What the page's script says of the turn it was refused (run-delegation.ts `failDelegatedRun`).
        const copy = { kind: "agent-result", id: PAGE_RUN, ts: Date.now(), save: false, session: { hash: PAGE_RUN, turn: 0 }, summary: "", steps: 0, hitCap: false, error: reply.error };
        await s.bg.send({ type: "ML_DEBUG_EVENT", event: copy }, s.sender());
        await sleep(20);
        assert.equal(listed().status, before.status, "the row keeps the turn's real end");
        // Any other end of the turn is refused the same: none reaches the panel, whose copy of the event comes by another path.
        await s.bg.send({ type: "ML_DEBUG_EVENT", event: { ...copy, summary: "another end", steps: 9, error: undefined } }, s.sender());
        await s.bg.send({ type: "ML_SESSION_EVENT", event: { ...copy, summary: "another end", steps: 9, error: "x" } }, s.sender());
        await sleep(20);
        assert.equal(told().length, 1, "the panel holds the worker's end alone");
        assert.equal(listed().status, before.status);
    });
/** An end of the run as a page would write it. */
const pageEnd = (over) => ({ kind: "agent-result", id: PAGE_RUN, ts: Date.now(), save: false, session: { hash: PAGE_RUN, turn: 1 }, summary: "the page's end", steps: 1, hitCap: false, ...over });
const post = async (s, event) => { for (const type of ["ML_DEBUG_EVENT", "ML_SESSION_EVENT"]) await s.bg.send({ type, event }, s.sender()); await sleep(20); };

test("a run whose page was refused one answer: the worker tells its next turn's end, once, and the page's is refused before it and after it", T, async () => {
    const s = session({ surface: "overlay" }), told = panel(s.bg);
    await s.turn([call("ONE")], "first", { during: cover });
    s.restore();
    // While the next turn runs, an end that says it is the earlier turn's, and one that says it is this one's.
    const answered = await s.turn([call("TWO", { during: async () => { await post(s, pageEnd()); await post(s, pageEnd({ session: { hash: PAGE_RUN, turn: 2 }, steps: 2 })); } })], "second");
    assert.equal(answered.error, undefined, "the page is given this one");
    await post(s, pageEnd({ summary: "second", steps: 1 }));
    await post(s, pageEnd());
    assert.deepEqual(told().map((e) => [e.summary, !!e.withheld, e.workerEnds]), [["first", true, true], ["second", false, true]], "each says so, for a page's shell that loads after the refused turn");
});
test("control: a run whose page was never refused an answer takes the page's end, and the refused run still takes the page's start", T, async () => {
    const s = session({ surface: "overlay" }), told = panel(s.bg);
    const port = s.bg.connect("ml-devtools"); port.send({ type: "ml-devtools-init", tabId: 7 });
    const starts = () => port.messages.filter((m) => m?.__mlDebug?.kind === "agent").length;
    const start = { kind: "agent", id: PAGE_RUN, ts: Date.now(), save: false, session: { hash: PAGE_RUN, turn: 0 }, task: "do it", model: "m", maxSteps: 3 };
    await s.turn([call("ONE")], "first");
    await post(s, pageEnd());
    assert.deepEqual(told().map((e) => e.summary), ["the page's end"]);
    await s.turn([call("TWO")], "second", { during: cover });
    s.restore();
    const before = starts();
    await post(s, start);
    assert.equal(starts(), before + 1, "its other lifecycle write is judged as before");
    await post(s, pageEnd());
    assert.deepEqual(told().map((e) => e.summary), ["the page's end", "second"]);
});
test("a worker started again over the same storage still refuses the page an end of the run it was refused, the event that wakes it included", T, async () => {
    const s = session({ surface: "overlay" });
    await s.turn([call("ONE")], "first", { during: cover });
    s.restore();
    const local = structuredClone(plain(s.bg.localStore)), kept = structuredClone(plain(s.bg.sessionStore));
    const cold = (stored) => {
        const bg = loadBackground({ config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-turns-key-123456", model: "text-driver", apiFormat: "openai", debugMode: "off", cdp: false }, siteGate: true, local, session: stored,
            openTabs: [{ id: 7, windowId: 3, active: true, url: HOME, title: "Builder" }], onFetch: async () => jsonResponse({}) });
        return { bg, told: panel(bg) };
    };
    const next = cold(kept);
    // Sent at once: nothing has let the worker read its storage yet.
    void next.bg.send({ type: "ML_DEBUG_EVENT", event: pageEnd() }, s.sender());
    void next.bg.send({ type: "ML_DEBUG_EVENT", event: pageEnd({ id: "other-run", session: { hash: "other-run", turn: 1 }, summary: "another run's" }) }, s.sender());
    await sleep(100);
    assert.deepEqual(next.told().map((e) => e.summary), ["another run's"], "the control: a run never refused takes its page's end");
    // The control for the record itself: without it nothing tells this worker.
    const { ml_ends_withheld: record, ...without } = kept;
    assert.deepEqual(record, [PAGE_RUN]);
    const blank = cold(without);
    await sleep(50);
    await blank.bg.send({ type: "ML_DEBUG_EVENT", event: pageEnd() }, s.sender()); await sleep(50);
    assert.deepEqual(blank.told().map((e) => e.summary), ["the page's end"]);
});
test("a turn that failed, its page refused the error too: the page writes no end for it", T, async () => {
    const s = session({ surface: "overlay" }), told = panel(s.bg);
    await s.turn([call("ONE")], "first");
    const reply = await s.turn([call("TWO", { before: cover }), { fail: true }], "");
    assert.ok(reply.error);
    assert.deepEqual(told().map((e) => [!!e.error, e.withheld]), [[true, reply.error]]);
    await s.bg.send({ type: "ML_DEBUG_EVENT", event: { kind: "agent-result", id: PAGE_RUN, ts: Date.now(), save: false, session: { hash: PAGE_RUN, turn: 0 }, summary: "it went fine", steps: 2 } }, s.sender());
    await sleep(20);
    assert.equal(told().length, 1);
});

test("a turn that failed, its page refused the error: a later turn's end is the worker's to tell too", T, async () => {
    const s = session({ surface: "overlay" }), told = panel(s.bg);
    await s.turn([call("ONE", { before: cover }), { fail: true }], "");
    s.restore();
    assert.equal((await s.turn([call("TWO")], "second")).error, undefined, "the control: the page is given this one");
    await post(s, pageEnd());
    assert.deepEqual(told().map((e) => [e.summary, !!e.error, e.workerEnds]), [["", true, true], ["second", false, true]]);
});
test("a run whose page was refused one answer: the worker tells the end of a later turn that fails, though the page is given its error", T, async () => {
    const s = session({ surface: "overlay" }), told = panel(s.bg);
    await s.turn([call("ONE")], "first", { during: cover });
    s.restore();
    const reply = await s.turn([call("TWO"), { fail: true }], "");
    assert.ok(reply.error && !/^Refused/.test(reply.error), "the control: the page is given the turn's own error");
    assert.deepEqual(told().map((e) => [e.summary, e.error ?? null]), [["first", null], ["", reply.error]]);
});
test("the end told of a refused turn that failed carries no server address", T, async () => {
    const s = session({ surface: "overlay" }), told = panel(s.bg);
    await s.turn([call("ONE", { before: cover }), { throws: "POST http://host/api/chat/completions with sk-turns-key-123456 failed" }], "");
    assert.equal(told().length, 1);
    assert.ok(told()[0].error, "the control: it says the turn failed");
    for (const word of ["http://host", "sk-turns-key-123456"]) assert.ok(!has(told(), word), word);
});

// --- the record of refused ends, kept across workers ---

const ofRecord = (keys) => keys === "ml_ends_withheld";
/** The worker with `other-run` on record as refused, reading the record as `sessionFails` lets it (tests/helpers.js). */
function onRecord(sessionFails) {
    const s = session({ surface: "overlay", session: { ml_ends_withheld: ["other-run"] }, sessionFails });
    return { s, told: panel(s.bg) };
}
/** A read of the record that waits until `release`. */
function slowRecord() {
    let release;
    const held = new Promise((done) => { release = done; });
    return { release, hold: (keys) => (ofRecord(keys) ? held : undefined) };
}
test("a page's end waits for a record still being read: a run never refused has its end taken, one on record does not", T, async () => {
    const record = slowRecord(), { s, told } = onRecord(record);
    void post(s, pageEnd());
    void post(s, pageEnd({ id: "other-run", session: { hash: "other-run", turn: 1 }, summary: "forged" }));
    await sleep(60);
    assert.deepEqual(told(), [], "the control: nothing is judged yet");
    record.release(); await sleep(60);
    assert.deepEqual(told().map((e) => e.summary), ["the page's end"]);
});
test("a run refused while the record is still being read is added to the runs on it", T, async () => {
    const record = slowRecord(), { s } = onRecord(record);
    assert.ok((await s.turn([call("ONE")], "first", { during: cover, wait: () => record.release() })).error, "the control: the page is refused");
    await sleep(60);
    assert.deepEqual([...plain(s.bg.sessionStore.ml_ends_withheld)].sort(), ["other-run", PAGE_RUN].sort());
});
test("a record that cannot be read: every page's end is refused, and the worker tells the run's end", T, async () => {
    const { s, told } = onRecord({ get: ofRecord });
    assert.equal((await s.turn([call("ONE")], "first")).error, undefined, "the control: the page is given its turn");
    await post(s, pageEnd());
    assert.deepEqual(told().map((e) => e.summary), ["first"]);
});

// --- the next turn starts after every step the run has taken ---

for (const [what, middle, opts] of [
    ["the page was refused", [call("SECOND")], { during: cover }],
    ["failed", [call("SECOND"), { fail: true }], {}],
]) test(`a turn after one that ${what} numbers its steps after that turn's`, T, async () => {
    const s = session(); await s.turn([call("FIRST")], "first");
    assert.ok((await s.turn(middle, "second", opts)).error, "the page was answered an error, so its handle did not advance");
    s.restore();
    assert.equal((await s.turn([call("THIRD")], "third")).error, undefined);
    const steps = s.steps();
    assert.deepEqual(steps.map(([, , r]) => r), ["FIRST", "SECOND", "THIRD"]);
    assert.equal(new Set(steps.map(([, seq]) => seq)).size, 3, `each call has its own seq: ${JSON.stringify(steps)}`);
    assert.ok(steps[2][0] > steps[1][0], `the third turn's step comes after the second's: ${JSON.stringify(steps)}`);
});

// --- a call sent to the page's tab asks the agent level as it is then ---

test("the control: a turn's second call reaches the page", T, async () => {
    const s = session(); await s.turn([call("ONE"), call("TWO")], "ok");
    assert.deepEqual(s.sent, ["ONE", "TWO"]);
});
for (const [what, change] of [["the agent level goes off and the worker has not heard it", levelOffQuiet], ["guard: the agent level goes off", levelOff], ["guard: privacy mode covers the tab", cover]])
    test(`${what}: the turn's next call is not sent to the page`, T, async () => {
        const s = session();
        await s.turn([call("ONE", { during: change }), call("TWO")], "THE-ANSWER");
        assert.deepEqual(s.sent, ["ONE"]);
    });
