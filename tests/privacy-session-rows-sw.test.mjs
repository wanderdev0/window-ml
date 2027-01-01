// privacy-session-rows-sw.test.mjs — the worker's half of privacy mode's session rows (docs/spec/PRIVACY_MODE.md,
// "Session rows"), driven through the real sw-sessions.ts module over a mocked chrome: the order of a tab's navigation
// reports when one waits on a queued privacy write, the tab a session is BOUND to, the "this tab" by-URL pass and "all
// tabs", each read as the row LEAVES the worker (the index keeps every page).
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
const { sessionServer, sessionPageMoved, configureSessionCommands, runSessionCommand } = await import("../src/sw/sw-sessions.ts");
const { THIS_BROWSER } = await import("../src/session/session-commands.ts");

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

/** Every upsert a sink was sent (the last per hash is the copy a hub's publisher keeps), and waits on what arrives. */
const last = new Map(), waiters = [];
sessionServer.watch({ index: (u) => {
    if (u.type !== "upsert") return;
    last.set(u.session.id.hash, u.session);
    for (const w of [...waiters]) if (w.ok(u.session)) { waiters.splice(waiters.indexOf(w), 1); w.done(); }
}, stream: () => {} });
/** Resolve when an upsert matching `ok` arrives: an event. One that never comes FAILS the row after 5 s. */
const upsert = (ok, what) => new Promise((done, fail) => {
    const bound = setTimeout(() => fail(new Error(`${what} never came`)), 5_000);
    waiters.push({ ok, done: () => { clearTimeout(bound); done(); } });
});
/** Set the switch and wait until its pass has installed the mask: the control `ctl` sent again naming `url`. */
const covered = async (v, ctl, url) => { const ended = upsert((r) => r.id.hash === ctl && r.page?.url === url, `the pass for ${JSON.stringify(v)} ending`); await chrome.storage.local.set({ [P.PRIVACY_KEY]: v }); await ended; };
/** The row as it leaves the worker now (a snapshot's copy). */
const shown = (hash) => sessionServer.shownList().find((r) => r.id.hash === hash);

// --- the tab a session is bound to ---

test("a session BOUND to the covered tab whose row names another tab still leaves with no page", async () => {
    const CTL = "https://open.example/control";
    workerRun("bnd00009", 19, CTL);                       // the control: on a tab no switch here covers
    await covered(OFF, "bnd00009", CTL);
    workerRun("bnd00001", 17, "https://site.example/bound");
    sessionServer.ingest(step("bnd00001"), { tabId: 18, trusted: true });   // the worker's own event from tab 18 binds it there
    assert.equal(sessionServer.index.binding("bnd00001").tabId, 18, "the fixture: bound to tab 18");
    assert.equal(row("bnd00001").page.tabId, 17, "the fixture: the row still names tab 17");
    await covered({ all: false, tabs: [18], urls: {}, pending: [] }, "bnd00009", CTL);
    assert.equal(shown("bnd00001").page.url, "", JSON.stringify(shown("bnd00001").page));
    assert.equal(shown("bnd00001").page.title, undefined);
    assert.equal(last.get("bnd00001").page.url, "", "the sink's last copy names no page");
    assert.equal(row("bnd00001").page.url, "https://site.example/bound", "the index keeps it");
    await covered(OFF, "bnd00009", CTL);
});

// --- the "this tab" pass by URL, and "all tabs" ---

test("\"this tab\" hides a row on another tab or on none whose page or current page is the held URL; \"all tabs\" hides a row with no tab too", async () => {
    const X = "https://vault.example/secret?id=1", Y = "https://open.example/doc", Z = "https://other.example/start", C = "https://open.example/ctl";
    workerRun("url00009", 26, C);                       // the control: on a tab no switch here covers, at no held URL
    await covered(OFF, "url00009", C);
    workerRun("url00001", 27, X);                       // on an uncovered tab, its page is X
    workerRun("url00002", 28, Y);                       // on an uncovered tab, its CURRENT page is X
    const moved = upsert((r) => r.id.hash === "url00002" && r.currentPage?.url === X, "url00002's move to X");
    sessionPageMoved(28, X);
    await moved;
    workerRun("url00003", null, Y);                     // no tab; a page that is not held
    await chrome.storage.local.set({ [P.PRIVACY_SALT_KEY]: SALT });
    await covered({ all: false, tabs: [29], urls: { 29: hashOf(X) }, pending: [] }, "url00009", C);
    assert.equal(shown("url00001").page.url, "", "a row whose page is the held URL, on another tab");
    assert.equal(shown("url00002").currentPage, undefined, "a row whose current page is the held URL");
    assert.equal(shown("url00002").page.url, "");
    assert.equal(shown("url00003").page.url, Y, "control: a row on no held URL keeps its page");
    assert.equal(row("url00002").currentPage.url, X, "the index keeps every page");
    await covered(OFF, "url00009", C);
    assert.equal(shown("url00001").page.url, X, "off: named again");
    workerRun("url00004", null, Z);                     // no tab, under "all tabs"
    assert.equal(row("url00004").page.tabId, undefined, "the fixture: no tab");
    // Under "all tabs" no row names a page, the control included: the pass's end is its second upsert (closed, then judged).
    let seen = 0;
    const judged = upsert((r) => r.id.hash === "url00004" && ++seen >= 2, "the all-tabs pass sending url00004 again");
    await chrome.storage.local.set({ [P.PRIVACY_KEY]: ALL });
    await judged;
    assert.equal(shown("url00004").page?.url ?? "", "", "a row with no tab leaves with no page under \"all tabs\"");
    assert.equal(last.get("url00004").page?.url ?? "", "");
    await covered(OFF, "url00009", C);
    assert.equal(shown("url00004").page.url, Z, "off: it names the page it started on");
});

// --- a screenshot of a tab, judged by the sessions bound to it ---

test("a device's screenshot of a tab, in front or behind, is refused by the recorded page of a run bound to it whose row names no tab", async () => {
    const HELD = "https://vault.example/shot", OPEN = "https://open.example/shot";
    configureSessionCommands({});
    await chrome.storage.local.set({ [P.PRIVACY_SALT_KEY]: SALT });
    await setSwitch({ all: false, tabs: [99], urls: { 99: hashOf(HELD) }, pending: [] });
    const get = chrome.tabs.get;
    try {
        let n = 0;
        for (const active of [true, false]) for (const [url, refused] of [[HELD, true], [OPEN, false]]) {
            const hash = `sht0000${++n}`, tabId = 40 + n;
            workerRun(hash, null, url);
            sessionServer.ingest(step(hash), { tabId, trusted: true });
            assert.deepEqual([row(hash).page.tabId, sessionServer.index.binding(hash).tabId], [undefined, tabId], "the fixture: bound, and its row names no tab");
            chrome.tabs.get = async (id) => ({ id, windowId: 1, active, url: "https://open.example/now", title: "T" });
            const r = await runSessionCommand({ type: "tab.screenshot", runtime: "local", target: { tabId } }, THIS_BROWSER);
            const got = r.ok ? "ok" : `${r.error.code}: ${r.error.message}`, want = "forbidden: Privacy mode is on for this tab: no run can use it until it is turned off.";
            if (refused) assert.equal(got, want, `active ${active}`); else assert.notEqual(got, want, `control, active ${active}`);
        }
    } finally { chrome.tabs.get = get; await setSwitch(OFF); }
});
