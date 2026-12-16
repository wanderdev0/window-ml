// stale-tab-id.test.mjs — a stored tab id is trusted only when this browser session wrote it: a run's snapshot carries the
// browser-session token, a session row's tab is checked against `ml_row_tabs`, and privacy mode judges a run by its pages.
//
// Each row drives the built bundle in node:vm (tests/helpers.js `loadBackground`): a worker run held mid-turn on tab 7, its
// stored snapshot booted into a second worker that plays an eviction (storage.session kept) or a restart after a lost write.
import { test } from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, EVICTION_TOKEN } = require("./helpers");

const T = { timeout: 30000 };
const SALT = "0123456789abcdef0123456789abcdef0123";
const VAULT = "https://vault.test/secret?token=T0K3N";
const VAULT_TITLE = "Vault Secret Page";
const SITE = "https://site.example/page";
const OTHER_DOC = "https://other.example/doc";
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const SETTINGS_PAGE = { url: "chrome-extension://test/settings.html" };
const PAGE = { url: "chrome-extension://test/chat.html" };
const SITE_LISTS = { ml_site_schema: 2, ml_site_always: ["https://vault.test"], ml_site_agents: { "https://vault.test": "always" } };
const PRIVACY_REFUSAL = "Privacy mode is on: the person has paused your access to this. Do not retry it or reach it another way. Continue without it, or finish and say what you could not do.";
const OTHER_TOKEN = "cd".repeat(16);
const CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: true };
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(done, cap = 4000) { for (let i = 0; i < cap && !(await done()); i++) await tick(); return done(); }
const flush = async (n = 30) => { for (let i = 0; i < n; i++) await tick(); };
const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");
const pendingOnly = (url) => ({ all: false, tabs: [], urls: {}, pending: [hashOf(url)] });
const key = (hash) => `ml_bgrun_${hash}`;
const dumpOf = async (bg, run) => (await bg.send({ type: "DUMP_RUN_STATE", payload: { run } }, EXT))?.data ?? null;
const entryOf = (dump, id) => dump?.entries?.find((e) => e.id === id);
const sent = (bg, type) => bg.tabMessages.filter(([, m]) => m?.type === type);

// --- the worker harness: a worker run on tab 7, a page tool that can be held, the model played by script ---

/**
 * A worker with `openTabs`, the model played by `script` (tool calls, then "done"), and a page tool answered with `toolSecret`
 * once `hold` (a promise) lets it. `local` / `session` / `indexedDB` / `onArchiveOp` / `sessionFails` go to the harness as given.
 */
function world({ openTabs, script = [], hold, toolSecret = "PAGE-SECRET", stateSecret = "PAGE-STATE-SECRET", local = {}, session, indexedDB, onArchiveOp, sessionFails, privacy = false } = {}) {
    let bg;
    const toTab = [];
    bg = loadBackground({
        siteGate: true,
        ...(indexedDB ? { indexedDB } : {}),
        ...(onArchiveOp ? { onArchiveOp } : {}),
        ...(sessionFails ? { sessionFails } : {}),
        config: CONFIG,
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
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (!openTabs.some((t) => t.id === tabId)) throw new Error("Could not establish connection. Receiving end does not exist.");
            if (msg.type === "RUN_STATE_IN_PAGE") {
                return { members: [{ id: "page.secret", scope: "page", audience: "human", lostOn: ["navigation"], describe: "a value the page holds" }], entries: [{ id: "page.secret", value: stateSecret }] };
            }
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = msg.payload ?? {};
            if (p.finish || p.renderOnly || p.precheck || p.readonlyTry || p.geometry) return { result: "" };
            if (hold) await hold;
            return { result: toolSecret };
        },
    });
    for (const t of openTabs) bg.commit(t.id, { documentId: `doc-${t.id}`, url: t.url });
    const state = () => bg.context.__mlRunStateForTest();
    /** Starts a run on tab 7 and settles its first turn. */
    const settled = async (task = "probe", opts) => {
        const r = await bg.context.__mlStartUserRunForTest(7, { task, surface: "hud", maxSteps: 5 }, opts);
        assert.ok(await until(() => bg.tabMessages.some(([, m]) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === r.hash) && !state().controllers.includes(r.hash)), "the first turn settles");
        return r.hash;
    };
    /** One more person turn on a settled run; returns the model's last request body. */
    const followUp = async (run, steps = []) => {
        script.push(...steps);
        const before = bg.calls.length;
        await bg.context.__mlUserRunActionForTest(run, "send", { text: "go on", surface: "hud" });
        assert.ok(await until(() => !state().controllers.includes(run) && !state().starting.includes(run)), "the follow-up turn ends");
        await flush(10);
        return bg.calls.slice(before).filter((c) => c.url.includes("/chat/completions")).at(-1)?.body ?? null;
    };
    return { bg, toTab, state, settled, followUp, script };
}
const toolResults = (body) => (body?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
const site = () => [{ id: 7, windowId: 3, active: true, url: SITE, title: "Site" }];

/**
 * A run on tab 7 held mid-turn (its page tool never answers until `release()`), with its stored snapshot captured.
 * @returns the worker, the run's hash, a deep copy of the snapshot, the token the worker wrote, and `release`
 */
async function midTurn({ url = SITE, privacy = false, local, extra = {} } = {}) {
    let release;
    const hold = new Promise((res) => { release = res; });
    const w = world({ openTabs: [{ id: 7, windowId: 3, active: true, url, title: "Site" }], script: [{ name: "pageInfo", args: {} }], hold, privacy, local, ...extra });
    const r = await w.bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 5 });
    assert.ok(await until(() => w.bg.tabMessages.some(([t, m]) => t === 7 && m?.type === "RUN_TOOL_IN_PAGE" && !m.payload?.finish && !m.payload?.precheck && !m.payload?.renderOnly && !m.payload?.readonlyTry)), "the page tool is out, held");
    assert.ok(await until(() => !!w.bg.localStore[key(r.hash)]), "the run's snapshot is stored");
    const snap = structuredClone(w.bg.localStore[key(r.hash)]);
    return { w, hash: r.hash, snap, token: w.bg.sessionStore.ml_browser_token, release };
}

/** A second worker over `snap` (as the snapshot of `hash`), storage.session = `session`, tab 7 open at `tab7`. */
function reboot(hash, snap, { session, tab7 = SITE, local = {}, sessionFails, privacy = false, script } = {}) {
    return world({ openTabs: tab7 ? [{ id: 7, windowId: 3, active: true, url: tab7, title: "Seven" }] : [], local: { [key(hash)]: snap, ...local }, session, sessionFails, privacy, script });
}
/** Waits for the restored run to be in `bgRuns` and its stored snapshot to settle on `want(snapshot)`. */
async function restored(w, hash, want) {
    assert.ok(await until(() => w.state().bgRuns.includes(hash)), "the run is restored");
    assert.ok(await until(() => want(w.bg.localStore[key(hash)])), `the stored snapshot settles: ${JSON.stringify(w.bg.localStore[key(hash)])?.slice(0, 400)}`);
}
/** The snapshot as held with no tab: another tab id than 7, `restarted`, no `leftTabs`. */
const heldNoTab = (s) => !!s && s.tabId !== 7 && s.restarted === true && !("leftTabs" in s);

// --- a run's snapshot carries this browser session's token ---

test("a run mid-turn on tab 7 stores its snapshot stamped with the session token, kept out of local storage, model requests and the state dump", T, async () => {
    const m = await midTurn();
    const token = m.w.bg.sessionStore.ml_browser_token;
    assert.match(token, /^[0-9a-f]{32}$/);
    assert.equal(m.snap.browser, token, "the snapshot names the browser session that wrote it");
    assert.equal(m.snap.tabId, 7, "control: the snapshot names the tab");
    assert.ok(!("ml_browser_token" in m.w.bg.localStore), "the token is not in local storage");
    assert.ok(!JSON.stringify(m.w.bg.localStore).includes("ml_browser_token"), "nor its key");
    const bodies = m.w.bg.calls.filter((c) => c.url.includes("/chat/completions")).map((c) => JSON.stringify(c.body));
    assert.ok(bodies.length >= 1, "control: the model was called");
    assert.ok(bodies.every((b) => !b.includes(token)), "the token is in no model request");
    const dump = await dumpOf(m.w.bg, m.hash);
    assert.ok(dump, "control: the dump answers");
    assert.ok(!JSON.stringify(dump).includes(token), "the token is not in the state dump");
    m.release();
});

// --- a stored tab id from another browser session is void ---

test("a snapshot stamped with this browser session's token is restored on its tab (positive control)", T, async () => {
    const m = await midTurn();
    const w = reboot(m.hash, m.snap, { session: { ml_sessions_browser_seen: true, ml_browser_token: m.token } });
    assert.ok(await until(() => w.state().bgRuns.includes(m.hash)), "restored");
    assert.deepEqual(w.state().activeRuns, [[7, [m.hash]]], "on tab 7");
    m.release();
});

test("a snapshot stamped with ANOTHER token (a lost write-back) is held with no tab, though tab 7 is open", T, async () => {
    const m = await midTurn();
    const snap = { ...m.snap, leftTabs: [5] };
    const w = reboot(m.hash, snap, { session: { ml_sessions_browser_seen: true, ml_browser_token: OTHER_TOKEN } });
    await restored(w, m.hash, heldNoTab);
    assert.deepEqual(w.state().activeRuns, [], "no tab holds the run");
    assert.ok(!("browser" in w.bg.localStore[key(m.hash)]), "the stamp is stripped from what the worker holds");
    m.release();
});

test("UPGRADE: a snapshot with no stamp (what the old code wrote) is held with no tab", T, async () => {
    const m = await midTurn();
    const snap = { ...m.snap, leftTabs: [5] };
    delete snap.browser;
    const w = reboot(m.hash, snap, { session: { ml_sessions_browser_seen: true, ml_browser_token: m.token } });
    await restored(w, m.hash, heldNoTab);
    assert.deepEqual(w.state().activeRuns, []);
    m.release();
});

test("the default of an unstamped snapshot voids its tab: even an eviction's own token does not rescue it", T, async () => {
    const m = await midTurn();
    const snap = { ...m.snap };
    delete snap.browser;
    const w = reboot(m.hash, snap, { session: { ml_sessions_browser_seen: true, ml_browser_token: EVICTION_TOKEN } });
    await restored(w, m.hash, heldNoTab);
    assert.deepEqual(w.state().activeRuns, []);
    // Control: the same snapshot stamped with that token is restored on its tab (the helper's played eviction).
    const stamped = reboot(m.hash, { ...snap, browser: EVICTION_TOKEN }, { session: { ml_sessions_browser_seen: true, ml_browser_token: EVICTION_TOKEN } });
    assert.ok(await until(() => stamped.state().bgRuns.includes(m.hash)));
    assert.deepEqual(stamped.state().activeRuns, [[7, [m.hash]]], "control: stamped, it keeps tab 7");
    m.release();
});

test("an unreadable token (a failed storage.session read) keeps no tab, though the stored token would have matched", T, async () => {
    const m = await midTurn();
    const w = reboot(m.hash, m.snap, {
        session: { ml_sessions_browser_seen: true, ml_browser_token: m.token },
        sessionFails: { get: (keys) => JSON.stringify(keys ?? null).includes("ml_browser_token") },
    });
    await restored(w, m.hash, heldNoTab);
    assert.deepEqual(w.state().activeRuns, [], "no tab");
    m.release();
});

test("COORDINATOR: another token's snapshot, tab 7 now an uncovered page, the run's recorded page held by privacy mode: no page section, nothing sent to tab 7", T, async () => {
    const m = await midTurn({ url: VAULT, privacy: true });
    assert.equal(m.snap.p.pageUrl, VAULT, "control: the snapshot records the vault page");
    const w = reboot(m.hash, m.snap, {
        tab7: OTHER_DOC, privacy: true,
        local: { privacyMode: pendingOnly(VAULT) },
        session: { ml_sessions_browser_seen: true, ml_browser_token: OTHER_TOKEN, privacyModeSession: true },
    });
    await restored(w, m.hash, heldNoTab);
    assert.deepEqual(w.state().activeRuns, [], "the stale id 7 is not the run's tab");
    await flush();
    w.toTab.length = 0;
    const dump = await dumpOf(w.bg, m.hash);
    assert.ok(dump, "control: the dump answers");
    assert.equal(sent(w.bg, "RUN_STATE_IN_PAGE").length, 0, "no tab was asked for the run's state");
    assert.equal(entryOf(dump, "page.secret"), undefined, "no page state in the dump");
    assert.ok(!/vault|other\.example/.test(String(dump.pageError ?? "")), `pageError names no page: ${dump.pageError}`);
    assert.equal(entryOf(dump, "site.levels")?.value, undefined, "site.levels names no site");
    const toSeven = w.bg.tabMessages.filter(([t, mm]) => t === 7 && ["RUN_TOOL_IN_PAGE", "RUN_STATE_IN_PAGE", "ADOPT_RUN_NOW"].includes(mm?.type));
    assert.deepEqual(toSeven.map(([, mm]) => mm.type), [], "nothing of the run reached tab 7");
    m.release();
});

// --- a stored session row keeps a tab id only when this browser session gave it ---

const start = (hash) => ({ kind: "agent", id: hash, ts: 1, save: false, session: { hash, turn: 0 }, task: "look it up", model: "m", maxSteps: 5, config: null });
const rowConfig = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "" };

/** An extension page's connection, subscribed to the index. */
function openPage(bg) {
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    const rows = () => {
        const map = new Map();
        for (const mm of port.messages) {
            if (mm.type !== "index") continue;
            const u = mm.update;
            if (u.type === "snapshot") { map.clear(); for (const s of u.sessions) map.set(s.id.hash, s); }
            else if (u.type === "upsert") map.set(u.session.id.hash, u.session);
            else if (u.type === "remove") map.delete(u.id.hash);
        }
        return map;
    };
    return { port, rows };
}
/** A database holding two saved runs, each on its own tab (41, 42). */
async function rowsOnTabs() {
    const { IDBFactory } = require("fake-indexeddb");
    const { indexedDbBackend } = await import("../src/session/session-store.ts");
    const idb = new IDBFactory();
    const be = indexedDbBackend(idb);
    const now = Date.now();
    for (const [hash, tabId] of [["tabs0041", 41], ["tabs0042", 42]]) {
        const summary = { id: { runtime: "local", hash }, kind: "agent", status: "done", createdTs: now, lastTs: now, pendingApprovals: 0, saved: true, page: { url: "https://example.com/" + tabId, tabId } };
        await be.append({ hash, summary, lastTs: now, createdTs: now, bytes: 10, count: 1 }, 0, [start(hash)]);
    }
    return idb;
}
async function listedRows(bg) {
    const page = openPage(bg);
    for (let i = 0; i < 100 && !(page.rows().has("tabs0041") && page.rows().has("tabs0042")); i++) await new Promise((r) => setTimeout(r, 20));
    return page.rows();
}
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

test("a stored row's tab id is kept only when ml_row_tabs holds that very id: absent map and an unequal id drop it, an equal one keeps it", T, async () => {
    const tabs = [{ id: 41, url: "https://example.com/41", title: "41" }, { id: 42, url: "https://example.com/42", title: "42" }];
    // Upgrade: this browser session's map does not exist (the old code wrote none).
    const none = await listedRows(loadBackground({ config: rowConfig, indexedDB: await rowsOnTabs(), session: { ml_sessions_browser_seen: true }, openTabs: tabs }));
    assert.equal(none.get("tabs0042").page.tabId, undefined, "no map, no tab");
    assert.equal(none.get("tabs0042").page.url, "https://example.com/42", "the page it worked on still is named");
    // Positive control: the map names the id.
    const equal = await listedRows(loadBackground({ config: rowConfig, indexedDB: await rowsOnTabs(), session: { ml_sessions_browser_seen: true, ml_row_tabs: { tabs0041: 41, tabs0042: 42 } }, openTabs: tabs }));
    assert.equal(equal.get("tabs0042").page.tabId, 42, "positive control: tab 42 kept");
    assert.equal(equal.get("tabs0041").page.tabId, 41);
    // Unequal: the map names another id for it.
    const unequal = await listedRows(loadBackground({ config: rowConfig, indexedDB: await rowsOnTabs(), session: { ml_sessions_browser_seen: true, ml_row_tabs: { tabs0041: 41, tabs0042: 41 } }, openTabs: tabs }));
    assert.equal(unequal.get("tabs0042").page.tabId, undefined, "an unequal id is dropped");
    assert.equal(unequal.get("tabs0041").page.tabId, 41, "the equal one beside it is kept");
});

test("a saved run on tab 7 leaves ml_row_tabs[hash] === 7: ids and hashes only, no URL", T, async () => {
    const { IDBFactory } = require("fake-indexeddb");
    const w = world({ openTabs: site(), indexedDB: new IDBFactory() });
    const hash = await w.settled("probe", { keep: true });
    assert.ok(await until(() => w.bg.sessionStore.ml_row_tabs?.[hash] === 7), `the map names tab 7: ${JSON.stringify(w.bg.sessionStore.ml_row_tabs)}`);
    const map = w.bg.sessionStore.ml_row_tabs;
    assert.ok(Object.values(map).every((v) => typeof v === "number"), "every value is a number");
    assert.ok(Object.keys(map).every((k) => /^[0-9a-z_-]+$/i.test(k) && !/[:/.]/.test(k)), `every key is a session hash: ${Object.keys(map)}`);
    assert.ok(!/https?:|example/.test(JSON.stringify(map)), "no URL in the map");
    assert.ok(!("ml_row_tabs" in w.bg.localStore), "and it is not in local storage");
});

test("an unarchived session whose archived summary names tab 42, and which this browser session bound to tab 42 before, comes back with no tab: the map entry is cleared, so the next worker's listing has none either", T, async () => {
    const now = Date.now();
    const summary = { id: { runtime: "local", hash: "arch0042" }, kind: "agent", status: "done", createdTs: now, lastTs: now, pendingApprovals: 0, saved: true, page: { url: "https://example.com/42", tabId: 42 } };
    const { IDBFactory } = require("fake-indexeddb");
    const idb = new IDBFactory();
    const openTabs = [{ id: 42, url: "https://other.example/", title: "other" }];
    // The session was bound to tab 42 in this browser session before it was archived: the map still names it.
    const bg = loadBackground({
        config: { ...rowConfig, sessionArchive: true }, indexedDB: idb, openTabs,
        session: { ml_sessions_browser_seen: true, ml_row_tabs: { arch0042: 42 } },
        onArchiveOp: async (msg) => (msg.op === "read" && msg.args?.hash === "arch0042" ? { ok: true, result: { summary, events: [start("arch0042")], history: null } } : { ok: true, result: msg.op === "list" ? [] : null }),
    });
    const { port, rows } = openPage(bg);
    for (let i = 0; i < 20; i++) await flush(6);
    port.send({ type: "cmd", id: 9, command: { type: "session.unarchive", session: { runtime: "local", hash: "arch0042" } } });
    for (let i = 0; i < 100 && !rows().has("arch0042"); i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(rows().has("arch0042"), "unarchived");
    assert.equal(rows().get("arch0042").page.tabId, undefined, "no tab on the row");
    assert.notEqual(bg.sessionStore.ml_row_tabs?.arch0042, 42, "and the map does not name tab 42 for it");
    assert.ok(await storedRow(idb, "arch0042"), "the row is in the store");
    const next = loadBackground({ config: rowConfig, indexedDB: idb, session: structuredClone(bg.sessionStore), openTabs });
    const again = openPage(next);
    for (let i = 0; i < 100 && !again.rows().has("arch0042"); i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(again.rows().has("arch0042"), "the next worker lists it");
    assert.equal(again.rows().get("arch0042").page.tabId, undefined, "tab 42 is not offered for it");
});

test("a backup made while a saved session is bound to tab 7 sends the archive worker neither the token nor the map", T, async () => {
    const { IDBFactory } = require("fake-indexeddb");
    const ops = [];
    const onArchiveOp = (msg) => {
        ops.push(msg);
        if (msg.op === "backupFinish") return { ok: true, result: { size: 10, sessions: 0, form: msg.args.form } };
        return { ok: true, result: msg.op === "list" ? [] : null };
    };
    const w = world({ openTabs: site(), indexedDB: new IDBFactory(), onArchiveOp });
    const hash = await w.settled("probe", { keep: true });
    assert.ok(await until(() => w.bg.sessionStore.ml_row_tabs?.[hash] === 7), "control: the session is bound to tab 7");
    const token = w.bg.sessionStore.ml_browser_token;
    assert.match(token ?? "", /^[0-9a-f]{32}$/, "control: the token exists");
    ops.length = 0;
    const ok = await w.bg.send({ type: "BACKUP", payload: { action: "create", form: "plain" } }, SETTINGS_PAGE);
    assert.equal(ok.error, undefined, JSON.stringify(ok));
    assert.ok(ops.some((o) => o.op === "backupFinish"), `control: the backup ran: ${ops.map((o) => o.op)}`);
    const all = JSON.stringify(ops);
    assert.ok(!all.includes(token), "the token reached the archive worker");
    assert.ok(!all.includes("ml_browser_token") && !all.includes("ml_row_tabs"), "a storage key reached the archive worker");
});

// --- what privacy mode does with a follow-up under a stale tab id ---

test("under privacy mode a follow-up on a run whose tab shows a covered page (its id unlisted) is refused at the adopt: no ADOPT_RUN_NOW to tab 7, no page tool, the model sent nothing, and the person reads the placement sentence", T, async () => {
    // The ADOPT_RUN_NOW send is judged by the run (`runCovered`: its recorded pages too), so the id the switch no longer lists
    // after a missed rebind does not let it through. The refusal is the person's sentence (docs/spec/PRIVACY_MODE.md), not the
    // model's fixed text; the full rows are tests/adopt-by-run.test.mjs.
    const w = world({ openTabs: [{ id: 7, windowId: 3, active: true, url: VAULT, title: VAULT_TITLE }], privacy: true, session: { privacyModeSession: true } });
    const run = await w.settled();
    w.bg.setLocal({ privacyMode: pendingOnly(VAULT) });
    await flush();
    w.toTab.length = 0;
    w.script.push({ name: "pageInfo", args: {} });
    const calls = w.bg.calls.length;
    const answer = await w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: run, action: "send", text: "go on", surface: "hud" } }, { tab: { id: 7, url: VAULT }, url: "chrome-extension://test/sidebar.html", frameId: 1 });
    await flush(20);
    assert.equal(w.toTab.some(([, m]) => m?.type === "ADOPT_RUN_NOW"), false, `no ADOPT_RUN_NOW was sent: ${JSON.stringify(w.toTab.map(([t, m]) => [t, m?.type]))}`);
    assert.equal(w.toTab.filter(([, m]) => m?.type === "RUN_TOOL_IN_PAGE").length, 0, "no page tool was sent");
    assert.deepEqual(answer, { data: null, refused: "Privacy mode is on for this tab: no run can use it until it is turned off." }, "the person reads the placement sentence");
    assert.equal(w.bg.calls.length, calls, "the model was sent nothing");
});

test("site.levels in the state dump: named for an open tab with privacy off, undefined once the run's tab is closed (privacy off)", T, async () => {
    const tabs = [{ id: 7, windowId: 3, active: true, url: VAULT, title: VAULT_TITLE }];
    const w = world({ openTabs: tabs, privacy: true });
    const run = await w.settled();
    assert.equal(entryOf(await dumpOf(w.bg, run), "site.levels")?.value?.origin, "https://vault.test", "positive control: the open tab names its origin");
    tabs.splice(0, tabs.length);
    await flush();
    const dump = await dumpOf(w.bg, run);
    assert.ok(dump, "control: the dump answers");
    assert.equal(entryOf(dump, "site.levels")?.value, undefined, "a closed tab names no site");
});

// --- every site that sets a row's tab id tells ml_row_tabs, so a restart in the same browser keeps it ---

/** A session index whose `onPageTab` plays `noteRowTab`'s map, and what a worker restart in this browser does with a row. */
async function rowTabsIndex() {
    const { SessionIndex } = await import("../src/session/session-index.ts");
    const { keepOwnTabs } = await import("../src/sw/row-tabs.ts");
    const held = {};
    const ix = new SessionIndex({ runtime: "local", spawn: "w1", onPageTab: (hash, tabId) => { if (tabId === undefined) delete held[hash]; else held[hash] = tabId; } });
    /** The row as the next worker in the same browser (the same map) lists it. */
    const restored = (hash) => keepOwnTabs([{ summary: structuredClone(ix.get(hash)) }], held)[0].summary;
    return { ix, held, restored };
}
const ixStart = (hash) => ({ kind: "agent", id: hash, ts: 1, save: false, session: { hash, turn: 0 }, task: "look", model: "m", maxSteps: 5, config: null });

test("a page-reported row fill (src.page) records its tab in ml_row_tabs: the row keeps the tab after a restart in the same browser", T, async () => {
    const { ix, held, restored } = await rowTabsIndex();
    const out = ix.ingest(ixStart("fill0001"), { tabId: 11, trusted: false, page: { url: "https://site/11", title: "Site" } });
    assert.equal(out.accepted, true);
    assert.equal(ix.get("fill0001").page.tabId, 11, "control: the row names tab 11");
    assert.equal(held.fill0001, 11, "ml_row_tabs names tab 11 for the row");
    assert.equal(restored("fill0001").page.tabId, 11, "after a restart in the same browser the row keeps its tab");
});

test("a session-resumed note that moves the row to a tab records that tab in ml_row_tabs: the row keeps it after a restart in the same browser", T, async () => {
    const { ix, held, restored } = await rowTabsIndex();
    ix.ingest(ixStart("resu0001"), { tabId: 11, trusted: true });
    assert.equal(ix.get("resu0001").page, undefined, "control: the start gave the row no page");
    assert.equal(held.resu0001, undefined, "control: nothing recorded yet");
    const note = { kind: "session-resumed", id: "resu0001-r1", ts: 2, save: false, session: { hash: "resu0001", turn: 0 }, url: "https://new.example/", afterMs: 9, dropped: ["state"] };
    assert.equal(ix.ingest(note, { tabId: 11, trusted: true }).accepted, true);
    assert.equal(ix.get("resu0001").page.tabId, 11, "control: the row names tab 11");
    assert.equal(held.resu0001, 11, "ml_row_tabs names tab 11 for the row");
    assert.equal(restored("resu0001").page.tabId, 11, "after a restart in the same browser the row keeps its tab");
});

// --- the browser session token: the write made before it settles, what it accepts, what a failed read answers ---

const SEEN = { ml_sessions_browser_seen: true };

test("the first persist of a worker, made before the token has settled, is stamped with it once it does: the run keeps tab 7 after an eviction in the same browser", T, async () => {
    let open;
    const gate = new Promise((res) => { open = res; });
    let pageRelease;
    const pageHold = new Promise((res) => { pageRelease = res; });
    const w = world({
        openTabs: site(), script: [{ name: "pageInfo", args: {} }], hold: pageHold, session: { ...SEEN },
        sessionFails: { hold: (keys) => (JSON.stringify(keys ?? null).includes("ml_browser_token") ? gate : undefined) },
    });
    const started = w.bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 5 });
    await flush(60);
    assert.equal(w.bg.sessionStore.ml_browser_token, undefined, "control: the token has not settled");
    assert.equal(Object.keys(w.bg.localStore).filter((k) => k.startsWith("ml_bgrun_")).length, 0, "control: the write waits for the token (not the path with a known token)");
    open();
    // The run's first stored snapshot, caught the microtask it lands in: a later write (the token known by then) restamps it.
    let snap;
    for (let i = 0; i < 400 && !snap; i++) {
        await Promise.resolve();
        const k = Object.keys(w.bg.localStore).find((x) => x.startsWith("ml_bgrun_"));
        if (k) snap = structuredClone(w.bg.localStore[k]);
    }
    assert.ok(snap, "the snapshot is written once the token settles");
    const r = await started;
    assert.equal(key(r.hash) in w.bg.localStore, true, "control: it is this run's");
    const token = w.bg.sessionStore.ml_browser_token;
    assert.match(token, /^[0-9a-f]{32}$/);
    assert.equal(snap.tabId, 7, "control: the snapshot names tab 7");
    assert.equal(snap.browser, token, "the first snapshot is stamped with the token that settled");
    const next = reboot(r.hash, snap, { session: { ...SEEN, ml_browser_token: token } });
    assert.ok(await until(() => next.state().bgRuns.includes(r.hash)), "restored");
    assert.deepEqual(next.state().activeRuns, [[7, [r.hash]]], "kept on tab 7 in the same browser session");
    pageRelease();
});

test("a 32-character value in storage.session that is not 32 hex digits is not the token: another is made and stored", T, async () => {
    const bad = "z".repeat(32);
    const w = world({ openTabs: site(), session: { ...SEEN, ml_browser_token: bad } });
    assert.ok(await until(() => w.bg.sessionStore.ml_browser_token !== bad), `the stored value is replaced: ${w.bg.sessionStore.ml_browser_token}`);
    assert.match(w.bg.sessionStore.ml_browser_token, /^[0-9a-f]{32}$/);
});

test("a failed token read answers a token that is stored nowhere: a snapshot stamped with it is void in the next worker, whose read fails too", T, async () => {
    const failToken = { get: (keys) => JSON.stringify(keys ?? null).includes("ml_browser_token") };
    const m = await midTurn({ extra: { session: { ...SEEN }, sessionFails: failToken } });
    assert.match(m.snap.browser ?? "", /^[0-9a-f]{32}$/, "control: the snapshot carries a stamp");
    assert.equal(m.snap.tabId, 7, "control: and names tab 7");
    assert.ok(!("ml_browser_token" in m.w.bg.sessionStore), "control: the failed read stored no token");
    const next = reboot(m.hash, m.snap, { session: { ...SEEN }, sessionFails: failToken });
    await restored(next, m.hash, heldNoTab);
    assert.deepEqual(next.state().activeRuns, [], "tab 7 is void: the stamp matches nothing");
    m.release();
});

// --- every place a row's tab is dropped also drops its ml_row_tabs entry ---

test("leftTab clears the row's ml_row_tabs entry, so a restart in the same browser lists it with no tab", T, async () => {
    const { ix, held, restored: after } = await rowTabsIndex();
    ix.ingest(ixStart("left0001"), { tabId: 11, trusted: true });
    ix.onTab("left0001", 11, { url: "https://site/11" });
    assert.equal(held.left0001, 11, "control: bound to tab 11");
    assert.ok(ix.leftTab("left0001"), "control: the row named a tab");
    assert.equal("left0001" in held, false, "the entry is gone");
    assert.equal(after("left0001").page.tabId, undefined, "no tab after a restart");
});

test("a restored row whose tab closes loses its ml_row_tabs entry (pageGone, no owner)", T, async () => {
    const { ix, held } = await rowTabsIndex();
    ix.ingest(ixStart("gone0001"), { tabId: 11, trusted: true });
    ix.onTab("gone0001", 11, { url: "https://site/11" });
    // A restored row has no owner, only the tab its saved summary names.
    const s = ix.sessions.get("gone0001");
    s.owner = undefined;
    assert.equal(held.gone0001, 11, "control: bound to tab 11");
    assert.equal(ix.pageGone(11, { closed: true }).length, 1, "control: the row changed");
    assert.equal("gone0001" in held, false, "the entry is gone");
});

test("an owned row whose tab closes loses its ml_row_tabs entry (pageGone, owner)", T, async () => {
    const { ix, held } = await rowTabsIndex();
    ix.ingest(ixStart("gone0002"), { tabId: 11, trusted: true });
    ix.onTab("gone0002", 11, { url: "https://site/11" });
    assert.equal(held.gone0002, 11, "control: bound to tab 11");
    ix.pageGone(11, { closed: true });
    assert.equal("gone0002" in held, false, "the entry is gone");
});

test("the agent start's pageUrl fills the row's page and records its tab in ml_row_tabs", T, async () => {
    const { ix, held, restored: after } = await rowTabsIndex();
    ix.ingest({ ...ixStart("pgur0001"), pageUrl: "https://site/11", pageTitle: "Site" }, { tabId: 11, trusted: true });
    assert.equal(ix.get("pgur0001").page.tabId, 11, "control: the row names tab 11");
    assert.equal(held.pgur0001, 11, "ml_row_tabs names tab 11");
    assert.equal(after("pgur0001").page.tabId, 11, "kept after a restart in the same browser");
});
