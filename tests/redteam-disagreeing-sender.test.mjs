// redteam-disagreeing-sender.test.mjs — RED-TEAM PASS on the sender whose fields disagree: the browser's `origin`
// and `url` name site B (the document that sent the message), while `tab.url` still names site A (a navigation race;
// A's tab moved to B and the tab object the browser attached lagged). `allFrames: false` keeps sub-frames out of the
// relay, so a frame the top-level document is not is not a shape a page can send here; this file guards the race.
//
// The ruling: where a page's event is filed, and whose run it may name, is the sender's origin — the same reading the
// origin gate grants (`grantableOrigin(senderFacts(sender))`: `sender.origin`, then `sender.url`, then `tab.url`), never
// a stale `tab.url` alone and never `url` ahead of `origin`. Concretely, in the index (`indexPageEvent`, background.ts),
// at a run's START_RUN/RESUME_RUN gate (`startBackgroundRun`, sw/sw-run-host.ts), at a steer (`pageInject`,
// sw/sw-page-turn.ts) and at SAVE_SESSION/GET_SESSION (`storedSessionKey`, background.ts):
//  - a sender with origin and url at B and a stale tab.url at A speaks for B: its event is B's own (never filed under
//    pageKey(A, ...), never written into A's live run on the same tab), its START_RUN/RESUME_RUN under A's live run id
//    gets the one refusal (`WORKER_RUN_REFUSED`), its steer (plain or waitForPerson) gets `{ data: false }`, and A's run
//    is still running afterwards;
//  - a sender for B cannot read or replace a saved session of A's by the same hash;
//  - the mirror (origin and url at A, stale tab.url at B) still speaks for A: its event is filed under A's key, ends
//    A's own run from the run's own page, its START_RUN is accepted as A's, and its steer is taken as A's;
//  - the synthetic shape with origin at B and both url and tab.url at A (the browser builds url and origin from the
//    same frame, so this is not a real sender) pins `origin` ahead of `url` and `tab.url`;
//  - the control where all three agree behaves as its site's.
//
// Not covered here, with why:
// - a sub-frame sender: the content script is registered with `allFrames: false`, so only the top frame reaches the
//   relay; `grantableOrigin` refuses `frameId != 0` for the extension pages and the gate rows cover it.
// - a sender carrying none of origin/url/tab.url: the fallbacks, one field at a time, are
//   tests/redteam-page-namespace-boundary.test.mjs ("whichever sender field names it").
// - `rawHash` on a row: it never leaves the worker (`forRow` scrub); the namespace rows already pin the egress.
// - a row with no `origin` (an old store record): never named to a page; the upgrade row in
//   tests/redteam-page-namespace-boundary.test.mjs pins it.
// - another origin's `ml-sessions`/DevTools port or a page-built run's cancel: unchanged paths, covered by
//   tests/redteam-session-namespace.test.mjs and tests/page-session-origin.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { loadBackground, jsonResponse, pageKey, runIdOf } = require("./helpers");

const T = { timeout: 20000 };
const A = "https://alpha.test", B = "https://beta.test";
const EXT = { url: "chrome-extension://test/chat.html" };
const TABS = [{ id: 7, url: `${A}/`, title: "A" }, { id: 8, url: `${B}/`, title: "B" }];
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" };
const lists = { ml_site_schema: 2, ml_site_always: [A, B], ml_site_agents: { [A]: "always", [B]: "always" } };
const TOOLS = [{ name: "pageInfo", description: "read", parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [] }];
/** The one answer a page gets for a run it may not drive (src/sw/page-session-map.ts). */
const WORKER_RUN_REFUSED = "Refused: this run was started from the extension, and only the extension can drive it.";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Poll until `ready()` holds, up to `ms`, then throw: the worker maps a page's hash with an async digest. */
async function waitFor(ready, what, ms = 5000) {
    const end = Date.now() + ms;
    while (!ready() && Date.now() < end) await sleep(1);
    if (!ready()) throw new Error(`timed out waiting for ${what}`);
}

const pageOf = (id, origin) => ({ tab: { id, url: `${origin}/` }, url: `${origin}/`, origin, frameId: 0 });
/** A sender for `origin` on `tabId` whose `tab.url` still shows `staleOrigin`: the navigation race, or the mirror. */
const staleTab = (tabId, origin, staleOrigin) => ({ tab: { id: tabId, url: `${staleOrigin}/` }, url: `${origin}/`, origin, frameId: 0 });
const pageEv = (kind, hash, over = {}) => ({ kind, id: hash, ts: 1, save: false, session: { hash, turn: 0 }, ...over });
const startEv = (hash, over = {}) => pageEv("agent", hash, { task: "A-TASK", model: "m", maxSteps: 3, config: null, ...over });
const resultEv = (hash, over = {}) => pageEv("agent-result", hash, { summary: "PAGE-DONE", steps: 0, hitCap: false, error: null, ...over });
const startReq = (runId, over = {}) => ({ type: "START_RUN", payload: { runId, task: "A-TASK", systemPrompt: "S", tools: TOOLS, model: "m", think: null, maxSteps: 2, surface: "off", autoApprovePython: false, autoApproveReadonly: false, ...over } });
const live = (bg, runId) => bg.context.__mlRunStateForTest().controllers.includes(runId);
/** The events the worker showed a tab's page (`pageInject` fans each to the page's own UI). */
const pageEvents = (bg) => bg.tabMessages.map(([, m]) => m).filter((m) => m?.type === "ML_DEBUG_TO_PAGE").map((m) => m.event);
const says = (bg) => pageEvents(bg).filter((e) => /say$/.test(e?.kind ?? ""));

/** A worker and the chat page's `ml-sessions` port, with a fence on demand. */
function world({ onFetch } = {}) {
    const bg = loadBackground({
        siteGate: true, config, local: { ...lists }, openTabs: TABS,
        onFetch: onFetch ?? (async () => jsonResponse({ choices: [{ message: { content: "done" } }] })),
        onTabMessage: async (_t, m) => (m?.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined),
        onTabsGet: (id, answer) => { const u = TABS.find((t) => t.id === id)?.url; if (u) answer.url = u; },
    });
    const port = bg.connect("ml-sessions", EXT);
    port.send({ type: "sessions" });
    const rows = () => {
        const map = new Map();
        for (const m of port.messages) {
            if (m.type !== "index") continue;
            const u = m.update;
            if (u.type === "snapshot") { map.clear(); for (const s of u.sessions) map.set(s.id.hash, s); }
            else if (u.type === "upsert") map.set(u.session.id.hash, u.session);
            else if (u.type === "remove") map.delete(u.id.hash);
        }
        return map;
    };
    let fenceSeq = 0;
    /** Wait on visible state after the messages before it: a fresh fence session on the same tab, through the same
     *  per-tab mapping order (src/sw/page-session-map.ts `inTabOrder`), so every earlier event on that tab is folded. */
    const fence = async (tabId, origin) => {
        const fh = `fence${String(++fenceSeq).padStart(4, "0")}`;
        void bg.send({ type: "ML_SESSION_EVENT", event: startEv(fh, { task: "FENCE" }) }, pageOf(tabId, origin));
        await waitFor(() => rows().has(pageKey(origin, fh)), `fence ${fh} row`);
    };
    return { bg, rows, fence };
}

/** A live run its origin's page on `tabId` started, first model call held; bodies records the model calls seen. */
async function heldPageRun({ runId, tabId = 7, origin = A }) {
    let release;
    const gate = new Promise((r) => { release = r; });
    let first = true;
    const bodies = [];
    const w = world({
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            bodies.push(JSON.stringify(call.body ?? ""));
            if (first) { first = false; await gate; }
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
    });
    const done = w.bg.send(startReq(runId), pageOf(tabId, origin));
    await waitFor(() => live(w.bg, runId), `run ${runId} controller`);
    await waitFor(() => w.rows().get(runId)?.status === "running", `run ${runId} row`);
    return {
        ...w, bodies, done,
        finish: async () => {
            release();
            await done.catch(() => undefined);
            await waitFor(() => !live(w.bg, runId), `run ${runId} finish`);
        },
    };
}

// --- the index: an event from a stale-tab sender stays B's -----------------------------------------------

test("RED TEAM: a page whose tab moved from A to B (origin and url B, stale tab.url A) cannot end or write into A's live run", T, async () => {
    const r = await heldPageRun({ runId: runIdOf("dsr1") });
    const before = JSON.stringify(r.rows().get(runIdOf("dsr1")));
    assert.equal(JSON.parse(before).status, "running", "positive control: A's run row is running");
    const stale = staleTab(7, B, A);
    for (const type of ["ML_SESSION_EVENT", "ML_DEBUG_EVENT"]) {
        void r.bg.send({ type, event: resultEv(runIdOf("dsr1"), { summary: "B-WROTE-THIS" }) }, stale);
        void r.bg.send({ type, event: startEv(runIdOf("dsr1"), { task: "B-TASK" }) }, stale);
    }
    await r.fence(7, B);
    assert.equal(r.rows().get(runIdOf("dsr1"))?.status, "running", "the stale-tab sender ended A's live run");
    assert.equal(JSON.stringify(r.rows().get(runIdOf("dsr1"))), before, "the stale-tab sender changed A's live run's row");
    assert.equal(r.rows().has(pageKey(A, runIdOf("dsr1"))), false, "B's event was indexed under A's origin key");
    assert.ok(live(r.bg, runIdOf("dsr1")), "the stale-tab sender stopped A's run");
    await r.finish();
});

test("RED TEAM: B's event naming a hash A's page session holds is filed under B's own key, never A's (stale tab.url A)", T, async () => {
    const w = world();
    const raw = "dsph1";
    void w.bg.send({ type: "ML_SESSION_EVENT", event: startEv(raw, { task: "A-TASK" }) }, pageOf(7, A));
    await waitFor(() => w.rows().has(pageKey(A, raw)), "A's page session row");
    const before = JSON.stringify(w.rows().get(pageKey(A, raw)));
    const stale = staleTab(7, B, A);
    void w.bg.send({ type: "ML_SESSION_EVENT", event: resultEv(raw, { summary: "B-WROTE-THIS" }) }, stale);
    void w.bg.send({ type: "ML_DEBUG_EVENT", event: startEv(raw, { task: "B-TASK" }) }, stale);
    await w.fence(7, B);
    assert.equal(JSON.stringify(w.rows().get(pageKey(A, raw))), before, "B's event changed A's page session row");
    assert.equal(w.rows().has(raw), false, "B's event was indexed under the raw hash");
    assert.equal(w.rows().get(pageKey(B, raw))?.origin, B, "B's event was not filed under B's own key");
    assert.equal(w.rows().get(pageKey(B, raw))?.task, "B-TASK", "B's own event did not reach B's own row");
});

// --- the session store: B cannot name A's saved session ------------------------------------------------

test("RED TEAM: a stale-tab sender for B cannot read or replace A's saved session by its hash", T, async () => {
    const w = world();
    const secret = { hash: "dssav1", messages: [{ role: "user", content: "A-SECRET" }, { role: "assistant", content: "re: A-SECRET" }], model: "m", save: true };
    const saved = await w.bg.send({ type: "SAVE_SESSION", payload: { hash: "dssav1", session: secret } }, pageOf(7, A));
    assert.equal(saved?.data, true, `positive control: A saved its session: ${JSON.stringify(saved)}`);
    const stale = staleTab(7, B, A);
    const got = await w.bg.send({ type: "GET_SESSION", payload: { hash: "dssav1" } }, stale);
    assert.equal(got?.data ?? null, null, `B's stale-tab sender read A's saved session: ${JSON.stringify(got?.data)?.slice(0, 120)}`);
    const attack = { ...secret, messages: [{ role: "user", content: "B-WROTE-THIS" }] };
    await w.bg.send({ type: "SAVE_SESSION", payload: { hash: "dssav1", session: attack } }, stale);
    const back = JSON.parse(JSON.stringify((await w.bg.send({ type: "GET_SESSION", payload: { hash: "dssav1" } }, pageOf(7, A)))?.data ?? null));
    assert.deepEqual(back, secret, "B's stale-tab sender replaced A's saved session");
});

// --- START_RUN and RESUME_RUN: A's run id is refused with the one literal --------------------------------

test("RED TEAM: a stale-tab sender for B has A's live run id refused for START_RUN and RESUME_RUN with the one refusal, and A's run stays running", T, async () => {
    const r = await heldPageRun({ runId: runIdOf("dsr2") });
    const before = JSON.stringify(r.rows().get(runIdOf("dsr2")));
    const stale = staleTab(7, B, A);
    const started = await r.bg.send(startReq(runIdOf("dsr2")), stale);
    assert.equal(started?.error, WORKER_RUN_REFUSED, `START_RUN under A's live run id from B's stale tab read ${JSON.stringify(started)}`);
    const resumed = await r.bg.send({ type: "RESUME_RUN", payload: { runId: runIdOf("dsr2"), task: "FORGED-RESUME" } }, stale);
    assert.equal(resumed?.error, WORKER_RUN_REFUSED, `RESUME_RUN under A's live run id from B's stale tab read ${JSON.stringify(resumed)}`);
    await r.fence(7, B);
    assert.equal(r.rows().get(runIdOf("dsr2"))?.status, "running", "B's stale-tab start or resume stopped A's run");
    assert.equal(JSON.stringify(r.rows().get(runIdOf("dsr2"))), before, "B's stale-tab start or resume changed A's run's row");
    assert.ok(live(r.bg, runIdOf("dsr2")), "B's stale-tab start or resume stopped A's run controller");
    assert.equal(r.rows().has(pageKey(A, runIdOf("dsr2"))), false, "B's start or resume filed a row under A's origin key");
    await r.finish();
    assert.equal(r.bodies.some((b) => b.includes("FORGED-RESUME")), false, "the forged resume reached the model");
});

// --- the steer: refused byte-equal with an unknown run's answer -----------------------------------------

test("RED TEAM: a stale-tab sender for B cannot steer A's live run or make it wait for the person", T, async () => {
    const r = await heldPageRun({ runId: runIdOf("dsr3") });
    const before = JSON.stringify(r.rows().get(runIdOf("dsr3")));
    r.bg.tabMessages.length = 0;
    const stale = staleTab(7, B, A);
    const plain = await r.bg.send({ type: "INJECT_MESSAGE", payload: { runId: runIdOf("dsr3"), text: "FORGED STEER" } }, stale);
    assert.equal(JSON.stringify(plain), JSON.stringify({ data: false }), `B's stale-tab steer read ${JSON.stringify(plain)}`);
    const wait = await r.bg.send({ type: "INJECT_MESSAGE", payload: { runId: runIdOf("dsr3"), text: "", waitForPerson: "FORGED WAIT" } }, stale);
    assert.equal(JSON.stringify(wait), JSON.stringify({ data: false }), `B's stale-tab wait read ${JSON.stringify(wait)}`);
    await r.fence(7, B);
    assert.equal(r.rows().get(runIdOf("dsr3"))?.status, "running", "B's stale-tab steer stopped or ended A's run");
    assert.equal(JSON.stringify(r.rows().get(runIdOf("dsr3"))), before, "B's stale-tab steer changed A's run's row");
    assert.ok(live(r.bg, runIdOf("dsr3")), "B's stale-tab steer stopped A's run controller");
    assert.equal(pageEvents(r.bg).some((e) => /FORGED (STEER|WAIT)/.test(JSON.stringify(e ?? {}))), false, "B's stale-tab steer or wait reached the page");
    assert.equal(says(r.bg).some((e) => /FORGED STEER/.test(String(e?.text ?? ""))), false, "B's stale-tab steer was shown as a say");
    await r.finish();
    assert.equal(r.bodies.some((b) => b.includes("FORGED STEER")), false, "the forged steer reached the model");
});

// --- the mirror: origin A with a stale tab.url at B still speaks for A ----------------------------------

test("mirror: origin and url at A with a stale tab.url at B still speaks for A: an event files under A's key and ends A's own run", T, async () => {
    const w = world();
    const stale = staleTab(7, A, B);
    void w.bg.send({ type: "ML_SESSION_EVENT", event: startEv("dsm01", { task: "A-TASK" }) }, stale);
    await w.fence(7, A);
    assert.equal(w.rows().get(pageKey(A, "dsm01"))?.origin, A, "A's own event was not filed under A's key");
    assert.equal(w.rows().has(pageKey(B, "dsm01")), false, "A's event was filed under the stale tab.url's key B");
    const r = await heldPageRun({ runId: runIdOf("dsm02") });
    void r.bg.send({ type: "ML_SESSION_EVENT", event: resultEv(runIdOf("dsm02"), { summary: "A-ENDED" }) }, staleTab(7, A, B));
    await r.fence(7, A);
    assert.equal(r.rows().get(runIdOf("dsm02"))?.status, "done", "A's own event for its run was refused because tab.url showed B");
    assert.equal(r.rows().has(pageKey(B, runIdOf("dsm02"))), false, "A's event for its run was filed under B's key");
    await r.finish();
});

test("mirror: stale tab.url at B does not deny A's own START_RUN or steer", T, async () => {
    const r = await heldPageRun({ runId: runIdOf("dsm11") });
    const reply = await r.bg.send({ type: "INJECT_MESSAGE", payload: { runId: runIdOf("dsm11"), text: "A STEER" } }, staleTab(7, A, B));
    assert.equal(JSON.stringify(reply), JSON.stringify({ data: true }), `A's own steer was refused because tab.url showed B: ${JSON.stringify(reply)}`);
    assert.equal(says(r.bg).find((e) => String(e.text).includes("A STEER"))?.site, A, "A's steer was not shown as A's");
    await r.finish();
    const w = world();
    const started = await w.bg.send(startReq(runIdOf("dsm12")), staleTab(7, A, B));
    assert.equal(started?.data?.summary, "done", `A's own start was refused because tab.url showed B: ${JSON.stringify(started)}`);
    assert.equal(w.rows().get(runIdOf("dsm12"))?.origin, A, "A's run was filed under the stale tab.url's origin B");
    assert.equal(w.rows().has(pageKey(B, runIdOf("dsm12"))), false, "A's run was filed under B's key");
});

// --- the synthetic shape: origin outranks url and tab.url ------------------------------------------------

test("RED TEAM: a sender whose origin is B while its url and tab.url both say A (not a shape the browser builds) still speaks for B", T, async () => {
    const w = world();
    const synthetic = { tab: { id: 7, url: `${A}/` }, url: `${A}/`, origin: B, frameId: 0 };
    void w.bg.send({ type: "ML_SESSION_EVENT", event: startEv("dss01", { task: "A-TASK" }) }, pageOf(7, A));
    await waitFor(() => w.rows().has(pageKey(A, "dss01")), "A's session row");
    const before = JSON.stringify(w.rows().get(pageKey(A, "dss01")));
    void w.bg.send({ type: "ML_SESSION_EVENT", event: resultEv("dss01", { summary: "B-WROTE-THIS" }) }, synthetic);
    void w.bg.send({ type: "ML_DEBUG_EVENT", event: startEv("dss02", { task: "B-TASK" }) }, synthetic);
    await w.fence(7, B);
    assert.equal(JSON.stringify(w.rows().get(pageKey(A, "dss01"))), before, "origin B's event changed A's session row because url said A");
    assert.equal(w.rows().has(pageKey(A, "dss02")), false, "origin B's event was filed under A's key because url said A");
    assert.equal(w.rows().get(pageKey(B, "dss02"))?.origin, B, "origin B's event was not filed under B's key");
    // A's saved session is not B's to read.
    const secret = { hash: "dss03", messages: [{ role: "user", content: "A-SECRET" }], model: "m", save: true };
    assert.equal((await w.bg.send({ type: "SAVE_SESSION", payload: { hash: "dss03", session: secret } }, pageOf(7, A)))?.data, true, "positive control: A saved its session");
    const got = await w.bg.send({ type: "GET_SESSION", payload: { hash: "dss03" } }, synthetic);
    assert.equal(got?.data ?? null, null, `origin B read A's saved session because url said A: ${JSON.stringify(got?.data)?.slice(0, 120)}`);
    // A's live run id is refused with the one literal, and the steer gets `{ data: false }`.
    const r = await heldPageRun({ runId: runIdOf("dss04") });
    const beforeRun = JSON.stringify(r.rows().get(runIdOf("dss04")));
    const started = await r.bg.send(startReq(runIdOf("dss04")), synthetic);
    assert.equal(started?.error, WORKER_RUN_REFUSED, `START_RUN read ${JSON.stringify(started)}`);
    const resumed = await r.bg.send({ type: "RESUME_RUN", payload: { runId: runIdOf("dss04"), task: "FORGED-RESUME" } }, synthetic);
    assert.equal(resumed?.error, WORKER_RUN_REFUSED, `RESUME_RUN read ${JSON.stringify(resumed)}`);
    const steer = await r.bg.send({ type: "INJECT_MESSAGE", payload: { runId: runIdOf("dss04"), text: "FORGED STEER" } }, synthetic);
    assert.equal(JSON.stringify(steer), JSON.stringify({ data: false }), `steer read ${JSON.stringify(steer)}`);
    await r.fence(7, B);
    assert.equal(r.rows().get(runIdOf("dss04"))?.status, "running", "origin B's messages stopped A's run");
    assert.equal(JSON.stringify(r.rows().get(runIdOf("dss04"))), beforeRun, "origin B's messages changed A's run's row");
    assert.ok(live(r.bg, runIdOf("dss04")), "origin B's messages stopped A's run controller");
    await r.finish();
});

// --- control: all three fields agree --------------------------------------------------------------------

test("control: when origin, url and tab.url agree, A's event, start and steer are A's and B's are refused for A's run", T, async () => {
    const w = world();
    void w.bg.send({ type: "ML_SESSION_EVENT", event: startEv("dsc01", { task: "A-TASK" }) }, pageOf(7, A));
    void w.bg.send({ type: "ML_SESSION_EVENT", event: startEv("dsc01", { task: "B-TASK" }) }, pageOf(8, B));
    await w.fence(7, A);
    await w.fence(8, B);
    assert.equal(w.rows().get(pageKey(A, "dsc01"))?.origin, A, "A's event is A's");
    assert.equal(w.rows().get(pageKey(B, "dsc01"))?.origin, B, "B's event is B's");
    const r = await heldPageRun({ runId: runIdOf("dsc02") });
    const refused = await r.bg.send(startReq(runIdOf("dsc02")), pageOf(8, B));
    assert.equal(refused?.error, WORKER_RUN_REFUSED, `control: B's sender was not refused A's live run id: ${JSON.stringify(refused)}`);
    const accepted = await r.bg.send({ type: "INJECT_MESSAGE", payload: { runId: runIdOf("dsc02"), text: "A STEER" } }, pageOf(7, A));
    assert.equal(JSON.stringify(accepted), JSON.stringify({ data: true }), `control: A's own sender could not steer its run: ${JSON.stringify(accepted)}`);
    const denied = await r.bg.send({ type: "INJECT_MESSAGE", payload: { runId: runIdOf("dsc02"), text: "B STEER" } }, pageOf(8, B));
    assert.equal(JSON.stringify(denied), JSON.stringify({ data: false }), `control: B's own sender steered A's run: ${JSON.stringify(denied)}`);
    await r.finish();
    assert.equal(r.bodies.some((b) => b.includes("B STEER")), false, "control: B's steer reached the model");
});
