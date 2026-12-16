// stale-tab-callers.test.mjs — each caller of `runCovered` (src/sw/run-covered.ts) judges a run by its recorded pages, not by its tab id alone.
//
// A STALE tab id is one the privacy switch no longer lists (a missed rebind, a reused id). Every row here holds the tab id
// unlisted and the run's recorded page held by URL hash, so a caller reverted to tab-only judgement reads the run as uncovered:
// gate 1 of hostTurn, `ml.current` in an approved exec, `currentEnv` (the run's pages, then the tab's live URL) and the task feed.
// Not here: the task feed's `[page?.url]` extra (sw-task-feed.ts:47). `runPageUrls` already reads the same index row's page by the run's hash,
// so no input tells the two apart except a row changing between the feed's read and its lookup; deleting the session there takes its task rows with it.
// The run-covered rule itself is stale-tab-run-covered.test.mjs; the end-to-end redteam rows are redteam-stale-tab-id-privacy.test.mjs.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");


// --- a scripted chrome for the rows that call a module directly: storage and tabs, with a spy on `tabs.get` ---
let L = {}, S = {}, openTabs = [], tabsGetCalls = [];
const pick = (m, k) => (k == null ? { ...m } : Object.fromEntries((Array.isArray(k) ? k : typeof k === "string" ? [k] : Object.keys(k)).filter((x) => x in m).map((x) => [x, structuredClone(m[x])])));
const area = (name) => ({
    get: async (k) => pick(name === "local" ? L : S, k),
    set: async (o) => { Object.assign(name === "local" ? L : S, structuredClone(o)); },
    remove: async (k) => { for (const x of [].concat(k)) delete (name === "local" ? L : S)[x]; },
});
const ev = () => ({ addListener() {} });
globalThis.chrome = {
    storage: { local: area("local"), session: area("session"), sync: { get: async () => ({}), set: async () => {} }, onChanged: ev() },
    runtime: { getManifest: () => ({ version: "0" }), onMessage: ev(), id: "x", getURL: (p) => `chrome-extension://x/${p}` },
    permissions: { contains: async () => true },
    windows: { getLastFocused: async () => ({ focused: true, incognito: false, tabs: [] }) },
    tabs: {
        query: async () => openTabs.map((t) => ({ ...t })),
        get: async (id) => { tabsGetCalls.push(id); const t = openTabs.find((x) => x.id === id); if (!t) throw new Error("No tab with id"); return { status: "complete", ...t }; },
        sendMessage: async () => undefined, onRemoved: ev(), onReplaced: ev(), onCreated: ev(), onUpdated: ev(),
    },
};
const P = await import("../src/sw/sw-privacy.ts");
const { currentEnv } = await import("../src/sw/sw-current-env.ts");
const { bgRuns, tabPageUrl } = await import("../src/sw/sw-runs.ts");

/** The switch holding `state`, read afresh, with the salt its hashes were made with. */
function holdSwitch(state) {
    L = { [P.PRIVACY_KEY]: state, [P.PRIVACY_SALT_KEY]: SALT, ml_site_schema: 2, ml_site_always: ["https://vault.test", "https://site.example", "https://other.example"], ml_site_agents: {} };
    S = { [P.PRIVACY_SESSION_KEY]: true };
    P.__resetPrivacyCopy();
}
/** A run `id` the worker holds on `tab`, recorded at `pageUrl`. */
function holdRun(id, tab, pageUrl) { bgRuns.set(id, { tabId: tab, p: { pageUrl } }); }
beforeEach(() => { bgRuns.clear(); tabPageUrl.clear(); tabsGetCalls = []; openTabs = []; });

const T = { timeout: 30000 };
const SALT = "0123456789abcdef0123456789abcdef0123";
const VAULT = "https://vault.test/secret?token=T0K3N";
const SITE = "https://site.example/page";
const OTHER = "https://other.example/doc";
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const SITE_LISTS = { ml_site_schema: 2, ml_site_always: ["https://vault.test", "https://site.example", "https://other.example"], ml_site_agents: { "https://vault.test": "always" } };
const PRIVACY_REFUSAL = "Privacy mode is on: the person has paused your access to this. Do not retry it or reach it another way. Continue without it, or finish and say what you could not do.";
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(done, cap = 4000) { for (let i = 0; i < cap && !(await done()); i++) await tick(); return done(); }
const flush = async (n = 30) => { for (let i = 0; i < n; i++) await tick(); };
const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");
/** The switch as a restart leaves it: no tab listed, the page a pending hash. */
const pendingOnly = (url) => ({ all: false, tabs: [], urls: {}, pending: [hashOf(url)] });
const toolResults = (body) => (body?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));

// --- the worker harness: a run on tab 7, privacy mode off until a row sets it, the model played by script ---

/**
 * A worker with `openTabs`, the model played by `script` (tool calls, then "done"), the privacy salt stored and the session
 * switch on. `onApproval(bg)` runs when the run asks the person to approve a call, before the approval is given.
 */
function world({ openTabs, script = [], toolSecret = "PAGE-SECRET", isolated = false, onApproval, auto = true } = {}) {
    let bg;
    const worlds = new Map();
    // chrome.userScripts played by a vm context per world; the world's messages reach the worker as a user-script world's do.
    const userScripts = !isolated ? undefined : {
        available: true,
        execute: async (inj) => {
            const ctx = worlds.get(inj.worldId) ?? vm.createContext({ console: { log() {}, info() {}, warn() {}, error() {}, debug() {} }, TextDecoder, TextEncoder, chrome: { runtime: { sendMessage: (m) => bg.emitUserScriptMessage(m, { tab: { id: 7 }, frameId: 0, documentId: "doc-7", userScriptWorldId: inj.worldId }) } } });
            vm.runInContext("globalThis.window = globalThis", ctx);
            worlds.set(inj.worldId, ctx);
            const r = vm.runInContext(inj.js[0].code, ctx);
            return r && typeof r.then === "function" ? JSON.parse(JSON.stringify(await r)) : r;
        },
    };
    const toTab = [];
    bg = loadBackground({
        siteGate: true,
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: auto },
        local: { ...SITE_LISTS, privacyModeSalt: SALT },
        session: { privacyModeSession: true },
        openTabs,
        ...(userScripts ? { userScripts } : {}),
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
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) { await onApproval?.(bg); void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } }); }
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = msg.payload ?? {};
            if (p.finish || p.renderOnly || p.precheck || p.readonlyTry || p.geometry) return { result: "" };
            return { result: toolSecret };
        },
    });
    for (const t of openTabs) bg.commit(t.id, { documentId: `doc-${t.id}`, url: t.url });
    const state = () => bg.context.__mlRunStateForTest();
    const ended = (run) => !state().controllers.includes(run) && !state().starting.includes(run);
    /** Starts a run on tab 7 and settles its first turn. */
    const settled = async (task = "probe", opts, vision = false) => {
        const r = await bg.context.__mlStartUserRunForTest(7, { task, surface: "hud", maxSteps: 5, ...(vision ? { vision: true } : {}) }, opts);
        assert.ok(await until(() => bg.tabMessages.some(([, m]) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === r.hash) && ended(r.hash)), "the first turn settles");
        return r.hash;
    };
    /** One more person turn with the model script `steps`; returns the model's last request body. */
    const followUp = async (run, steps) => {
        script.push(...steps);
        const before = bg.calls.length;
        await bg.context.__mlUserRunActionForTest(run, "send", { text: "go on", surface: "hud" });
        assert.ok(await until(() => ended(run)), "the follow-up turn ends");
        await flush(10);
        return bg.calls.slice(before).filter((c) => c.url.includes("/chat/completions")).at(-1)?.body ?? null;
    };
    return { bg, toTab, settled, followUp };
}

// --- gate 1 of hostTurn: a page tool of a run whose recorded page is held is refused before anything else decides it ---

test("gate 1 (sw-run-host.ts:805): a `look` of a run on a tab the switch does not list, whose recorded page is held, reads the fixed text, not the run's own vision answer", T, async () => {
    // `look` of a worker-built run is answered in the worker (workerLook) BEFORE `delegateSend`, which would judge the run again:
    // only gate 1 stands in front of it. With no vision model it answers its own text, so a gate that missed reads that text.
    const w = world({ openTabs: [{ id: 7, windowId: 3, active: true, url: VAULT, title: "Vault" }] });
    const run = await w.settled("probe", undefined, true);
    const free = toolResults(await w.followUp(run, [{ name: "look", args: {} }])).at(-1);
    assert.ok(free && free !== PRIVACY_REFUSAL, `control: uncovered, \`look\` answers its own text: ${free}`);
    const shots = w.bg.captures.length;
    assert.equal(shots, 1, "control: uncovered, the run's tab was captured");
    // The page is held only AFTER the turn has started: the adopt (judged by the run, adopt-by-run.test.mjs) has passed, so the
    // `look` is stopped by gate 1 alone. Held before the turn, the turn is refused at the adopt and gate 1 is never reached.
    const cover = { name: "look", args: {}, before: async () => { w.bg.setLocal({ privacyMode: pendingOnly(VAULT) }); await flush(); } };
    const held = toolResults(await w.followUp(run, [cover])).at(-1);
    assert.equal(held, PRIVACY_REFUSAL, `the model read: ${held}`);
    assert.equal(w.bg.captures.length, shots, "and the covered run's tab was not captured again");
});

// --- ml.current in an approved exec (sw-run-host.ts:1566): the survey's twin, reached only after the person approves ---

test("ml.current in an approved exec (sw-run-host.ts:1566): the page and URL read as none when the run's recorded page is held and its tab id is unlisted", T, async () => {
    // The tab id is reused by an unrelated page while the approval is out, and privacy mode binds the held page to another tab:
    // gate 1 had already passed, the isolated world's own tab check finds tab 7 unlisted, and `runId` alone ties the run to its page.
    const envRead = async (cover) => {
        const tabs = [{ id: 7, windowId: 3, active: true, url: VAULT, title: "Vault" }];
        const w = world({ openTabs: tabs, isolated: true, auto: false, script: [{ name: "exec", args: { js: "window.touched = 1; return JSON.stringify(ml.current.env)" } }], onApproval: async (bg) => {
            tabs.splice(0, tabs.length, { id: 7, windowId: 3, active: true, url: OTHER, title: "Other" }, { id: 8, windowId: 3, active: false, url: VAULT, title: "Vault" });
            bg.commit(7, { documentId: "doc-7", url: OTHER });
            bg.commit(8, { documentId: "doc-8", url: VAULT });
            if (cover) bg.setLocal({ privacyMode: { all: false, tabs: [8], urls: { 8: hashOf(VAULT) }, pending: [hashOf(VAULT)] } });
            await flush();
        } });
        await w.settled("read the env");
        const result = toolResults(w.bg.calls.filter((c) => c.url.includes("/chat/completions")).at(-1)?.body).at(-1) ?? "";
        const json = result.match(/\{"page".*?"readonlyAutoApprove":(?:true|false)\}/s)?.[0];
        assert.ok(json, `the exec returned the env: ${result}`);
        return JSON.parse(json);
    };
    assert.deepEqual((await envRead(false)).page, { url: OTHER, approved: true }, "control: nothing held, the tab id's page is read");
    assert.deepEqual((await envRead(true)).page, { url: "", approved: false });
});

// --- currentEnv (sw-current-env.ts:38 and :39): the run's pages first, then the tab's live URL ---

test("currentEnv (sw-current-env.ts:38): a run whose recorded page is held reads no page and never asks the browser for its unlisted tab id", T, async () => {
    // Tab 7 is a reused id: another page, which the switch does not list (it is bound to tab 8). Only `runId` ties the run to VAULT.
    openTabs = [{ id: 7, url: OTHER, title: "Other", active: true, windowId: 1 }, { id: 8, url: VAULT, title: "Vault", active: false, windowId: 1 }];
    tabPageUrl.set(7, OTHER);
    holdRun("run00001", 7, VAULT);
    holdSwitch({ all: false, tabs: [8], urls: { 8: hashOf(VAULT) }, pending: [hashOf(VAULT)] });
    const env = await currentEnv(7, true, false, "run00001");
    assert.deepEqual(env.page, { url: "", approved: false });
    assert.deepEqual(tabsGetCalls, [], "the unrelated tab was read");
    // Control: the same tab for a run recorded at an unheld page is read, and its page is approved.
    holdRun("run00002", 7, OTHER);
    const free = await currentEnv(7, true, false, "run00002");
    assert.deepEqual(free.page, { url: OTHER, approved: true }, "control: an unheld page is read");
    assert.deepEqual(tabsGetCalls, [7], "control: and the tab was asked for");
});

test("currentEnv (sw-current-env.ts:39): a tab id no recorded page of the run covers, whose live URL is held, reads no page", T, async () => {
    // The run was recorded at SITE and the tab last reported SITE; the person has since moved the tab to VAULT (no navigation
    // event reached the worker), and privacy mode holds VAULT, pending or bound to another tab. The live URL alone says so.
    for (const [label, state] of [["pending", { all: false, tabs: [], urls: {}, pending: [hashOf(VAULT)] }], ["bound to another tab", { all: false, tabs: [9], urls: { 9: hashOf(VAULT) }, pending: [] }]]) {
        openTabs = [{ id: 7, url: SITE, title: "Site", active: true, windowId: 1 }];
        tabPageUrl.set(7, SITE);
        holdRun("run00001", 7, SITE);
        holdSwitch(state);
        const before = await currentEnv(7, true, false, "run00001");
        assert.deepEqual(before.page, { url: SITE, approved: true }, `control (${label}): the page it is recorded at is read`);
        openTabs[0].url = VAULT;
        const env = await currentEnv(7, true, false, "run00001");
        assert.deepEqual(env.page, { url: "", approved: false }, `${label}: the live URL is held`);
    }
});

// --- the task feed (sw-task-feed.ts:47): a stored session the worker holds no run for, listed from its index row ---

const startEvent = (hash) => ({ kind: "agent", id: hash, ts: 1, save: false, session: { hash, turn: 0 }, task: "look it up", model: "m", maxSteps: 5, config: null });
const taskRow = (id) => ({ v: 1, id, tool: "ml.sh", startedMs: Date.now() - 60_000, leaseMs: 15_000, expectMs: null, status: "running", result: null, text: "", summary: "git status", delivered: false });

/**
 * A worker over a saved session `hash` (not a live run: `bgRuns` holds nothing for it) whose index row names `page`, with one
 * running task stored for it, privacy mode set to `switchState`. The row keeps `page.tabId` because this browser session bound it
 * (`ml_row_tabs`).
 * @returns the TASK_LIST rows of that session
 */
async function savedFeed(hash, page, switchState) {
    const { IDBFactory } = require("fake-indexeddb");
    const { indexedDbBackend } = await import("../src/session/session-store.ts");
    const idb = new IDBFactory();
    const now = Date.now();
    const summary = { id: { runtime: "local", hash }, kind: "agent", status: "done", createdTs: now, lastTs: now, pendingApprovals: 0, saved: true, title: "Flights to Lisbon", page };
    await indexedDbBackend(idb).append({ hash, summary, lastTs: now, createdTs: now, bytes: 10, count: 1 }, 0, [startEvent(hash)]);
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off" },
        indexedDB: idb,
        openTabs: page.tabId != null ? [{ id: page.tabId, windowId: 3, active: true, url: page.url, title: "Page" }] : [],
        local: { ...SITE_LISTS, privacyModeSalt: SALT, ...(switchState ? { privacyMode: switchState } : {}) },
        session: { privacyModeSession: true, ml_sessions_browser_seen: true, ...(page.tabId != null ? { ml_row_tabs: { [hash]: page.tabId } } : {}), [`ml_tasks:${hash}`]: [taskRow("tsaved01")] },
    });
    bg.connect("ml-sessions", EXT).send({ type: "sessions" });
    const rows = async () => (await bg.send({ type: "TASK_LIST" }, EXT)).data.rows.filter((r) => r.owner.run === hash);
    assert.ok(await until(async () => (await rows()).length === 1 && (await rows())[0].owner.gone === false), "the session is listed with its task");
    return rows();
}

test("task feed (sw-task-feed.ts:47, `?? page?.tabId`): a saved session, held by no run, whose row's tab is the one covered tab, lists no summary and no title", T, async () => {
    const page = { url: SITE, tabId: 41 };
    const [free] = await savedFeed("saved041", page, { all: false, tabs: [], urls: {}, pending: [] });
    assert.deepEqual({ summary: free.summary, title: free.owner.title }, { summary: "git status", title: "Flights to Lisbon" }, "control: the tab uncovered, both are listed");
    const [row] = await savedFeed("saved041", page, { all: false, tabs: [41], urls: {}, pending: [] });
    assert.deepEqual({ summary: row.summary, title: row.owner.title }, { summary: "", title: null });
});
