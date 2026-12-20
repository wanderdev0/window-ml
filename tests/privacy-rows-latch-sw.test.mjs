// privacy-rows-latch-sw.test.mjs — the worker's latch over session rows while privacy mode's pass runs (docs/spec/
// PRIVACY_MODE.md, "Session rows"), through the real sw-sessions.ts over a mocked chrome: every sender sends rows with no
// page from the switch's change until the pass begun last has withheld the covered ones, a failed pass keeps them so,
// and the hub's publisher never holds an open row meanwhile. The latch itself: tests/rows-latch.test.mjs; a worker's
// start: tests/privacy-rows-latch-start.test.mjs.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { IDBFactory, IDBKeyRange } = require("fake-indexeddb");

// --- a mocked chrome, and a digest the test can hold ---

globalThis.indexedDB = new IDBFactory();
globalThis.IDBKeyRange = IDBKeyRange;
const L = {}, S = { privacyModeSession: true };
const changed = [];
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
    tabs: { query: async () => [], get: async () => { throw new Error("No tab with id"); }, onRemoved: ev(), onReplaced: ev(), onCreated: ev(), onUpdated: ev() },
};
/** A digest made while `gate.held` waits until it is released, each call on its own, so one pass can be stopped
 *  mid-scan while another runs: `hold()` holds the next call and returns its release. */
const gate = { held: false, calls: 0, next: [], releases: [] };
/** Hold the next digest: returns its release, with `taken` settling once a digest is waiting on it. */
const hold = () => {
    gate.held = true;
    let release, took;
    const p = new Promise((r) => { release = r; });
    const taken = new Promise((r) => { took = r; });
    gate.next.push({ p, took });
    gate.releases.push(release);
    return Object.assign(() => release(), { taken });
};
// A row that fails while it holds a digest does not hold the next row's pass.
afterEach(() => { gate.held = false; gate.next.length = 0; for (const r of gate.releases.splice(0)) r(); });
const subtle = { digest: async (alg, data) => {
    gate.calls++;
    if (gate.held) { const h = gate.next.shift(); if (h) { h.took(); await h.p; } }
    return webcrypto.subtle.digest(alg, data);
} };
Object.defineProperty(globalThis, "crypto", { configurable: true, value: { subtle, getRandomValues: (a) => webcrypto.getRandomValues(a), randomUUID: () => webcrypto.randomUUID() } });

const P = await import("../src/sw/sw-privacy.ts");
const { sessionServer, sessionPageMoved, runSessionCommand, sessionsLoaded, localRuntimeId, configureSessionCommands } = await import("../src/sw/sw-sessions.ts");
// The command handler, as background.ts installs it; no row here starts, steers or adopts a run.
const noRun = () => { throw new Error("not in this test"); };
configureSessionCommands({ steer: noRun, cancelRun: noRun, resolveApproval: noRun, setRunModel: noRun, forgetRun: noRun, startUserRun: noRun, userRunAction: noRun, adoptOnTab: noRun });
const { THIS_BROWSER } = await import("../src/session/session-commands.ts");
const { IndexPublisher } = await import("../src/hub/runtime/session-relay.ts");
const { bgRuns, runRebuilds } = await import("../src/sw/sw-runs.ts");
const { bringableSessions } = await import("../src/sw/bring-here.ts");
await sessionsLoaded;

const SALT = "0123456789abcdef0123456789abcdef0123";
const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");
await chrome.storage.local.set({ [P.PRIVACY_SALT_KEY]: SALT });
const OFF = { all: false, tabs: [], urls: {}, pending: [] };
const start = (hash) => ({ kind: "agent", id: hash, ts: 1, save: false, session: { hash, turn: 0 }, task: "t", model: "m", maxSteps: 9, config: null });
const step = (hash) => ({ kind: "agent-step", id: hash, ts: 2, save: false, session: { hash, turn: 0 }, step: 1, seq: 1, tool: "exec", arguments: {}, result: "ok" });
const row = (hash) => sessionServer.index.get(hash);
const workerRun = (hash, tabId, url, title = "T") => sessionServer.ingest(start(hash), { ...(tabId != null ? { tabId } : {}), trusted: true, page: { url, title } });
/** Let every microtask already queued run: one macrotask, after an event the test waited for, never a count of ticks. */
const drained = () => new Promise((r) => setImmediate(r));

/** Every upsert a sink is sent, by hash (the last one wins, as a hub's publisher keeps it), and waits on what arrives. */
const sink = { last: new Map(), waiters: [] };
sessionServer.watch({
    index: (u) => { if (u.type !== "upsert") return; sink.last.set(u.session.id.hash, u.session); for (const w of [...sink.waiters]) if (w.ok(u.session)) { sink.waiters.splice(sink.waiters.indexOf(w), 1); w.done(); } },
    stream: () => {},
});
/** `p`, or a failure naming `what` after 5 s: the bound every wait in this file has, so a broken latch fails a row. */
const within = (p, what) => new Promise((done, fail) => {
    const bound = setTimeout(() => fail(new Error(`${what} never happened`)), 5_000);
    p.then((v) => { clearTimeout(bound); done(v); }, (e) => { clearTimeout(bound); fail(e); });
});
/** Resolve when an upsert matching `ok` arrives: an event, never a count of ticks. One that never comes FAILS the row
 *  after 5 s (a bound on failure, not a wait for success), so a broken latch reads red rather than holding the file. */
const upsert = (ok) => new Promise((done, fail) => {
    const bound = setTimeout(() => fail(new Error("the upsert the row waits for never came")), 5_000);
    sink.waiters.push({ ok, done: () => { clearTimeout(bound); done(); } });
});
/** The hub runtime's own publisher, fed as sw-hub.ts feeds it; its rows are what a hub read is answered from. */
const pub = new IndexPublisher("rt", async () => {});
sessionServer.watch({ index: (u) => { void pub.update(u); }, stream: () => {} });
const published = () => [...pub.rows.values()];
/** Settle the switch as the popup writes it, then wait until the pass's rows have been sent again (open). */
const settle = async (v) => { await chrome.storage.local.set({ [P.PRIVACY_KEY]: v }); await P.privacyState(); };

/** Whether any of `rows` names one of `urls` (page or current page). */
const namesUrl = (rows, urls) => rows.some((r) => urls.some((u) => [r.page?.url, r.currentPage?.url].includes(u)));
/** Whether any of `rows` names one of `urls`, or any page title at all. */
const names = (rows, urls) => rows.some((r) => urls.some((u) => [r.page?.url, r.currentPage?.url].includes(u)) || !!r.page?.title || !!r.currentPage?.title);

const X = "https://vault.example/secret?id=1", Y = "https://open.example/doc";

// --- every sender while the pass is held ---

test("while the pass is held, every sender sends rows with no page: the snapshot, the hub list, the publisher, sessions.list, a reshow, an ingest", async () => {
    workerRun("lat00001", 27, X, "Vault login");
    workerRun("lat00002", 28, Y);
    await pub.snapshot(sessionServer.shownList());
    assert.equal(names(published(), [X, Y]), true, "the fixture: the hub's publisher holds the rows open");
    const release = hold();
    // the change is reported and, in the same tick, everything is read again
    const wrote = chrome.storage.local.set({ [P.PRIVACY_KEY]: { all: false, tabs: [29], urls: { 29: hashOf(X) }, pending: [] } });
    assert.equal(names(sessionServer.shownList(), [X, Y]), false, "shownList in the storage change's own tick (the snapshot, the hub's side.list, bring-here)");
    assert.equal(names(published(), [X, Y]), false, "the publisher's rows were replaced closed at once");
    await wrote;
    const listed = await runSessionCommand({ type: "sessions.list", runtime: localRuntimeId() }, THIS_BROWSER);
    assert.equal(listed.ok, true, JSON.stringify(listed));
    assert.equal(names(listed.data.sessions, [X, Y]), false, "sessions.list");
    const searched = await runSessionCommand({ type: "sessions.search", runtime: localRuntimeId(), query: "vault" }, THIS_BROWSER);
    assert.equal(searched.data.sessions.length, 0, "sessions.search finds nothing in a page a row is holding back");
    sessionServer.reshow();
    sessionServer.ingest(step("lat00001"), { tabId: 27, trusted: true });
    assert.equal(names([...sink.last.values()], [X, Y]), false, "a reshow and an ingest push");
    assert.equal(names(published(), [X, Y]), false, "the publisher after them");
    assert.ok(gate.calls > 0, "the fixture: the pass is waiting on a digest");
    const reopened = upsert((s) => s.id.hash === "lat00002" && s.page?.url === Y);
    gate.held = false;
    release();
    await reopened;
    assert.equal(row("lat00001").page.url, "", "the covered row was withheld");
    assert.equal(sink.last.get("lat00001").page.url, "");
    assert.equal(sink.last.get("lat00002").page.url, Y, "the uncovered row was sent again with its page");
    assert.equal(pub.rows.get("lat00002").page.url, Y);
    assert.equal(namesUrl(published(), [X]), false, "the publisher never names the covered page");
});

// --- a failed pass ---

test("a failed pass keeps rows closed; every later trigger retries, a second failure stays closed, and a pass that ends well opens them", async () => {
    const open = upsert((s) => s.id.hash === "fal00002" && s.page?.url === Y);
    await settle(OFF);
    workerRun("fal00001", 37, Y);
    workerRun("fal00002", 38, Y);   // the control: on a tab the switch never covers, so it names its page once rows open
    await open;
    const real = sessionServer.withholdPages.bind(sessionServer);
    let fails = 2, calls = 0;
    const called = [];
    sessionServer.withholdPages = (h) => { calls++; for (const c of [...called]) if (calls >= c.n) c.done(); if (fails > 0) { fails--; throw new Error("pass failed"); } return real(h); };
    const reached = (n) => within(new Promise((done) => { if (calls >= n) done(); else called.push({ n, done }); }), `pass ${n}`);
    await settle({ all: false, tabs: [37], urls: {}, pending: [] });
    await reached(1);
    await drained();   // the failed pass has ended
    assert.equal(names(sessionServer.shownList(), [Y]), false, "after the first failure: closed (and that send is a trigger)");
    await reached(2);
    await drained();
    assert.equal(names(sessionServer.shownList(), [Y]), false, "after the second failure: still closed");
    const opened = upsert((s) => s.id.hash === "fal00002" && s.page?.url === Y);
    sessionServer.reshow();   // a trigger
    await reached(3);
    sessionServer.withholdPages = real;
    await opened;
    assert.equal(row("fal00001").page.url, "", "the pass that ended well withheld the covered row");
    assert.equal(sessionServer.shownList().find((s) => s.id.hash === "fal00002").page.url, Y, "open again: the control names its page");
});

// --- two changes ---

test("two switch changes: the older pass finishing last opens nothing, the rows open with the newer one", async () => {
    const Z = "https://other.example/control";
    const open = upsert((s) => s.id.hash === "ovl00003" && s.page?.url === Z);
    await settle(OFF);
    workerRun("ovl00001", 47, X);
    workerRun("ovl00002", 48, Y);
    workerRun("ovl00003", 50, Z);   // the control: no switch here covers it
    await open;
    const real = sessionServer.withholdPages.bind(sessionServer);
    let olderDone;
    const olderWithheld = new Promise((r) => { olderDone = r; });
    sessionServer.withholdPages = (h) => { const out = real(h); if (h === "ovl00001") olderDone(); return out; };
    try {
        // The older switch covers ovl00001's TAB (no digest needed for it) and holds a URL, so its pass digests the
        // other rows and waits on the first; the newer one covers Y by URL and waits the same way.
        const releaseOlder = hold();
        await chrome.storage.local.set({ [P.PRIVACY_KEY]: { all: false, tabs: [47], urls: { 47: hashOf(`${X}#tab`) }, pending: [] } });
        await within(releaseOlder.taken, "the older pass waiting on a digest");
        const releaseNewer = hold();
        await chrome.storage.local.set({ [P.PRIVACY_KEY]: { all: false, tabs: [49], urls: { 49: hashOf(Y) }, pending: [] } });
        await within(releaseNewer.taken, "the newer pass waiting on a digest");
        gate.held = false;    // every later digest passes; the newer pass's first stays held
        releaseOlder();
        await within(olderWithheld, "the older pass withholding the row on its tab");
        await drained();      // ...and has ended
        assert.equal(names(sessionServer.shownList(), [X, Y, Z]), false, "closed: the newer pass has not judged its switch");
        assert.equal(namesUrl([...sink.last.values()].filter((s) => s.id.hash.startsWith("ovl")), [Y, Z]), false, "nothing sent open when the older pass ended");
        const opened = upsert((s) => s.id.hash === "ovl00003" && s.page?.url === Z);
        releaseNewer();
        await opened;
        assert.equal(row("ovl00002").page.url, "", "the newer switch's URL is withheld");
    } finally { sessionServer.withholdPages = real; }
});

// --- bring-here ---

test("bring-here offers a held run on a covered tab with no URL; a held run on an uncovered tab still offers its own", async () => {
    await settle(OFF);
    workerRun("brg00001", 57, X);
    workerRun("brg00002", 58, Y);
    sessionPageMoved(58, `${Y}#now`);
    await upsert((s) => s.id.hash === "brg00002" && s.currentPage?.url === `${Y}#now`);
    // two worker runs, running, each with a rebuild: what bring-here offers mid-turn, with the run's own page URL held
    for (const [h, t, u] of [["brg00001", 57, X], ["brg00002", 58, `${Y}#now`]]) { bgRuns.set(h, { p: { pageUrl: u, tools: [], builtBy: "worker" }, tabId: t, messages: [] }); runRebuilds.set(h, { builtBy: "worker" }); }
    try {
        const done = upsert((s) => s.id.hash === "brg00001" && s.page?.url === "");
        await settle({ all: false, tabs: [57], urls: {}, pending: [] });
        await done;
        const offered = bringableSessions(99, "https://elsewhere.example/");
        const by = Object.fromEntries(offered.map((s) => [s.hash, s.url]));
        assert.equal(by.brg00001, "", "the covered run's page is not offered");
        assert.equal(by.brg00002, `${Y}#now`, "control: the uncovered run is offered where it is now");
    } finally { for (const h of ["brg00001", "brg00002"]) { bgRuns.delete(h); runRebuilds.delete(h); } }
});

test("bring-here offers a SETTLED held run on a covered tab with no URL, never the page URL its held run kept", async () => {
    await settle(OFF);
    workerRun("brg00003", 67, X);
    workerRun("brg00004", 68, Y);   // the control: settled on a tab the switch never covers
    const ended = (h) => upsert((s) => s.id.hash === h && s.status !== "running");
    const both = Promise.all([ended("brg00003"), ended("brg00004")]);
    for (const h of ["brg00003", "brg00004"]) sessionServer.ingest({ kind: "agent-result", id: h, ts: 3, save: false, session: { hash: h, turn: 0 }, summary: "done", steps: 1, hitCap: false }, { trusted: true });
    await within(both, "both runs settling");
    // held in memory between turns, with the page URL the run kept, and no rebuild: the settled branch, not the running one
    for (const [h, t, u] of [["brg00003", 67, X], ["brg00004", 68, Y]]) bgRuns.set(h, { p: { pageUrl: u, tools: [], builtBy: "worker" }, tabId: t, messages: [] });
    try {
        const done = upsert((s) => s.id.hash === "brg00003" && s.page?.url === "");
        await settle({ all: false, tabs: [67], urls: {}, pending: [] });
        await done;
        const offered = bringableSessions(99, "https://elsewhere.example/");
        const by = Object.fromEntries(offered.map((s) => [s.hash, s]));
        assert.ok(by.brg00003 && !by.brg00003.running && by.brg00003.held, "the covered run is offered, settled and held");
        assert.equal(by.brg00003.url, "", "the covered run's page is not offered, though its held run kept the URL");
        assert.equal(by.brg00004?.url, Y, "control: the uncovered settled run is offered with its page");
    } finally { for (const h of ["brg00003", "brg00004"]) bgRuns.delete(h); }
});
