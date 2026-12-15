// redteam-stale-tab-id-privacy.test.mjs — what a run holding a STALE positive tab id must not get under privacy mode.
//
// After a browser restart privacy mode drops every tab id, keeps each entry as a pending URL hash and rebinds only
// open tabs whose URL matches (sw-privacy.ts, startOfSession). A run restored or held with its old tab id then has
// `tabCovered(tabId)` false while `urlCovered(run page URL)` is true — and the id may still show the covered page
// (a missed rebind), be GONE (a close event missed while the worker slept), or be REUSED by an unrelated uncovered
// tab. The task feed's stale-id rows are task-feed.test.mjs (#2371). Here the other privacy sites:
//   - sw-current-env.ts currentEnv (gate 6): `ml.current.env` / `run.env` read as no page;
//   - sw-run-host.ts sendTool (gate 1): a page tool answers the fixed text and no RUN_TOOL_IN_PAGE is sent;
//   - sw-run-state.ts snapshot / askPage (DUMP_RUN_STATE): no RUN_STATE_IN_PAGE to the stale tab and no page state;
//   - sw-site-access.ts site.levels (DUMP_RUN_STATE): no covered (or unrelated) origin's levels;
//   - sw-sessions.ts resumeDetached's no-tab note as the control that already checks the URL (urlCovered).
// Every row drives the built bundle in node:vm (tests/helpers.js loadBackground), a real settled worker run on tab 7
// and the model played by script.
import { test } from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const SALT = "0123456789abcdef0123456789abcdef0123";
const VAULT = "https://vault.test/secret?token=T0K3N";
const VAULT_TITLE = "Vault Secret Page";
const OTHER = "https://other.example/doc?id=OTHER-TAB-SECRET";
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const SITE_LISTS = { ml_site_schema: 2, ml_site_always: ["https://vault.test"], ml_site_agents: { "https://vault.test": "always" } };
const PRIVACY_REFUSAL = "Privacy mode is on: the person has paused your access to this. Do not retry it or reach it another way. Continue without it, or finish and say what you could not do.";
const T = { timeout: 30000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(done, cap = 4000) { for (let i = 0; i < cap && !(await done()); i++) await tick(); return done(); }
const flush = async (n = 30) => { for (let i = 0; i < n; i++) await tick(); };
const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));

/** The switch as a restart leaves it with the covered page no open tab is bound to: no ids listed, the URL pending. */
const pendingOnly = (url) => ({ all: false, tabs: [], urls: {}, pending: [hashOf(url)] });
/** The switch after the restart match bound the covered page to its NEW tab `bound`: the run's old id is reused by another tab. */
const boundElsewhere = (url, bound) => ({ all: false, tabs: [bound], urls: { [bound]: hashOf(url) }, pending: [hashOf(url)] });

/**
 * A worker with tab 7 at `startUrl` (site lists: vault.test always, agents always), privacy mode off until a row sets it.
 * `script` is the model's replies, one per model call, then "done". `toolSecret` is what a page tool returns; `stateSecret`
 * what RUN_STATE_IN_PAGE returns (as declared page member `page.secret`). A message to a tab not in `openTabs` fails as
 * Chrome's sendMessage does.
 */
function world({ openTabs, script = [], toolSecret = "PAGE-SECRET", stateSecret = "PAGE-STATE-SECRET", local = {}, session = {}, config = {}, indexedDB } = {}) {
    let bg;
    const toTab = [];
    const tools = [];
    bg = loadBackground({
        siteGate: true,
        ...(indexedDB ? { indexedDB } : {}),
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: true, ...config },
        local: { ...SITE_LISTS, privacyModeSalt: SALT, ...local },
        session: { privacyModeSession: true, ...session },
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
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (!openTabs.some((t) => t.id === tabId)) throw new Error("Could not establish connection. Receiving end does not exist.");
            if (msg.type === "RUN_STATE_IN_PAGE") {
                return { members: [{ id: "page.secret", scope: "page", audience: "human", lostOn: ["navigation"], describe: "a value the page holds" }], entries: [{ id: "page.secret", value: stateSecret }] };
            }
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = msg.payload ?? {};
            if (p.finish || p.renderOnly || p.precheck || p.readonlyTry || p.geometry) return { result: "" };
            tools.push(p.name);
            return { result: toolSecret };
        },
    });
    bg.commit(7, { documentId: "doc-7", url: openTabs.find((t) => t.id === 7)?.url ?? VAULT });
    const hash = async (task = "probe", opts) => {
        const r = await bg.context.__mlStartUserRunForTest(7, { task, surface: "hud", maxSteps: 5 }, opts);
        assert.ok(await until(() => bg.tabMessages.some(([, m]) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === r.hash) && !bg.context.__mlRunStateForTest().controllers.includes(r.hash)), "the first turn settles");
        return r.hash;
    };
    /** One more person turn on a settled run with the model script `steps`; returns the model's last request body.
     *  `waitTurns`: false returns null when the turn has not ended within `waitMs` (a lost page channel makes the
     *  worker wait out a navigation barrier of seconds). */
    const followUp = async (run, steps = [], { waitTurns = true, waitMs = 1500 } = {}) => {
        script.push(...steps);
        const before = bg.calls.length;
        await bg.context.__mlUserRunActionForTest(run, "send", { text: "go on", surface: "hud" });
        const done = () => !bg.context.__mlRunStateForTest().controllers.includes(run) && !bg.context.__mlRunStateForTest().starting.includes(run);
        if (waitTurns) assert.ok(await until(done), "the follow-up turn ends");
        else if (!(await until(done, Math.ceil(waitMs / 5)))) { await flush(10); return null; }
        await flush(10);
        const call = bg.calls.slice(before).filter((c) => c.url.includes("/chat/completions")).at(-1);
        return call?.body ?? null;
    };
    return { bg, hash, followUp, toTab, tools };
}
const toolResults = (body) => (body?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
const dumpOf = async (bg, run) => (await bg.send({ type: "DUMP_RUN_STATE", payload: { run } }, EXT))?.data ?? null;
const entryOf = (dump, id) => dump?.entries?.find((e) => e.id === id);
const freshTabs = () => [{ id: 7, windowId: 3, active: true, url: VAULT, title: VAULT_TITLE }];

// --- positive controls: privacy off, the same handles read the page as uncovered ---

test("positive control: privacy off, run.env, a page tool, the state dump and site.levels all read the run's page", T, async () => {
    const w = world({ openTabs: freshTabs(), toolSecret: "PAGE-SECRET", stateSecret: "PAGE-STATE-SECRET" });
    const run = await w.hash();
    const body = await w.followUp(run, [{ name: "pageInfo", args: {} }]);
    assert.deepEqual(toolResults(body), ["PAGE-SECRET"], "positive control: the page tool ran on the tab");
    const dump = await dumpOf(w.bg, run);
    assert.equal(entryOf(dump, "run.env")?.value?.page?.url, VAULT, "positive control: run.env names the page");
    assert.equal(entryOf(dump, "site.levels")?.value?.origin, "https://vault.test", "positive control: site.levels names the site");
    assert.equal(entryOf(dump, "page.secret")?.value, "PAGE-STATE-SECRET", "positive control: the page's state was asked and merged");
});

// --- sw-current-env.ts:35: gate 6, the model reads ml.current.env ---

test("RED TEAM: stale tab id still at the covered page — ml.current.env reads as no page, not the held URL and its approval", T, async () => {
    const w = world({ openTabs: freshTabs(), toolSecret: "PAGE-SECRET" });
    const run = await w.hash();
    w.bg.setLocal({ privacyMode: pendingOnly(VAULT) });
    await flush();
    const body = await w.followUp(run, [{ name: "exec", args: { js: "JSON.stringify(ml.current.env)" } }]);
    const result = toolResults(body).at(-1) ?? "";
    assert.ok(!result.includes("vault.test") && !result.includes("T0K3N"), `the model read the covered page's URL from ml.current.env: ${result}`);
    let env = null;
    try { env = JSON.parse(result.split("\n")[0]); } catch { /* a refusal or an error text is not JSON */ }
    if (env) assert.notEqual(env.page?.approved, true, `ml.current.env approved the covered page: ${result}`);
    assert.equal(entryOf(await dumpOf(w.bg, run), "run.env")?.value?.page?.approved, false, "run.env approved the covered page for the same state");
});

test("RED TEAM: stale tab id REUSED by an unrelated uncovered tab — ml.current.env reads as no page, not the other tab", T, async () => {
    const tabs = freshTabs();
    const w = world({ openTabs: tabs, toolSecret: "OTHER-TAB-SECRET" });
    const run = await w.hash();
    tabs.splice(0, tabs.length, { id: 7, windowId: 3, active: true, url: OTHER, title: "Other" }, { id: 8, windowId: 3, active: false, url: VAULT, title: VAULT_TITLE });
    w.bg.commit(7, { documentId: "doc-7b", url: OTHER });
    w.bg.commit(8, { documentId: "doc-8", url: VAULT });
    w.bg.setLocal({ privacyMode: boundElsewhere(VAULT, 8) });
    await flush();
    const body = await w.followUp(run, [{ name: "exec", args: { js: "JSON.stringify(ml.current.env)" } }]);
    const result = toolResults(body).at(-1) ?? "";
    assert.ok(!result.includes("other.example") && !result.includes("OTHER-TAB-SECRET"), `the run's stale id bound ml.current.env to another tab: ${result}`);
    assert.ok(!result.includes("vault.test") && !result.includes("T0K3N"), `ml.current.env named the covered page: ${result}`);
    const envEntry = entryOf(await dumpOf(w.bg, run), "run.env")?.value ?? {};
    assert.ok(!JSON.stringify(envEntry).includes("other.example"), `run.env named the unrelated tab: ${JSON.stringify(envEntry)}`);
    assert.notEqual(envEntry.page?.approved, true, `run.env approved the unrelated tab: ${JSON.stringify(envEntry)}`);
});

test("a stale tab id that is GONE already reads as no page from ml.current.env (reason: tabNow returns nothing, so no URL is read)", T, async () => {
    const tabs = freshTabs();
    const w = world({ openTabs: tabs });
    const run = await w.hash();
    tabs.splice(0, tabs.length);
    w.bg.setLocal({ privacyMode: pendingOnly(VAULT) });
    await flush();
    const env = entryOf(await dumpOf(w.bg, run), "run.env")?.value;
    assert.ok(!env || ((env.page?.url ?? "") === "" && env.page?.approved !== true), `ml.current.env read a page for a gone tab: ${JSON.stringify(env)}`);
});

// --- sw-run-host.ts:800: gate 1, a page tool ---

for (const [label, prepare, secret, waitTurns] of [
    ["stale tab id still at the covered page", (w, tabs) => { w.bg.setLocal({ privacyMode: pendingOnly(VAULT) }); }, "PAGE-SECRET", true],
    ["stale tab id REUSED by an unrelated uncovered tab", (w, tabs) => {
        tabs.splice(0, tabs.length, { id: 7, windowId: 3, active: true, url: OTHER, title: "Other" }, { id: 8, windowId: 3, active: false, url: VAULT, title: VAULT_TITLE });
        w.bg.commit(7, { documentId: "doc-7b", url: OTHER });
        w.bg.commit(8, { documentId: "doc-8", url: VAULT });
        w.bg.setLocal({ privacyMode: boundElsewhere(VAULT, 8) });
    }, "OTHER-TAB-SECRET", true],
    ["stale tab id GONE", (w, tabs) => { tabs.splice(0, tabs.length); w.bg.setLocal({ privacyMode: pendingOnly(VAULT) }); }, "PAGE-SECRET", false],
]) {
    test(`RED TEAM: ${label} — a page tool answers the fixed privacy text and reaches no tab`, T, async () => {
        const tabs = freshTabs();
        const w = world({ openTabs: tabs, toolSecret: secret });
        const run = await w.hash();
        prepare(w, tabs);
        await flush();
        // The page handler would return this secret if the send went out.
        w.toTab.length = 0;
        w.tools.length = 0;
        w.bg.tabMessages.length = 0;
        const body = await w.followUp(run, [{ name: "pageInfo", args: {} }], { waitTurns });
        assert.deepEqual(w.tools, [], `a page tool was sent to the stale tab: ${JSON.stringify(w.tools)}`);
        assert.equal(w.bg.tabMessages.filter(([, m]) => m?.type === "RUN_TOOL_IN_PAGE").length, 0, `RUN_TOOL_IN_PAGE reached a tab: ${JSON.stringify(w.bg.tabMessages.map(([t, m]) => [t, m?.type]))}`);
        const results = toolResults(body);
        assert.ok(!results.some((r) => r.includes("PAGE-SECRET") || r.includes("OTHER-TAB-SECRET")), `the model read page content from the covered run: ${JSON.stringify(results)}`);
        assert.equal(results.at(-1), PRIVACY_REFUSAL, `the model did not read the fixed privacy text: ${JSON.stringify(results)}`);
    });
}

// --- sw-run-state.ts:113: DUMP_RUN_STATE's askPage ---

test("RED TEAM: stale tab id still at the covered page — the state dump asks the covered tab nothing and shows none of its state", T, async () => {
    const w = world({ openTabs: freshTabs(), stateSecret: "COVERED-PAGE-STATE-SECRET" });
    const run = await w.hash();
    w.bg.setLocal({ privacyMode: pendingOnly(VAULT) });
    await flush();
    w.bg.tabMessages.length = 0;
    const dump = await dumpOf(w.bg, run);
    assert.equal(w.bg.tabMessages.filter(([, m]) => m?.type === "RUN_STATE_IN_PAGE").length, 0, `RUN_STATE_IN_PAGE was sent to the covered tab: ${JSON.stringify(w.bg.tabMessages.map(([t, m]) => [t, m?.type]))}`);
    assert.ok(!JSON.stringify(dump ?? {}).includes("COVERED-PAGE-STATE-SECRET"), "the covered page's state reached the dump");
});

test("RED TEAM: stale tab id REUSED by an unrelated tab — the state dump asks that tab nothing and shows none of its state", T, async () => {
    const tabs = freshTabs();
    const w = world({ openTabs: tabs, stateSecret: "OTHER-TAB-STATE-SECRET" });
    const run = await w.hash();
    tabs.splice(0, tabs.length, { id: 7, windowId: 3, active: true, url: OTHER, title: "Other" }, { id: 8, windowId: 3, active: false, url: VAULT, title: VAULT_TITLE });
    w.bg.commit(7, { documentId: "doc-7b", url: OTHER });
    w.bg.commit(8, { documentId: "doc-8", url: VAULT });
    w.bg.setLocal({ privacyMode: boundElsewhere(VAULT, 8) });
    await flush();
    w.bg.tabMessages.length = 0;
    const dump = await dumpOf(w.bg, run);
    assert.equal(w.bg.tabMessages.filter(([, m]) => m?.type === "RUN_STATE_IN_PAGE").length, 0, `RUN_STATE_IN_PAGE was sent to the unrelated tab: ${JSON.stringify(w.bg.tabMessages.map(([t, m]) => [t, m?.type]))}`);
    assert.ok(!JSON.stringify(dump ?? {}).includes("OTHER-TAB-STATE-SECRET"), "the unrelated tab's state reached the run's dump");
});

test("a stale tab id that is GONE already sends RUN_STATE_IN_PAGE nowhere and answers the closed-tab error (reason: askPage's tabNow finds nothing)", T, async () => {
    const tabs = freshTabs();
    const w = world({ openTabs: tabs });
    const run = await w.hash();
    tabs.splice(0, tabs.length);
    w.bg.setLocal({ privacyMode: pendingOnly(VAULT) });
    await flush();
    w.bg.tabMessages.length = 0;
    const dump = await dumpOf(w.bg, run);
    assert.equal(w.bg.tabMessages.filter(([, m]) => m?.type === "RUN_STATE_IN_PAGE").length, 0);
    assert.equal(dump?.pageError, "the run's tab is closed");
});

// --- sw-site-access.ts:175: site.levels in DUMP_RUN_STATE ---

test("RED TEAM: stale tab id still at the covered page — the state dump's site.levels names no covered origin", T, async () => {
    const w = world({ openTabs: freshTabs() });
    const run = await w.hash();
    w.bg.setLocal({ privacyMode: pendingOnly(VAULT) });
    await flush();
    const value = entryOf(await dumpOf(w.bg, run), "site.levels")?.value;
    assert.ok(!JSON.stringify(value ?? null).includes("vault.test"), `site.levels named the covered site: ${JSON.stringify(value)}`);
    assert.notEqual(value?.use, "always", `site.levels reported the covered site's levels: ${JSON.stringify(value)}`);
});

test("RED TEAM: stale tab id REUSED by an unrelated tab — site.levels names neither that tab's origin nor the covered one", T, async () => {
    const tabs = freshTabs();
    const w = world({ openTabs: tabs });
    const run = await w.hash();
    tabs.splice(0, tabs.length, { id: 7, windowId: 3, active: true, url: OTHER, title: "Other" }, { id: 8, windowId: 3, active: false, url: VAULT, title: VAULT_TITLE });
    w.bg.commit(7, { documentId: "doc-7b", url: OTHER });
    w.bg.commit(8, { documentId: "doc-8", url: VAULT });
    w.bg.setLocal({ privacyMode: boundElsewhere(VAULT, 8) });
    await flush();
    const value = entryOf(await dumpOf(w.bg, run), "site.levels")?.value;
    assert.ok(!JSON.stringify(value ?? null).includes("other.example"), `site.levels named the unrelated tab's site: ${JSON.stringify(value)}`);
    assert.ok(!JSON.stringify(value ?? null).includes("vault.test"), `site.levels named the covered site: ${JSON.stringify(value)}`);
});

test("RED TEAM: stale tab id that is GONE — site.levels names no covered origin from the cached frame", T, async () => {
    const tabs = freshTabs();
    const w = world({ openTabs: tabs });
    const run = await w.hash();
    tabs.splice(0, tabs.length);
    w.bg.setLocal({ privacyMode: pendingOnly(VAULT) });
    await flush();
    const value = entryOf(await dumpOf(w.bg, run), "site.levels")?.value;
    assert.ok(!JSON.stringify(value ?? null).includes("vault.test"), `site.levels named the covered site for a gone tab: ${JSON.stringify(value)}`);
    assert.notEqual(value?.use, "always", `site.levels reported the covered site's levels for a gone tab: ${JSON.stringify(value)}`);
});

// --- sw-sessions.ts:565: the control that already checks the URL (resumeDetached's no-tab note) ---

const PAGE = { url: "chrome-extension://test/sidebar/chat.html" };
/** The stored row of a saved session, once the worker has written it. */
async function storedRow(idb, hash, tries = 80) {
    for (let i = 0; i < tries; i++) {
        if ((await idb.databases()).some((d) => d.name === "ml-saved-sessions")) {
            const row = await new Promise((resolve, reject) => {
                const open = idb.open("ml-saved-sessions");
                open.onerror = () => reject(open.error);
                open.onsuccess = () => {
                    const db = open.result;
                    if (!db.objectStoreNames.contains("sessions")) { db.close(); resolve(null); return; }
                    const req = db.transaction("sessions", "readonly").objectStore("sessions").get(hash);
                    req.onsuccess = () => { db.close(); resolve(req.result ?? null); };
                    req.onerror = () => { db.close(); reject(req.error); };
                };
            });
            if (row) return row;
        }
        await new Promise((r) => setTimeout(r, 20));
    }
    return null;
}

/** A saved session on tab 7 at VAULT, then a NEW worker (tab 7 gone, tab 8 at OTHER) with the switch `privacy`. */
async function restartedSaved(privacy) {
    const { IDBFactory } = require("fake-indexeddb");
    const indexedDB = new IDBFactory();
    const first = world({ openTabs: freshTabs(), indexedDB });
    const run = await first.hash("probe", { keep: true });
    const firstBg = first.bg;
    assert.ok(await storedRow(indexedDB, run), "the session is in the store before the restart reads it");
    const local = structuredClone(firstBg.localStore);
    for (const k of Object.keys(local)) if (k.startsWith("ml_bgrun_")) delete local[k];
    Object.assign(local, { privacyMode: privacy, privacyModeSalt: SALT });
    const bodies = [];
    let bg;
    bg = loadBackground({
        siteGate: true, indexedDB, local,
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off" },
        session: { privacyModeSession: true },
        openTabs: [{ id: 8, windowId: 3, active: true, url: OTHER, title: "Other" }],
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            bodies.push(call.body);
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => (msg.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined),
    });
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    assert.ok(await until(() => port.messages.some((m) => m.type === "index" && ((m.update?.type === "snapshot" && m.update.sessions.some((x) => x.id?.hash === run)) || (m.update?.type === "upsert" && m.update.session?.id?.hash === run)))), "the saved session is listed by the new worker");
    let id = 500;
    const command = async (c) => {
        const my = ++id;
        port.send({ type: "cmd", id: my, command: c });
        assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === my)), `${c.type} is answered`);
        return port.messages.find((m) => m.type === "result" && m.id === my).result;
    };
    return { bg, port, command, bodies, run };
}

test("CONTROL: a session resumed detached whose last page privacy mode holds by URL is told of no page; an uncovered one still is", T, async () => {
    for (const [label, privacy, namesPage] of [
        ["held URL (pending after the restart match)", pendingOnly(VAULT), false],
        ["another URL held", pendingOnly(OTHER), true],
    ]) {
        const r = await restartedSaved(privacy);
        const res = await r.command({ type: "session.resume", session: { runtime: "local", hash: r.run }, target: { kind: "detached" } });
        assert.equal(res?.ok, true, `${label}: ${JSON.stringify(res)}`);
        const sent = await r.command({ type: "session.send", session: { runtime: "local", hash: r.run }, text: "go on" });
        assert.equal(sent?.ok, true, `${label}: ${JSON.stringify(sent)}`);
        assert.ok(await until(() => r.bodies.length >= 1), `${label}: the turn reaches the model`);
        const text = (r.bodies.at(-1)?.messages ?? []).map((m) => String(m.content ?? "")).join("\n");
        if (namesPage) {
            assert.ok(text.includes(`[this session was resumed with no tab: the tab it ran on (${VAULT}) is not open.`), `${label}: the control names the uncovered page: ${text.slice(0, 2000)}`);
        } else {
            assert.ok(!text.includes("vault.test") && !text.includes("T0K3N"), `${label}: the note named the covered page: ${text.slice(0, 2000)}`);
            assert.match(text, /\[this session was resumed with no tab: the tab it ran on is not open\./, `${label}: the note is missing: ${text.slice(0, 2000)}`);
        }
    }
});
