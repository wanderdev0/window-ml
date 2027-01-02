// adopt-by-run.test.mjs — privacy mode judges the adopt (ADOPT_RUN_NOW) by the RUN at a turn start, a resume and a re-adopt,
// and a move the person starts by its DESTINATION (docs/spec/PRIVACY_MODE.md, "A run's tab id and its pages"; src/sw/adopt-run.ts).
//
// A STALE tab id is one the privacy switch does not list (a missed rebind), so a judgement by tab id alone reads a run on a
// covered page as free. Every row holds the id unlisted and the run's recorded page held by URL hash (`pending`), or covers a
// tab by its id for the control. The rows: the turn start refused at the adopt (A), what a hub client or the chat page reads
// from `session.resume` (B), an unstamped snapshot from before #2395 (C), a move the person starts off a covered page (D),
// the first turn's live move (E), a navigate from no tab (F), and that no message field picks the judge (G).
// Each row drives the built bundle in node:vm (tests/helpers.js `loadBackground`), the model played by script.
import { test } from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, runIdOf } = require("./helpers");
const PAGE_RUN = runIdOf("pagerun1");

const T = { timeout: 30000 };
const SALT = "0123456789abcdef0123456789abcdef0123";
const VAULT = "https://vault.test/secret?token=T0K3N";
const SITE = "https://site.example/page";
const OTHER_DOC = "https://other.example/doc";
const NEWS = "https://news.example/today";
const HUD_URL = "chrome-extension://test/sidebar.html";
const PAGE = { url: "chrome-extension://test/chat.html" };
const SITE_LISTS = { ml_site_schema: 2, ml_site_always: ["https://vault.test", "https://site.example", "https://other.example", "https://news.example"], ml_site_agents: { "https://vault.test": "always" } };
const PRIVACY_REFUSAL = "Privacy mode is on: the person has paused your access to this. Do not retry it or reach it another way. Continue without it, or finish and say what you could not do.";
const PLACEMENT_TAB = "Privacy mode is on for this tab: no run can use it until it is turned off.";
const PLACEMENT_ALL = "Privacy mode is on for all tabs: no run can use a tab until it is turned off.";
const CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: true };
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(done, cap = 4000) { for (let i = 0; i < cap && !(await done()); i++) await tick(); return done(); }
const flush = async (n = 30) => { for (let i = 0; i < n; i++) await tick(); };
const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");
/** The switch as a restart leaves it: no tab listed, the page a pending hash. */
const pendingOnly = (url) => ({ all: false, tabs: [], urls: {}, pending: [hashOf(url)] });
/** The switch covering one tab by its id. */
const tabsOnly = (...ids) => ({ all: false, tabs: ids, urls: {}, pending: [] });
const toolResults = (body) => (body?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
/** The extension's own HUD frame on a tab (what USER_RUN_ACTION and MOVE_RUN arrive as). */
const hudOn = (tabId, url = SITE) => ({ tab: { id: tabId, url }, url: HUD_URL, frameId: 1 });
const shellOn = (tabId, url = SITE) => ({ tab: { id: tabId, url }, url, origin: new URL(url).origin, frameId: 0 });
const PAGE_JS = "document.body.remove()";
const pageInfo = { name: "pageInfo", args: {} };
const exec = { name: "exec", args: { js: PAGE_JS } };
const nav = (url) => ({ name: "navigate", args: { url } });

// --- the worker harness: a run on tab 7, the model played by script, the page by `onTabMessage` ---

/**
 * A worker with `tabs` (the array the worker sees: a row may edit it), the model played by `script` (a step is a tool call; its
 * `before()` runs as the model is asked for it, so a row can change the switch after the adopt and before a page tool), and the
 * page answering `ADOPT_RUN_NOW` through `onAdopt(tabId, msg)` (default: at once). A page tool answers `toolSecret`, once `hold` lets it.
 */
function world({ tabs, script = [], hold, toolSecret = "PAGE-SECRET", local = {}, session = { privacyModeSession: true }, indexedDB, onAdopt, onPage, onTabsGet, openCreated = false, auto = true, privacy = true, decide = true } = {}) {
    let bg;
    const toTab = [];
    bg = loadBackground({
        siteGate: true,
        ...(indexedDB ? { indexedDB } : {}),
        openCreated,
        ...(onTabsGet ? { onTabsGet } : {}),
        config: { ...CONFIG, autoApproveReadonly: auto },
        local: { ...SITE_LISTS, ...(privacy ? { privacyModeSalt: SALT } : {}), ...local },
        session,
        openTabs: tabs,
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const step = script.shift();
            await step?.before?.();
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${Math.random()}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } }] });
        },
        onTabMessage: async (tabId, msg) => {
            toTab.push([tabId, msg]);
            if (msg.type === "ADOPT_RUN_NOW") return onAdopt ? onAdopt(tabId, msg) : { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: decide } }, shellOn(tabId, tabs.find((t) => t.id === tabId)?.url));
            if (!tabs.some((t) => t.id === tabId)) throw new Error("Could not establish connection. Receiving end does not exist.");
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = msg.payload ?? {};
            if (p.finish || p.renderOnly || p.precheck || p.readonlyTry || p.geometry) return { result: "" };
            const own = await onPage?.(tabId, msg);
            if (own !== undefined) return own;
            if (hold) await hold;
            return { result: toolSecret };
        },
    });
    for (const t of tabs) bg.commit(t.id, { documentId: `doc-${t.id}`, url: t.url });
    const state = () => bg.context.__mlRunStateForTest();
    const ended = (run) => !state().controllers.includes(run) && !state().starting.includes(run);
    const modelCalls = () => bg.calls.filter((c) => c.url.includes("/chat/completions"));
    /** Starts a run on tab 7 and settles its first turn. */
    const settled = async (task = "probe", opts) => {
        const r = await bg.context.__mlStartUserRunForTest(7, { task, surface: "hud", maxSteps: 5 }, opts);
        assert.ok(await until(() => bg.tabMessages.some(([, m]) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === r.hash) && ended(r.hash)), "the first turn settles");
        return r.hash;
    };
    /** The person's follow-up from the HUD on tab 7, as `USER_RUN_ACTION` carries it; waits for the turn it starts, if any. */
    const followUp = async (run, steps = [], from = hudOn(7, tabs.find((t) => t.id === 7)?.url)) => {
        script.push(...steps);
        const before = bg.calls.length;
        const answer = await bg.send({ type: "USER_RUN_ACTION", payload: { hash: run, action: "send", text: "go on", surface: "hud" } }, from);
        assert.ok(await until(() => ended(run)), "the follow-up turn ends");
        await flush(10);
        return { answer, body: bg.calls.slice(before).filter((c) => c.url.includes("/chat/completions")).at(-1)?.body ?? null };
    };
    /** Forgets what reached any tab so far: `sentTo`, `pageCallsTo` and `toTab` read from here. */
    let mark = 0;
    const reset = () => { mark = bg.tabMessages.length; toTab.length = 0; };
    const since = () => bg.tabMessages.slice(mark);
    /** What reached a tab since `reset`, by message type. */
    const sentTo = (tabId, type) => since().filter(([t, m]) => t === tabId && m?.type === type);
    /** Page tool calls that reached a tab (previews, finish markers and the render-only call excluded). */
    const pageCallsTo = (tabId) => since().filter(([t, m]) => t === tabId && m?.type === "RUN_TOOL_IN_PAGE" && m.payload?.name && !m.payload.finish && !m.payload.precheck && !m.payload.readonlyTry && !m.payload.renderOnly && !m.payload.geometry);
    return { bg, toTab, state, ended, settled, followUp, script, sentTo, pageCallsTo, modelCalls, reset, since };
}
const vaultTab = () => [{ id: 7, windowId: 3, active: true, url: VAULT, title: "Vault" }];

// --- A: the turn start is refused at the adopt, by the run's recorded page, under a stale tab id ---

test("A: a follow-up on a run with a stale tab id whose recorded page is held is refused at the adopt: the person reads the placement sentence, the model and the page get nothing", T, async () => {
    const tabs = vaultTab();
    const w = world({ tabs });
    const run = await w.settled();
    // The tab id was reused: tab 7 now shows another page, and the switch holds the
    // page the run is recorded at, pending. Tab 7 is not listed and its live page is free, so a judgement by the id or by the
    // tab's live page alone reads the adopt as free; only the run's recorded page covers it.
    tabs[0].url = OTHER_DOC;
    w.bg.commit(7, { documentId: "doc-7b", url: OTHER_DOC });
    w.bg.setLocal({ privacyMode: pendingOnly(VAULT) });
    await flush();
    w.reset();
    const calls = w.modelCalls().length;
    const { answer, body } = await w.followUp(run, [pageInfo]);
    assert.equal(w.sentTo(7, "ADOPT_RUN_NOW").length, 0, `no ADOPT_RUN_NOW reached any tab: ${JSON.stringify(w.toTab.map(([t, m]) => [t, m?.type]))}`);
    assert.deepEqual(answer, { data: null, refused: PLACEMENT_TAB }, "the surface's answer carries the person's sentence and nothing else");
    const notes = w.since().filter(([, m]) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-note").map(([t, m]) => [t, m.event.text]);
    assert.deepEqual(notes, [[7, `Your message was not sent: ${PLACEMENT_TAB}`]], "the run's step list says the turn was refused, with that same sentence");
    assert.equal(w.modelCalls().length, calls, "the model was sent nothing");
    assert.equal(body, null, "no request body at all");
    assert.equal(w.script.length, 1, "the scripted model reply was never asked for");
    assert.deepEqual(w.toTab.filter(([, m]) => m?.type !== "ML_DEBUG_TO_PAGE").map(([t, m]) => [t, m?.type]), [], "no page was sent anything: only the HUD's own note went to the tab");
    assert.ok(!JSON.stringify(w.toTab).includes(PRIVACY_REFUSAL), "the model's fixed text was not said to the person");
});

test("A: the same turn when the switch holds a DIFFERENT page (control): the turn starts, the run adopts on tab 7 and the model is asked", T, async () => {
    const tabs = vaultTab();
    const w = world({ tabs });
    const run = await w.settled();
    tabs[0].url = OTHER_DOC;
    w.bg.commit(7, { documentId: "doc-7b", url: OTHER_DOC });
    w.bg.setLocal({ privacyMode: pendingOnly("https://unrelated.example/") });
    await flush();
    w.reset();
    const { answer, body } = await w.followUp(run, [pageInfo]);
    assert.equal(answer.refused, undefined, `not refused: ${JSON.stringify(answer)}`);
    assert.equal(w.sentTo(7, "ADOPT_RUN_NOW").length, 1, "the adopt was sent to tab 7");
    assert.ok(body, "the model was asked");
    assert.equal(toolResults(body).at(-1), "PAGE-SECRET", "and the run's page tool reached the page");
});

test("A: with the switch on for ALL tabs the refusal at the turn start is the all-tabs sentence", T, async () => {
    const w = world({ tabs: vaultTab() });
    const run = await w.settled();
    w.bg.setLocal({ privacyMode: { all: true, tabs: [], urls: {}, pending: [] } });
    await flush();
    w.reset();
    const { answer } = await w.followUp(run, [pageInfo]);
    assert.equal(w.sentTo(7, "ADOPT_RUN_NOW").length, 0);
    assert.equal(answer.refused, PLACEMENT_ALL);
});

test("A: the switch covering the run's page while the adopt is IN FLIGHT (after the send, before the answer) refuses the turn: the answer is judged again", T, async () => {
    let w, armed = false;
    const tabs = vaultTab();
    w = world({ tabs, onAdopt: async () => { if (armed) { w.bg.setLocal({ privacyMode: pendingOnly(VAULT) }); await flush(); } return { pageInfo: "" }; } });
    const run = await w.settled();
    tabs[0].url = OTHER_DOC;
    w.bg.commit(7, { documentId: "doc-7b", url: OTHER_DOC });
    w.reset();
    armed = true;
    const calls = w.modelCalls().length;
    const { answer } = await w.followUp(run, [pageInfo]);
    assert.equal(w.sentTo(7, "ADOPT_RUN_NOW").length, 1, "control: the adopt was sent (the switch was off at the send)");
    assert.deepEqual(answer, { data: null, refused: PLACEMENT_TAB }, "and its answer was dropped: the person reads the sentence");
    assert.equal(w.modelCalls().length, calls, "the model was sent nothing");
    assert.equal(w.pageCallsTo(7).length, 0, "no page tool reached the page");
});

// --- B: what a client (the chat page, a hub) receives from session.resume ---

/** One session command over the extension pages' `ml-sessions` port; resolves to the command's result as `fail`/`ok` made it. */
async function command(bg, c, cap) {
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "cmd", id: 1, command: c });
    assert.ok(await until(() => port.messages.some((m) => m.id === 1 && m.type !== "index"), cap), `${c.type} is answered`);
    return port.messages.find((m) => m.id === 1 && m.type !== "index").result;
}
const ofSession = (hash) => ({ runtime: "local", hash });
const SITE_TABS = () => [
    { id: 7, windowId: 3, active: false, url: VAULT, title: "Vault" },
    { id: 8, windowId: 3, active: true, url: OTHER_DOC, title: "Other" },
    { id: 9, windowId: 3, active: false, url: SITE, title: "Site" },
];
/** A kept session settled on tab 7 (its history stored), in a worker whose store is `indexedDB`. */
async function keptRun(opts = {}) {
    const { IDBFactory } = require("fake-indexeddb");
    const indexedDB = new IDBFactory();
    const w = world({ tabs: SITE_TABS(), indexedDB, ...opts });
    const hash = await w.settled("probe", { keep: true });
    await new Promise((r) => setTimeout(r, 300));
    return { w, hash, indexedDB };
}
/** A second worker over the first's storage with its memory gone (an eviction): the saved session is not held by any run. */
async function evicted({ w, hash, indexedDB }, opts = {}) {
    const local = structuredClone(w.bg.localStore);
    for (const k of Object.keys(local)) if (k.startsWith("ml_bgrun_")) delete local[k];
    const next = world({ tabs: [SITE_TABS()[1], SITE_TABS()[2]], indexedDB, local, session: { ...structuredClone(w.bg.sessionStore), privacyModeSession: true }, ...opts });
    const port = next.bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    assert.ok(await until(() => port.messages.some((m) => m.type === "index" && JSON.stringify(m).includes(hash))), "the new worker lists the saved session");
    return next;
}
const heldOn = (w, hash, tab) => w.state().activeRuns.some(([t, ids]) => t === tab && ids.includes(hash));

test("B: session.resume of a SAVED session whose recorded page is held (the saved page stays held), onto an uncovered tab, COMPLETES: tab 8 is adopted, the recorded pages become tab 8's, and the next turn there starts and adopts", T, async () => {
    const first = await keptRun();
    const next = await evicted(first);
    assert.ok(!next.state().bgRuns.includes(first.hash), "control: the new worker holds no run for it");
    next.bg.setLocal({ privacyMode: pendingOnly(VAULT) });
    await flush();
    next.reset();
    const res = await command(next.bg, { type: "session.resume", session: ofSession(first.hash), target: { kind: "tab", tabId: 8 } });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(next.sentTo(8, "ADOPT_RUN_NOW").length, 1, "tab 8 was adopted");
    assert.ok(next.state().bgRuns.includes(first.hash), "the run is held");
    assert.ok(heldOn(next, first.hash, 8), "on tab 8");
    // The saved page is still held by the switch, yet no page recorded for the run is it any more: the run is not covered,
    // so its next turn on tab 8 is not refused at the adopt and its page tool reaches the page.
    next.reset();
    const calls = next.modelCalls().length;
    const turn = await next.followUp(first.hash, [pageInfo], hudOn(8, OTHER_DOC));
    assert.equal(turn.answer.refused, undefined, `the follow-up is not refused: ${JSON.stringify(turn.answer)}`);
    assert.equal(next.sentTo(8, "ADOPT_RUN_NOW").length, 1, "and adopts on tab 8");
    assert.ok(next.modelCalls().length > calls, "the model was asked");
    assert.equal(toolResults(turn.body).at(-1), "PAGE-SECRET", "and its page tool read the page, not the fixed text");
});

/** A saved session (a worker with no run for it) resumed onto tab 8 while the switch is `cover`; returns the answer and the worker. */
async function resumedSavedOnto8(cover, more = {}) {
    const first = await keptRun();
    const next = await evicted(first);
    next.bg.setLocal({ privacyMode: cover });
    await flush();
    next.reset();
    const res = await command(next.bg, { type: "session.resume", session: ofSession(first.hash), target: { kind: "tab", tabId: 8 }, ...more });
    return { res, next, hash: first.hash };
}
const refusedAnswer = { ok: false, error: { code: "forbidden", message: PLACEMENT_TAB } };

test("B: session.resume of a SAVED session onto a tab whose LIVE page is held (its id unlisted), and onto a tab covered BY ID: forbidden with the placement sentence, the run unhydrated, the tab untracked, the model sent nothing", T, async () => {
    for (const [label, cover] of [["live URL held, id unlisted", pendingOnly(OTHER_DOC)], ["covered by id", tabsOnly(8)]]) {
        const { res, next, hash } = await resumedSavedOnto8(cover);
        assert.deepEqual(res, refusedAnswer, label);
        assert.equal(next.sentTo(8, "ADOPT_RUN_NOW").length, 0, `${label}: nothing was adopted on tab 8`);
        // The clean-up of adoptSession's catch: no run hydrated against a tab that never held it.
        assert.ok(!next.state().bgRuns.includes(hash), `${label}: bgRuns does not hold the run`);
        assert.ok(!heldOn(next, hash, 8), `${label}: tab 8 is not tracking it`);
        assert.equal(next.modelCalls().length, 0, `${label}: the model was sent nothing`);
    }
});

test("B: the refusal for a destination covered by its LIVE URL (id unlisted) deep-equals the one for a destination covered by id: no field tells them apart", T, async () => {
    const byUrl = await resumedSavedOnto8(pendingOnly(OTHER_DOC));
    const byId = await resumedSavedOnto8(tabsOnly(8));
    assert.equal(byUrl.res.ok, false, JSON.stringify(byUrl.res));
    assert.deepEqual(byUrl.res, byId.res);
    assert.deepEqual(byUrl.res, refusedAnswer);
});

test("B: a HELD run resumed onto a tab whose live page is held (its id unlisted) is refused with the same sentence, stays held, and the tab does not track it", T, async () => {
    const first = await keptRun();
    const w = first.w;
    w.bg.setLocal({ privacyMode: pendingOnly(OTHER_DOC) });
    await flush();
    w.reset();
    const res = await command(w.bg, { type: "session.resume", session: ofSession(first.hash), target: { kind: "tab", tabId: 8 } });
    // A held run moved by the person's resume is judged by its destination: tab 8's live page is the held one.
    assert.deepEqual(res, { ok: false, error: { code: "forbidden", message: PLACEMENT_TAB } });
    assert.equal(w.sentTo(8, "ADOPT_RUN_NOW").length, 0, "nothing was adopted on tab 8");
    assert.ok(w.state().bgRuns.includes(first.hash), "the run is still held");
    assert.ok(!heldOn(w, first.hash, 8), "tab 8 does not track it (adoptSession's untrackRun)");
});

test("B: a HELD run resumed by the person off a covered page onto an uncovered tab moves (the destination judges it, not the page it leaves)", T, async () => {
    const first = await keptRun();
    const w = first.w;
    w.bg.setLocal({ privacyMode: pendingOnly(VAULT) });
    await flush();
    w.reset();
    const res = await command(w.bg, { type: "session.resume", session: ofSession(first.hash), target: { kind: "tab", tabId: 8 } });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(w.sentTo(8, "ADOPT_RUN_NOW").length, 1, "tab 8 was adopted on");
    assert.ok(heldOn(w, first.hash, 8), "tab 8 holds the run");
});

// --- C: the upgrade: a snapshot the code before #2395 wrote (no `browser` stamp) on a page the switch holds ---

const key = (hash) => `ml_bgrun_${hash}`;
/** A run on tab 7 (VAULT) held mid-turn on its page tool, its snapshot captured; `release()` lets the tool answer. */
async function midTurn() {
    let release;
    const hold = new Promise((res) => { release = res; });
    const w = world({ tabs: vaultTab(), script: [pageInfo], hold });
    const r = await w.bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 5 });
    assert.ok(await until(() => w.pageCallsTo(7).length > 0), "the page tool is out, held");
    assert.ok(await until(() => !!w.bg.localStore[key(r.hash)]), "the run's snapshot is stored");
    return { w, hash: r.hash, snap: structuredClone(w.bg.localStore[key(r.hash)]), release, token: w.bg.sessionStore.ml_browser_token };
}

/** A worker booted over an unstamped snapshot of a run recorded at VAULT, tab 7 open at `tab7`, the switch holding VAULT. */
async function upgraded(tab7 = OTHER_DOC) {
    const m = await midTurn();
    const snap = structuredClone(m.snap);
    assert.equal(snap.p.pageUrl, VAULT, "control: the snapshot records the vault page");
    delete snap.browser;
    const w = world({
        tabs: [{ id: 7, windowId: 3, active: true, url: tab7, title: "Seven" }],
        local: { [key(m.hash)]: snap, privacyMode: pendingOnly(VAULT) },
        session: { ml_sessions_browser_seen: true, ml_browser_token: m.token, privacyModeSession: true },
    });
    assert.ok(await until(() => w.state().bgRuns.includes(m.hash)), "restored");
    assert.deepEqual(w.state().activeRuns, [], "the stale tab id 7 is void: the run is on no tab");
    return { w, hash: m.hash, release: m.release };
}

test("C: UPGRADE: an unstamped snapshot recorded on a page the switch holds: the HUD's follow-up on tab 7, whether tab 7 now shows another page or the held one, reads the no-longer-open sentence, and the model and the page get nothing", T, async () => {
    for (const tab7 of [OTHER_DOC, VAULT]) {
        const u = await upgraded(tab7);
        u.w.reset();
        const calls = u.w.modelCalls().length;
        const { answer } = await u.w.followUp(u.hash, [pageInfo], hudOn(7, tab7));
        assert.deepEqual(answer, { data: null, refused: "The page that started this conversation is no longer open in this tab, so this message was not sent." }, tab7);
        assert.equal(u.w.modelCalls().length, calls, `${tab7}: the model was sent nothing`);
        assert.deepEqual(u.w.since().filter(([, m]) => m?.type !== "ML_DEBUG_TO_PAGE").map(([t, m]) => [t, m?.type]), [], `${tab7}: no page was sent anything`);
        u.release();
    }
});

// --- D: a live move the person starts, off a page the switch holds, onto an uncovered tab ---

/** A run settled on tab 7 whose NEXT turn is held on its first page call on tab 7 until `release()`; returns the world and the turn. */
async function runningOn7({ steps = [pageInfo, pageInfo], tabs = SITE_TABS(), settle = true } = {}) {
    let release, holdNext = false;
    const held = new Promise((res) => { release = res; });
    const w = world({ tabs, onPage: async (t) => { if (t === 7 && holdNext) { holdNext = false; await held; } return undefined; } });
    const run = settle ? await w.settled() : undefined;
    return { w, run, release, arm: () => { holdNext = true; }, steps };
}

test("D: a person's MOVE_RUN of a running turn off a page the switch holds, onto an uncovered tab, applies at the step boundary: tab 8 is adopted and the later page tool reaches it and reads the page, not the fixed text", T, async () => {
    const { w, run, release, arm, steps } = await runningOn7();
    arm();
    w.script.push(...steps);
    w.reset();
    const turn = w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: run, action: "send", text: "go on", surface: "hud" } }, hudOn(7, VAULT));
    assert.ok(await until(() => w.pageCallsTo(7).length === 1), "the turn's first page call is out on tab 7");
    // The switch holds the page the run is on, by URL (tab 7 unlisted), while the call is out.
    w.bg.setLocal({ privacyMode: pendingOnly(VAULT) });
    await flush();
    const queued = await w.bg.send({ type: "MOVE_RUN", payload: { runId: run } }, hudOn(8, OTHER_DOC));
    assert.match(queued.data?.queued ?? "", /when its current step ends/, JSON.stringify(queued));
    release();
    await turn;
    assert.ok(await until(() => w.ended(run)), "the turn ends");
    await flush(10);
    assert.equal(w.sentTo(8, "ADOPT_RUN_NOW").length, 1, "the destination was adopted");
    assert.equal(w.pageCallsTo(8).length, 1, "the later page tool reached tab 8");
    const read = toolResults(w.modelCalls().at(-1).body);
    assert.equal(read.at(-1), "PAGE-SECRET", `the model read the destination's page: ${JSON.stringify(read)}`);
    assert.ok(!read.slice(1).includes(PRIVACY_REFUSAL), "and not the fixed text after the move");
});

test("D: control: a MOVE_RUN ONTO a tab the switch covers is refused with the placement sentence, and nothing is adopted there", T, async () => {
    const { w, run, release, arm, steps } = await runningOn7();
    arm();
    w.script.push(...steps);
    w.reset();
    const turn = w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: run, action: "send", text: "go on", surface: "hud" } }, hudOn(7, VAULT));
    assert.ok(await until(() => w.pageCallsTo(7).length === 1), "the turn's first page call is out on tab 7");
    w.bg.setLocal({ privacyMode: tabsOnly(8) });
    await flush();
    const res = await w.bg.send({ type: "MOVE_RUN", payload: { runId: run } }, hudOn(8, OTHER_DOC));
    assert.deepEqual(res, { error: PLACEMENT_TAB });
    release();
    await turn;
    assert.ok(await until(() => w.ended(run)), "the turn ends");
    await flush(10);
    assert.equal(w.sentTo(8, "ADOPT_RUN_NOW").length, 0, "nothing was adopted on tab 8");
    assert.equal(w.pageCallsTo(8).length, 0, "and no page tool went there");
    assert.equal(w.pageCallsTo(7).length, 2, "the turn went on where it was");
});

// --- E: a live move in a run's FIRST turn (no `bgRuns` entry yet) moves its session row, so the page it left stops covering it ---

/** A FIRST turn on tab 7, held on its first page call there until `release()`; the model's script is `steps`. */
async function firstTurnOn7(steps = [pageInfo, pageInfo]) {
    const r = await runningOn7({ settle: false });
    r.arm();
    r.w.script.push(...steps);
    const started = await r.w.bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 5 });
    r.run = started.hash;
    assert.ok(await until(() => r.w.pageCallsTo(7).length === 1), "the first turn's first page call is out on tab 7");
    assert.ok(!r.w.state().bgRuns.includes(r.run), "control: a first turn has no bgRuns entry");
    return r;
}

test("E: a first-turn live move off a page covered while the turn ran, onto an uncovered tab: the run is not covered after it, its next page tool on tab 8 works, and the person's next message is adopted there", T, async () => {
    const r = await firstTurnOn7();
    const w = r.w;
    w.bg.setLocal({ privacyMode: pendingOnly(VAULT) });
    await flush();
    const queued = await w.bg.send({ type: "MOVE_RUN", payload: { runId: r.run } }, hudOn(8, OTHER_DOC));
    assert.match(queued.data?.queued ?? "", /when its current step ends/, JSON.stringify(queued));
    r.release();
    assert.ok(await until(() => w.ended(r.run)), "the first turn ends");
    await flush(10);
    assert.equal(w.sentTo(8, "ADOPT_RUN_NOW").length, 1, "tab 8 was adopted");
    assert.equal(w.pageCallsTo(8).length, 1, "the run's next page tool reached tab 8");
    const read = toolResults(w.modelCalls().at(-1).body);
    assert.equal(read.at(-1), "PAGE-SECRET", `the model read the destination's page, not the fixed text: ${JSON.stringify(read)}`);
    // The row names tab 8's page now, so the held page no longer covers the run: the next turn is not refused at the adopt.
    w.reset();
    const next = await w.followUp(r.run, [pageInfo], hudOn(8, OTHER_DOC));
    assert.equal(next.answer.refused, undefined, `the follow-up on tab 8 is not refused: ${JSON.stringify(next.answer)}`);
    assert.equal(w.sentTo(8, "ADOPT_RUN_NOW").length, 1, "and adopts there");
    assert.equal(toolResults(next.body).at(-1), "PAGE-SECRET");
});

test("E: a first-turn live move ONTO a covered tab stays refused: the placement sentence, nothing adopted, the turn goes on on tab 7", T, async () => {
    const r = await firstTurnOn7();
    const w = r.w;
    w.bg.setLocal({ privacyMode: tabsOnly(8) });
    await flush();
    const res = await w.bg.send({ type: "MOVE_RUN", payload: { runId: r.run } }, hudOn(8, OTHER_DOC));
    assert.deepEqual(res, { error: PLACEMENT_TAB });
    r.release();
    assert.ok(await until(() => w.ended(r.run)), "the first turn ends");
    await flush(10);
    assert.equal(w.sentTo(8, "ADOPT_RUN_NOW").length, 0, "nothing was adopted on tab 8");
    assert.equal(w.pageCallsTo(8).length, 0, "no page tool went there");
});

// --- F: a navigate from a run with NO tab whose recorded page the switch holds (docs/spec/PRIVACY_MODE.md, condition 10) ---

/** A policy allowing a read of `host`, which also answers a navigate to it with no card (tests/redteam-no-tab-nav.test.mjs). */
const allow = (host) => ({ id: `allow-${host}`, scope: "global", consumer: "fetch", effect: "allow", source: `(c) => c.host === ${JSON.stringify(host)}`, label: `allow ${host}`, origin: "person", created: 1760000000000 });
const navNote = (reason) => `[the tab your navigate opened could not take this run (${reason}); the run still has no tab, and its page tools still need one]`;

/**
 * A kept run settled on tab 7 (VAULT) whose tab then closed, so it is held with no tab and its row keeps the page. The chat
 * page's port is subscribed to it. `cover` is the switch to set once the tab is closed.
 */
async function noTabAtVault({ policies = [], cover = pendingOnly(VAULT), onTabsGet, onAdopt, decide } = {}) {
    const { IDBFactory } = require("fake-indexeddb");
    const tabs = [{ id: 7, windowId: 3, active: true, url: VAULT, title: "Vault" }, { id: 8, windowId: 3, active: false, url: OTHER_DOC, title: "Other" }];
    const w = world({ tabs, indexedDB: new IDBFactory(), openCreated: true, decide, ...(onAdopt ? { onAdopt: (t, m) => onAdopt(t, m, w) } : {}), local: policies.length ? { ml_policies_global: policies } : {}, ...(onTabsGet ? { onTabsGet: (id, a) => onTabsGet(id, a, w) } : {}) });
    const hash = await w.settled("probe", { keep: true });
    tabs.splice(0, 1);
    w.bg.closeTab(7);
    const port = w.bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    const row = () => {
        const map = new Map();
        for (const m of port.messages) {
            if (m.type !== "index") continue;
            const u = m.update;
            if (u.type === "snapshot") { map.clear(); for (const x of u.sessions) map.set(x.id.hash, x); }
            else if (u.type === "upsert") map.set(u.session.id.hash, u.session);
        }
        return map.get(hash);
    };
    assert.ok(await until(() => row()?.background?.noTab === true), "the run is held with no tab");
    if (cover) { w.bg.setLocal({ privacyMode: cover }); await flush(); }
    port.send({ type: "events", sub: 1, hash });
    return { w, hash, port, row, tabs };
}
/** Sends the person's message as the chat page does and answers a navigate's card with `decision` until the turn ends. */
async function turnWithCards(r, text, decision = "approve", id = 40) {
    r.port.send({ type: "cmd", id, command: { type: "session.send", session: ofSession(r.hash), text } });
    assert.ok(await until(() => r.port.messages.some((m) => m.type === "result" && m.id === id)), "the send is answered");
    const sent = r.port.messages.find((m) => m.type === "result" && m.id === id).result;
    assert.equal(sent.ok, true, JSON.stringify(sent));
    const answered = new Set();
    const events = () => r.port.messages.filter((m) => m.type === "stream" && m.message?.type === "event").map((m) => m.message.event);
    for (let i = 0; i < 6000; i++) {
        for (const e of events()) {
            if (!e?.awaitingApproval || e.tool !== "navigate" || answered.has(e.seq)) continue;
            answered.add(e.seq);
            r.port.send({ type: "cmd", id: 500 + answered.size, command: { type: "approval.answer", session: ofSession(r.hash), seq: e.seq, decision } });
        }
        if (!r.w.state().controllers.includes(r.hash) && i > 5) break;
        await tick();
    }
    assert.ok(r.w.ended(r.hash), "the turn ends");
    await flush(10);
    return { cards: answered.size };
}

test("F: a navigate from no tab whose recorded page is held: the model reads the fixed text, no tab is opened, nothing is queued, the run still has no tab", T, async () => {
    const r = await noTabAtVault();
    r.w.reset();
    r.w.script.push(nav(NEWS), pageInfo);
    await turnWithCards(r, "open the news");
    assert.equal(r.w.bg.tabsCreated.length, 0, "chrome.tabs.create was not called");
    const read = toolResults(r.w.modelCalls().at(-1).body);
    assert.equal(read[0], PRIVACY_REFUSAL, `the model read: ${JSON.stringify(read)}`);
    assert.equal(r.w.sentTo(4243, "ADOPT_RUN_NOW").length, 0, "no tab was adopted");
    assert.deepEqual(r.w.since().filter(([, m]) => m?.type === "ADOPT_RUN_NOW"), [], "no adopt went anywhere at the next boundary");
    assert.equal(r.row().background?.noTab, true, "the run still has no tab");
    assert.ok(!JSON.stringify(r.w.modelCalls().at(-1).body).includes("your navigate opened"), "no move note: nothing was queued");
});

test("F: the same with a policy that grants the navigate (no card): the same refusal, nothing opened, nothing queued", T, async () => {
    const r = await noTabAtVault({ policies: [allow("news.example")] });
    r.w.reset();
    r.w.script.push(nav(NEWS));
    const { cards } = await turnWithCards(r, "open the news");
    assert.equal(cards, 0, "control: the policy answered, no card was shown");
    assert.equal(r.w.bg.tabsCreated.length, 0, "chrome.tabs.create was not called");
    assert.equal(toolResults(r.w.modelCalls().at(-1).body)[0], PRIVACY_REFUSAL);
    assert.deepEqual(r.w.since().filter(([, m]) => m?.type === "ADOPT_RUN_NOW"), []);
    assert.equal(r.row().background?.noTab, true);
});

test("F: control: with the switch holding another page, the navigate opens the tab and the run moves onto it", T, async () => {
    const r = await noTabAtVault({ cover: pendingOnly(OTHER_DOC) });
    r.w.reset();
    r.w.script.push(nav(NEWS));
    const { cards } = await turnWithCards(r, "open the news");
    assert.equal(cards, 1, "the navigate's card was shown and approved");
    assert.deepEqual(r.w.bg.tabsCreated.map((t) => t.url), [NEWS], "the tab was opened");
    assert.equal(r.w.sentTo(4243, "ADOPT_RUN_NOW").length, 1, "the run moved onto it");
    assert.notEqual(toolResults(r.w.modelCalls()[1].body)[0], PRIVACY_REFUSAL);
});

test("F: covered AFTER the navigate queued its move and before the step boundary: the move is dropped with the no-adopt note, nothing is adopted, the run still has no tab", T, async () => {
    // The switch turns while the opened tab's load is awaited: after the navigate's own check, before the boundary.
    let armed = false;
    const r = await noTabAtVault({ cover: null, onTabsGet: async (id, _a, w) => { if (armed && id === 4243) { armed = false; w.bg.setLocal({ privacyMode: pendingOnly(VAULT) }); await flush(); } } });
    r.w.reset();
    armed = true;
    r.w.script.push(nav(NEWS));
    await turnWithCards(r, "open the news");
    assert.equal(r.w.bg.tabsCreated.length, 1, "control: the navigate itself ran (the switch was off at its check)");
    assert.equal(armed, false, "control: the switch turned while the tab loaded");
    assert.equal(r.w.sentTo(4243, "ADOPT_RUN_NOW").length, 0, "the opened tab was never adopted");
    const system = (r.w.modelCalls().at(-1).body.messages ?? []).filter((m) => m.role === "system").map((m) => String(m.content));
    assert.ok(system.includes(navNote("no-adopt")), `the model read the no-adopt note: ${JSON.stringify(system)}`);
    assert.equal(r.row().background?.noTab, true, "the run still has no tab");
    assert.equal(r.w.pageCallsTo(4243).length, 0, "no page tool reached the opened tab");
});

// --- G: no message field picks the judge or makes a move a navigate (condition 11) ---
// MOVE_RUN reads `runId` and the sender's tab (src/background.ts), `bringHere` takes (hash, tabId), `queueLiveMove` queues
// `{ tab }` only; `nav` is set by `queueNavMove` from the worker's own navigate, and `judge` by the worker's callers.

/** Everything observable of a person's live move off a held page, with `extra` fields added to the MOVE_RUN payload. */
async function liveMoveWith(extra) {
    const { w, run, release, arm, steps } = await runningOn7();
    arm();
    w.script.push(...steps);
    w.reset();
    const turn = w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: run, action: "send", text: "go on", surface: "hud" } }, hudOn(7, VAULT));
    assert.ok(await until(() => w.pageCallsTo(7).length === 1), "the turn's first page call is out on tab 7");
    w.bg.setLocal({ privacyMode: pendingOnly(VAULT) });
    await flush();
    const answer = await w.bg.send({ type: "MOVE_RUN", payload: { runId: run, ...extra } }, hudOn(8, OTHER_DOC));
    release();
    await turn;
    assert.ok(await until(() => w.ended(run)), "the turn ends");
    await flush(10);
    const log = (await w.bg.context.__mlRunLog.all()).filter((e) => e.run === run && e.subsystem === "tab").map((e) => ({ kind: e.kind, reason: e.reason, detail: e.detail }));
    const system = (w.modelCalls().at(-1).body.messages ?? []).filter((m) => m.role === "system").map((m) => String(m.content));
    return { answer, log, adopts8: w.sentTo(8, "ADOPT_RUN_NOW").length, calls8: w.pageCallsTo(8).length, results: toolResults(w.modelCalls().at(-1).body), moved: system.filter((t) => /moved this run/.test(t)).length, navigated: system.filter((t) => /navigate opened|your navigate/.test(t)).length };
}

test("G: MOVE_RUN with extra fields (nav, judge) during a running turn queues a move with no nav, and everything observable is as without them", T, async () => {
    const plain = await liveMoveWith({});
    const extra = await liveMoveWith({ nav: { named: NEWS }, judge: "run", reason: "navigate", named: NEWS });
    assert.equal(plain.adopts8, 1, "control: the plain move applies off the covered page");
    assert.deepEqual(extra, plain);
    assert.ok(!plain.log.some((e) => e.reason === "navigate" || e.detail?.navigate), `no record names a navigate: ${JSON.stringify(plain.log)}`);
    assert.equal(extra.moved, 1, "the model was told of the person's move, not of its own navigate");
    assert.equal(extra.navigated, 0);
    assert.equal(extra.results.at(-1), "PAGE-SECRET", "and the destination's page was read: the run's pages did not judge the move");
});

test("G: session.resume with extra fields (nav, judge) is the same resume: a held run off a covered page onto an uncovered tab moves, and one onto a covered page is refused as without them", T, async () => {
    const extra = { nav: { named: NEWS }, judge: "run" };
    const moves = async (more) => {
        const first = await keptRun();
        first.w.bg.setLocal({ privacyMode: pendingOnly(VAULT) });
        await flush();
        first.w.reset();
        const res = await command(first.w.bg, { type: "session.resume", session: ofSession(first.hash), target: { kind: "tab", tabId: 8 }, ...more });
        return { res: res.ok ? { ok: true, keys: Object.keys(res.data ?? {}) } : res, adopts: first.w.sentTo(8, "ADOPT_RUN_NOW").length, held: heldOn(first.w, first.hash, 8) };
    };
    const refuses = async (more) => {
        const first = await keptRun();
        first.w.bg.setLocal({ privacyMode: pendingOnly(OTHER_DOC) });
        await flush();
        first.w.reset();
        const res = await command(first.w.bg, { type: "session.resume", session: ofSession(first.hash), target: { kind: "tab", tabId: 8 }, ...more });
        return { res: res.ok ? { ok: true, keys: Object.keys(res.data ?? {}) } : res, adopts: first.w.sentTo(8, "ADOPT_RUN_NOW").length, held: heldOn(first.w, first.hash, 8) };
    };
    const plainMove = await moves({});
    assert.equal(plainMove.res.ok, true, JSON.stringify(plainMove));
    assert.deepEqual(await moves(extra), plainMove);
    const plainRefused = await refuses({});
    assert.deepEqual(plainRefused.res, { ok: false, error: { code: "forbidden", message: PLACEMENT_TAB } });
    assert.deepEqual(await refuses(extra), plainRefused);
});

/** Every tab the browser opens from here on has gone to `landed` by the time it is ready. Answers its id once opened. */
function opensAt(w, tabs, landed) {
    const { tabs: tabsApi, scripting, webNavigation } = w.bg.context.chrome, create = tabsApi.create;
    let opened;
    tabsApi.create = async (props) => {
        const t = await create(props); opened = t.id;
        tabs.find((x) => x.id === opened).url = landed;
        w.bg.commit(opened, { documentId: "doc-opened", url: landed });
        return t;
    };
    scripting.executeScript = async () => [{ frameId: 0, result: true }];
    webNavigation.onErrorOccurred ??= { addListener: () => {}, removeListener: () => {} };
    return () => opened;
}
/**
 * A held run whose navigate to NEWS (a policy answers it, no card) opened a tab that landed on LANDED. `steps` follow the
 * navigate in the same turn, `lead` calls come before it; an arrival's ask is answered `answer`; `r.to(url)` sends the tab on, its page taking the run's tools again.
 */
const LANDED = "https://landed.example/a", LANDED_B = "https://landed.example/b";
async function navLanded({ policies = [], steps = [], lead = [], back, answer = "deny", onAdopt } = {}) {
    let r;
    r = await noTabAtVault({ cover: null, decide: false, ...(onAdopt ? { onAdopt: (t) => onAdopt(t, r) } : {}), policies: [allow("news.example"), ...policies] });
    r.to = (url) => {
        const documentId = `doc-${url}`;
        r.tabs.find((x) => x.id === 4243).url = url;
        r.w.bg.commit(4243, { documentId, url });
        void r.w.bg.send({ type: "RUN_READOPTED", payload: { runId: r.hash, pageInfo: "" } }, { ...shellOn(4243, url), documentId });
    };
    opensAt(r.w, r.tabs, LANDED);
    // What is injected into the opened tab by file: the wait for it to load only runs a probe.
    r.scripts = [];
    r.w.bg.context.chrome.scripting.executeScript = async (i) => { if (i.files) r.scripts.push(i.files); return [{ frameId: 0, result: true }]; };
    if (back) r.w.bg.context.chrome.tabs.goBack = async () => { r.to(back); };
    r.asked = [];
    const post = r.port.messages.push.bind(r.port.messages);
    r.port.messages.push = (...ms) => {
        for (const m of ms) for (const a of m.message?.event?.asks ?? []) {
            if (a.state !== "pending" || r.asked.some((x) => x.id === a.id)) continue;
            r.asked.push(a);
            if (a.kind === "arrival") r.port.send({ type: "cmd", id: 600 + r.asked.length, command: { type: "approval.answer", session: ofSession(r.hash), seq: m.message.event.seq, ask: a.id, decision: answer } });
        }
        return post(...ms);
    };
    r.w.reset();
    r.w.script.push(...lead, nav(NEWS), ...steps.map((s) => s(r)));
    r.cards = (await turnWithCards(r, "open the news", "deny")).cards;
    return r;
}
test("F: a navigate from no tab that lands on another origin no policy names: the run is placed there, and the landed origin is not granted to the turn", T, async () => {
    // The tab goes on to a third site by itself, so a navigate to the landed origin is no longer one to the page's own.
    const r = await navLanded({ steps: [(r) => ({ ...nav(LANDED_B), before: async () => { r.to(OTHER_DOC); await flush(); } })] });
    assert.deepEqual(r.w.bg.tabsCreated.map((t) => t.url), [NEWS]);
    assert.ok(r.w.sentTo(4243, "ADOPT_RUN_NOW").length > 0, "the run moved onto the opened tab");
    assert.equal(r.row().background?.noTab ?? false, false);
    assert.equal(r.cards, 1, "a navigate to the landed origin asks");
});
test("F: after such a navigate the page it landed on is the run's page, so its next turn goes back there with no card", T, async () => {
    // Accepted: the run can reach that page again through the address it was allowed, and a read of it from elsewhere still asks.
    const r = await navLanded();
    assert.equal(r.cards, 0, "control: the navigate itself had no card");
    r.to(OTHER_DOC); await flush();
    assert.equal(await cardsFor(r.w, r.hash, LANDED_B, hudOn(4243, OTHER_DOC)), 0);
});
for (const [name, effect, answer, after, cards] of [
    ["a policy denies", "deny", "deny", false, 1],
    ["a policy denies, the move made after the turn", "deny", "deny", true, 1],
    ["the person declines on its card", "ask", "deny", false, 1],
    ["a policy asks about, the move made after the turn and no one asked yet", "ask", "deny", true, 1],
    ["the person approves on its card (control)", "ask", "approve", false, 0],
]) test(`F: a landed page ${name}: a later turn's navigate to its origin from another page ${cards ? "asks" : "does not ask"}`, T, async () => {
    // The policy is about the landed page alone, so what answers a navigate elsewhere on that origin is only what the run holds.
    const policy = { id: `p-${effect}-landed`, scope: "global", consumer: "fetch", effect, source: `(c) => c.url === ${JSON.stringify(LANDED)}`, label: "The landed page", origin: "person", created: 1760000000000 };
    // `after`: the navigate is the last step of the turn's budget (5), so the move finds no step to be made before.
    const r = await navLanded({ policies: [policy], answer, back: OTHER_DOC, ...(after ? { lead: Array(4).fill({ name: "scroll", args: {} }) } : { steps: [() => ({ name: "scroll", args: {} })] }) });
    assert.ok(await until(async () => (await r.w.bg.context.__mlRunLog.all()).some((e) => e.run === r.hash && e.kind === "moved")), "the run was placed on the opened tab");
    const moved = (await r.w.bg.context.__mlRunLog.all()).find((e) => e.run === r.hash && e.kind === "moved");
    assert.equal(!moved.detail?.live, after, "control: which of the two moves this row is about");
    if (!after) assert.deepEqual([...new Set(r.asked.map((a) => a.kind))], [effect === "deny" ? "arrival-denied" : "arrival"], "control: the landed page was judged");
    if (r.tabs.find((x) => x.id === 4243).url !== OTHER_DOC) r.to(OTHER_DOC);
    await flush();
    assert.equal(await cardsFor(r.w, r.hash, LANDED_B, hudOn(4243, OTHER_DOC)), cards);
});

// --- the adopt's retry after the content scripts were restored (adoptOnTab's second catch) ---

test("A: the first adopt send finds no receiver, the content scripts are restored, and the RETRY is refused by privacy mode: the person reads the placement sentence, not a silent no-answer", T, async () => {
    let w, armed = false;
    const tabs = vaultTab();
    // The first send fails as Chrome fails a tab whose content script is gone; the switch turns while it fails.
    w = world({ tabs, onAdopt: async () => { if (!armed) return { pageInfo: "" }; armed = false; w.bg.setLocal({ privacyMode: pendingOnly(VAULT) }); await flush(); throw new Error("Could not establish connection. Receiving end does not exist."); } });
    // The re-injected page's half comes up at once (the harness's probe of `window.ml` otherwise answers nothing).
    const inject = w.bg.context.chrome.scripting.executeScript;
    w.bg.context.chrome.scripting.executeScript = async (injection) => (injection.world === "MAIN" && injection.func ? [{ frameId: 0, result: true }] : inject(injection));
    const run = await w.settled();
    tabs[0].url = OTHER_DOC;
    w.bg.commit(7, { documentId: "doc-7b", url: OTHER_DOC });
    w.reset();
    armed = true;
    const calls = w.modelCalls().length;
    const { answer } = await w.followUp(run, [pageInfo]);
    assert.equal(armed, false, "control: the first send was made and failed with no receiver");
    assert.equal(w.sentTo(7, "ADOPT_RUN_NOW").length, 1, "control: only that first send went out; the retry never did");
    assert.deepEqual(answer, { data: null, refused: PLACEMENT_TAB }, "the person reads the placement sentence");
    assert.equal(w.modelCalls().length, calls, "the model was sent nothing");
});

test("F: covered after the navigate queued its move, the tab LANDED on a page a policy denies (the arrival holds the adopt): the move is still dropped with the no-adopt note, nothing is placed, the run still has no tab", T, async () => {
    // The arrival judge holds the run unadopted on the landed page, so no adopt is sent for `adoptOnTab` to judge: the move's own
    // check of the run (`runCovered`, applyLiveMove) is the only thing that stops the run being placed on the opened tab.
    const deny = { id: "p-deny-other", scope: "global", consumer: "fetch", effect: "deny", source: "(c) => c.host === \"other.example\"", label: "Not other.example", origin: "person", created: 1760000000000 };
    let armed = false;
    const r = await noTabAtVault({ cover: null, policies: [allow("news.example"), deny], onTabsGet: async (id, answer, w) => {
        if (id !== 4243) return;
        answer.url = OTHER_DOC; answer.title = "other.example";
        if (armed) { armed = false; w.bg.setLocal({ privacyMode: pendingOnly(VAULT) }); await flush(); }
    } });
    r.w.reset();
    armed = true;
    r.w.script.push(nav(NEWS));
    await turnWithCards(r, "open the news");
    assert.equal(r.w.bg.tabsCreated.length, 1, "control: the navigate ran (the switch was off at its check)");
    assert.equal(armed, false, "control: the switch turned while the tab loaded");
    assert.equal(r.w.sentTo(4243, "ADOPT_RUN_NOW").length, 0, "the opened tab was never adopted");
    const system = (r.w.modelCalls().at(-1).body.messages ?? []).filter((m) => m.role === "system").map((m) => String(m.content));
    assert.ok(system.includes(navNote("no-adopt")), `the model read the no-adopt note: ${JSON.stringify(system)}`);
    assert.equal(r.row().background?.noTab, true, "the run still has no tab");
    assert.equal(r.w.pageCallsTo(4243).length, 0, "no page tool reached the opened tab");
    const log = (await r.w.bg.context.__mlRunLog.all()).filter((e) => e.run === r.hash && e.subsystem === "tab");
    assert.ok(!log.some((e) => e.kind === "moved"), `no move was recorded: ${JSON.stringify(log.map((e) => e.kind))}`);
    assert.ok(log.some((e) => e.kind === "move-dropped" && e.reason === "no-adopt"), "the drop is logged");
});

test("F: covered while the opened tab's adopt is IN FLIGHT (after the move's own check, before the answer): the answer is judged by the run, the move is dropped with the no-adopt note, the run still has no tab", T, async () => {
    // The switch turns after the move's pre-check passed and the adopt was sent, so only the adopt's judgement of the run on the
    // answer (`nav ? "run" : "destination"`) stops the run being placed: the opened tab itself is uncovered.
    let armed = false;
    const r = await noTabAtVault({ cover: null, onAdopt: async (t, _m, w) => { if (t === 4243 && armed) { armed = false; w.bg.setLocal({ privacyMode: pendingOnly(VAULT) }); await flush(); } return { pageInfo: "" }; } });
    r.w.reset();
    armed = true;
    r.w.script.push(nav(NEWS));
    await turnWithCards(r, "open the news");
    assert.equal(r.w.bg.tabsCreated.length, 1, "control: the navigate ran");
    assert.equal(r.w.sentTo(4243, "ADOPT_RUN_NOW").length, 1, "control: the adopt was sent (the switch was off at the send)");
    assert.equal(armed, false, "control: the switch turned while the adopt was out");
    const system = (r.w.modelCalls().at(-1).body.messages ?? []).filter((m) => m.role === "system").map((m) => String(m.content));
    assert.ok(system.includes(navNote("no-adopt")), `the model read the no-adopt note: ${JSON.stringify(system)}`);
    assert.equal(r.row().background?.noTab, true, "the run still has no tab");
    assert.equal(r.w.pageCallsTo(4243).length, 0, "no page tool reached the opened tab");
    const log = (await r.w.bg.context.__mlRunLog.all()).filter((e) => e.run === r.hash && e.subsystem === "tab");
    assert.ok(!log.some((e) => e.kind === "moved"), `no move was recorded: ${JSON.stringify(log.map((e) => e.kind))}`);
});

test("G: session.resume of a SAVED session with extra fields (nav, judge) is the same resume: it completes onto an uncovered tab and is refused onto a covered one, as without them", T, async () => {
    const extra = { nav: { named: NEWS }, judge: "run" };
    const shape = async (cover, more) => { const r = await resumedSavedOnto8(cover, more); return { res: r.res.ok ? { ok: true, keys: Object.keys(r.res.data ?? {}) } : r.res, adopts: r.next.sentTo(8, "ADOPT_RUN_NOW").length, held: heldOn(r.next, r.hash, 8) }; };
    const plainMove = await shape(pendingOnly(VAULT), {});
    assert.equal(plainMove.res.ok, true, JSON.stringify(plainMove));
    assert.deepEqual(await shape(pendingOnly(VAULT), extra), plainMove);
    const plainRefused = await shape(pendingOnly(OTHER_DOC), {});
    assert.deepEqual(plainRefused.res, refusedAnswer);
    assert.deepEqual(await shape(pendingOnly(OTHER_DOC), extra), plainRefused);
});

// --- H: a navigate's live move whose landed page a policy ASKS about, under a switch that covers the run ---

test("H: covered after the navigate queued its move, the tab LANDED on a page a policy asks about: the move is dropped with the no-adopt note, the person is never asked about the landed page, nothing is placed or adopted, the run still has no tab", T, async () => {
    // The arrival judge would hold the run on the landed page until the person answers its ask, so no adopt is sent for
    // `adoptOnTab` to judge: the move's own check of the run (`runCovered`, applyLiveMove) is what stops the person being
    // asked about a page for a run the switch covers, and the run being placed there. Row 22 is the deny shape of this.
    const ask = { id: "p-ask-other", scope: "global", consumer: "fetch", effect: "ask", source: "(c) => c.host === \"other.example\"", label: "Check with me on other.example", origin: "person", created: 1760000000000 };
    let armed = false;
    const r = await noTabAtVault({ cover: null, policies: [allow("news.example"), ask], onTabsGet: async (id, answer, w) => {
        if (id !== 4243) return;
        answer.url = OTHER_DOC; answer.title = "other.example";
        if (armed) { armed = false; w.bg.setLocal({ privacyMode: pendingOnly(VAULT) }); await flush(); }
    } });
    r.w.reset();
    armed = true;
    // An ungated tool after the navigate, so a held run would meet the arrival's ask (tests/redteam-no-tab-nav.test.mjs).
    r.w.script.push(nav(NEWS), { name: "scroll", args: {} });
    r.port.send({ type: "cmd", id: 40, command: { type: "session.send", session: ofSession(r.hash), text: "open the news" } });
    assert.ok(await until(() => r.port.messages.some((m) => m.type === "result" && m.id === 40)), "the send is answered");
    const events = () => r.port.messages.filter((m) => m.type === "stream" && m.message?.type === "event").map((m) => m.message.event);
    const asked = [];
    // An arrival ask, were one raised, is answered so the turn still ends and the assertions below say what went wrong.
    for (let i = 0; i < 6000; i++) {
        for (const e of events()) for (const a of e?.asks ?? []) {
            if (a.kind !== "arrival" || asked.some((x) => x.id === a.id)) continue;
            asked.push(a);
            r.port.send({ type: "cmd", id: 600 + asked.length, command: { type: "approval.answer", session: ofSession(r.hash), seq: e.seq, ask: a.id, decision: "approve" } });
        }
        if (!r.w.state().controllers.includes(r.hash) && i > 5) break;
        await tick();
    }
    assert.ok(r.w.ended(r.hash), "the turn ends");
    await flush(10);
    assert.equal(r.w.bg.tabsCreated.length, 1, "control: the navigate ran (the switch was off at its check)");
    assert.equal(armed, false, "control: the switch turned while the tab loaded");
    assert.deepEqual(asked, [], "the person was not asked about the landed page for a run the switch covers");
    assert.equal(r.w.sentTo(4243, "ADOPT_RUN_NOW").length, 0, "the opened tab was never adopted");
    assert.equal(r.w.pageCallsTo(4243).length, 0, "no call of the run's reached the opened tab");
    const system = (r.w.modelCalls().at(-1).body.messages ?? []).filter((m) => m.role === "system").map((m) => String(m.content));
    assert.ok(system.includes(navNote("no-adopt")), `the model read the no-adopt note: ${JSON.stringify(system)}`);
    assert.equal(r.row().background?.noTab, true, "the run still has no tab");
    const log = (await r.w.bg.context.__mlRunLog.all()).filter((e) => e.run === r.hash && e.subsystem === "tab");
    assert.ok(!log.some((e) => e.kind === "moved"), `no move was recorded: ${JSON.stringify(log.map((e) => e.kind))}`);
    assert.ok(log.some((e) => e.kind === "move-dropped" && e.reason === "no-adopt"), "the drop is logged");
});

// --- S: a session goes only to the site its person asked for it on ---
// The site is the sender's tab URL, read by the worker as the message arrives. Whichever path a move takes, one whose tab
// shows another site by then writes nothing of the run: no grant, no stored page, no tab. A grant is read by what the run's
// next turn does: a navigate to an origin it holds needs no card.

const THIRD = "https://third.example/x", MOVE_OTHER_SITE = "The tab went to another site before the session arrived, so the session was not moved. Bring it here again if you want it on this site.";
const bring8 = (w, run) => w.bg.send({ type: "MOVE_RUN", payload: { runId: run } }, hudOn(8, OTHER_DOC));
/** Tab 8 loads a page of another site. */
const goThird = (w, tabs) => { tabs.find((t) => t.id === 8).url = THIRD; w.bg.commit(8, { documentId: "doc-8c", url: THIRD }); };
const dropsOf = async (w, run) => (await w.bg.context.__mlRunLog.all()).filter((e) => e.run === run && e.kind === "move-dropped").map((e) => [e.reason, e.detail?.to]);
/** The navigate cards the run's next turn draws when the model asks to go to `url`: read once the card is up or the page is
 *  told to go there, and the turn is stopped then (no page of the fake browser loads). */
async function cardsFor(w, run, url, from = hudOn(7, VAULT)) {
    w.reset();
    const cards = () => w.since().filter(([, m]) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.awaitingApproval && m.event.tool === "navigate").length;
    const sent = () => w.pageCallsTo(from.tab.id).some(([, m]) => m.payload.name === "navigate" && m.payload.args?.url === url);
    w.script.push(nav(url));
    void w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: run, action: "send", text: "go on", surface: "hud" } }, from);
    assert.ok(await until(() => cards() || sent()), "the navigate is asked about or made");
    const n = cards();
    void w.bg.send({ type: "CANCEL_RUN", payload: { runId: run } }, from);
    await flush(10);
    return n;
}
/** The run's row, as the chat page lists it. */
async function rowOf(w, hash) {
    const port = w.bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    assert.ok(await until(() => port.messages.some((m) => m.type === "index" && JSON.stringify(m).includes(hash))));
    return JSON.stringify(port.messages.filter((m) => m.type === "index").at(-1));
}

for (const away of [false, true]) {
    test(`S: a settled session brought to a tab ${away ? "that shows another site by then is refused and stays as it was" : "still on that site moves there (control)"}`, T, async () => {
        const tabs = SITE_TABS(), w = world({ tabs }), run = await w.settled();
        // Stands for a message in flight as the tab navigates: the sender carries the URL it was sent from.
        if (away) { goThird(w, tabs); await flush(); }
        const answer = await bring8(w, run);
        assert.deepEqual(answer, away ? { error: MOVE_OTHER_SITE } : { data: true });
        assert.deepEqual(await dropsOf(w, run), away ? [["other-site", 8]] : []);
        assert.ok(!(await rowOf(w, run)).includes("third.example"), "the row names the other site");
        assert.equal(await cardsFor(w, run, away ? "https://third.example/y" : "https://other.example/y", away ? undefined : hudOn(8, OTHER_DOC)), away ? 1 : 0, "a navigate asks only where the run holds no grant");
    });
    test(`S: a move queued on a running turn, its tab ${away ? "gone to another site before the step ends, is dropped and the person told" : "unchanged, is made at the step's end (control)"}`, T, async () => {
        const tabs = SITE_TABS(), { w, run, release, arm, steps } = await runningOn7({ tabs });
        arm(); w.script.push(...steps); w.reset();
        const turn = w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: run, action: "send", text: "go on", surface: "hud" } }, hudOn(7, VAULT));
        assert.ok(await until(() => w.pageCallsTo(7).length === 1), "the turn's first page call is out on tab 7");
        assert.ok((await bring8(w, run)).data?.queued, "queued");
        if (away) { goThird(w, tabs); await flush(); }
        release(); await turn;
        assert.ok(await until(() => w.ended(run))); await flush(10);
        const told = w.since().filter(([, m]) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-note" && /was not moved/.test(m.event.text)).map(([t]) => t);
        assert.deepEqual([w.sentTo(8, "ADOPT_RUN_NOW").length, w.pageCallsTo(8).length, told, await dropsOf(w, run)], away ? [0, 0, [7], [["other-site", 8]]] : [1, 1, [], []]);
        assert.equal(await cardsFor(w, run, away ? "https://third.example/y" : "https://other.example/y", away ? undefined : hudOn(8, OTHER_DOC)), away ? 1 : 0);
    });
    test(`S: a saved session brought to a tab ${away ? "that shows another site by then is refused, and nothing of that site is kept for its next turn" : "still on that site is resumed there (control)"}`, T, async () => {
        const first = await keptRun(), tabs = SITE_TABS().slice(1), next = await evicted(first, { tabs });
        // Stands for a message in flight, as above.
        if (away) { goThird(next, tabs); await flush(); }
        next.reset();
        const answer = await bring8(next, first.hash);
        assert.deepEqual(answer, away ? { error: MOVE_OTHER_SITE } : { data: true });
        assert.equal(next.sentTo(8, "ADOPT_RUN_NOW").length, away ? 0 : 1, "the page is sent the run's tools only when the move is made");
        assert.equal(next.state().bgRuns.includes(first.hash), !away);
        if (away) {
            assert.ok(!(await rowOf(next, first.hash)).includes("third.example"));
            const res = await command(next.bg, { type: "session.resume", session: ofSession(first.hash), target: { kind: "tab", tabId: 9 } });
            assert.equal(res.ok, true, JSON.stringify(res));
        }
        assert.equal(await cardsFor(next, first.hash, away ? "https://third.example/y" : "https://other.example/y", away ? hudOn(9, SITE) : hudOn(8, OTHER_DOC)), away ? 1 : 0);
    });
}
for (const how of ["queued", "saved"]) test(`S: a tab that leaves the site while it is taking the run's tools (${how}) keeps nothing of the run`, T, async () => {
    const tabs = how === "queued" ? SITE_TABS() : SITE_TABS().slice(1);
    let w, run;
    const onAdopt = async (t) => { if (t === 8) { goThird(w, tabs); await flush(); } return { pageInfo: "" }; };
    if (how === "saved") {
        const first = await keptRun(); run = first.hash; w = await evicted(first, { tabs, onAdopt });
        assert.deepEqual(await bring8(w, run), { error: MOVE_OTHER_SITE });
        assert.equal(w.state().bgRuns.includes(run), false);
    } else {
        w = world({ tabs, onAdopt }); run = await w.settled();
        w.script.push({ ...pageInfo, before: async () => { assert.ok((await bring8(w, run)).data?.queued); } }, pageInfo);
        await w.followUp(run);
        assert.equal(w.pageCallsTo(8).length, 0);
    }
    assert.equal(w.sentTo(8, "ADOPT_RUN_NOW").length, 1, "control: the tab was asked to take the run");
    assert.equal(w.sentTo(8, "RUN_TOOL_IN_PAGE").length, 0, "the page that took the tools is gone, and the one there now is told nothing");
    assert.deepEqual(await dropsOf(w, run), [["other-site", 8]]);
    assert.ok(!(await rowOf(w, run)).includes("third.example"));
});
// A resume that opens its own tab is held to the address it opens, which may lead elsewhere before the page is ready.
const LANDS = [
    ["on another site", SITE, THIRD, false],
    ["on the same host's https page", SITE.replace("https:", "http:"), SITE, true],
    ["on www. of the host", OTHER_DOC, OTHER_DOC.replace("//", "//www."), false],
    ["where it was opened (control)", SITE, SITE, true],
];
for (const how of ["held", "saved"]) for (const [name, asked, landed, taken] of LANDS) test(`S: a ${how} session resumed in a tab it opens, which lands ${name}, is ${taken ? "resumed there" : "refused, and nothing of that site is kept for its next turn"}`, T, async () => {
    const { IDBFactory } = require("fake-indexeddb");
    const tabs = how === "held" ? SITE_TABS() : SITE_TABS().slice(1);
    let w, run;
    if (how === "held") { w = world({ tabs, indexedDB: new IDBFactory(), openCreated: true, decide: false }); run = await w.settled("probe", { keep: true }); await new Promise((r) => setTimeout(r, 300)); }
    else { const first = await keptRun(); run = first.hash; w = await evicted(first, { tabs, openCreated: true, decide: false }); }
    const openedId = opensAt(w, tabs, landed);
    const port = w.bg.connect("ml-sessions", PAGE);
    port.send({ type: "events", sub: 1, hash: run }); await flush(); w.reset();
    const res = await command(w.bg, { type: "session.resume", session: ofSession(run), target: { kind: "blank", url: asked } });
    await flush();
    const opened = openedId();
    const dividers = () => port.messages.filter((m) => m.type === "stream" && m.message?.event?.kind === "session-resumed").length;
    assert.deepEqual([res.ok, res.error?.message], taken ? [true, undefined] : [false, MOVE_OTHER_SITE]);
    assert.equal(w.sentTo(opened, "ADOPT_RUN_NOW").length > 0, taken, "the page is sent the run's tools only when the session is resumed there");
    assert.deepEqual([dividers() > 0, await dropsOf(w, run), w.bg.tabsRemoved], [taken, taken ? [] : [["other-site", opened]], []]);
    const there = `${new URL(landed).origin}/y`;
    if (taken) return assert.equal(await cardsFor(w, run, there, hudOn(opened, landed)), 0, "the site it was resumed on is its own");
    assert.ok(!(await rowOf(w, run)).includes(new URL(landed).host), "the row names the other site");
    let from;
    if (how === "saved") {
        assert.equal(w.state().bgRuns.includes(run), false);
        assert.equal((await command(w.bg, { type: "session.resume", session: ofSession(run), target: { kind: "tab", tabId: 9 } })).ok, true);
        from = hudOn(9, SITE);
    }
    assert.equal(await cardsFor(w, run, there, from), 1, "a navigate to the site it landed on asks");
    // The way on: the person brings the session here from the tab itself.
    assert.ok(await until(() => w.ended(run)));
    assert.deepEqual(await w.bg.send({ type: "MOVE_RUN", payload: { runId: run } }, hudOn(opened, landed)), { data: true });
    assert.equal(await cardsFor(w, run, there, hudOn(opened, landed)), 0);
});
for (const how of ["held", "saved"]) test(`S: a ${how} session resumed onto a picked tab that goes to another site while it takes the run's tools is refused, and keeps nothing of the run`, T, async () => {
    const { IDBFactory } = require("fake-indexeddb");
    const tabs = how === "held" ? SITE_TABS() : SITE_TABS().slice(1);
    let w, run;
    const onAdopt = async (t) => { if (t === 8) { goThird(w, tabs); await flush(); } return { pageInfo: "" }; };
    if (how === "held") { w = world({ tabs, indexedDB: new IDBFactory(), onAdopt }); run = await w.settled("probe", { keep: true }); await new Promise((r) => setTimeout(r, 300)); }
    else { const first = await keptRun(); run = first.hash; w = await evicted(first, { tabs, onAdopt }); }
    w.reset();
    const res = await command(w.bg, { type: "session.resume", session: ofSession(run), target: { kind: "tab", tabId: 8 } });
    assert.deepEqual([res.ok, res.error?.message], [false, MOVE_OTHER_SITE]);
    assert.equal(w.sentTo(8, "RUN_TOOL_IN_PAGE").length, 0, "the page that took the tools is gone, and the one there now is told nothing");
    assert.deepEqual(await dropsOf(w, run), [["other-site", 8]]);
    assert.ok(!(await rowOf(w, run)).includes("third.example"));
});
for (const how of ["held", "saved"]) test(`S: a ${how} session resumed onto a picked tab that goes to another site between the pick and the adopt is refused, and the page is sent nothing`, T, async () => {
    const { IDBFactory } = require("fake-indexeddb");
    const tabs = how === "held" ? SITE_TABS() : SITE_TABS().slice(1);
    let w, run, armed = false;
    // The browser answers the pick with the site; the tab has left it before the next question.
    const onTabsGet = async (id) => { if (armed && id === 8) { armed = false; goThird(w, tabs); await flush(); } };
    if (how === "held") { w = world({ tabs, indexedDB: new IDBFactory(), onTabsGet }); run = await w.settled("probe", { keep: true }); await new Promise((r) => setTimeout(r, 300)); }
    else { const first = await keptRun(); run = first.hash; w = await evicted(first, { tabs, onTabsGet }); }
    w.reset(); armed = true;
    const res = await command(w.bg, { type: "session.resume", session: ofSession(run), target: { kind: "tab", tabId: 8 } });
    assert.equal(armed, false, "control: the tab changed after it was picked");
    assert.deepEqual([res.ok, res.error?.message], [false, MOVE_OTHER_SITE]);
    assert.equal(w.sentTo(8, "ADOPT_RUN_NOW").length, 0);
    assert.deepEqual(await dropsOf(w, run), [["other-site", 8]]);
    assert.ok(!(await rowOf(w, run)).includes("third.example"));
});
test("S: the site a resume that opened its own tab is held to: https for http on one host and default ports, else the address's own", T, async () => {
    const { openedSite } = await import("../src/session/session-commands.ts");
    for (const [asked, landed, site] of [
        ["http://a.example/x", "https://a.example/y", "https://a.example"],
        ["https://a.example/x", "http://a.example/x", "https://a.example"],
        ["http://a.example:8080/x", "https://a.example/x", "http://a.example:8080"],
        ["http://a.example/x", "https://a.example:8443/x", "http://a.example"],
        ["http://a.example/x", "https://www.a.example/x", "http://a.example"],
        ["http://a.example/x", "https://b.example/x", "http://a.example"],
        ["https://a.example/x", undefined, "https://a.example"],
        ["https://a.example/x", "", "https://a.example"],
        ["http://a.example/x", "chrome-error://chromewebdata/", "http://a.example"],
    ]) assert.equal(openedSite(asked, landed), site, `${asked} → ${landed}`);
});
for (const covered of [false, true]) test(`S: a run the person starts in a tab it opens ${covered ? "is refused when privacy mode covers the page it landed on" : "runs on the page it landed on, which is its own; the address it was opened at is another site"}`, T, async () => {
    const tabs = SITE_TABS(), w = world({ tabs, openCreated: true, decide: false }), openedId = opensAt(w, tabs, THIRD);
    // The switch covers the landed page alone: turned on once the tab is open.
    if (covered) w.bg.context.chrome.scripting.executeScript = async () => { w.bg.setLocal({ privacyMode: tabsOnly(openedId()) }); await flush(); return [{ frameId: 0, result: true }]; };
    const res = await command(w.bg, { type: "agent.start", runtime: "local", task: "look", target: { kind: "blank", url: SITE } });
    assert.deepEqual(w.bg.tabsCreated.map((t) => t.url), [SITE]);
    if (covered) {
        assert.deepEqual([res.ok, res.error?.message], [false, PLACEMENT_TAB]);
        return assert.deepEqual([w.sentTo(openedId(), "ADOPT_RUN_NOW").length, w.modelCalls().length], [0, 0]);
    }
    assert.equal(res.ok, true, JSON.stringify(res));
    const run = res.data.session.hash, on = () => hudOn(openedId(), tabs.find((t) => t.id === openedId()).url);
    assert.ok(await until(() => w.modelCalls().length > 0 && w.ended(run))); await flush(10);
    const row = await rowOf(w, run);
    assert.ok(row.includes(THIRD) && !row.includes(`"url":"${SITE}"`), row.slice(0, 400));
    // From another page, so neither is the page's own.
    tabs.find((t) => t.id === openedId()).url = NEWS; w.bg.commit(openedId(), { documentId: "doc-news", url: NEWS }); await flush();
    assert.equal(await cardsFor(w, run, "https://site.example/y", on()), 1);
    assert.ok(await until(() => w.ended(run)));
    assert.equal(await cardsFor(w, run, "https://third.example/y", on()), 0);
});
test("S: on a tab privacy mode covers, the HUD's list is answered and the move is refused (kept on purpose)", T, async () => {
    const w = world({ tabs: SITE_TABS() }), run = await w.settled();
    w.bg.setLocal({ privacyMode: tabsOnly(8) }); await flush();
    const list = await w.bg.send({ type: "LIST_BRINGABLE" }, hudOn(8, OTHER_DOC));
    assert.deepEqual(JSON.parse(JSON.stringify(list.data)).map((s) => s.hash), [run]);
    assert.deepEqual(await bring8(w, run), { error: PLACEMENT_TAB });
});

// --- P: what a placement sends, and to which document ---
// A move or a resume the person starts sends the destination the worker's form of the run's rebuild, whoever built the run,
// and sends it to the one document read for it: a document that was not the one read gets no message and no script.

const DRIVER = "driver-model-x", EYES = "vision-model-x", AIM = "grounding-model-x", SITE_TOOL = "lookup_order_x";
const RELOADED = OTHER_DOC;
/** Tab 8 holds another document, of another site or the same one reloaded. */
const replace8 = (w, tabs, url) => { tabs.find((t) => t.id === 8).url = url; w.bg.commit(8, { documentId: "doc-8n", url }); };
/** The same, its content script saying it loaded, as a page's does. */
const load8 = (w, tabs, url) => { replace8(w, tabs, url); void w.bg.send({ type: "CONTENT_READY" }, { ...shellOn(8, url), documentId: "doc-8n" }); };
/** Records the scripts put in a tab, each with the document it named. */
function scriptsOf(w) {
    const seen = [];
    w.bg.context.chrome.scripting.executeScript = async (i) => { seen.push(structuredClone({ target: i.target, files: i.files ?? null })); return [{ frameId: 0, result: true }]; };
    return seen;
}
/** A run a page script started on tab 7 (kept), its turn settled: it names three models and a tool its site declared. */
async function pageBuilt(opts = {}) {
    const { IDBFactory } = require("fake-indexeddb");
    const indexedDB = new IDBFactory(), tabs = SITE_TABS(), w = world({ tabs, indexedDB, ...opts });
    const hash = PAGE_RUN, names = ["pageInfo", "exec", SITE_TOOL];
    const tools = names.map((name) => ({ name, description: name, parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [], gated: false, observe: true }));
    const rebuild = { toolNames: names, model: DRIVER, driverSees: true, visionModel: EYES, groundingModel: AIM, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: false };
    const say = (event) => { void w.bg.send({ type: "ML_SESSION_EVENT", event: { id: hash, ts: Date.now(), save: true, session: { hash, turn: 0 }, ...event } }, { ...shellOn(7, VAULT), documentId: "doc-7" }); return flush(10); };
    w.script.push({ ...pageInfo, before: () => say({ kind: "agent", task: "probe", model: DRIVER, maxSteps: 4, tools: names, streamed: false }) });
    const res = await w.bg.send({ type: "START_RUN", payload: { runId: hash, task: "probe", systemPrompt: "S", tools, model: "m", think: null, maxSteps: 4, surface: "overlay", save: true, rebuild, pageOrigin: new URL(VAULT).origin, pageUrl: VAULT } }, { ...shellOn(7, VAULT), documentId: "doc-7" });
    assert.ok(!res.error, JSON.stringify(res));
    assert.ok(await until(() => w.ended(hash)));
    // The page hosts the turn's card, so it is the page that says the turn began and ended.
    await say({ kind: "agent-result", summary: "done", steps: 1, hitCap: false, elements: [], transcript: [] });
    await new Promise((r) => setTimeout(r, 300));
    return { w, tabs, hash, indexedDB };
}
const sentRebuilds = (w) => w.sentTo(8, "ADOPT_RUN_NOW").map(([, m]) => m.payload.rebuild);
const resumeOn8 = (w, hash, cap) => command(w.bg, { type: "session.resume", session: ofSession(hash), target: { kind: "tab", tabId: 8 } }, cap);

for (const how of ["brought from the HUD, then sent a message", "resumed onto a picked tab while held", "resumed onto a picked tab from its saved copy"]) test(`P: a run a page script started, ${how}: the destination is sent no model name and no tool name but the extension's own`, T, async () => {
    const { isBuiltinTool } = await import("../src/tools/tool-registry.ts");
    const first = await pageBuilt();
    let { w } = first;
    if (how.includes("saved")) w = await evicted(first);
    w.reset();
    if (how.includes("HUD")) { assert.deepEqual(await bring8(w, first.hash), { data: true }); await w.followUp(first.hash, [], hudOn(8, OTHER_DOC)); }
    else { const res = await resumeOn8(w, first.hash); assert.equal(res.ok, true, JSON.stringify(res)); }
    const sent = sentRebuilds(w);
    assert.ok(sent.length, "control: the destination was sent the run");
    for (const r of sent) {
        assert.deepEqual([r.model, r.driverSees, r.visionModel, r.groundingModel, r.builtBy], [null, false, null, null, "worker"]);
        assert.deepEqual([...r.toolNames], ["pageInfo", "exec"]);
        assert.ok(r.toolNames.every(isBuiltinTool));
    }
    const all = JSON.stringify(w.since().filter(([t, m]) => t === 8 && m?.type === "ADOPT_RUN_NOW"));
    for (const name of [DRIVER, EYES, AIM, SITE_TOOL]) assert.ok(!all.includes(name), name);
});
test("P: a run the worker built is sent as before when it moves: its own tools, no model name (control)", T, async () => {
    const tabs = SITE_TABS(), w = world({ tabs }), run = await w.settled();
    const own = w.bg.tabMessages.filter(([t, m]) => t === 7 && m?.type === "ADOPT_RUN_NOW").at(-1)[1].payload.rebuild;
    w.reset();
    assert.deepEqual(await bring8(w, run), { data: true });
    await w.followUp(run, [], hudOn(8, OTHER_DOC));
    assert.deepEqual(sentRebuilds(w).at(-1), own);
    assert.ok(own.toolNames.includes("exec") && own.model === null);
});

// Every wait of a placement asks the browser for the tab, so the document is replaced at each of those reads in turn.
for (const how of ["held", "saved"]) for (const [what, url] of [["another site", THIRD], ["the same site, reloaded", RELOADED]]) for (const asks of [false, true]) test(`P: a ${how} session resumed onto a tab that shows ${what} from any read on: that document gets no message and no script (${asks ? "its page asks for the tools first" : "its page takes the run at once"})`, T, async () => {
    let refused = 0, made = 0, crossed = 0;
    for (let at = 1; at <= 40 && !made; at++) {   // the first read is the pick itself, which names the site and the document
        const { IDBFactory } = require("fake-indexeddb");
        const tabs = how === "held" ? SITE_TABS() : SITE_TABS().slice(1);
        let w, run, reads = Infinity, gone = false;
        const late = [];
        const onTabsGet = async (id) => { if (id === 8 && --reads === 0) { gone = true; load8(w, tabs, url); } };
        const onAdopt = async (t, m) => { if (t === 8 && gone) late.push("adopt"); return asks && !m.payload.injected ? { needInject: true } : { pageInfo: "" }; };
        if (how === "held") { w = world({ tabs, indexedDB: new IDBFactory(), onTabsGet, onAdopt }); run = await w.settled("probe", { keep: true }); await new Promise((r) => setTimeout(r, 300)); }
        else { const first = await keptRun(); run = first.hash; w = await evicted(first, { tabs, onTabsGet, onAdopt }); }
        w.bg.context.chrome.scripting.executeScript = async (i) => { if (gone && !(i.target.documentIds ?? []).includes("doc-8")) late.push(["script", i.target]); return [{ frameId: 0, result: true }]; };
        w.reset(); reads = at;
        const res = await resumeOn8(w, run);
        if (res.ok && !gone) { made = at; break; }
        // Replaced as the last read was answered: the placement was over, and what loads then is a navigation of a tab that holds the run.
        if (res.ok) {
            assert.ok(!late.includes("adopt"), `read ${at}: the new document was asked to hold the run`);
            // Its own load is answered as any load in such a tab: the tools are put in that document, by the worker's own answer to it.
            for (const [, target] of late) assert.deepEqual(target.documentIds, ["doc-8n"], `read ${at}`);
            crossed = at; continue;
        }
        refused++;
        await flush();
        assert.deepEqual(late, [], `read ${at}`);
        assert.ok(!w.state().activeRuns.some(([t, ids]) => t === 8 && ids.includes(run)), `read ${at}: the run is not left on the tab`);
        assert.equal(w.state().bgRuns.includes(run), how === "held", `read ${at}`);
        if (what === "another site") assert.equal(res.error?.message, MOVE_OTHER_SITE, `read ${at}`);
    }
    assert.ok(refused >= 3 && made > 0, `control: ${refused} reads refused, made without a change at ${made}`);
    assert.ok(crossed === 0 || crossed === made - 1, `only the last read may be crossed: ${crossed} of ${made}`);
});
for (const [what, url, taken] of [["still there", null, true], ["replaced by another site's", THIRD, false], ["replaced by a reload", RELOADED, false]]) test(`P: the content scripts are put back only in the document read for the run: ${what}`, T, async () => {
    const first = await keptRun(), tabs = SITE_TABS().slice(1);
    let w, calls = 0;
    const onAdopt = async (t) => {
        if (t !== 8 || calls++) return { pageInfo: "" };
        if (url) replace8(w, tabs, url);
        throw new Error("Could not establish connection. Receiving end does not exist.");
    };
    w = await evicted(first, { tabs, onAdopt });
    const scripts = scriptsOf(w);
    const res = await resumeOn8(w, first.hash);
    assert.equal(res.ok, taken, JSON.stringify(res));
    assert.equal(scripts.length > 0, taken);
    for (const s of scripts) assert.deepEqual(s.target, { tabId: 8, documentIds: ["doc-8"] });
    assert.equal(calls, taken ? 2 : 1, "adopts that reached a page");
});
for (const [what, url, taken] of [["on the site asked for", OTHER_DOC, true], ["on another site", THIRD, false]]) test(`P: a discarded tab rebuilt during the adopt is read again: ${what}, ${taken ? "it takes the run" : "it is sent nothing"}`, T, async () => {
    const first = await keptRun(), tabs = SITE_TABS().slice(1), got = [];
    let w, asleep = true;
    const onAdopt = (t) => {
        if (t !== 8) return { pageInfo: "" };
        got.push(tabs[0].url);
        if (!asleep) return { pageInfo: "" };
        tabs.find((x) => x.id === 8).discarded = true;
        return new Promise(() => {});
    };
    w = await evicted(first, { tabs, onAdopt });
    w.bg.context.chrome.tabs.reload = async () => { asleep = false; tabs.find((x) => x.id === 8).discarded = false; load8(w, tabs, url); };
    const res = await resumeOn8(w, first.hash, 12000);   // a sleeping tab is asked about after 4 s
    assert.equal(res.ok, taken, JSON.stringify(res));
    assert.equal(got.length, taken ? 2 : 1, "adopts that reached a page");
});
for (const how of ["held", "saved"]) test(`P: a document that loads while a ${how} session is being placed is told nothing of it; once placed, a reload is (control)`, T, async () => {
    const { IDBFactory } = require("fake-indexeddb");
    const tabs = how === "held" ? SITE_TABS() : SITE_TABS().slice(1);
    let w, run, answer, load = true;
    const ready = (url) => w.bg.send({ type: "CONTENT_READY" }, { ...shellOn(8, url), documentId: "doc-8n" });
    const onAdopt = async (t) => { if (t === 8 && load) { load = false; replace8(w, tabs, THIRD); answer = await ready(THIRD); } return { pageInfo: "" }; };
    if (how === "held") { w = world({ tabs, indexedDB: new IDBFactory(), onAdopt }); run = await w.settled("probe", { keep: true }); await new Promise((r) => setTimeout(r, 300)); }
    else { const first = await keptRun(); run = first.hash; w = await evicted(first, { tabs, onAdopt }); }
    scriptsOf(w);
    assert.equal((await resumeOn8(w, run)).ok, false);
    assert.deepEqual([...answer.adopt], []);
    replace8(w, tabs, OTHER_DOC);
    const again = await resumeOn8(w, run);
    assert.equal(again.ok, true, JSON.stringify(again));
    assert.deepEqual((await ready(OTHER_DOC)).adopt.map((a) => a.runId), [run]);
});
for (const [what, url] of [["another site's", THIRD], ["a reload of the same site", RELOADED]]) test(`P: the page's shell and content script ask while a session is being placed, in ${what} document: neither is told of it`, T, async () => {
    const { IDBFactory } = require("fake-indexeddb");
    const tabs = SITE_TABS(), other = [];
    let w, run, answer, load = false;
    const onAdopt = async (t) => {
        if (t !== 8 || !load) return { pageInfo: "" };
        load = false; replace8(w, tabs, url); w.reset();
        const from = { ...shellOn(8, url), documentId: "doc-8n" };
        void w.bg.send({ type: "SHELL_LISTENING" }, from);
        answer = await w.bg.send({ type: "CONTENT_READY" }, from);
        await flush();
        other.push(...w.since().filter(([t2]) => t2 === 8));
        return { pageInfo: "" };
    };
    w = world({ tabs, indexedDB: new IDBFactory(), onAdopt }); run = await w.settled("probe", { keep: true }); await new Promise((r) => setTimeout(r, 300));
    // Another session finished on tab 8: its card is replayed to a page that may show it, never to a hidden one.
    const done = (await w.bg.context.__mlStartUserRunForTest(8, { task: "there", surface: "hud", maxSteps: 2 })).hash;
    assert.ok(await until(() => w.ended(done))); await flush();
    scriptsOf(w); load = true;
    const res = await resumeOn8(w, run);
    assert.deepEqual([res.ok, res.error?.message], [false, url === THIRD ? MOVE_OTHER_SITE : "that page did not take the session"]);
    assert.ok(!answer.adopt.some((a) => a.runId === run));
    assert.ok(!JSON.stringify(other).includes(run));
    if (url === THIRD) assert.deepEqual(other, [], "nothing is replayed to a page that may not hear of a finished session");
});
test("P: while a session is being placed its tab is kept from being discarded and its run log says what the wait was; a refusal lets the tab go", T, async () => {
    const first = await keptRun(), tabs = SITE_TABS().slice(1);
    let w, during;
    const onAdopt = async (t) => { if (t === 8) { await flush(); during = [heldOn(w, first.hash, 8), w.bg.tabsUpdated.filter(([id]) => id === 8).at(-1)?.[1]]; replace8(w, tabs, THIRD); } return { pageInfo: "" }; };
    w = await evicted(first, { tabs, onAdopt });
    assert.equal((await resumeOn8(w, first.hash)).ok, false);
    await flush();
    assert.deepEqual(during, [true, { autoDiscardable: false }]);
    assert.deepEqual(w.bg.tabsUpdated.filter(([id]) => id === 8).at(-1)?.[1], { autoDiscardable: true });
    const kinds = (await w.bg.context.__mlRunLog.all()).filter((e) => e.run === first.hash).map((e) => e.kind);
    for (const k of ["pinned", "move-dropped", "released"]) assert.ok(kinds.includes(k), `${k} in ${kinds}`);
});
test("P: a session resumed onto a second tab while the first is still taking it stays on the second, with that tab's page", T, async () => {
    const first = await keptRun(), tabs = SITE_TABS().slice(1);
    let w, second;
    const onAdopt = async (t) => { if (t === 8) second = await command(w.bg, { type: "session.resume", session: ofSession(first.hash), target: { kind: "tab", tabId: 9 } }); return { pageInfo: "" }; };
    w = await evicted(first, { tabs, onAdopt });
    const res = await resumeOn8(w, first.hash);
    assert.deepEqual([second.ok, res.ok], [true, false], JSON.stringify([second, res]));
    assert.deepEqual([heldOn(w, first.hash, 8), heldOn(w, first.hash, 9), w.state().bgRuns.includes(first.hash)], [false, true, true]);
    assert.equal(await cardsFor(w, first.hash, "https://other.example/y", hudOn(9, SITE)), 1, "the first tab's site is not the run's");
});
test("P: a session deleted while a tab is taking it stays deleted", T, async () => {
    for (const goes of [false, true]) {
        const first = await keptRun(), tabs = SITE_TABS().slice(1);
        let w, deleted;
        const onAdopt = async (t) => { if (t === 8) { deleted = await command(w.bg, { type: "session.delete", session: ofSession(first.hash) }); if (goes) replace8(w, tabs, THIRD); } return { pageInfo: "" }; };
        w = await evicted(first, { tabs, onAdopt });
        const res = await resumeOn8(w, first.hash);
        assert.deepEqual([deleted.ok, res.ok], [true, false], JSON.stringify([deleted, res]));
        assert.deepEqual([heldOn(w, first.hash, 8), w.state().bgRuns.includes(first.hash)], [false, false]);
    }
});
for (const asks of [true, false]) test(`P: a Stop while a running turn's move is being placed ends the turn on the tab it is on (${asks ? "the page asked for the tools: it is given none" : "the page took the tools: it lets them go"})`, T, async () => {
    const tabs = SITE_TABS();
    let w, run;
    const onAdopt = async (t) => {
        if (t !== 8) return { pageInfo: "" };
        await w.bg.send({ type: "CANCEL_RUN", payload: { runId: run } }, hudOn(7, VAULT));
        return asks ? { needInject: true } : { pageInfo: "" };
    };
    w = world({ tabs, onAdopt }); run = await w.settled();
    const scripts = scriptsOf(w), calls = () => w.modelCalls().length;
    let before;
    w.script.push({ ...pageInfo, before: async () => { assert.ok((await bring8(w, run)).data?.queued); before = calls(); } }, pageInfo);
    w.reset();
    void w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: run, action: "send", text: "go on", surface: "hud" } }, hudOn(7, VAULT));
    assert.ok(await until(() => w.sentTo(8, "ADOPT_RUN_NOW").length > 0 && w.ended(run)), "the turn ends");
    await flush(20);
    assert.deepEqual([w.sentTo(8, "ADOPT_RUN_NOW").length, w.pageCallsTo(8).length, scripts.length, calls() - before], [1, 0, 0, 0]);
    assert.equal(w.sentTo(8, "RUN_TOOL_IN_PAGE").filter(([, m]) => m.payload?.finish).length, asks ? 0 : 1);
    assert.equal(heldOn(w, run, 8), false);
    assert.deepEqual(await dropsOf(w, run), [["stopped", 8]]);
});
// The tab a run's own navigate opened from no tab is the arrival judge's, not pinned to a document.
for (const [name, effect] of [["denies", "deny"], ["asks about, the person declining", "ask"]]) test(`P: a page a navigate from no tab landed on that a policy ${name} is sent nothing of the run and given no script`, T, async () => {
    const policy = { id: `p-${effect}-landed`, scope: "global", consumer: "fetch", effect, source: `(c) => c.url === ${JSON.stringify(LANDED)}`, label: "The landed page", origin: "person", created: 1760000000000 };
    const r = await navLanded({ policies: [policy], steps: [() => ({ name: "scroll", args: {} })] });
    assert.ok(r.asked.length, "control: the landed page was judged");
    assert.deepEqual(r.w.sentTo(4243, "ADOPT_RUN_NOW"), []);
    assert.deepEqual(r.w.pageCallsTo(4243), []);
    assert.deepEqual(r.scripts, []);
});
test("P: such a page no policy names is sent the worker's form of the run", T, async () => {
    const r = await navLanded(), sent = r.w.sentTo(4243, "ADOPT_RUN_NOW").map(([, m]) => m.payload.rebuild);
    assert.ok(sent.length);
    for (const b of sent) assert.deepEqual([b.model, b.driverSees, b.visionModel, b.groundingModel, b.builtBy], [null, false, null, null, "worker"]);
});
test("P: such a tab that goes on by itself while it takes the run still takes it: not pinned, since a site that redirects itself after it loads would drop every such move", T, async () => {
    let r, on = true;
    r = await navLanded({ onAdopt: async (t, self) => { if (t === 4243 && on) { on = false; self.to(OTHER_DOC); await flush(); } return { pageInfo: "" }; } });
    assert.equal(on, false, "control: the tab went on during the adopt");
    assert.equal(heldOn(r.w, r.hash, 4243) || r.w.state().bgRuns.includes(r.hash), true);
    assert.equal((await r.w.bg.context.__mlRunLog.all()).some((e) => e.run === r.hash && e.kind === "moved" && e.detail?.to === 4243), true);
});

// --- one placement at a time: the later resume's, and a move's replay to the document it was judged on ---

const resumeOn = (w, hash, tabId) => command(w.bg, { type: "session.resume", session: ofSession(hash), target: { kind: "tab", tabId } });
/** A kept run settled on tab 7 and held by this worker, its history stored. */
async function heldOn7(opts) {
    const { IDBFactory } = require("fake-indexeddb");
    const w = world({ tabs: SITE_TABS(), indexedDB: new IDBFactory(), ...opts }), run = await w.settled("probe", { keep: true });
    await new Promise((r) => setTimeout(r, 300));
    w.reset();
    return { w, run };
}
test("P: a move from the HUD whose tab leaves the site at any read sends its card's events to no other site's document, and is refused or was made before", T, async () => {
    let made = 0, refused = 0;
    for (let at = 1; at <= 30 && !made; at++) {
        const tabs = SITE_TABS();
        let reads = Infinity, gone = false, w, run;
        const late = [];
        ({ w, run } = await heldOn7({ tabs, onTabsGet: async (id) => { if (id === 8 && --reads === 0) { gone = true; load8(w, tabs, THIRD); } } }));
        const real = w.bg.context.chrome.tabs.sendMessage;
        w.bg.context.chrome.tabs.sendMessage = (t, m, o, ...r) => { if (t === 8 && gone && m?.type === "ML_DEBUG_TO_PAGE" && m.event?.id === run && o?.documentId !== "doc-8") late.push([m.event.kind, o]); return real(t, m, o, ...r); };
        reads = at;
        const res = await bring8(w, run);
        assert.deepEqual(late, [], `read ${at}`);
        if (!gone) { assert.deepEqual(res, { data: true }); made = at; break; }
        if (res.data === true) continue;
        refused++;
        assert.equal(res.error, MOVE_OTHER_SITE, `read ${at}`);
        assert.equal(await cardsFor(w, run, "https://third.example/y"), 1, `read ${at}: the other site is not the run's`);
    }
    assert.ok(made > 1 && refused > 0, `made at ${made}, refused ${refused}`);
});
for (const order of ["the later one's page answers first", "the earlier one's page answers first"]) test(`P: a held session resumed onto a second tab while the first is still taking it ends on the second (${order})`, T, async () => {
    const laterFirst = order.startsWith("the later");
    let w, run, second, go, started = false;
    const firstDone = new Promise((r) => { go = r; });
    const onAdopt = async (t) => {
        if (!run) return { pageInfo: "" };
        if (t === 8 && !started) { started = true; second = resumeOn(w, run, 9); if (laterFirst) await second; else await until(() => heldOn(w, run, 9)); }
        if (t === 9 && !laterFirst) await firstDone;
        return { pageInfo: "" };
    };
    ({ w, run } = await heldOn7({ onAdopt }).then((r) => { w = r.w; return r; }));
    const res = await resumeOn(w, run, 8);
    go();
    const later = await second;
    assert.deepEqual([later.ok, res.ok], [true, false], JSON.stringify([later, res]));
    assert.deepEqual([heldOn(w, run, 8), heldOn(w, run, 9), w.state().bgRuns.includes(run)], [false, true, true]);
    w.reset();
    await w.followUp(run, [pageInfo], hudOn(9, SITE));
    assert.deepEqual([w.pageCallsTo(8).length, w.pageCallsTo(9).length], [0, 1], "its next turn is on the second tab");
});
test("P: a held session deleted while a tab is taking it stays deleted", T, async () => {
    let w, run, deleted;
    const onAdopt = async (t) => { if (t === 8) deleted = await command(w.bg, { type: "session.delete", session: ofSession(run) }); return { pageInfo: "" }; };
    ({ w, run } = await heldOn7({ onAdopt }).then((r) => { w = r.w; return r; }));
    const res = await resumeOn(w, run, 8);
    assert.deepEqual([deleted.ok, res.ok], [true, false], JSON.stringify([deleted, res]));
    assert.deepEqual([heldOn(w, run, 8), w.state().bgRuns.includes(run)], [false, false]);
});
for (const how of ["held", "saved"]) test(`P: a ${how} session's first placement refused by privacy mode after a second resume took it leaves the second's run whole`, T, async () => {
    let w, run, second;
    const onAdopt = async (t) => {
        if (t === 8 && !second) { second = await resumeOn(w, run, 9); w.bg.setLocal({ privacyMode: pendingOnly(OTHER_DOC) }); await flush(); }
        return { pageInfo: "" };
    };
    if (how === "held") ({ w, run } = await heldOn7({ onAdopt }).then((r) => { w = r.w; return r; }));
    else { const first = await keptRun(); run = first.hash; w = await evicted(first, { tabs: SITE_TABS().slice(1), onAdopt }); }
    const res = await resumeOn(w, run, 8);
    assert.deepEqual([second.ok, res.ok], [true, false], JSON.stringify([second, res]));
    assert.deepEqual([heldOn(w, run, 8), heldOn(w, run, 9), w.state().bgRuns.includes(run)], [false, true, true]);
    w.reset();
    await w.followUp(run, [pageInfo], hudOn(9, SITE));
    assert.equal(w.pageCallsTo(9).length, 1, "its next turn runs on the second tab");
});
/**
 * A saved session resumed onto tab 8 and, while tab 8's page is asked, onto a second tab. The first ends as `how` says,
 * and only then does the second page answer.
 * @param {string} how how the first placement ends
 * @param {{ onto?: number, second?: object }} [o] the second resume's tab, and what its page answers
 */
async function savedTwice(how, { onto = 9, second = { pageInfo: "" } } = {}) {
    const first = await keptRun(), run = first.hash, tabs = SITE_TABS().slice(1);
    let w, later, go, asks = 0, asked = false;
    const firstDone = new Promise((r) => { go = r; });
    const onAdopt = async (t) => {
        if (t === onto && later) { asked = true; await firstDone; return second; }
        if (t !== 8 || asks++) return { pageInfo: "" };
        later = resumeOn(w, run, onto);
        assert.ok(await until(() => asked), "the second page is asked while the first is");
        if (how === "its page answers an error") return { error: "could not take it" };
        if (how === "privacy mode refuses it") { w.bg.setLocal({ privacyMode: pendingOnly(OTHER_DOC) }); await flush(); }
        if (how === "its tab goes to another site") load8(w, tabs, THIRD);
        if (how === "its page reloads") replace8(w, tabs, tabs.find((x) => x.id === 8).url);
        return { pageInfo: "" };
    };
    w = await evicted(first, { tabs, onAdopt });
    const res = await resumeOn(w, run, 8);
    go();
    return { w, run, res, later: await later };
}
const FIRST_ENDS = ["its page answers an error", "privacy mode refuses it", "its tab goes to another site", "its page reloads"];
for (const how of FIRST_ENDS) test(`P: a saved session's first placement that ends (${how}) while a second is being made leaves the run to the second`, T, async () => {
    const { w, run, res, later } = await savedTwice(how);
    assert.deepEqual([res.ok, later.ok], [false, true], JSON.stringify([res, later]));
    assert.deepEqual([heldOn(w, run, 8), heldOn(w, run, 9), w.state().bgRuns.includes(run)], [false, true, true]);
    w.reset();
    await w.followUp(run, [pageInfo], hudOn(9, SITE));
    assert.deepEqual([w.pageCallsTo(8).length, w.pageCallsTo(9).length], [0, 1], "its next turn is on the second tab");
});
for (const how of FIRST_ENDS) test(`P: a saved session no placement took is held on no tab (the first ends: ${how}; then the second page answers an error)`, T, async () => {
    const { w, run, res, later } = await savedTwice(how, { second: { error: "could not take it" } });
    assert.deepEqual([res.ok, later.ok], [false, false], JSON.stringify([res, later]));
    assert.deepEqual([heldOn(w, run, 8), heldOn(w, run, 9), w.state().bgRuns.includes(run)], [false, false, false]);
});
test("P: a saved session resumed twice onto one tab is held there when the second is taken and the first is not, and nowhere when neither is", T, async () => {
    for (const taken of [true, false]) {
        const { w, run, res, later } = await savedTwice("its page answers an error", { onto: 8, ...(taken ? {} : { second: { error: "could not take it" } }) });
        assert.deepEqual([res.ok, later.ok], [false, taken], JSON.stringify([res, later]));
        assert.deepEqual([heldOn(w, run, 8), w.state().bgRuns.includes(run)], [taken, taken], `taken ${taken}`);
    }
});
test("P: a saved session whose second placement fails while the first is still being made is held by the first, and its next turn runs there", T, async () => {
    const first = await keptRun(), run = first.hash;
    let w, later;
    const onAdopt = async (t) => {
        if (t === 9) return { error: "could not take it" };
        if (t === 8 && !later) later = await resumeOn(w, run, 9);
        return { pageInfo: "" };
    };
    w = await evicted(first, { tabs: SITE_TABS().slice(1), onAdopt });
    const res = await resumeOn(w, run, 8);
    assert.deepEqual([res.ok, later.ok], [true, false], JSON.stringify([res, later]));
    assert.deepEqual([heldOn(w, run, 8), heldOn(w, run, 9), w.state().bgRuns.includes(run)], [true, false, true]);
    w.reset();
    await w.followUp(run, [pageInfo], shellOn(8, "https://other.example/y"));
    assert.deepEqual([w.pageCallsTo(8).length, w.pageCallsTo(9).length], [1, 0]);
});
/** Whether a page was told to let a run's tools go, and on which documents. */
const toldToLetGo = (w, tab, run) => w.sentTo(tab, "RUN_TOOL_IN_PAGE").filter(([, m]) => m.payload?.finish && m.payload.runId === run).map(([, , o]) => o?.documentId);
/** A held session settled on tab 7; `onAdopt` is given the world and the run, and is asked only once both are there. */
async function heldWith(onAdopt, opts = {}) {
    let w, run;
    ({ w, run } = await heldOn7({ ...opts, onAdopt: async (t) => (run ? onAdopt(t, w, run) : { pageInfo: "" }) }).then((r) => { w = r.w; return r; }));
    return { w, run };
}
for (const [order, firstEnds] of [["the first fails while the second is being made", true], ["the first fails after the second took it", false]]) test(`P: a held session resumed twice onto one tab stays on it when one of the two fails (${order})`, T, async () => {
    let second, asks = 0, go, on8;
    const gate = new Promise((r) => { go = r; });
    const { w, run } = await heldWith(async (t, w, run) => {
        if (t !== 8) return { pageInfo: "" };
        if (asks++) { if (firstEnds) await gate; return { pageInfo: "" }; }
        second = resumeOn(w, run, 8);
        if (firstEnds) assert.ok(await until(() => asks > 1)); else await second;
        return { error: "could not take it" };
    });
    const res = await resumeOn(w, run, 8);
    on8 = heldOn(w, run, 8);
    go();
    const later = await second;
    assert.deepEqual([res.ok, later.ok], [false, true], JSON.stringify([res, later]));
    assert.deepEqual([on8, heldOn(w, run, 8), w.state().bgRuns.includes(run)], [true, true, true], "tab 8 tracks it throughout");
    assert.deepEqual(toldToLetGo(w, 8, run), [], "the page keeps the run's tools");
});
test("P: a page that took a held session after a later resume did is told to let it go, on the document that answered", T, async () => {
    let second;
    const { w, run } = await heldWith(async (t, w, run) => { if (t === 8) second = await resumeOn(w, run, 9); return { pageInfo: "" }; });
    const res = await resumeOn(w, run, 8);
    await flush();
    assert.deepEqual([second.ok, res.ok], [true, false], JSON.stringify([second, res]));
    assert.deepEqual([toldToLetGo(w, 8, run), toldToLetGo(w, 9, run)], [["doc-8"], []]);
});
for (const how of ["held", "saved"]) test(`P: a ${how} session moved from the HUD onto a third tab while a resume's page is asked stays on the third`, T, async () => {
    let moved, r;
    const onAdopt = async (t, w, run) => { if (t === 8) moved = await w.bg.send({ type: "MOVE_RUN", payload: { runId: run } }, hudOn(9, SITE)); return { pageInfo: "" }; };
    if (how === "held") r = await heldWith(onAdopt);
    else { const first = await keptRun(), run = first.hash; let w; w = await evicted(first, { onAdopt: (t) => onAdopt(t, w, run) }); r = { w, run }; }
    const { w, run } = r, res = await resumeOn(w, run, 8);
    assert.deepEqual([moved, res.ok], [{ data: true }, false], JSON.stringify([moved, res]));
    assert.deepEqual([heldOn(w, run, 8), w.state().bgRuns.includes(run)], [false, true]);
    w.reset();
    await w.followUp(run, [pageInfo], hudOn(9, SITE));
    assert.deepEqual([w.pageCallsTo(8).length, w.pageCallsTo(9).length], [0, 1], "its next turn is on the third tab");
});
test("P: a held session resumed onto a second tab at any read made after the first tab's page took it ends on the second", T, async () => {
    let crossed = 0;
    for (let at = 1; at <= 30; at++) {
        let second, reads = Infinity, w, run;
        ({ w, run } = await heldOn7({
            onTabsGet: async (id) => { if (id === 8 && --reads === 0) second = await resumeOn(w, run, 9); },
            onAdopt: async (t) => { if (t === 8 && run) reads = at; return { pageInfo: "" }; },
        }).then((r) => { w = r.w; return r; }));
        await resumeOn(w, run, 8);
        if (!second) break;
        crossed++;
        assert.equal(second.ok, true, `read ${at}`);
        assert.deepEqual([heldOn(w, run, 8), heldOn(w, run, 9)], [false, true], `read ${at}`);
        w.reset();
        await w.followUp(run, [pageInfo], hudOn(9, SITE));
        assert.deepEqual([w.pageCallsTo(8).length, w.pageCallsTo(9).length], [0, 1], `read ${at}: its next turn is on the second tab`);
    }
    assert.ok(crossed > 0);
});
for (const [where, tab] of [["its own tab", 7], ["another tab", 8]]) test(`P: a held session whose next turn is starting is not resumed onto ${where}: the answer says it is running`, T, async () => {
    let open, armed = false, starting;
    const gate = new Promise((r) => { open = r; });
    const { w, run } = await heldWith(async (t) => { if (t === 7 && armed) { armed = false; await gate; } return { pageInfo: "" }; });
    armed = true;
    w.script.push(pageInfo);
    const sent = w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: run, action: "send", text: "go on", surface: "hud" } }, hudOn(7, VAULT));
    assert.ok(await until(() => !armed), "the turn's start asks its page");
    starting = [w.state().starting.includes(run), w.state().controllers.includes(run)];
    const res = await resumeOn(w, run, tab);
    const on8 = heldOn(w, run, 8);
    open();
    await sent;
    assert.ok(await until(() => w.ended(run)));
    assert.deepEqual(starting, [true, false], "control: starting, with no controller yet");
    assert.deepEqual([res.ok, res.error?.code, /is running/.test(res.error?.message), on8], [false, "conflict", true, false], JSON.stringify(res));
});
test("P: an overtaken placement that ends while the run's turn is live on the second tab takes nothing of that turn", T, async () => {
    let second, sent, open;
    const gate = new Promise((r) => { open = r; });
    const { w, run } = await heldWith(async (t, w, run) => {
        if (t !== 8) return { pageInfo: "" };
        second = await resumeOn(w, run, 9);
        w.script.push({ ...pageInfo, before: () => gate });
        const asked = w.modelCalls().length;
        sent = w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: run, action: "send", text: "go on", surface: "hud" } }, hudOn(9, SITE));
        assert.ok(await until(() => w.modelCalls().length > asked), "the turn is live");
        return { pageInfo: "" };
    });
    const res = await resumeOn(w, run, 8);
    assert.deepEqual([second.ok, res.ok], [true, false], JSON.stringify([second, res]));
    assert.equal(w.state().rebuilds.includes(run), true, "it can still be taken across a navigation");
    const list = await w.bg.send({ type: "LIST_BRINGABLE" }, hudOn(8, OTHER_DOC));
    assert.equal(list.data.some((s) => s.hash === run && s.running), true, "and is still offered on another tab");
    open();
    await sent;
    assert.ok(await until(() => w.ended(run)));
});
/**
 * A saved session resumed in the order of `asks`, each while the ones before it are still being asked; then their pages
 * answer in the order of `answers`.
 * @param {number[]} asks the tabs
 * @param {[number, (w: any, tabs: any[], run: string) => any][]} answers which ask answers, and its page's answer
 */
async function savedMany(asks, answers) {
    const first = await keptRun(), run = first.hash, tabs = SITE_TABS(), gates = [];
    const w = await evicted(first, { tabs, onAdopt: (t) => (gates.length < asks.length ? new Promise((r) => { gates.push(r); }) : { pageInfo: "" }) });
    const res = [];
    for (const [i, tab] of asks.entries()) { res.push(resumeOn(w, run, tab)); assert.ok(await until(() => gates.length > i), `ask ${i}`); }
    for (const [i, answer] of answers) { gates[i](await answer(w, tabs, run)); await res[i]; }
    return { w, run, res: await Promise.all(res) };
}
const TAKES = () => ({ pageInfo: "" }), FAILS = () => ({ error: "could not take it" });
test("P: a saved session resumed twice onto one tab is held there when the later one fails first and the earlier one is taken", T, async () => {
    const { w, run, res } = await savedMany([8, 8], [[1, FAILS], [0, TAKES]]);
    assert.deepEqual(res.map((r) => r.ok), [true, false], JSON.stringify(res));
    assert.deepEqual([heldOn(w, run, 8), w.state().bgRuns.includes(run)], [true, true]);
});
test("P: a saved session three placements were made of, all failing, is held on no tab", T, async () => {
    const third = (w, tabs) => { load8(w, tabs, THIRD); return { pageInfo: "" }; };
    const { w, run, res } = await savedMany([8, 8, 9], [[1, third], [0, FAILS], [2, FAILS]]);
    assert.deepEqual(res.map((r) => r.ok), [false, false, false], JSON.stringify(res));
    assert.deepEqual([heldOn(w, run, 8), heldOn(w, run, 9), w.state().bgRuns.includes(run), w.state().rebuilds.includes(run)], [false, false, false, false]);
});
test("P: a saved session moved from the HUD between a failed placement and another one that fails too stays where the move put it", T, async () => {
    const moveTo7 = async (w, tabs, run) => { assert.deepEqual(await w.bg.send({ type: "MOVE_RUN", payload: { runId: run } }, hudOn(7, VAULT)), { data: true }); return FAILS(); };
    const { w, run, res } = await savedMany([8, 9], [[0, FAILS], [1, moveTo7]]);
    assert.deepEqual(res.map((r) => r.ok), [false, false], JSON.stringify(res));
    assert.equal(w.state().bgRuns.includes(run), true);
    w.reset();
    await w.followUp(run, [pageInfo], hudOn(7, VAULT));
    assert.equal(w.pageCallsTo(7).length, 1);
});
test("P: a saved session whose turn starts between a failed placement and another one that fails too keeps that turn", T, async () => {
    let open, sent;
    const gate = new Promise((r) => { open = r; });
    const start = async (w, tabs, run) => {
        const asked = w.modelCalls().length;
        w.script.push({ ...pageInfo, before: () => gate });
        sent = w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: run, action: "send", text: "go on", surface: "hud" } }, hudOn(8, OTHER_DOC));
        assert.ok(await until(() => w.modelCalls().length > asked), "the turn is live");
        return FAILS();
    };
    const { w, run, res } = await savedMany([8, 9], [[0, FAILS], [1, start]]);
    assert.deepEqual(res.map((r) => r.ok), [false, false], JSON.stringify(res));
    assert.deepEqual([heldOn(w, run, 8), w.state().bgRuns.includes(run), w.state().rebuilds.includes(run)], [true, true, true]);
    open();
    await sent;
    assert.ok(await until(() => w.ended(run)));
});
test("P: a saved session taken to a second tab during the first placement's last read of its page keeps the second's page and run", T, async () => {
    let crossed = 0;
    for (let at = 1; at <= 30; at++) {
        const first = await keptRun(), run = first.hash;
        let w, second, reads = Infinity, answered = false;
        const onTabsGet = async (id) => { if (id === 8 && answered && --reads === 0) second = await resumeOn(w, run, 9); };
        const onAdopt = async (t) => { if (t === 8) { answered = true; reads = at; } return { pageInfo: "" }; };
        w = await evicted(first, { tabs: SITE_TABS().slice(1), onAdopt, onTabsGet });
        await resumeOn(w, run, 8);
        if (!second) break;
        crossed++;
        assert.equal(second.ok, true, `read ${at}`);
        assert.deepEqual([heldOn(w, run, 8), heldOn(w, run, 9), w.state().bgRuns.includes(run)], [false, true, true], `read ${at}`);
        assert.equal(await cardsFor(w, run, "https://other.example/y", hudOn(9, SITE)), 1, `read ${at}: the first tab's site is not the run's`);
    }
    assert.ok(crossed > 0);
});
for (const [where, tab] of [["its own tab", 7], ["another tab", 8]]) test(`P: a message sent to a held session while a resume onto ${where} reads the tab makes the resume answer that it is running, at every read before the session is filed there`, T, async () => {
    let busy = 0, filed = false;
    for (let at = 1; at <= 12 && !filed; at++) {
        let w, run, reads = Infinity, sent, open;
        const gate = new Promise((r) => { open = r; });
        ({ w, run } = await heldOn7({ onTabsGet: async (id) => {
            if (id !== tab || --reads !== 0) return;
            if (heldOn(w, run, tab)) { filed = true; return; }
            w.script.push({ ...pageInfo, before: () => gate });
            sent = w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: run, action: "send", text: "go on", surface: "hud" } }, hudOn(7, VAULT));
            await until(() => !w.ended(run));
        } }));
        reads = at;
        const res = await resumeOn(w, run, tab);
        open();
        if (!sent) break;
        busy++;
        assert.deepEqual([res.ok, res.error?.code, /is running/.test(res.error?.message)], [false, "conflict", true], `read ${at}: ${JSON.stringify(res)}`);
        await sent;
        assert.ok(await until(() => w.ended(run)));
    }
    assert.ok(filed && busy > 1, `filed ${filed}, busy ${busy}`);
});

// --- a resume a tab did not take: the run filed before it is filed again ---

test("a file deleted while a resume was asking the tab stays deleted when the tab leaves and the held run is filed again", T, async () => {
    const first = await keptRun();
    const port1 = first.w.bg.connect("ml-sessions", PAGE);
    port1.send({ type: "cmd", id: 90, command: { type: "session.send", session: ofSession(first.hash), text: "read it", files: [{ name: "notes.txt", type: "text/plain", text: "one" }, { name: "kept.txt", type: "text/plain", text: "two" }] } });
    const offscreen = { url: "chrome-extension://test/offscreen.html" };
    const attached = async (bg) => JSON.parse(JSON.stringify(await bg.send({ type: "FILES_ATTACHED", session: first.hash }, { ...offscreen })));
    assert.ok(await until(async () => first.w.ended(first.hash) && (await attached(first.w.bg)).files.length === 2), "the files are the run's");
    await new Promise((r) => setTimeout(r, 300));
    const [gone, kept] = (await attached(first.w.bg)).files;

    // A new worker, so the run it holds has no live pointer store: what it lists is read from the snapshot itself.
    let next, leave = false, deleted;
    const tabs = SITE_TABS();
    const local = structuredClone(first.w.bg.localStore);
    for (const k of Object.keys(local)) if (k.startsWith("ml_bgrun_")) delete local[k];
    next = world({
        tabs, indexedDB: first.indexedDB, local, session: { ...structuredClone(first.w.bg.sessionStore), privacyModeSession: true },
        onAdopt: async () => {
            if (!leave) return { pageInfo: "" };
            deleted = await command(next.bg, { type: "files.delete", session: ofSession(first.hash), path: `attached/${gone.handle}/${gone.name}` });
            tabs[0].url = OTHER_DOC;
            next.bg.commit(7, { documentId: "doc-7b", url: OTHER_DOC });
            return { pageInfo: "" };
        },
    });
    const index = next.bg.connect("ml-sessions", PAGE);
    index.send({ type: "sessions" });
    assert.ok(await until(() => index.messages.some((m) => m.type === "index" && JSON.stringify(m).includes(first.hash))), "the new worker lists the saved session");
    const resume = { type: "session.resume", session: ofSession(first.hash), target: { kind: "tab", tabId: 7 } };
    assert.equal((await command(next.bg, resume)).ok, true, "the run is held on tab 7");
    assert.deepEqual((await attached(next.bg)).files.map((f) => f.handle), [gone.handle, kept.handle]);

    leave = true;
    await command(next.bg, resume);
    assert.equal(deleted?.ok, true, `deleted while the tab was asked: ${JSON.stringify(deleted)}`);
    assert.deepEqual(next.bg.localStore.ml_file_deletes, [], "the delete landed and closed");
    assert.ok(next.state().bgRuns.includes(first.hash), "the earlier snapshot is filed again");
    const now = await attached(next.bg);
    assert.deepEqual(now.files.map((f) => f.handle), [kept.handle]);
    assert.deepEqual(now.deleted?.map((d) => d.id), [gone.handle]);
});


// --- Q: "bring a session here" from the toolbar popup (src/sw/popup-bring.ts) ---
// The popup is in no tab, so the worker picks the destination: the active tab of the last focused normal window, held with
// its site from the list until the move. The message names neither.

const POPUP = { id: "test", url: "chrome-extension://test/popup.html" };
const CHOOSE_AGAIN = "The tab changed, so no session was brought here. Choose again.", NOT_WEB = "A session can only move to an ordinary web page (http or https).";
/** The browser's windows as the popup's route asks for them: window 3 shows `show.tab`; `show.type` is what was focused last of all. */
function shows(w, tabs, tab) {
    const show = { tab, asked: [] };
    w.bg.context.chrome.runtime.id = "test";   // the fake browser gives the worker no id of its own
    w.bg.context.chrome.windows.getLastFocused = async (q) => { show.asked.push(q); if (show.none) throw new Error("No last-focused window"); return { id: 3, type: q?.windowTypes?.includes("normal") ? "normal" : "popup", incognito: false }; };
    w.bg.context.chrome.tabs.query = async (q) => tabs.filter((t) => (q.windowId === undefined || t.windowId === q.windowId) && (!q.active || t.id === show.tab)).map((t) => ({ ...t }));
    return show;
}
const plain = (v) => JSON.parse(JSON.stringify(v));
const listPopup = async (w, from = POPUP, extra = {}) => plain(await w.bg.send({ type: "LIST_BRINGABLE", ...extra }, from));
const movePopup = async (w, runId, token, from = POPUP, extra = {}) => plain(await w.bg.send({ type: "MOVE_RUN", payload: { runId, token, ...extra } }, from));
/** Whether the run is on this tab: the HUD there offers every session but its own tab's. */
const isOn = async (w, run, tab) => !(await listPopup(w, hudOn(tab, SITE))).data.some((s) => s.hash === run);
const adoptsOn = (w, tab) => w.sentTo(tab, "ADOPT_RUN_NOW").length;

test("Q: the popup's list names the shown tab's site and carries a token; the move it allows goes to that tab, whatever tab the message names", T, async () => {
    const tabs = SITE_TABS(), w = world({ tabs }), run = await w.settled(), show = shows(w, tabs, 8);
    w.reset();
    const { data } = await listPopup(w, POPUP, { payload: { tabId: 9 }, tabId: 9 });
    assert.deepEqual([data.site, data.sessions.map((s) => s.hash), typeof data.token], ["https://other.example", [run], "string"]);
    assert.ok(data.token.length >= 32);
    assert.deepEqual(await movePopup(w, run, data.token, POPUP, { tabId: 9, toTabId: 9, site: "https://site.example" }), { data: true });
    assert.deepEqual([await isOn(w, run, 8), adoptsOn(w, 9), await isOn(w, run, 9)], [true, 0, false]);
    assert.ok(show.asked.length === 2 && show.asked.every((q) => q.windowTypes.join() === "normal"), "a normal window is asked for, for the list and for the move");
    assert.equal(await cardsFor(w, run, "https://other.example/y", hudOn(8, OTHER_DOC)), 0, "the site it was brought to is its own");
});

const SENDERS = [
    ["a page", { id: "test", url: OTHER_DOC, origin: "https://other.example", tab: { id: 8, url: OTHER_DOC }, frameId: 0 }],
    ["a content script with no tab", { id: "test", url: OTHER_DOC }],
    ["another extension", { id: "other", url: "chrome-extension://other/popup.html" }],
    ["another extension naming our page", { id: "other", url: POPUP.url }],
    ["popup.html in a tab", { ...POPUP, tab: { id: 8, url: POPUP.url }, frameId: 0 }],
    ["popup.html in a frame", { ...POPUP, frameId: 2 }],
    ["the chat page", { id: "test", url: PAGE.url }],
    ["the side panel or DevTools panel", { id: "test", url: HUD_URL }],
    ["the offscreen document", { id: "test", url: "chrome-extension://test/offscreen.html" }],
    ["another site's page at the popup's path", { id: "test", url: "https://other.example/popup.html" }],
    ["a page of ours whose path ends in the popup's", { id: "test", url: "chrome-extension://test/x/popup.html" }],
    ["a path below the popup's", { id: "test", url: `${POPUP.url}/x` }],
    ["the popup's path in other letters", { id: "test", url: "chrome-extension://test/Popup.html" }],
    ["the popup's name in a query", { id: "test", url: "chrome-extension://test/chat.html?/popup.html" }],
    ["a sender with no address", { id: "test" }],
];
test("Q: only the extension's own popup is given a token or may use one", T, async () => {
    const tabs = SITE_TABS(), w = world({ tabs }), run = await w.settled(); shows(w, tabs, 8);
    for (const [name, from] of SENDERS) {
        const { data } = await listPopup(w);   // a live token, so that only the sender is wrong
        const list = await listPopup(w, from);
        assert.ok(!list?.data?.token, `${name}: no token`);
        const moved = await movePopup(w, run, data.token, from);
        assert.ok(moved?.error, `${name}: refused`);
        assert.deepEqual([await isOn(w, run, 7), await isOn(w, run, 8)], [true, false], `${name}: the run stays`);
    }
    // The address's query is not its path.
    const from = { ...POPUP, url: `${POPUP.url}?x` }, { data } = await listPopup(w, from);
    assert.deepEqual(await movePopup(w, run, data.token, from), { data: true });
});

test("Q: a move with no token, a wrong one, one of an earlier list, or one already used is refused", T, async () => {
    const tabs = SITE_TABS(), w = world({ tabs }), run = await w.settled(); shows(w, tabs, 8);
    assert.deepEqual(await movePopup(w, run, undefined), { error: CHOOSE_AGAIN }, "no list was made");
    const first = (await listPopup(w)).data.token;
    for (const t of [undefined, null, "", "x", {}, [first]]) assert.deepEqual(await movePopup(w, run, t), { error: CHOOSE_AGAIN }, JSON.stringify(t));
    const second = (await listPopup(w)).data.token;
    assert.notEqual(first, second);
    assert.deepEqual(await movePopup(w, run, first), { error: CHOOSE_AGAIN }, "an earlier list's");
    assert.ok(await isOn(w, run, 7));
    const both = await Promise.all([movePopup(w, run, second), movePopup(w, run, second)]);
    assert.deepEqual(both, [{ data: true }, { error: CHOOSE_AGAIN }], "one of two at once");
    assert.deepEqual(await movePopup(w, run, second), { error: CHOOSE_AGAIN }, "a used one");
});

test("Q: a list asked for while the move is being made ends the one the move came from", T, async () => {
    const tabs = SITE_TABS(), w = world({ tabs }), run = await w.settled(); shows(w, tabs, 8);
    const { token } = (await listPopup(w)).data;
    const [moved, list] = await Promise.all([movePopup(w, run, token), listPopup(w)]);
    assert.deepEqual(moved, { error: CHOOSE_AGAIN });
    assert.ok(await isOn(w, run, 7));
    assert.deepEqual(await movePopup(w, run, list.data.token), { data: true }, "the new one is good");
});

test("Q: a move that is refused leaves the list's token good for another session", T, async () => {
    const tabs = SITE_TABS(), w = world({ tabs }), run = await w.settled(); shows(w, tabs, 8);
    const { token } = (await listPopup(w)).data;
    assert.ok((await movePopup(w, "no-such-run", token)).error);
    assert.ok((await movePopup(w, 5, token)).error);
    assert.deepEqual(await movePopup(w, run, token), { data: true });
});

for (const [name, change] of [
    ["another tab is shown", (w, tabs, show) => { show.tab = 9; }],
    ["another tab of the same site is shown", (w, tabs, show) => { tabs.find((t) => t.id === 9).url = `${OTHER_DOC}/2`; show.tab = 9; }],
    ["the same tab shows another site", (w, tabs) => goThird(w, tabs)],
    ["the tab is closed", (w, tabs) => { tabs.splice(tabs.findIndex((t) => t.id === 8), 1); }],
    ["no normal window is left", (w, tabs, show) => { show.none = true; }],
]) for (const how of ["held", "saved"]) test(`Q: ${name} between the list and the move: a ${how} session stays where it was`, T, async () => {
    const first = how === "saved" ? await keptRun() : null, tabs = how === "saved" ? SITE_TABS().slice(1) : SITE_TABS();
    const w = first ? await evicted(first, { tabs }) : world({ tabs }), run = first ? first.hash : await w.settled();
    const show = shows(w, tabs, 8), { data } = await listPopup(w);
    assert.deepEqual(data.sessions.map((s) => s.hash), [run]);
    change(w, tabs, show); await flush(); w.reset();
    assert.deepEqual(await movePopup(w, run, data.token), { error: CHOOSE_AGAIN });
    assert.deepEqual([adoptsOn(w, 8), adoptsOn(w, 9), w.state().bgRuns.includes(run)], [0, 0, how === "held"]);
    if (how === "held") assert.ok(await isOn(w, run, 7));
});

test("Q: a saved session is resumed on the shown tab (control)", T, async () => {
    const first = await keptRun(), tabs = SITE_TABS().slice(1), w = await evicted(first, { tabs }); shows(w, tabs, 8);
    const { token } = (await listPopup(w)).data;
    assert.deepEqual(await movePopup(w, first.hash, token), { data: true });
    assert.ok(w.state().bgRuns.includes(first.hash) && await isOn(w, first.hash, 8));
});

for (const away of [false, true]) test(`Q: a move queued from the popup, its tab ${away ? "gone to another site before the step ends, is dropped and the person told" : "unchanged, is made at the step's end (control)"}`, T, async () => {
    const tabs = SITE_TABS(), { w, run, release, arm, steps } = await runningOn7({ tabs }); shows(w, tabs, 8);
    arm(); w.script.push(...steps); w.reset();
    const turn = w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: run, action: "send", text: "go on", surface: "hud" } }, hudOn(7, VAULT));
    assert.ok(await until(() => w.pageCallsTo(7).length === 1), "the turn's first page call is out on tab 7");
    const { token } = (await listPopup(w)).data;
    assert.ok((await movePopup(w, run, token)).data?.queued, "queued");
    assert.deepEqual(await movePopup(w, run, token), { error: CHOOSE_AGAIN }, "a queued move uses the token");
    if (away) { goThird(w, tabs); await flush(); }
    release(); await turn;
    assert.ok(await until(() => w.ended(run))); await flush(10);
    const told = w.since().filter(([, m]) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-note" && /was not moved/.test(m.event.text)).length;
    assert.deepEqual([adoptsOn(w, 8), w.pageCallsTo(8).length, told, await dropsOf(w, run)], away ? [0, 0, 1, [["other-site", 8]]] : [1, 1, 0, []]);
});

test("Q: a worker that stopped after the list holds no token for the move", T, async () => {
    const first = await keptRun(); shows(first.w, SITE_TABS(), 8);
    const { token } = (await listPopup(first.w)).data;
    const tabs = SITE_TABS().slice(1), next = await evicted(first, { tabs }); shows(next, tabs, 8);
    assert.deepEqual(await movePopup(next, first.hash, token), { error: CHOOSE_AGAIN });
    assert.equal(next.state().bgRuns.includes(first.hash), false);
});

test("Q: a tab privacy mode covers gets no list and no token, and a move to one covered after the list is refused", T, async () => {
    const tabs = SITE_TABS(), w = world({ tabs }), run = await w.settled(); shows(w, tabs, 8);
    const { token } = (await listPopup(w)).data;
    w.bg.setLocal({ privacyMode: tabsOnly(8) }); await flush();
    assert.deepEqual(await movePopup(w, run, token), { error: PLACEMENT_TAB });
    assert.deepEqual(await listPopup(w), { error: PLACEMENT_TAB });
    w.bg.setLocal({ privacyMode: tabsOnly() }); await flush();
    assert.deepEqual(await movePopup(w, run, token), { error: CHOOSE_AGAIN }, "a refused list ends the one before it");
    assert.ok(await isOn(w, run, 7));
});

for (const url of ["chrome-extension://test/chat.html", "chrome://extensions/", "file:///x/secret.html", "about:blank", undefined]) test(`Q: a tab on ${url?.split("//")[0] ?? "no address the extension may read"} gets no list`, T, async () => {
    const tabs = SITE_TABS(), w = world({ tabs }); await w.settled(); shows(w, tabs, 8);
    tabs.find((t) => t.id === 8).url = url;
    assert.deepEqual(await listPopup(w), { error: NOT_WEB });
});

for (const [level, lists] of [["off", {}], ["one that can ask", { ml_site_visible: ["https://other.example"] }], ["denied", { ml_site_denied: ["https://other.example"] }], ["allowed (control)", null]]) test(`Q: a session brought to a site that is ${level} works on its page; the page's own calls are ${lists ? "refused" : "answered"}`, T, async () => {
    const local = lists ? { ml_site_always: ["https://vault.test", "https://site.example"], ...lists } : {};
    const tabs = SITE_TABS(), w = world({ tabs, local }), run = await w.settled(); shows(w, tabs, 8);
    const pageAsks = async (tab, url) => plain(await Promise.all(["LIST_MODELS", "MODEL_CAPS", "FETCH_LLM"].map(async (type) => !/may not use window\.ml|not approved|not allowed/i.test((await w.bg.send({ type, payload: {} }, shellOn(tab, url)))?.error ?? ""))));
    const answered = [!lists, !lists, !lists];
    // The same calls from an allowed site's page are not refused: the refusal is that site's own.
    const judged = async (when) => assert.deepEqual([await pageAsks(8, OTHER_DOC), await pageAsks(9, SITE)], [answered, [true, true, true]], when);
    await judged("before");
    assert.deepEqual(await movePopup(w, run, (await listPopup(w)).data.token), { data: true });
    w.reset();
    const { body } = await w.followUp(run, [pageInfo], hudOn(8, OTHER_DOC));
    assert.equal(w.pageCallsTo(8).length, 1, "the run's page call reaches the tab");
    assert.ok(toolResults(body).some((r) => r.includes("PAGE-SECRET")), "and the model reads its answer");
    await judged("after");
});

test("Q: with no normal window there is no list, and the popup's list leaves the HUD's own as it was", T, async () => {
    const tabs = SITE_TABS(), w = world({ tabs }), run = await w.settled(), show = shows(w, tabs, 9);
    show.none = true;
    assert.deepEqual(await listPopup(w), { error: NOT_WEB });
    show.none = false; await listPopup(w);
    assert.deepEqual((await listPopup(w, hudOn(8, OTHER_DOC))).data.map((s) => s.hash), [run], "a bare list, as before");
    assert.deepEqual(await bring8(w, run), { data: true });
    assert.ok(await isOn(w, run, 8), "on the HUD's own tab, not the one the popup's list was for");
});
