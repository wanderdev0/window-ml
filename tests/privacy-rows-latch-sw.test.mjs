// privacy-rows-latch-sw.test.mjs — the worker's latch and mask over session rows while privacy mode's pass runs (docs/
// spec/PRIVACY_MODE.md, "Session rows"), through the real sw-sessions.ts over a mocked chrome: every sender sends rows
// with no page from the switch's change until the pass begun last has installed its mask, a failed pass keeps them so,
// the hub's publisher never holds an open row meanwhile, a row is sent again naming its page when the cover ends, and
// nothing stored changes. The latch itself: tests/rows-latch.test.mjs; a worker's start: tests/privacy-rows-latch-start.
// test.mjs.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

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
// The digest is made at once, before any hold (node's own SHA-256, the bytes webcrypto gives): a pass released from its
// hold runs on in microtasks alone, so one macrotask after a release sees it ended (`drained`).
const subtle = { digest: async (alg, data) => {
    gate.calls++;
    assert.equal(alg, "SHA-256");
    const d = createHash("sha256").update(new Uint8Array(data.buffer ?? data, data.byteOffset ?? 0, data.byteLength)).digest();
    const out = d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength);
    if (gate.held) { const h = gate.next.shift(); if (h) { h.took(); await h.p; } }
    return out;
} };
Object.defineProperty(globalThis, "crypto", { configurable: true, value: { subtle, getRandomValues: (a) => webcrypto.getRandomValues(a), randomUUID: () => webcrypto.randomUUID() } });

const P = await import("../src/sw/sw-privacy.ts");
const { sessionServer, sessionStore, sessionPageMoved, runSessionCommand, sessionsLoaded, configureSessionCommands, keepSession, renameSession, ingestSessionEvent } = await import("../src/sw/sw-sessions.ts");
const { localRuntimeId } = await import("../src/sw/local-runtime.ts");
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
/** Every upsert a sink was sent, in order. */
const sinkLog = [];
sessionServer.watch({
    index: (u) => { if (u.type !== "upsert") return; sinkLog.push(structuredClone(u.session)); sink.last.set(u.session.id.hash, u.session); for (const w of [...sink.waiters]) if (w.ok(u.session)) { sink.waiters.splice(sink.waiters.indexOf(w), 1); w.done(); } },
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
    assert.equal(row("lat00001").page.url, X, "the index keeps the covered row's page: nothing is rewritten");
    assert.equal(sink.last.get("lat00001").page.url, "", "the mask hides it as it leaves");
    assert.equal(sessionServer.shownList().find((s) => s.id.hash === "lat00001").page.url, "");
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
    // A pass reads each row's binding (coveredRowHashes): failing there fails the pass, once per pass.
    const real = sessionServer.index.binding;
    let fails = 2, thrown = 0, well;
    const wellCalled = new Promise((r) => { well = r; });
    const waits = [];
    sessionServer.index.binding = function (h) {
        if (fails > 0) { fails--; thrown++; for (const w of [...waits]) if (thrown >= w.n) w.done(); throw new Error("pass failed"); }
        well();
        return real.call(this, h);
    };
    const reached = (n) => within(new Promise((done) => { if (thrown >= n) done(); else waits.push({ n, done }); }), `failed pass ${n}`);
    try {
        await settle({ all: false, tabs: [37], urls: {}, pending: [] });
        await reached(1);
        await drained();   // the failed pass has ended
        assert.equal(names(sessionServer.shownList(), [Y]), false, "after the first failure: closed (and that send is a trigger)");
        await reached(2);
        await drained();
        assert.equal(names(sessionServer.shownList(), [Y]), false, "after the second failure: still closed");
        const opened = upsert((s) => s.id.hash === "fal00002" && s.page?.url === Y);
        sessionServer.reshow();   // a trigger
        await within(wellCalled, "a third pass");
        await opened;
    } finally { delete sessionServer.index.binding; }
    assert.equal(row("fal00001").page.url, Y, "the index keeps the covered row's page");
    assert.equal(sessionServer.shownList().find((s) => s.id.hash === "fal00001").page.url, "", "the pass that ended well masks the covered row");
    assert.equal(sessionServer.shownList().find((s) => s.id.hash === "fal00002").page.url, Y, "open again: the control names its page");
});

// --- two changes: only the pass begun last installs its mask ---

/** Three rows alone in the index (every other row removed): R on tab 81, C on tab 83 at Z, D on tab 84 at W. Under the
 *  OLDER switch R is covered by its tab; under the NEWER one R by its tab and C by its URL; D is never covered, so its
 *  page leaving names the moment the rows open. Each pass digests the URLs of the rows not covered by a tab. */
const Z = "https://other.example/control", W = "https://plain.example/w";
const OLDER = { all: false, tabs: [81], urls: { 81: hashOf(`${X}#tab`) }, pending: [] };
const NEWER = { all: false, tabs: [81, 82], urls: { 82: hashOf(Z) }, pending: [] };
async function threeRows(p) {
    const open = upsert((s) => s.id.hash === `${p}0004` && s.page?.url === W);
    await settle(OFF);
    for (const r of sessionServer.index.list()) sessionServer.remove(r.id);
    workerRun(`${p}0001`, 81, X);
    workerRun(`${p}0003`, 83, Z);
    workerRun(`${p}0004`, 84, W);
    await open;
}
/** Begin the older pass, then the newer, each held at its first digest; every later digest passes. Returns the releases. */
async function twoHeld() {
    const older = hold();
    await chrome.storage.local.set({ [P.PRIVACY_KEY]: OLDER });
    await within(older.taken, "the older pass waiting on a digest");
    const newer = hold();
    await chrome.storage.local.set({ [P.PRIVACY_KEY]: NEWER });
    await within(newer.taken, "the newer pass waiting on a digest");
    gate.held = false;
    return { older, newer };
}
/** What the newer switch says, everywhere it can be read: R and C hidden, D naming its page. */
function newerStands(p, when) {
    const shown = Object.fromEntries(sessionServer.shownList().map((s) => [s.id.hash, s]));
    assert.equal(shown[`${p}0003`].page.url, "", `${when}: C stays hidden (the newer switch holds its URL)`);
    assert.equal(sink.last.get(`${p}0003`).page.url, "", `${when}: the sink's last copy of C names no page`);
    assert.equal(pub.rows.get(`${p}0003`).page.url, "", `${when}: nor the publisher's`);
    assert.equal(shown[`${p}0001`].page.url, "", `${when}: R stays hidden`);
    assert.equal(shown[`${p}0004`].page.url, W, `${when}: D names its page`);
    assert.equal(row(`${p}0003`).page.url, Z, "the index keeps C's page");
}

test("two switch changes: the older pass finishing LAST installs nothing, the newer pass's mask stands", async () => {
    await threeRows("ovl0");
    const { older, newer } = await twoHeld();
    assert.equal(names(sessionServer.shownList(), [X, Z, W]), false, "closed while both are held");
    const opened = upsert((s) => s.id.hash === "ovl00004" && s.page?.url === W);
    newer();
    await opened;
    newerStands("ovl0", "the newer pass ended");
    older();
    await drained();   // the older pass ran on in microtasks, and has ended
    newerStands("ovl0", "the older pass ended after it");
});

test("two switch changes finishing in the SAME tick: only the pass begun last installs", async () => {
    await threeRows("smt0");
    const { older, newer } = await twoHeld();
    const opened = upsert((s) => s.id.hash === "smt00004" && s.page?.url === W);
    newer(); older();   // one tick: the newer pass's turn runs first, the older's after it
    await opened;
    await drained();
    newerStands("smt0", "both ended");
});

// --- the cover ends: every row is sent again naming its page; nothing stored changes ---

test("a row on a covered tab shows its page again after the switch goes off, on every sink: the upserts, the publisher's rows, the last copy", async () => {
    await settle(OFF);
    const from = sinkLog.length;
    const hidden = upsert((s) => s.id.hash === "end00002" && s.page?.url === Y);
    workerRun("end00001", 91, X, "Vault login");
    workerRun("end00002", 92, Y);   // the control
    await settle({ all: false, tabs: [91], urls: {}, pending: [] });
    await hidden;
    assert.equal(sink.last.get("end00001").page.url, "", "hidden while covered");
    assert.equal(pub.rows.get("end00001").page.url, "");
    const offAt = sinkLog.length;
    const back = upsert((s) => s.id.hash === "end00001" && s.page?.url === X);
    await settle(OFF);
    await back;
    const after = sinkLog.slice(offAt).filter((s) => s.id.hash === "end00001");
    assert.ok(after.some((s) => s.page.url === X && s.page.title === "Vault login" && s.page.tabId === 91), "an upsert names the page, title and tab again");
    assert.deepEqual(sink.last.get("end00001").page, { url: X, title: "Vault login", tabId: 91 }, "the last copy a sink holds names it");
    assert.deepEqual(pub.rows.get("end00001").page, { url: X, title: "Vault login", tabId: 91 }, "the hub's publisher names it");
    assert.ok(sinkLog.slice(from, offAt).filter((s) => s.id.hash === "end00001").length > 0, "the fixture: it was sent while covered");
});

/** The stored row of a saved session, read from the store's own database once every queued write has landed. */
async function stored(hash) {
    await sessionStore.flush();
    return new Promise((resolve, reject) => {
        const open = indexedDB.open("ml-saved-sessions");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const db = open.result;
            const req = db.transaction("sessions", "readonly").objectStore("sessions").get(hash);
            req.onsuccess = () => { db.close(); resolve(req.result ?? null); };
            req.onerror = () => { db.close(); reject(req.error); };
        };
    });
}

test("the STORED summary is byte-equal before, during and after a cover", async () => {
    await settle(OFF);
    const open = upsert((s) => s.id.hash === "sto00002" && s.page?.url === Y);
    workerRun("sto00001", 93, X, "Vault login");
    workerRun("sto00002", 94, Y);
    keepSession("sto00001");
    await open;
    const before = JSON.stringify((await stored("sto00001"))?.summary);
    assert.match(before, /vault\.example/, "the fixture: saved, naming its page");
    const hidden = upsert((s) => s.id.hash === "sto00002" && s.page?.url === Y);
    await settle({ all: false, tabs: [93], urls: {}, pending: [] });
    await hidden;
    assert.equal(sink.last.get("sto00001").page.url, "", "the fixture: hidden");
    assert.equal(JSON.stringify((await stored("sto00001")).summary), before, "during the cover");
    const back = upsert((s) => s.id.hash === "sto00001" && s.page?.url === X);
    await settle(OFF);
    await back;
    assert.equal(JSON.stringify((await stored("sto00001")).summary), before, "after the cover");
});

test("a routine save of a masked row (a step ingested while covered, a rename) stores the page, not the hidden shape", async () => {
    await settle(OFF);
    const open = upsert((s) => s.id.hash === "rtn00002" && s.page?.url === Y);
    workerRun("rtn00001", 95, X, "Vault login");
    workerRun("rtn00002", 96, Y);
    keepSession("rtn00001");
    await open;
    const hidden = upsert((s) => s.id.hash === "rtn00002" && s.page?.url === Y);
    await settle({ all: false, tabs: [95], urls: {}, pending: [] });
    await hidden;
    assert.equal(ingestSessionEvent(step("rtn00001"), { tabId: 95, trusted: true }), "rtn00001", "the fixture: the step was taken");
    const savedStep = await stored("rtn00001");
    assert.ok(savedStep.count >= 2, `the fixture: the step was written (${savedStep.count} events)`);
    const afterStep = savedStep.summary;
    assert.deepEqual(afterStep.page, { url: X, title: "Vault login", tabId: 95 }, "the step's save stores the page");
    renameSession("rtn00001", "Renamed while covered");
    const afterRename = (await stored("rtn00001")).summary;
    assert.equal(afterRename.title, "Renamed while covered", "the fixture: the rename was saved");
    assert.deepEqual(afterRename.page, { url: X, title: "Vault login", tabId: 95 }, "the rename's save stores the page");
    assert.equal(sink.last.get("rtn00001").page.url, "", "and its upsert leaves hidden");
});

// --- after the pass: every exit sends a covered row with no page and no title ---

/** A chat page's port as the server is handed one: what it was posted, and a way to post to the server. */
function portClient() {
    const got = [];
    let send = () => {};
    sessionServer.attach({ postMessage: (m) => { got.push(structuredClone(m)); }, onMessage: { addListener: (f) => { send = f; } }, onDisconnect: { addListener() {} }, disconnect() {} });
    return { got, send: (m) => send(m), rows: (hash) => got.filter((m) => m.type === "index" && m.update.type === "upsert" && m.update.session.id.hash === hash).map((m) => m.update.session) };
}
/** Whether a row names no page, no title and no current page. */
const hiddenRow = (r) => (r.page?.url ?? "") === "" && !r.page?.title && !r.currentPage;

test("with the switch on and its pass ended, a covered row leaves with no page and no title at a new client's snapshot, an ingest's upsert to a sink and to a client", async () => {
    await settle(OFF);
    const open = upsert((s) => s.id.hash === "exi00002" && s.page?.url === Y);
    workerRun("exi00001", 101, X, "Vault login");
    workerRun("exi00002", 102, Y);   // the control
    await open;
    const ended = upsert((s) => s.id.hash === "exi00002" && s.page?.url === Y);
    await settle({ all: false, tabs: [101], urls: {}, pending: [] });
    await ended;
    await drained();
    assert.equal(row("exi00001").page.url, X, "the fixture: the index keeps the page");
    const c = portClient();
    c.send({ type: "sessions" });
    const snap = c.got.find((m) => m.type === "index" && m.update.type === "snapshot");
    assert.ok(snap, "the fixture: the client was sent a snapshot");
    const inSnap = snap.update.sessions.find((s) => s.id.hash === "exi00001");
    assert.ok(inSnap && hiddenRow(inSnap), `a new client's snapshot: ${JSON.stringify(inSnap)}`);
    assert.equal(snap.update.sessions.find((s) => s.id.hash === "exi00002")?.page?.url, Y, "control: the snapshot names the uncovered page");
    const fromSink = sinkLog.length;
    // a result changes the row (its status), so the ingest carries an upsert
    sessionServer.ingest({ kind: "agent-result", id: "exi00001", ts: 3, save: false, session: { hash: "exi00001", turn: 0 }, summary: "done", steps: 1, hitCap: false }, { tabId: 101, trusted: true });
    const toSink = sinkLog.slice(fromSink).filter((s) => s.id.hash === "exi00001");
    assert.ok(toSink.length > 0, "the fixture: the ingest sent the sink an upsert");
    assert.ok(toSink.every(hiddenRow), `an ingest's upsert to a sink: ${JSON.stringify(toSink)}`);
    const toClient = c.rows("exi00001");
    assert.ok(toClient.length > 0, "the fixture: the ingest sent the client an upsert");
    assert.ok(toClient.every(hiddenRow), `an ingest's upsert to a client: ${JSON.stringify(toClient)}`);
    await settle(OFF);
});

test("tripwire: the hub's list and the resume note read rows through the mask (sw-hub.ts side.list, the command handler's shownRow)", () => {
    const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
    // The hub runtime needs a paired keyring to be built, so its list is pinned at the source: it is the server's shownList.
    assert.match(src("sw/sw-hub.ts"), /list: \(\) => sessionServer\.shownList\(\),/);
    // The resume note's fromUrl reads deps.shownRow (tests/session-commands.test.mjs, "session.resume names the page it
    // came from as the row is sent"); the worker hands the handler the mask's shownRow.
    assert.match(src("sw/sw-sessions.ts"), /\n\s+shownRow: shownRow,\n/);
    assert.match(src("sw/sw-sessions.ts"), /function shownRow<T extends SessionSummary>\(row: T\): T \{[^}]*\n\s+return forRow\(rowsLatch\.shown\(rowsMask\.shown\(row\)\)\);/);
});

// --- "all tabs" covers a row with no tab ---

test("\"all tabs\": a row with no tab (no page.tabId, no binding) leaves with no page while on, and names it again when off", async () => {
    await settle(OFF);
    const open = upsert((s) => s.id.hash === "ntb00001" && s.page?.url === X);
    workerRun("ntb00001", null, X, "Vault login");
    await open;
    assert.equal(row("ntb00001").page.tabId, undefined, "the fixture: no tab on the row");
    assert.equal(sessionServer.index.binding("ntb00001")?.tabId, undefined, "the fixture: no tab bound");
    // The pass closes the rows at once (the first upsert) and sends them again once it has installed its mask (the second).
    const n = sinkLog.length;
    const twice = upsert((s) => s.id.hash === "ntb00001" && sinkLog.slice(n).filter((r) => r.id.hash === "ntb00001").length >= 2);
    await settle({ all: true, tabs: [], urls: {}, pending: [] });
    await twice;
    await drained();
    assert.equal(sink.last.get("ntb00001").page?.url ?? "", "", "the sink's last copy names no page");
    assert.equal(sessionServer.shownList().find((s) => s.id.hash === "ntb00001").page?.url ?? "", "", "nor does a snapshot");
    const listed = await runSessionCommand({ type: "sessions.list", runtime: localRuntimeId() }, THIS_BROWSER);
    assert.equal(names(listed.data.sessions.filter((s) => s.id.hash === "ntb00001"), [X]), false, "nor sessions.list");
    const back = upsert((s) => s.id.hash === "ntb00001" && s.page?.url === X);
    await settle(OFF);
    await back;
    assert.equal(pub.rows.get("ntb00001").page.url, X, "off: the publisher names it again");
});

test("\"all tabs\": a running row with no page address and a current page (started covered, navigated while off) leaves naming neither", async () => {
    const Z = "https://fifth.example/after";
    await settle(OFF);
    workerRun("cur00001", 103, "");   // the page a covered start records: none
    const moved = upsert((s) => s.id.hash === "cur00001" && s.currentPage?.url === Z);
    sessionPageMoved(103, Z);
    await moved;
    assert.equal(row("cur00001").page.url, "", "the fixture: no page address");
    assert.equal(row("cur00001").status, "running", "the fixture: running");
    const n = sinkLog.length;
    const twice = upsert((s) => s.id.hash === "cur00001" && sinkLog.slice(n).filter((r) => r.id.hash === "cur00001").length >= 2);
    await settle({ all: true, tabs: [], urls: {}, pending: [] });
    await twice;
    await drained();
    assert.ok(hiddenRow(sink.last.get("cur00001")), `the sink's last copy: ${JSON.stringify(sink.last.get("cur00001"))}`);
    assert.ok(hiddenRow(sessionServer.shownList().find((s) => s.id.hash === "cur00001")), "a snapshot");
    assert.equal(namesUrl(published(), [Z]), false, "the publisher");
    await settle(OFF);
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
