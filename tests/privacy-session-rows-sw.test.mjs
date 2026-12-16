// privacy-session-rows-sw.test.mjs — the worker's half of privacy mode's session rows (docs/spec/PRIVACY_MODE.md,
// "Session rows"), driven through the real sw-sessions.ts module over a mocked chrome: the order of a tab's navigation
// reports when one waits on a queued privacy write, the tab a session is BOUND to, and the "this tab" by-URL pass.
// The built-extension rows are tests/privacy-session-rows.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { IDBFactory, IDBKeyRange } = require("fake-indexeddb");

// --- a mocked chrome: storage whose writes fire storage.onChanged, and the tab events sw-privacy listens to ---

globalThis.indexedDB = new IDBFactory();
globalThis.IDBKeyRange = IDBKeyRange;
const L = {}, S = { privacyModeSession: true };
const changed = [], removed = [];
const pick = (m, k) => (k == null ? { ...m } : typeof k === "string" ? (k in m ? { [k]: structuredClone(m[k]) } : {}) : Array.isArray(k) ? Object.fromEntries(k.filter((x) => x in m).map((x) => [x, structuredClone(m[x])])) : Object.fromEntries(Object.entries(k).map(([n, d]) => [n, n in m ? structuredClone(m[n]) : d])));
const area = (m, name) => ({
    get: async (k) => pick(m, k),
    set: async (o) => { const c = Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { oldValue: m[k], newValue: v }])); Object.assign(m, structuredClone(o)); for (const f of changed) f(c, name); },
    remove: async (k) => { for (const x of [].concat(k)) delete m[x]; },
    getKeys: async () => Object.keys(m),
});
const ev = () => ({ addListener() {} });
globalThis.chrome = {
    runtime: { id: "test", getURL: (p) => `chrome-extension://test/${p}`, onMessage: ev(), sendMessage: () => Promise.resolve(undefined), lastError: undefined, getManifest: () => ({ version: "0" }) },
    storage: { local: area(L, "local"), sync: area({}, "sync"), session: area(S, "session"), onChanged: { addListener: (f) => changed.push(f) } },
    tabs: { query: async () => [], get: async () => { throw new Error("No tab with id"); }, onRemoved: { addListener: (f) => removed.push(f) }, onReplaced: ev(), onCreated: ev(), onUpdated: ev() },
};

const P = await import("../src/sw/sw-privacy.ts");
const { sessionServer, sessionPageMoved } = await import("../src/sw/sw-sessions.ts");

const SALT = "0123456789abcdef0123456789abcdef0123";
const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");
const ticks = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
/** Turn the switch to `v` as the popup does: stored, then storage.onChanged. */
const setSwitch = async (v) => { await chrome.storage.local.set({ [P.PRIVACY_KEY]: v }); await P.privacyState(); await ticks(); };
const OFF = { all: false, tabs: [], urls: {}, pending: [] };
const ALL = { all: true, tabs: [], urls: {}, pending: [] };
const start = (hash) => ({ kind: "agent", id: hash, ts: 1, save: false, session: { hash, turn: 0 }, task: "t", model: "m", maxSteps: 9, config: null });
const step = (hash) => ({ kind: "agent-step", id: hash, ts: 2, save: false, session: { hash, turn: 0 }, step: 1, seq: 1, tool: "exec", arguments: {}, result: "ok" });
const row = (hash) => sessionServer.index.get(hash);
/** A run the worker hosts (a trusted source), on `tabId` (none: a run with no tab) at `url`. */
const workerRun = (hash, tabId, url) => sessionServer.ingest(start(hash), { ...(tabId != null ? { tabId } : {}), trusted: true, page: { url, title: "T" } });

// --- the order of one tab's reports ---

test("a report that waits on a queued privacy write is not overtaken by a later one that reads the switch at once: the later navigation wins", async () => {
    await setSwitch({ all: false, tabs: [9], urls: {}, pending: [] });   // "this tab" on tab 9, so a tab event queues an edit
    workerRun("ord00001", 7, "https://site.example/start");
    // Each round: a tab closes (its edit is queued, sw-privacy.ts `privacyTabClosed`), report A is made, `i` microtasks
    // pass, report B is made. Over the rounds B lands while the edit is still queued, in the moment after it clears but
    // before A has landed, and after A has landed; in every case the row ends on B.
    for (let i = 0; i < 40; i++) {
        for (const f of removed) f(1000 + i, {});
        sessionPageMoved(7, `https://a.example/${i}`);
        for (let k = 0; k < i; k++) await Promise.resolve();
        sessionPageMoved(7, `https://b.example/${i}`);
        await ticks(5);
        assert.equal(row("ord00001").currentPage?.url, `https://b.example/${i}`, `round ${i}: the report made first landed last`);
    }
    await setSwitch(OFF);
});

// --- the tab a session is bound to ---

test("a session BOUND to the covered tab whose row names another tab still loses its page", async () => {
    await setSwitch(OFF);
    workerRun("bnd00001", 17, "https://site.example/bound");
    sessionServer.ingest(step("bnd00001"), { tabId: 18, trusted: true });   // the worker's own event from tab 18 binds it there
    assert.equal(sessionServer.index.binding("bnd00001").tabId, 18, "the fixture: bound to tab 18");
    assert.equal(row("bnd00001").page.tabId, 17, "the fixture: the row still names tab 17");
    await setSwitch({ all: false, tabs: [18], urls: {}, pending: [] });
    assert.equal(row("bnd00001").page.url, "", JSON.stringify(row("bnd00001").page));
    assert.equal(row("bnd00001").page.title, undefined);
    await setSwitch(OFF);
});

// --- the "this tab" pass by URL, and "all tabs" ---

test("\"this tab\" clears a row on another tab or on none whose page or current page is the held URL; \"all tabs\" leaves a row with no tab its start page", async () => {
    const X = "https://vault.example/secret?id=1", Y = "https://open.example/doc", Z = "https://other.example/start";
    await setSwitch(OFF);
    workerRun("url00001", 27, X);                       // on an uncovered tab, its page is X
    workerRun("url00002", 28, Y);                       // on an uncovered tab, its CURRENT page is X
    sessionPageMoved(28, X);
    await ticks();
    assert.equal(row("url00002").currentPage?.url, X, "the fixture: url00002 is on X now");
    workerRun("url00003", null, Y);                     // no tab; a page that is not held
    await chrome.storage.local.set({ [P.PRIVACY_SALT_KEY]: SALT });
    await setSwitch({ all: false, tabs: [29], urls: { 29: hashOf(X) }, pending: [] });
    assert.equal(row("url00001").page.url, "", "a row whose page is the held URL, on another tab");
    assert.equal(row("url00002").currentPage, undefined, "a row whose current page is the held URL");
    assert.equal(row("url00002").page.url, "");
    assert.equal(row("url00003").page.url, Y, "control: a row on no held URL keeps its page");
    await setSwitch(OFF);
    workerRun("url00004", null, Z);                     // no tab, under "all tabs"
    await setSwitch(ALL);
    assert.equal(row("url00004").page.url, Z, "the stated limit: a row with no tab keeps the page it started on under \"all tabs\"");
    await setSwitch(OFF);
});
