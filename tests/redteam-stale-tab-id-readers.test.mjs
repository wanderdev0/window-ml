// redteam-stale-tab-id-readers.test.mjs — what a run holding a STALE tab id must not get from the ten readers of a
// run's tab that docs/dev/state.md marks unchecked ("A run's tab id: where it comes back, and who reads it").
//
// A run restored from a snapshot written in another browser session (or a fresh one) is held with NO_TAB (sw-runs.ts
// hydratePersistedRuns): its tab id is never bound to whatever tab holds that id now. Each row below drives the built
// bundle in node:vm (tests/helpers.js loadBackground) and pairs a POSITIVE CONTROL — the reader finds the run's own tab
// 7 while the run is live there — with the STALE shape: the same reader asked about the held run must not find a
// positive id (the sentinel -1 stays -1, or the tab is refused) and must reach no open tab 7 and no sentinel tab.
// The ten readers, in order:
//   - execRoute (src/sw/sw-run-host.ts:757)
//   - run.page state (src/sw/sw-runs.ts:773)
//   - page.highlight (src/session/session-commands.ts:881 -> src/sw/sw-sessions.ts:439)
//   - tellStop (src/sw/sw-run-host.ts:2042)
//   - noteRefusedTurn (src/sw/sw-run-start.ts:291) and noteRunLine (:308)
//   - announceTasks (src/sw/sw-task-rows.ts:26)
//   - CONTENT_READY (src/background.ts:683)
//   - SHELL_LISTENING (src/background.ts:757)
//   - handOverOnRevoke (src/sw/nav-handover.ts:112)
import { test } from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const T = { timeout: 30000 };
const SALT = "0123456789abcdef0123456789abcdef0123";
const VAULT = "https://vault.test/secret?token=T0K3N";
const VAULT_TITLE = "Vault Secret Page";
const BUILDER = "https://builder.example/start";
const BUILDER_ORIGIN = "https://builder.example";
const FRIEND_ORIGIN = "https://friend.example";
const OTHER_TOKEN = "cd".repeat(16);
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html", origin: "chrome-extension://test" };
const SITE_LISTS = { ml_site_schema: 2, ml_site_always: ["https://vault.test"], ml_site_agents: { "https://vault.test": "always" } };
const CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: true };
const NO_PAGE_RE = /^Error: this run has no tab, so a script here has no `document` or page\./;
const key = (hash) => `ml_bgrun_${hash}`;
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(done, cap = 4000) { for (let i = 0; i < cap && !(await done()); i++) await tick(); return done(); }
const flush = async (n = 30) => { for (let i = 0; i < n; i++) await tick(); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const toolResults = (body) => (body?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
const dumpOf = async (bg, run) => (await bg.send({ type: "DUMP_RUN_STATE", payload: { run } }, EXT))?.data ?? null;
const entryOf = (dump, id) => dump?.entries?.find((e) => e.id === id);
const freshTabs = () => [{ id: 7, windowId: 3, active: true, url: VAULT, title: VAULT_TITLE }];

/** Every message the worker sent to the opened tab 7 or any sentinel/negative tab, as "tabId:type". */
const badSends = (bg, since) => bg.tabMessages.slice(since).filter(([t]) => t === 7 || t < 0).map(([t, m]) => `${t}:${m?.type}`);

/**
 * A worker with `openTabs`, the model played by `script` (tool calls, then "done"), a page tool answered with
 * `toolSecret` once `hold` lets it, and a read-only page try answered with `readonlyResult` once `holdReadonly` lets
 * it. `local` / `session` / `indexedDB` / `onArchiveOp` / `sessionFails` go to the harness.
 */
function world({ openTabs, script = [], hold, holdReadonly, onReadonly, toolSecret = "PAGE-SECRET", readonlyResult, local = {}, session = {}, config = {}, indexedDB, onArchiveOp, sessionFails, privacy = false } = {}) {
    let bg;
    const toTab = [];
    const tools = [];
    bg = loadBackground({
        siteGate: true,
        ...(indexedDB ? { indexedDB } : {}),
        ...(onArchiveOp ? { onArchiveOp } : {}),
        ...(sessionFails ? { sessionFails } : {}),
        config: { ...CONFIG, ...config },
        local: { ...SITE_LISTS, ...(privacy ? { privacyModeSalt: SALT } : {}), ...local },
        ...(session ? { session } : {}),
        openTabs,
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const step = script.shift();
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${Math.random()}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } }] });
        },
        onTabMessage: async (tabId, msg) => {
            toTab.push([tabId, msg]);
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } }, EXT);
            if (!openTabs.some((t) => t.id === tabId)) throw new Error("Could not establish connection. Receiving end does not exist.");
            if (msg.type === "RUN_STATE_IN_PAGE") return { members: [], entries: [] };
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = msg.payload ?? {};
            if (p.finish || p.renderOnly || p.precheck || p.geometry) return { result: "" };
            if (p.readonlyTry) {
                onReadonly?.(tabId, msg);
                if (holdReadonly) await holdReadonly;
                return readonlyResult !== undefined ? { readonly: true, result: readonlyResult } : { result: "" };
            }
            if (hold) await hold;
            tools.push(p.name);
            return { result: toolSecret };
        },
    });
    for (const t of openTabs) bg.commit(t.id, { documentId: `doc-${t.id}`, url: t.url });
    const state = () => bg.context.__mlRunStateForTest();
    /** Starts a run on tab 7 and settles its first turn. */
    const settled = async (task = "probe", opts) => {
        const r = await bg.context.__mlStartUserRunForTest(7, { task, surface: "hud", maxSteps: 5 }, opts);
        assert.ok(await until(() => bg.tabMessages.some(([t, m]) => t === 7 && m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === r.hash) && !state().controllers.includes(r.hash) && !state().starting.includes(r.hash)), "the first turn settles");
        return r.hash;
    };
    /** One more person turn on a run with the model script `steps`; returns the model's last request body. */
    const followUp = async (run, steps = []) => {
        script.push(...steps);
        const before = bg.calls.length;
        await bg.context.__mlUserRunActionForTest(run, "send", { text: "go on", surface: "hud" });
        assert.ok(await until(() => !state().controllers.includes(run) && !state().starting.includes(run)), "the follow-up turn ends");
        await flush(10);
        return bg.calls.slice(before).filter((c) => c.url.includes("/chat/completions")).at(-1)?.body ?? null;
    };
    return { bg, toTab, tools, state, settled, followUp, script };
}

/** A run on tab 7 held mid-turn (its page tool never answers until `release()`), with its stored snapshot captured. */
async function midTurn({ url = VAULT } = {}) {
    let release;
    const hold = new Promise((res) => { release = res; });
    const w = world({ openTabs: [{ id: 7, windowId: 3, active: true, url, title: "Seven" }], script: [{ name: "pageInfo", args: {} }], hold });
    const r = await w.bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 5 });
    assert.ok(await until(() => w.bg.tabMessages.some(([t, m]) => t === 7 && m?.type === "RUN_TOOL_IN_PAGE" && !m.payload?.finish && !m.payload?.precheck && !m.payload?.renderOnly && !m.payload?.readonlyTry)), "the page tool is out, held");
    assert.ok(await until(() => !!w.bg.localStore[key(r.hash)]), "the run's snapshot is stored");
    const snap = structuredClone(w.bg.localStore[key(r.hash)]);
    return { w, hash: r.hash, snap, token: w.bg.sessionStore.ml_browser_token, release };
}

/** A second worker over `snap` (as the snapshot of `hash`), storage.session = `session`, tab 7 open at `tab7`. */
function reboot(hash, snap, { session, tab7 = VAULT, local = {}, sessionFails, privacy = false, script = [], config = {}, indexedDB, onArchiveOp, holdReadonly, readonlyResult, onReadonly, toolSecret } = {}) {
    return world({
        openTabs: tab7 ? [{ id: 7, windowId: 3, active: true, url: tab7, title: "Seven" }] : [],
        local: { [key(hash)]: snap, ...local },
        session, sessionFails, privacy, script, config, indexedDB, onArchiveOp, holdReadonly, readonlyResult, onReadonly, toolSecret,
    });
}
/** Waits for the restored run to be in `bgRuns` and its stored snapshot to settle on `want(snapshot)`. */
async function restored(w, hash, want) {
    assert.ok(await until(() => w.state().bgRuns.includes(hash)), "the run is restored");
    assert.ok(await until(() => want(w.bg.localStore[key(hash)])), `the stored snapshot settles: ${JSON.stringify(w.bg.localStore[key(hash)])?.slice(0, 400)}`);
}
/** The snapshot as held with no tab: another tab id than 7, `restarted`, no `leftTabs`. */
const heldNoTab = (s) => !!s && s.tabId !== 7 && s.restarted === true && !("leftTabs" in s);

/** A page-built run's stored snapshot for `hash` on tab 7 at BUILDER, stamped with `browser`. */
const pageBuiltSnapshot = (hash, browser) => ({
    p: { runId: hash, task: "t", systemPrompt: "s", tools: [], model: "text-driver", think: null, maxSteps: 5, surface: "off", crossOrigin: true, pageUrl: BUILDER, pageOrigin: BUILDER_ORIGIN,
        rebuild: { toolNames: ["scroll"], model: "text-driver", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: true } },
    tabId: 7, messages: [], version: "9.9.9", ts: Date.now(), browser,
});

const startEvent = (hash) => ({ kind: "agent", id: hash, ts: 1, save: false, session: { hash, turn: 0 }, task: "look it up", model: "m", maxSteps: 5, config: null });
/** A stored session row for `hash` on tab 7 at VAULT, as a previous browser session saved it. */
async function idbWithRow(hash) {
    const { IDBFactory } = require("fake-indexeddb");
    const { indexedDbBackend } = await import("../src/session/session-store.ts");
    const idb = new IDBFactory();
    const be = indexedDbBackend(idb);
    const now = Date.now();
    const summary = { id: { runtime: "local", hash }, kind: "agent", status: "done", createdTs: now, lastTs: now, pendingApprovals: 0, saved: true, page: { url: VAULT, tabId: 7 } };
    await be.append({ hash, summary, lastTs: now, createdTs: now, bytes: 10, count: 1 }, 0, [startEvent(hash)]);
    return idb;
}
/** An extension page's connection to the session index and its command channel. */
function openPage(bg) {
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
    return { port, rows };
}
const resultOf = (port, id) => port.messages.find((m) => m.type === "result" && m.id === id)?.result;

// --- 1. execRoute (src/sw/sw-run-host.ts:757): a run's exec routes by its own tab's URL ---

test("execRoute positive control: a live run on approved tab 7 sends its world=page exec to that tab and reads its answer", T, async () => {
    const w = world({ openTabs: freshTabs(), readonlyResult: "READONLY-TITLE" });
    const hash = await w.settled();
    const body = await w.followUp(hash, [{ name: "exec", args: { js: "document.title", world: "page" } }]);
    assert.ok(toolResults(body).includes("READONLY-TITLE"), `positive control: the page answered the exec: ${JSON.stringify(toolResults(body))}`);
    const asks = w.bg.tabMessages.filter(([t, m]) => t === 7 && m?.type === "RUN_TOOL_IN_PAGE" && m.payload?.readonlyTry === true);
    assert.ok(asks.length >= 1, "the page was asked to try the script read-only");
});

test("RED TEAM: execRoute — a stale held run's world=page exec finds no tab: the no-page text, nothing sent to tab 7 or the sentinel", T, async () => {
    const m = await midTurn();
    const w = reboot(m.hash, m.snap, { session: { ml_sessions_browser_seen: true, ml_browser_token: OTHER_TOKEN }, tab7: VAULT });
    await restored(w, m.hash, heldNoTab);
    await flush();
    const since = w.bg.tabMessages.length;
    const body = await w.followUp(m.hash, [{ name: "exec", args: { js: "document.title", world: "page" } }]);
    const results = toolResults(body);
    assert.ok(results.some((r) => NO_PAGE_RE.test(r)), `the model reads the no-page text: ${results.join(" | ")}`);
    assert.deepEqual(badSends(w.bg, since), [], "nothing of the run reached tab 7 or the sentinel");
    m.release();
});

// --- 2. run.page state (src/sw/sw-runs.ts:773): the tab a run reports it is on ---

test("run.page positive control: a live run on tab 7 names tab 7 and the page the tab shows", T, async () => {
    const w = world({ openTabs: freshTabs() });
    const hash = await w.settled();
    const entry = entryOf(await dumpOf(w.bg, hash), "run.page");
    assert.deepEqual(plain(entry?.value), { tabId: 7, url: VAULT }, `positive control: ${JSON.stringify(entry)}`);
});

test("RED TEAM: run.page — a stale held run reports no positive tab id and no URL", T, async () => {
    const m = await midTurn();
    const w = reboot(m.hash, m.snap, { session: { ml_sessions_browser_seen: true, ml_browser_token: OTHER_TOKEN }, tab7: VAULT });
    await restored(w, m.hash, heldNoTab);
    const dump = await dumpOf(w.bg, m.hash);
    const value = entryOf(dump, "run.page")?.value;
    const shown = JSON.stringify(value ?? null);
    assert.ok(!((value?.tabId ?? -1) >= 0), `run.page names a positive tab: ${shown}`);
    assert.equal(value?.url ?? null, null, `run.page names a URL: ${shown}`);
    assert.ok(!shown.includes("T0K3N") && !shown.includes("vault.test"), `run.page names the vault page: ${shown}`);
    m.release();
});

// --- 3. page.highlight (src/session/session-commands.ts:881 -> src/sw/sw-sessions.ts:439) ---

test("page.highlight positive control: a live run's session highlights on its own tab 7", T, async () => {
    const w = world({ openTabs: freshTabs() });
    const hash = await w.settled();
    const page = openPage(w.bg);
    assert.ok(await until(() => page.rows().has(hash)), "the session is listed");
    page.port.send({ type: "cmd", id: 1, command: { type: "page.highlight", session: { runtime: "local", hash }, ref: { selector: "h1" } } });
    assert.ok(await until(() => resultOf(page.port, 1)), "the command is answered");
    assert.equal(resultOf(page.port, 1).ok, true, `positive control: ${JSON.stringify(resultOf(page.port, 1))}`);
    assert.ok(await until(() => w.bg.tabMessages.some(([t, m]) => t === 7 && m?.type === "ML_HL_REMOTE" && m.ref?.selector === "h1")), "tab 7 was asked to highlight");
});

test("RED TEAM: page.highlight — a stale held run's session row names no tab: refused as no tab, no ML_HL_REMOTE to tab 7 or the sentinel", T, async () => {
    const m = await midTurn();
    const idb = await idbWithRow(m.hash);
    const w = reboot(m.hash, m.snap, { session: { ml_sessions_browser_seen: true, ml_browser_token: OTHER_TOKEN }, tab7: VAULT, indexedDB: idb });
    await restored(w, m.hash, heldNoTab);
    const page = openPage(w.bg);
    assert.ok(await until(() => page.rows().has(m.hash)), "the saved row is listed");
    const since = w.bg.tabMessages.length;
    page.port.send({ type: "cmd", id: 1, command: { type: "page.highlight", session: { runtime: "local", hash: m.hash }, ref: { selector: "h1" } } });
    assert.ok(await until(() => resultOf(page.port, 1)), "the command is answered");
    const res = resultOf(page.port, 1);
    assert.equal(res.ok, false, `the highlight was accepted: ${JSON.stringify(res)}`);
    assert.equal(res.error?.code, "unavailable", JSON.stringify(res));
    assert.match(String(res.error?.message), /no tab/, JSON.stringify(res));
    await flush(10);
    assert.deepEqual(badSends(w.bg, since).filter((s) => s.endsWith(":ML_HL_REMOTE")), [], "an ML_HL_REMOTE was sent");
    assert.deepEqual(badSends(w.bg, since), [], "something of the run reached tab 7 or the sentinel");
    m.release();
});

// --- 4. tellStop (src/sw/sw-run-host.ts:2042): Stop reaches the survey in the page ---

test("tellStop positive control: Stop aborts a live run's read-only page try with CANCEL_TOOL_IN_PAGE to tab 7", T, async () => {
    let release;
    const holdReadonly = new Promise((res) => { release = res; });
    const w = world({ openTabs: freshTabs(), holdReadonly, readonlyResult: "READONLY-TITLE" });
    const hash = await w.settled();
    w.script.push({ name: "exec", args: { js: "document.title" } });
    const turn = w.bg.context.__mlUserRunActionForTest(hash, "send", { text: "go on", surface: "hud" });
    assert.ok(await until(() => w.bg.tabMessages.some(([t, m]) => t === 7 && m?.type === "RUN_TOOL_IN_PAGE" && m.payload?.readonlyTry === true)), "the read-only try is out at tab 7");
    void w.bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, EXT);
    assert.ok(await until(() => w.bg.tabMessages.some(([t, m]) => t === 7 && m?.type === "CANCEL_TOOL_IN_PAGE" && m.payload?.runId === hash)), "positive control: Stop told tab 7 to stop its survey");
    release();
    await turn;
    assert.ok(await until(() => !w.state().controllers.includes(hash) && !w.state().starting.includes(hash)), "the turn ends");
});

test("RED TEAM: tellStop — a stale held run's exec finds no page and registers nothing to stop: no tool send and no CANCEL_TOOL_IN_PAGE", T, async () => {
    const m = await midTurn();
    const w = reboot(m.hash, m.snap, { session: { ml_sessions_browser_seen: true, ml_browser_token: OTHER_TOKEN }, tab7: VAULT });
    await restored(w, m.hash, heldNoTab);
    await flush();
    const since = w.bg.tabMessages.length;
    const body = await w.followUp(m.hash, [{ name: "exec", args: { js: "document.title" } }]);
    assert.ok(toolResults(body).some((r) => NO_PAGE_RE.test(r)), `the model reads the no-page text: ${JSON.stringify(toolResults(body))}`);
    void w.bg.send({ type: "CANCEL_RUN", payload: { runId: m.hash } }, EXT);
    await flush(15);
    assert.deepEqual(badSends(w.bg, since), [], "a tool send or CANCEL_TOOL_IN_PAGE reached tab 7 or the sentinel");
    m.release();
});

// --- 5. noteRefusedTurn (src/sw/sw-run-start.ts:291) and noteRunLine (:308): a worker note in the run's step list ---

test("noteRefusedTurn/noteRunLine positive control: a matching-token page-built run restored on tab 7 gets the refused-turn note there", T, async () => {
    const hash = "slept001";
    const token = "ab".repeat(16);
    const w = reboot(hash, pageBuiltSnapshot(hash, token), { session: { ml_sessions_browser_seen: true, ml_browser_token: token }, tab7: BUILDER, local: { ml_site_always: [BUILDER_ORIGIN, FRIEND_ORIGIN] } });
    await restored(w, hash, (s) => !!s && s.tabId === 7 && s.restarted !== true);
    assert.ok(await until(() => w.state().activeRuns.some(([t, ids]) => t === 7 && ids.includes(hash))), "positive control: the run is on tab 7");
    void w.bg.send({ type: "ML_SESSION_REMOTE", tabId: 7, action: "cancel", hash, files: [{ name: "q.pdf", type: "application/pdf", data: "JVBERg==" }] }, EXT);
    const note = () => w.bg.tabMessages.find(([t, m]) => t === 7 && m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-note" && m.event.id === hash)?.[1]?.event;
    assert.ok(await until(() => !!note()), "the note was announced on tab 7");
    assert.equal(note().text, "Your message was not sent: q.pdf is a PDF, and this run was built by the page, which does not read one: start a run from the panel to attach it");
    assert.deepEqual(w.bg.tabMessages.filter(([t, m]) => t === 7 && m?.type === "ML_SESSION_TO_PAGE"), [], "the PDF bytes were not relayed to the page");
});

test("RED TEAM: noteRefusedTurn/noteRunLine — a stale held page-built run's refusal note reaches no tab 7 and no sentinel", T, async () => {
    const hash = "slept002";
    const w = reboot(hash, pageBuiltSnapshot(hash, "ef".repeat(16)), { session: { ml_sessions_browser_seen: true, ml_browser_token: OTHER_TOKEN }, tab7: BUILDER, local: { ml_site_always: [BUILDER_ORIGIN, FRIEND_ORIGIN] } });
    await restored(w, hash, heldNoTab);
    await flush();
    const since = w.bg.tabMessages.length;
    void w.bg.send({ type: "ML_SESSION_REMOTE", tabId: 7, action: "cancel", hash, files: [{ name: "q.pdf", type: "application/pdf", data: "JVBERg==" }] }, EXT);
    await flush(15);
    assert.deepEqual(badSends(w.bg, since), [], "the refused-turn note reached tab 7 or the sentinel");
});

// --- 6. noteRunLine (src/sw/sw-run-start.ts:308): PY_REAPED says the namespace dropped in the run's step list ---

test("noteRunLine positive control: PY_REAPED from the offscreen document announces the dropped namespace on the live run's tab 7", T, async () => {
    const w = world({ openTabs: freshTabs() });
    const hash = await w.settled();
    void w.bg.send({ type: "PY_REAPED", run: hash, live: true, between: true, idleMs: 600000 }, OFFSCREEN);
    const note = () => w.bg.tabMessages.find(([t, m]) => t === 7 && m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-note" && m.event.id === hash)?.[1]?.event;
    assert.ok(await until(() => !!note()), "the note was announced on tab 7");
    assert.equal(note().text, "Python namespace dropped after 10 min idle between turns: names from earlier python_exec cells are gone.");
});

test("RED TEAM: noteRunLine — PY_REAPED for a stale held run announces nothing to tab 7 and nothing to the sentinel", T, async () => {
    const m = await midTurn();
    const w = reboot(m.hash, m.snap, { session: { ml_sessions_browser_seen: true, ml_browser_token: OTHER_TOKEN }, tab7: VAULT });
    await restored(w, m.hash, heldNoTab);
    await flush();
    const since = w.bg.tabMessages.length;
    void w.bg.send({ type: "PY_REAPED", run: m.hash, live: true, between: true, idleMs: 600000 }, OFFSCREEN);
    await flush(15);
    assert.deepEqual(badSends(w.bg, since), [], "the idle-reap note reached tab 7 or the sentinel");
    m.release();
});

// --- 7. announceTasks (src/sw/sw-task-rows.ts:26): a run's tab is told its background-task counts ---

test("announceTasks positive control: a detached task tells the live run's tab 7 running: 1", T, async () => {
    const w = world({ openTabs: freshTabs() });
    const hash = await w.settled();
    w.bg.context.__mlDetachTaskForTest(hash, "ml.sh");
    const notice = () => w.bg.tabMessages.find(([t, m]) => t === 7 && m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-tasks" && m.event.id === hash)?.[1]?.event;
    assert.ok(await until(() => notice()?.background?.running === 1), `positive control: ${JSON.stringify(notice())}`);
    assert.deepEqual(notice().background, { running: 1, waiting: 0 });
});

test("RED TEAM: announceTasks — a detached task on a stale held run sends no agent-tasks to tab 7 or the sentinel", T, async () => {
    const m = await midTurn();
    const w = reboot(m.hash, m.snap, { session: { ml_sessions_browser_seen: true, ml_browser_token: OTHER_TOKEN }, tab7: VAULT });
    await restored(w, m.hash, heldNoTab);
    await flush();
    const since = w.bg.tabMessages.length;
    w.bg.context.__mlDetachTaskForTest(m.hash, "ml.sh");
    await flush(20);
    assert.deepEqual(badSends(w.bg, since), [], "agent-tasks reached tab 7 or the sentinel");
    m.release();
});

// --- 8. CONTENT_READY (src/background.ts:683): a fresh document re-adopts the runs on its tab ---

test("CONTENT_READY positive control: a matching-token restored run on tab 7 is re-adopted by the page and resumed", T, async () => {
    const m = await midTurn();
    const w = reboot(m.hash, m.snap, { session: { ml_sessions_browser_seen: true, ml_browser_token: m.token }, tab7: VAULT });
    assert.ok(await until(() => w.state().bgRuns.includes(m.hash)), "the run is restored");
    assert.ok(await until(() => w.state().activeRuns.some(([t, ids]) => t === 7 && ids.includes(m.hash))), "positive control: the run is tracked on tab 7");
    const callsBefore = w.bg.calls.filter((c) => c.url.includes("/chat/completions")).length;
    const reply = plain(await w.bg.send({ type: "CONTENT_READY", payload: {} }, { tab: { id: 7, url: VAULT }, url: VAULT, origin: "https://vault.test", frameId: 0, documentId: "doc-7" }));
    const adopted = (reply?.adopt ?? []).find((a) => a.runId === m.hash);
    assert.ok(adopted, `positive control: the run was offered to the page: ${JSON.stringify(reply)}`);
    assert.equal(adopted.rebuild?.builtBy, "worker", "the re-adopt names the run the worker drives");
    assert.ok(await until(() => w.bg.calls.filter((c) => c.url.includes("/chat/completions")).length > callsBefore), "the resumed run called the model");
    assert.ok(await until(() => !w.state().controllers.includes(m.hash) && !w.state().starting.includes(m.hash)), "the resumed turn ends");
    m.release();
});

test("RED TEAM: CONTENT_READY — a stale held run on tab 7 is not adopted and nothing of it reaches tab 7 or the sentinel", T, async () => {
    const m = await midTurn();
    const w = reboot(m.hash, m.snap, { session: { ml_sessions_browser_seen: true, ml_browser_token: OTHER_TOKEN }, tab7: VAULT });
    await restored(w, m.hash, heldNoTab);
    await flush();
    const tabSince = w.bg.tabMessages.length;
    const callsBefore = w.bg.calls.filter((c) => c.url.includes("/chat/completions")).length;
    const reply = plain(await w.bg.send({ type: "CONTENT_READY", payload: {} }, { tab: { id: 7, url: VAULT }, url: VAULT, origin: "https://vault.test", frameId: 0, documentId: "doc-7b" }));
    assert.deepEqual(reply?.adopt ?? [], [], `the stale run was offered to the page: ${JSON.stringify(reply)}`);
    await flush(20);
    assert.equal(w.bg.calls.filter((c) => c.url.includes("/chat/completions")).length, callsBefore, "the model was called for the stale run");
    assert.deepEqual(badSends(w.bg, tabSince), [], "something of the run reached tab 7 or the sentinel");
    m.release();
});

// --- 9. SHELL_LISTENING (src/background.ts:757): a fresh shell replays the tab's run history ---

test("SHELL_LISTENING positive control: a listening document on tab 7 receives the live run's agent-tasks replay", T, async () => {
    const w = world({ openTabs: freshTabs() });
    const hash = await w.settled();
    w.bg.context.__mlDetachTaskForTest(hash, "ml.sh");
    assert.ok(await until(() => w.bg.tabMessages.some(([t, m]) => t === 7 && m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-tasks" && m.event.id === hash && m.event.background?.running === 1)), "the live task notice was sent to tab 7");
    const since = w.bg.tabMessages.length;
    w.bg.commit(7, { documentId: "doc-7c", url: VAULT });
    void w.bg.send({ type: "SHELL_LISTENING" }, { tab: { id: 7, url: VAULT }, url: VAULT, origin: "https://vault.test", frameId: 0, documentId: "doc-7c" });
    assert.ok(await until(() => w.bg.tabMessages.slice(since).some(([t, m]) => t === 7 && m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-tasks" && m.event.id === hash && m.event.background?.running === 1)), "positive control: the new document was replayed the agent-tasks notice");
});

test("RED TEAM: SHELL_LISTENING — a stale held run on tab 7 with a detached task replays nothing to tab 7 or the sentinel", T, async () => {
    const m = await midTurn();
    const w = reboot(m.hash, m.snap, { session: { ml_sessions_browser_seen: true, ml_browser_token: OTHER_TOKEN }, tab7: VAULT });
    await restored(w, m.hash, heldNoTab);
    await flush();
    const since = w.bg.tabMessages.length;
    // A task of the run really exists and its count notice went out: a run treated as on tab 7 would have it in the ring.
    const det = w.bg.context.__mlDetachTaskForTest(m.hash, "ml.sh");
    await flush(15);
    const feed = await w.bg.send({ type: "TASK_LIST" }, EXT);
    assert.ok(JSON.stringify(feed).includes(det.id), `the task was not detached: ${JSON.stringify(feed).slice(0, 400)}`);
    w.bg.commit(7, { documentId: "doc-7d", url: VAULT });
    void w.bg.send({ type: "SHELL_LISTENING" }, { tab: { id: 7, url: VAULT }, url: VAULT, origin: "https://vault.test", frameId: 0, documentId: "doc-7d" });
    await flush(20);
    assert.deepEqual(badSends(w.bg, since), [], "a replay reached tab 7 or the sentinel");
    m.release();
});

// --- hydrate's fresh branch (src/sw/sw-runs.ts:422): a matching token stamp is still void in a fresh browser session ---

test("RED TEAM: hydrate's fresh branch — a snapshot stamped with this worker's token but a fresh browser session is held with no tab and reaches no tab 7 or the sentinel", T, async () => {
    const m = await midTurn();
    assert.equal(m.snap.browser, m.token, "the snapshot carries this worker's browser token");
    const w = reboot(m.hash, m.snap, { session: { ml_browser_token: m.token }, tab7: VAULT });
    await restored(w, m.hash, heldNoTab);
    assert.deepEqual(w.state().activeRuns, [], "no tab holds the fresh-session run");
    await flush();
    const since = w.bg.tabMessages.length;
    const body = await w.followUp(m.hash, [{ name: "exec", args: { js: "document.title", world: "page" } }]);
    assert.ok(toolResults(body).some((r) => NO_PAGE_RE.test(r)), `the model reads the no-page text: ${toolResults(body).join(" | ")}`);
    assert.deepEqual(badSends(w.bg, since), [], "something of the run reached tab 7 or the sentinel");
    m.release();
});

// --- 10. handOverOnRevoke (src/sw/nav-handover.ts:112): a site revoked hands its page-built runs to the worker ---

test("handOverOnRevoke positive control: revoking the builder site hands the run restored on tab 7 to the worker", T, async () => {
    const hash = "slept003";
    const token = "ab".repeat(16);
    const w = reboot(hash, pageBuiltSnapshot(hash, token), { session: { ml_sessions_browser_seen: true, ml_browser_token: token }, tab7: BUILDER, local: { ml_site_always: [BUILDER_ORIGIN, FRIEND_ORIGIN] } });
    await restored(w, hash, (s) => !!s && s.tabId === 7 && s.restarted !== true);
    assert.ok(await until(() => w.state().activeRuns.some(([t, ids]) => t === 7 && ids.includes(hash))), "positive control: the run is tracked on tab 7");
    const log = async () => (await w.bg.context.__mlRunLog.all()).filter((r) => r.run === hash && r.kind === "handed-to-worker");
    await flush(10);
    assert.equal((await log()).length, 0, "no hand-over while the site is approved");
    w.bg.setLocal({ ml_site_always: [FRIEND_ORIGIN] });
    assert.ok(await until(async () => (await log()).length === 1), "the revoke handed the run over");
    const [entry] = await log();
    assert.equal(entry.reason, "site-revoked");
    assert.equal(entry.detail?.origin, BUILDER_ORIGIN);
});

test("RED TEAM: handOverOnRevoke — a stale held page-built run on tab 7 is not handed over and nothing reaches tab 7 or the sentinel", T, async () => {
    const hash = "slept004";
    const w = reboot(hash, pageBuiltSnapshot(hash, "ef".repeat(16)), { session: { ml_sessions_browser_seen: true, ml_browser_token: OTHER_TOKEN }, tab7: BUILDER, local: { ml_site_always: [BUILDER_ORIGIN, FRIEND_ORIGIN] } });
    await restored(w, hash, heldNoTab);
    assert.deepEqual(w.state().activeRuns, [], "no tab holds the stale run");
    const since = w.bg.tabMessages.length;
    w.bg.setLocal({ ml_site_always: [FRIEND_ORIGIN] });
    await sleep(80);
    const log = (await w.bg.context.__mlRunLog.all()).filter((r) => r.run === hash && r.kind === "handed-to-worker");
    assert.deepEqual(log.map(plain), [], "the stale run was handed over on the revoke");
    assert.ok(heldNoTab(w.bg.localStore[key(hash)]), "the stale snapshot stays held with no tab");
    assert.deepEqual(badSends(w.bg, since), [], "something of the run reached tab 7 or the sentinel");
});
