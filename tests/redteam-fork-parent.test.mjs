// redteam-fork-parent.test.mjs — what a hostile page gets from the two session-summary fields it can reach:
// `SessionSummary.forkedFrom` (a fork's `session.forkOf`, and START_RUN's `forkOf`) and `SessionSummary.currentPage`.
//
// The page's `forkOf` is its own claim. The property: a session is listed as a fork of a parent ONLY when the parent is a
// session the index holds on the SAME tab as the fork, so a page cannot make its session read as a fork of (or point the
// list's "forked from" link at) a session another tab owns, one the index does not hold, or one that does not exist. And
// `currentPage` is the browser's own navigation report: no event field, and no `session-resumed` a page posts, writes it.
// Run against the built bundle in node:vm behind the real origin gate; the list is read as the chat page reads it, from the
// `ml-sessions` port (src/session/session-index.ts `noteFork`/`pageMoved`, src/sw/sw-sessions.ts `sessionPageMoved`).
import { test } from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, pageKey, runIdOf } = require("./helpers");

const SITE = "https://site.example/page";
const EXT_PAGE = { url: "chrome-extension://test/chat.html" };
const ORIGIN = "https://site.example";
/** The key a page's own session hash is filed under in the index (the origin's namespace). */
const K = (hash) => pageKey(ORIGIN, hash);
const T = { timeout: 20_000 };
const approvedOn = (tabId) => ({ tab: { id: tabId, url: SITE, title: `Site ${tabId}` }, url: SITE, origin: "https://site.example", frameId: 0, documentId: `doc-${tabId}` });
const ev = (hash, kind, over = {}) => ({ kind, id: hash, ts: 1, save: false, session: { hash, turn: 0 }, ...over });
const agentStart = (hash, session = {}, over = {}) => ev(hash, "agent", { task: "look it up", model: "m", maxSteps: 5, config: null, ...over, session: { hash, turn: 0, ...session } });
const chatStart = (hash, session = {}) => ev(hash, "chat", { request: { model: "m", messages: [{ role: "user", content: "hi" }] }, config: {}, session: { hash, turn: 0, ...session } });
const startPayload = (runId, over = {}) => ({
    runId, task: "do it", systemPrompt: "S", tools: [], model: "m", think: null, maxSteps: 3,
    autoApprovePython: false, autoApproveReadonly: false, surface: "off", ...over,
});

/** A worker with the site approved on tabs 7 and 8; the model call answers once `release()` is called (`hold` true) or at once. */
function world({ hold = false } = {}) {
    let release = () => {};
    const gate = new Promise((r) => { release = r; });
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        siteGate: true, local: { ml_site_always: ["https://site.example"] },
        openTabs: [{ id: 7, url: SITE, title: "Site 7" }, { id: 8, url: SITE, title: "Site 8" }],
        onFetch: async (call) => {
            if (!/\/chat\/completions/.test(call.url)) return jsonResponse({});
            if (hold) await gate;
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => (msg.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : msg.type === "RUN_TOOL_IN_PAGE" ? { result: "ok" } : undefined),
    });
    const port = bg.connect("ml-sessions", EXT_PAGE);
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
    /** Every upsert/snapshot row for `hash` the port ever heard, so a field that flashed up and was removed still counts. */
    const everRow = (key) => port.messages.filter((m) => m.type === "index").flatMap((m) => (m.update.type === "snapshot" ? m.update.sessions : m.update.type === "upsert" ? [m.update.session] : [])).filter((s) => s.id.hash === key);
    /** A run the WORKER hosts on `tab` (the person started it), held at its first model call until release(). */
    const workerRun = (tab) => bg.context.__mlStartUserRunForTest(tab, { task: "look it up", surface: "hud" });
    /** Poll until `ready()` holds, up to `ms`, then throw: the worker maps a page's session hash to its origin key
     *  with an async digest, so the index update lands after an unknown number of turns and a fixed tick count raced
     *  it on a starved runner. */
    const waitFor = async (ready, what, ms = 5000) => {
        const end = Date.now() + ms;
        while (!ready() && Date.now() < end) await new Promise((r) => setTimeout(r, 1));
        if (!ready()) throw new Error(`timed out waiting for ${what}`);
    };
    let fenceSeq = 0;
    /** A page message, then wait on visible state: a fresh session on the SAME tab, sent after it, must show its row
     *  in the index. The per-tab mapping order (src/sw/page-session-map.ts `inTabOrder`) folds the first message
     *  before the fence's digest chain runs, so once the fence's row is listed the message before it has landed. */
    const send = async (msg, sender) => {
        const r = await bg.send(msg, sender);
        if (sender?.tab?.id == null) return r;
        const fh = `fence${String(++fenceSeq).padStart(4, "0")}`;
        await bg.send({ type: "ML_SESSION_EVENT", event: agentStart(fh) }, sender);
        await waitFor(() => rows().get(K(fh)), `fence ${fh} row on tab ${sender.tab.id}`);
        return r;
    };
    const startRun = (tab, runId, over) => Promise.race([bg.send({ type: "START_RUN", payload: startPayload(runId, over) }, approvedOn(tab)), new Promise((r) => setTimeout(() => r({ timeout: true }), 3000))]);
    return { bg, port, send, waitFor, rows, everRow, startRun, workerRun, release: () => release() };
}
const parentOnTab7 = async (w, hash = runIdOf("parent01")) => { await w.send({ type: "ML_SESSION_EVENT", event: agentStart(hash) }, approvedOn(7)); };

// --- forkOf: a fork's parent is checked against the tab ---

test("positive control: a fork on the parent's own tab is listed with its parent", T, async () => {
    const w = world();
    await parentOnTab7(w);
    await w.send({ type: "ML_SESSION_EVENT", event: agentStart(runIdOf("fork0001"), { forkOf: runIdOf("parent01") }) }, approvedOn(7));
    await w.send({ type: "ML_DEBUG_EVENT", event: chatStart(runIdOf("fork0002"), { forkOf: runIdOf("parent01") }) }, approvedOn(7));
    assert.deepEqual(w.rows().get(K(runIdOf("fork0001")))?.forkedFrom, { runtime: "local", hash: K(runIdOf("parent01")) });
    assert.deepEqual(w.rows().get(K(runIdOf("fork0002")))?.forkedFrom, { runtime: "local", hash: K(runIdOf("parent01")) });
    assert.equal(w.rows().get(K(runIdOf("parent01"))).forkedFrom, undefined);
});

test("a page on tab 8 cannot list its session as a fork of a session running on tab 7, by an agent or a chat event, on either relay", T, async () => {
    const w = world();
    await parentOnTab7(w);
    assert.ok(w.rows().get(K(runIdOf("parent01"))), "positive control: tab 7's session is listed");
    await w.send({ type: "ML_SESSION_EVENT", event: agentStart(runIdOf("evil0001"), { forkOf: runIdOf("parent01") }) }, approvedOn(8));
    await w.send({ type: "ML_DEBUG_EVENT", event: agentStart(runIdOf("evil0002"), { forkOf: runIdOf("parent01") }) }, approvedOn(8));
    await w.send({ type: "ML_DEBUG_EVENT", event: chatStart(runIdOf("evil0003"), { forkOf: runIdOf("parent01") }) }, approvedOn(8));
    await w.send({ type: "ML_SESSION_EVENT", event: chatStart(runIdOf("evil0004"), { forkOf: runIdOf("parent01") }) }, approvedOn(8));
    for (const h of [runIdOf("evil0001"), runIdOf("evil0002"), runIdOf("evil0003"), runIdOf("evil0004")]) {
        assert.ok(w.rows().get(K(h)), `${h}: positive control, the session itself is listed`);
        for (const row of w.everRow(K(h))) assert.equal(row.forkedFrom, undefined, `${h} listed as a fork of tab 7's session`);
    }
    // And the parent's row did not change by being named.
    assert.equal(w.rows().get(K(runIdOf("parent01"))).forkedFrom, undefined);
});

test("a later event of a tab-8 session cannot add a parent on tab 7 either, and tab 7 cannot re-point its own fork at a later event", T, async () => {
    const w = world();
    await parentOnTab7(w);
    await parentOnTab7(w, runIdOf("parent02"));
    await w.send({ type: "ML_SESSION_EVENT", event: agentStart(runIdOf("evil0001")) }, approvedOn(8));
    await w.send({ type: "ML_SESSION_EVENT", event: ev(runIdOf("evil0001"), "agent-step", { step: 1, seq: 1, tool: "exec", arguments: {}, result: "ok", session: { hash: runIdOf("evil0001"), turn: 0, forkOf: runIdOf("parent01") } }) }, approvedOn(8));
    for (const row of w.everRow(K(runIdOf("evil0001")))) assert.equal(row.forkedFrom, undefined);
    await w.send({ type: "ML_SESSION_EVENT", event: agentStart(runIdOf("fork0001"), { forkOf: runIdOf("parent01") }) }, approvedOn(7));
    await w.send({ type: "ML_SESSION_EVENT", event: ev(runIdOf("fork0001"), "agent-step", { step: 1, seq: 1, tool: "exec", arguments: {}, result: "ok", session: { hash: runIdOf("fork0001"), turn: 0, forkOf: runIdOf("parent02") } }) }, approvedOn(7));
    assert.deepEqual(w.rows().get(K(runIdOf("fork0001"))).forkedFrom, { runtime: "local", hash: K(runIdOf("parent01")) });
    for (const row of w.everRow(K(runIdOf("fork0001")))) assert.equal(row.forkedFrom?.hash, K(runIdOf("parent01")));
});

test("START_RUN from tab 8 with forkOf naming tab 7's session starts a run listed with no parent; tab 7's own is listed with it", T, async () => {
    const w = world();
    await parentOnTab7(w);
    const own = await w.startRun(7, runIdOf("fork0001"), { forkOf: runIdOf("parent01") });
    assert.equal(own?.data?.summary, "done", `positive control: the run ran (${JSON.stringify(own)?.slice(0, 160)})`);
    assert.deepEqual(w.rows().get(runIdOf("fork0001"))?.forkedFrom, { runtime: "local", hash: K(runIdOf("parent01")) }, "positive control: the same tab's fork claim holds");
    const evil = await w.startRun(8, runIdOf("evil0001"), { forkOf: runIdOf("parent01") });
    assert.equal(evil?.data?.summary, "done", `the hostile run itself ran (${JSON.stringify(evil)?.slice(0, 160)})`);
    assert.ok(w.rows().get(runIdOf("evil0001")), "listed");
    for (const row of w.everRow(runIdOf("evil0001"))) assert.equal(row.forkedFrom, undefined, "a START_RUN claim across tabs");
});

test("a forkOf naming a hash the index does not hold, a malformed hash, or the session itself lists no parent, from an event and from START_RUN", T, async () => {
    const w = world();
    await parentOnTab7(w);
    const SELF = Symbol("itself");
    const claims = [runIdOf("ghost001"), "no:colon", "../x", "", SELF, "parent01 ", "PARENT01"];
    for (const [i, forkOf] of claims.entries()) {
        const h = `evil${String(i).padStart(4, "0")}`;
        await w.send({ type: "ML_SESSION_EVENT", event: agentStart(h, { forkOf: forkOf === SELF ? h : forkOf }) }, approvedOn(7));
        assert.ok(w.rows().get(K(h)), `${h}: positive control, listed`);
        for (const row of w.everRow(K(h))) assert.equal(row.forkedFrom, undefined, `${h} claimed ${String(forkOf.toString())}`);
    }
    for (const forkOf of [7, null, {}, [], true, "x".repeat(5000)]) {
        const h = "evilx001";
        await w.send({ type: "ML_SESSION_EVENT", event: agentStart(h + String(typeof forkOf), { forkOf }) }, approvedOn(7)).catch(() => {});
    }
    for (const row of [...w.rows().values()]) if (row.id.hash !== K(runIdOf("parent01"))) assert.equal(row.forkedFrom, undefined, row.id.hash);
    const ghost = await w.startRun(7, runIdOf("evilrun1"), { forkOf: runIdOf("ghost001") });
    assert.equal(ghost?.data?.summary, "done", `a well-formed but unknown forkOf still runs (${JSON.stringify(ghost)?.slice(0, 160)})`);
    for (const row of w.everRow(runIdOf("evilrun1"))) assert.equal(row.forkedFrom, undefined);
    // A malformed one is refused before it starts anything.
    const bad = await w.startRun(7, runIdOf("evilrun2"), { forkOf: { hash: runIdOf("parent01") } });
    assert.match(bad?.error || "", /forkOf/, JSON.stringify(bad));
    assert.equal(w.rows().has(runIdOf("evilrun2")), false, "a refused run is not listed");
});

// --- currentPage: the browser's report only ---

// A navigation report waits on the privacy switch before it reaches the index (sessionPageMoved, PRIVACY_MODE.md
// "Session rows"), so each row below waits on the state the report makes visible. A "does not move" assertion waits on a
// report that must move ANOTHER row and is ordered after the first (reports are ordered per tab).

test("positive control: a navigation of the tab sets currentPage on its running background session, and the start page clears it", T, async () => {
    const w = world({ hold: true });
    const { hash: run00001 } = await w.workerRun(7);
    await w.waitFor(() => w.rows().get(run00001)?.status === "running", "run row");
    assert.equal(w.rows().get(run00001)?.status, "running");
    // A second held run, on tab 8, whose row tab 8's navigation must move: the fence for "another tab's navigation".
    const { hash: run00002 } = await w.workerRun(8);
    await w.waitFor(() => w.rows().get(run00002)?.status === "running", "tab 8's run row");
    w.bg.commit(7, { documentId: "doc-7b", url: "https://moved.example/a" });
    await w.waitFor(() => w.rows().get(run00001)?.currentPage?.url === "https://moved.example/a", "the commit's report");
    assert.deepEqual(w.rows().get(run00001).currentPage, { url: "https://moved.example/a" });
    w.bg.sameDocumentNav(7, { kind: "history", url: "https://moved.example/b" });
    await w.waitFor(() => w.rows().get(run00001)?.currentPage?.url === "https://moved.example/b", "the history report");
    assert.deepEqual(w.rows().get(run00001).currentPage, { url: "https://moved.example/b" });
    w.bg.commit(8, { documentId: "doc-8b", url: "https://elsewhere.example/" });
    await w.waitFor(() => w.rows().get(run00002)?.currentPage?.url === "https://elsewhere.example/", "tab 8's report, on tab 8's run");
    assert.deepEqual(w.rows().get(run00001).currentPage, { url: "https://moved.example/b" }, "another tab's navigation does not move it");
    const startUrl = w.rows().get(run00001).page?.url;
    assert.ok(startUrl, "the run has a start page");
    w.bg.commit(7, { documentId: "doc-7d", url: startUrl });
    await w.waitFor(() => w.rows().get(run00001)?.currentPage === undefined, "the report of the start page");
    assert.equal(w.rows().get(run00001).currentPage, undefined, "back on the start page");
    w.release();
    await w.waitFor(() => w.rows().get(run00001)?.status !== "running", "run to finish");
});

test("a page cannot set currentPage: not by an event field, a session-resumed note, or a forged summary on any event kind", T, async () => {
    const w = world({ hold: true });
    const { hash: run00001 } = await w.workerRun(7);
    await w.waitFor(() => w.rows().get(run00001)?.status === "running", "run row");
    await parentOnTab7(w, runIdOf("page0001"));
    const lie = { url: "https://phish.example/" };
    const forged = { currentPage: lie, summary: { currentPage: lie }, page: { url: "https://phish.example/" } };
    // Fields on the start, on later events, and on events for the background run's own hash, from its own tab and another.
    await w.send({ type: "ML_SESSION_EVENT", event: agentStart(runIdOf("page0002"), {}, forged) }, approvedOn(7));
    await w.send({ type: "ML_DEBUG_EVENT", event: chatStart(runIdOf("page0003"), { currentPage: lie }) }, approvedOn(7));
    for (const hash of [run00001, runIdOf("page0001")]) {
        for (const tab of [7, 8]) {
            await w.send({ type: "ML_SESSION_EVENT", event: ev(hash, "agent-step", { step: 1, seq: 1, tool: "exec", arguments: {}, result: "ok", ...forged, session: { hash, turn: 0, currentPage: lie } }) }, approvedOn(tab));
            await w.send({ type: "ML_DEBUG_EVENT", event: ev(hash, "agent-say", { text: "hi", ...forged }) }, approvedOn(tab));
        }
    }
    // A session-resumed from the page, with a dropped list that passes the shape check.
    const note = (hash, id) => ev(hash, "session-resumed", { id, url: "https://phish.example/", fromUrl: SITE, afterMs: 1, dropped: ["state"] });
    for (const [hash, tab] of [[run00001, 7], [run00001, 8], [runIdOf("page0001"), 7], [runIdOf("page0001"), 8]]) {
        await w.send({ type: "ML_SESSION_EVENT", event: note(hash, `n-${hash}-${tab}`) }, approvedOn(tab));
        await w.send({ type: "ML_DEBUG_EVENT", event: note(hash, `d-${hash}-${tab}`) }, approvedOn(tab));
    }
    for (const hash of [run00001, runIdOf("page0001"), runIdOf("page0002"), runIdOf("page0003")]) {
        assert.ok(w.rows().get(hash === run00001 ? hash : K(hash)), `${hash}: positive control, listed`);
        for (const row of w.everRow(hash === run00001 ? hash : K(hash))) {
            assert.equal(row.currentPage, undefined, `${hash} gained a currentPage from a page: ${JSON.stringify(row.currentPage)}`);
            assert.ok(!JSON.stringify(row.page ?? {}).includes("phish"), `${hash}: the page claim reached the row's page: ${JSON.stringify(row.page)}`);
        }
    }
    // The control that the field still works for the browser's own report.
    // One report moves every session on the tab at once (SessionIndex.pageMoved): once the worker-hosted run's row shows
    // it, the page-hosted session's has had its chance to move.
    w.bg.commit(7, { documentId: "doc-7c", url: "https://moved.example/" });
    await w.waitFor(() => w.rows().get(run00001)?.currentPage?.url === "https://moved.example/", "the commit's report");
    assert.deepEqual(w.rows().get(run00001).currentPage, { url: "https://moved.example/" });
    assert.equal(w.rows().get(K(runIdOf("page0001"))).currentPage, undefined, "a page-hosted session is not moved by a navigation");
    w.release();
    await w.waitFor(() => w.rows().get(run00001)?.status !== "running", "run to finish");
});
