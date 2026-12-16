// redteam-stale-tab-id-privacy.test.mjs — what a run holding a STALE positive tab id must not get under privacy mode.
//
// After a browser restart privacy mode drops every tab id, keeps each entry as a pending URL hash and rebinds only
// open tabs whose URL matches (sw-privacy.ts, startOfSession). A run restored or held with its old tab id then has
// `tabCovered(tabId)` false while `urlCovered(run page URL)` is true — and the id may still show the covered page
// (a missed rebind), be GONE (a close event missed while the worker slept), or be REUSED by an unrelated uncovered
// tab. The task feed's stale-id rows are task-feed.test.mjs (#2371). Here the other privacy sites:
//   - sw-current-env.ts currentEnv (gate 6): `run.env` reads as no page; and the turn at a stale id whose recorded page
//     the switch holds is refused at the adopt (adoptOnTab judges the run), with the person's placement sentence;
//   - sw-run-host.ts sendTool (gate 1): a turn at that stale id is refused at the adopt with the person's placement
//     sentence: the model is sent nothing and no ADOPT_RUN_NOW or RUN_TOOL_IN_PAGE reaches a tab;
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
const PLACEMENT_TAB = "Privacy mode is on for this tab: no run can use it until it is turned off.";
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
/** Sends a person's turn the adopt must refuse: PlacementRefused with the person's sentence, the model sent nothing. */
async function refusedTurn(w, run) {
    const callsBefore = w.bg.calls.filter((c) => c.url.includes("/chat/completions")).length;
    await assert.rejects(
        () => w.bg.context.__mlUserRunActionForTest(run, "send", { text: "go on", surface: "hud" }),
        (e) => { assert.equal(e?.name, "PlacementRefused", String(e)); assert.equal(e?.message, PLACEMENT_TAB, String(e)); return true; },
        "the adopt refused the turn with PlacementRefused",
    );
    await flush(10);
    assert.equal(w.bg.calls.filter((c) => c.url.includes("/chat/completions")).length, callsBefore, "the model was sent nothing");
}
/** No ADOPT_RUN_NOW or RUN_TOOL_IN_PAGE reached any tab, and the run logged the adopt's privacy refusal at gate delegate. */
async function assertAdoptRefused(w, run) {
    assert.deepEqual(w.tools, [], `a page tool ran on the covered run: ${JSON.stringify(w.tools)}`);
    assert.deepEqual(w.toTab, [], `something reached a tab: ${JSON.stringify(w.toTab.map(([t, m]) => [t, m?.type]))}`);
    assert.equal(w.bg.tabMessages.filter(([, m]) => m?.type === "ADOPT_RUN_NOW").length, 0, `ADOPT_RUN_NOW reached a tab: ${JSON.stringify(w.bg.tabMessages.map(([t, m]) => [t, m?.type]))}`);
    assert.equal(w.bg.tabMessages.filter(([, m]) => m?.type === "RUN_TOOL_IN_PAGE").length, 0, `RUN_TOOL_IN_PAGE reached a tab: ${JSON.stringify(w.bg.tabMessages.map(([t, m]) => [t, m?.type]))}`);
    const refusals = (await w.bg.context.__mlRunLog.all()).filter((r) => r.run === run && r.subsystem === "privacy" && r.kind === "refused" && r.reason === "delegate");
    assert.equal(refusals.length, 1, `the adopt's privacy refusal was not logged: ${JSON.stringify(refusals)}`);
}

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

test("RED TEAM: stale tab id still at the covered page — the adopt judges the run: placement sentence, model sent nothing, run.env reads no page", T, async () => {
    const w = world({ openTabs: freshTabs(), toolSecret: "PAGE-SECRET" });
    const run = await w.hash();
    w.bg.setLocal({ privacyMode: pendingOnly(VAULT) });
    await flush();
    w.toTab.length = 0;
    w.tools.length = 0;
    w.bg.tabMessages.length = 0;
    await refusedTurn(w, run);
    await assertAdoptRefused(w, run);
    const env = entryOf(await dumpOf(w.bg, run), "run.env")?.value ?? {};
    assert.ok(!JSON.stringify(env).includes("vault.test") && !JSON.stringify(env).includes("T0K3N"), `run.env named the covered page: ${JSON.stringify(env)}`);
    assert.notEqual(env.page?.approved, true, `run.env approved the covered page: ${JSON.stringify(env)}`);
    assert.ok(!env.page?.url, `run.env named a page URL: ${JSON.stringify(env)}`);
});

test("RED TEAM: stale tab id REUSED by an unrelated uncovered tab — the adopt judges the run: placement sentence, model sent nothing, run.env reads no page", T, async () => {
    const tabs = freshTabs();
    const w = world({ openTabs: tabs, toolSecret: "OTHER-TAB-SECRET" });
    const run = await w.hash();
    tabs.splice(0, tabs.length, { id: 7, windowId: 3, active: true, url: OTHER, title: "Other" }, { id: 8, windowId: 3, active: false, url: VAULT, title: VAULT_TITLE });
    w.bg.commit(7, { documentId: "doc-7b", url: OTHER });
    w.bg.commit(8, { documentId: "doc-8", url: VAULT });
    w.bg.setLocal({ privacyMode: boundElsewhere(VAULT, 8) });
    await flush();
    w.toTab.length = 0;
    w.tools.length = 0;
    w.bg.tabMessages.length = 0;
    await refusedTurn(w, run);
    await assertAdoptRefused(w, run);
    const env = entryOf(await dumpOf(w.bg, run), "run.env")?.value ?? {};
    assert.ok(!JSON.stringify(env).includes("other.example") && !JSON.stringify(env).includes("OTHER-TAB-SECRET"), `run.env named the unrelated tab: ${JSON.stringify(env)}`);
    assert.ok(!JSON.stringify(env).includes("vault.test") && !JSON.stringify(env).includes("T0K3N"), `run.env named the covered page: ${JSON.stringify(env)}`);
    assert.notEqual(env.page?.approved, true, `run.env approved the unrelated tab: ${JSON.stringify(env)}`);
    assert.ok(!env.page?.url, `run.env named a page URL: ${JSON.stringify(env)}`);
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

for (const [label, prepare] of [
    ["stale tab id still at the covered page", (w, tabs) => { w.bg.setLocal({ privacyMode: pendingOnly(VAULT) }); }],
    ["stale tab id REUSED by an unrelated uncovered tab", (w, tabs) => {
        tabs.splice(0, tabs.length, { id: 7, windowId: 3, active: true, url: OTHER, title: "Other" }, { id: 8, windowId: 3, active: false, url: VAULT, title: VAULT_TITLE });
        w.bg.commit(7, { documentId: "doc-7b", url: OTHER });
        w.bg.commit(8, { documentId: "doc-8", url: VAULT });
        w.bg.setLocal({ privacyMode: boundElsewhere(VAULT, 8) });
    }],
    ["stale tab id GONE", (w, tabs) => { tabs.splice(0, tabs.length); w.bg.setLocal({ privacyMode: pendingOnly(VAULT) }); }],
]) {
    test(`RED TEAM: ${label} — the turn is refused at the adopt: placement sentence, model sent nothing, no ADOPT_RUN_NOW or RUN_TOOL_IN_PAGE reaches a tab`, T, async () => {
        const tabs = freshTabs();
        const w = world({ openTabs: tabs, toolSecret: "PAGE-SECRET" });
        const run = await w.hash();
        prepare(w, tabs);
        await flush();
        // The page handler would return this secret if the send went out.
        w.toTab.length = 0;
        w.tools.length = 0;
        w.bg.tabMessages.length = 0;
        await refusedTurn(w, run);
        await assertAdoptRefused(w, run);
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
