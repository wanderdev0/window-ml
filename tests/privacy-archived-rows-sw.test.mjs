// privacy-archived-rows-sw.test.mjs — privacy mode over the session ARCHIVE (docs/spec/PRIVACY_MODE.md, "Session rows"),
// through the real sw-sessions.ts over a mocked chrome and the real archive database (src/archive/db.ts) in memory: an
// archived row names no page the switch covers, in a list or a search, and a session brought back from the archive
// leaves the worker masked. The archive holds a row naming its page (covered later, or moved there while masked: a move
// stores the index's page); nothing stored is rewritten. The live rows: tests/privacy-rows-latch-sw.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { createRequire } from "node:module";
import init from "@sqlite.org/sqlite-wasm";

const require = createRequire(import.meta.url);
const { IDBFactory, IDBKeyRange } = require("fake-indexeddb");

// --- a mocked chrome over a real archive database ---

const { wasmDb, migrate, prepareSession, writeSession, listArchived, readArchived, removeArchived } = await import("../src/archive/db.ts");
const sqlite3 = await init();
const adb = wasmDb(new sqlite3.oo1.DB(":memory:"));
migrate(adb);
/** The archive worker's answers, as `run(req)` gives them (archive-worker.ts), for the ops the session store sends. */
const puts = [], putWaiters = [];   // every archive move's summary, as the store sent it to the archive
const archiveOps = {
    put: async (a) => {
        writeSession(adb, await prepareSession(a.input), a.archivedTs);
        puts.push(structuredClone(a.input.summary));
        for (const w of [...putWaiters]) if (w.hash === a.input.summary.id.hash) { putWaiters.splice(putWaiters.indexOf(w), 1); w.done(); }
        return true;
    },
    list: (a) => listArchived(adb, a),
    read: (a) => readArchived(adb, a.hash),
    remove: (a) => removeArchived(adb, a.hash),
};
const reads = [];   // every archived row's summary as the archive answered it, to show the fixture names its page
// An unarchive schedules the folder's sync (sw-archive.ts, a 30 s debounce): it may run, but must not hold the file's
// process open after its tests have finished.
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (f, ms, ...a) => { const t = realSetTimeout(f, ms, ...a); if (ms >= 30_000) t.unref?.(); return t; };
globalThis.indexedDB = new IDBFactory();
globalThis.IDBKeyRange = IDBKeyRange;
const L = {}, S = { privacyModeSession: true }, SYNC = { sessionArchive: true };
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
    runtime: {
        id: "test", getURL: (p) => `chrome-extension://test/${p}`, onMessage: ev(), lastError: undefined, getManifest: () => ({ version: "0" }),
        sendMessage: async (msg) => {
            if (msg?.type !== "ARCHIVE_OP") return undefined;
            const op = archiveOps[msg.op];
            if (!op) return { ok: false, error: `no ${msg.op} here` };
            const result = await op(msg.args ?? {});
            if (msg.op === "list") for (const r of result) reads.push(r.summary);
            return { ok: true, result };
        },
    },
    offscreen: { hasDocument: async () => true, createDocument: async () => {}, Reason: { WORKERS: "WORKERS", DOM_PARSER: "DOM_PARSER" } },
    storage: { local: area(L, "local"), sync: area(SYNC, "sync"), session: area(S, "session"), onChanged: { addListener: (f) => changed.push(f) } },
    tabs: { query: async () => [], get: async () => { throw new Error("No tab with id"); }, onRemoved: ev(), onReplaced: ev(), onCreated: ev(), onUpdated: ev() },
};

/** A digest the test can hold: `hold()` holds the NEXT digest until its release, with `taken` settling once one waits. */
const gate = { next: null };
const hold = () => {
    let release, took;
    const p = new Promise((r) => { release = r; });
    const taken = new Promise((r) => { took = r; });
    gate.next = { p, took };
    return Object.assign(() => release(), { taken });
};
Object.defineProperty(globalThis, "crypto", { configurable: true, value: {
    subtle: { digest: async (alg, data) => { const h = gate.next; if (h) { gate.next = null; h.took(); await h.p; } return webcrypto.subtle.digest(alg, data); } },
    getRandomValues: (a) => webcrypto.getRandomValues(a), randomUUID: () => webcrypto.randomUUID(),
} });

const P = await import("../src/sw/sw-privacy.ts");
const { sessionServer, sessionStore, keepSession, runSessionCommand, sessionsLoaded, configureSessionCommands } = await import("../src/sw/sw-sessions.ts");
const { localRuntimeId } = await import("../src/sw/local-runtime.ts");
// The command handler, as background.ts installs it; no row here starts, steers or adopts a run.
const noRun = () => { throw new Error("not in this test"); };
configureSessionCommands({ steer: noRun, cancelRun: noRun, resolveApproval: noRun, setRunModel: noRun, forgetRun: noRun, startUserRun: noRun, userRunAction: noRun, adoptOnTab: noRun });
const { THIS_BROWSER } = await import("../src/session/session-commands.ts");
const { IndexPublisher } = await import("../src/hub/runtime/session-relay.ts");
await sessionsLoaded;

const SALT = "0123456789abcdef0123456789abcdef0123";
const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");
await chrome.storage.local.set({ [P.PRIVACY_SALT_KEY]: SALT });
const OFF = { all: false, tabs: [], urls: {}, pending: [] };
const X = "https://vault.example/secret?id=1", Y = "https://open.example/doc";
/** "this tab" on tab 77, which is on `url`: the switch holds that URL's hash. */
const covering = (url) => ({ all: false, tabs: [77], urls: { 77: hashOf(url) }, pending: [] });
const settle = async (v) => { await chrome.storage.local.set({ [P.PRIVACY_KEY]: v }); await P.privacyState(); };
const cmd = (c) => runSessionCommand({ runtime: localRuntimeId(), ...c }, THIS_BROWSER);

/** Every upsert any sink was sent, in order, and the hub runtime's own publisher fed as sw-hub.ts feeds it. */
const upserts = [], waiters = [];
sessionServer.watch({ index: (u) => {
    if (u.type !== "upsert") return;
    upserts.push(structuredClone(u.session));
    for (const w of [...waiters]) if (w.ok(u.session)) { waiters.splice(waiters.indexOf(w), 1); w.done(); }
}, stream: () => {} });
/** Resolve when `ok` matches an upsert: an event, never a count of ticks. One that never comes FAILS the row after 5 s
 *  (a bound on failure, not a wait for success). */
const upsert = (ok, what) => new Promise((done, fail) => {
    const bound = setTimeout(() => fail(new Error(`${what} never came`)), 5_000);
    waiters.push({ ok, done: () => { clearTimeout(bound); done(); } });
});
/** A live control on tab 79, which no switch here covers: once a pass has installed its mask and the rows open, it is
 *  sent naming its page. The event a row waits on for "the pass has ended". */
const CONTROL = "ctl00079";
sessionServer.ingest({ kind: "agent", id: CONTROL, ts: Date.now(), save: false, session: { hash: CONTROL, turn: 0 }, task: "t", model: "m", maxSteps: 9, config: null }, { tabId: 79, trusted: true, page: { url: Y, title: "Open doc" } });
const passEnded = (what) => upsert((s) => s.id.hash === CONTROL && s.page?.url === Y, what);
/** Settle the switch, and wait until its pass has ended (the control sent open). */
const settled = async (v) => { const ended = passEnded("the pass for the new switch ending"); await settle(v); await ended; };
/** `p`, or a failure naming `what` after 5 s (a bound on failure, not a wait for success). */
const within = (p, what) => new Promise((done, fail) => {
    const bound = setTimeout(() => fail(new Error(`${what} never happened`)), 5_000);
    p.then((v) => { clearTimeout(bound); done(v); }, (e) => { clearTimeout(bound); fail(e); });
});
/** Resolve when `hash` is next sent naming `url`: the rows are open again after a pass. */
const sentNaming = (hash, url) => within(new Promise((done) => {
    waiters.push({ ok: (s) => s.id.hash === hash && s.page?.url === url, done });
}), `${hash} sent naming ${url}`);
/** Let every microtask already queued run: one macrotask, after an event the test waited for. */
const drained = () => new Promise((r) => setImmediate(r));
const pub = new IndexPublisher("rt", async () => {});
sessionServer.watch({ index: (u) => { void pub.update(u); }, stream: () => {} });
/** Whether any of `rows` names one of `urls` (page or current page), or the covered page's title. */
const names = (rows, urls) => rows.some((r) => urls.some((u) => [r.page?.url, r.currentPage?.url].includes(u)) || r.page?.title === "Vault login");

/**
 * Put a session in the archive as the code before this wrote it: its row names the page it was on, and a covered page
 * is only covered LATER. `words` is what its events said, which a search reads.
 */
async function archived(hash, lastTs, url, words, current = url) {
    const summary = { id: { runtime: "local", hash }, kind: "agent", status: "done", task: `task ${hash}`, createdTs: lastTs - 10, lastTs, pendingApprovals: 0, saved: true,
        page: { url, title: url === X ? "Vault login" : "Open doc", tabId: 5 }, currentPage: { url: current } };
    const events = [
        { kind: "agent", id: hash, ts: lastTs - 10, session: { hash, turn: 0 }, task: `task ${hash}`, pageUrl: url },
        { kind: "agent-step", id: hash, ts: lastTs - 5, session: { hash, turn: 0 }, step: 1, seq: 1, tool: "exec", result: words },
        { kind: "agent-result", id: hash, ts: lastTs, session: { hash, turn: 0 }, summary: "done", steps: 1, hitCap: false },
    ];
    writeSession(adb, await prepareSession({ summary, events, history: { kind: "agent", messages: [{ role: "user", content: "hi" }] }, bytes: 999 }), lastTs + 1);
}

// --- an archived row in a list ---

test("an archived row whose page the switch covers is listed with no page; an uncovered archived row keeps its own", async () => {
    await archived("arc00001", 1_000, X, "kept a quokka note");
    await archived("arc00002", 1_001, Y, "kept a wombat note");
    await archived("arc00003", 1_002, Y, "kept a dugong note", X);   // started on an open page, last on the covered one
    await settle(covering(X));
    const listed = await cmd({ type: "sessions.list", archived: true });
    assert.equal(listed.ok, true, JSON.stringify(listed));
    const by = Object.fromEntries(listed.data.sessions.map((s) => [s.id.hash, s]));
    assert.ok(reads.some((r) => r.id.hash === "arc00001" && r.page?.url === X), "the fixture: the archive's own row names the covered page");
    assert.ok(by.arc00001, "the covered archived session is still listed");
    assert.equal(names([by.arc00001], [X]), false, "the covered archived row names no page");
    assert.equal(by.arc00001.page?.url, "", "it reads as no page, the shape a withheld live row has");
    assert.equal(by.arc00002?.page?.url, Y, "control: an uncovered archived row keeps its page");
    assert.ok(by.arc00003, "a session last on the covered page is listed");
    assert.equal(names([by.arc00003], [X]), false, "a row whose CURRENT page is covered names no page either");
    await settle(OFF);
    const off = await cmd({ type: "sessions.list", archived: true });
    assert.equal(off.data.sessions.find((s) => s.id.hash === "arc00001")?.page?.url, X, "with the switch off the stored row is as it was: nothing stored was rewritten");
});

// --- an archived row in a search ---

test("a search finds no archived session whose page the switch covers, by any word; an uncovered one is found with its snippet", async () => {
    await archived("arc00011", 2_000, X, "a capybara in the ledger");
    await archived("arc00012", 2_001, Y, "a capybara in the notebook");
    await archived("arc00013", 2_002, Y, "only an axolotl here");
    await settle(covering(X));
    const shared = await cmd({ type: "sessions.search", query: "capybara" });
    assert.equal(shared.ok, true, JSON.stringify(shared));
    const hashes = shared.data.sessions.map((s) => s.id.hash);
    assert.ok(!hashes.includes("arc00011"), "the covered session is left out of a search, row and snippet");
    assert.ok(hashes.includes("arc00012"), "control: the uncovered session with the same word is found");
    assert.match(shared.data.sessions.find((s) => s.id.hash === "arc00012").match.snippet, /«capybara»/, "control: with its snippet");
    const only = await cmd({ type: "sessions.search", query: "ledger" });
    assert.equal(only.data.sessions.length, 0, "a word only the covered session said finds nothing");
    assert.equal(names(shared.data.sessions, [X]), false, "no row in a search names the covered page");
});

test("a search past a page of covered matches still finds the older uncovered one, and says when there is more", async () => {
    for (let i = 0; i < 4; i++) await archived(`arc0002${i}`, 3_010 + i, X, "a pangolin passed by");
    await archived("arc00029", 3_000, Y, "a pangolin passed by");
    await archived("arc00028", 2_990, Y, "a pangolin passed by");
    await settle(covering(X));
    const first = await cmd({ type: "sessions.search", query: "pangolin", limit: 1 });
    assert.deepEqual(first.data.sessions.map((s) => s.id.hash), ["arc00029"], "the newest uncovered match, though four covered ones are newer");
    assert.equal(first.data.more, true, "and there is one more");
    const next = await cmd({ type: "sessions.search", query: "pangolin", limit: 1, before: first.data.sessions[0].lastTs });
    assert.deepEqual(next.data.sessions.map((s) => s.id.hash), ["arc00028"], "the next page");
    assert.equal(next.data.more, false, "and nothing after it");
});

test("a live search finds no session by the title of a page the switch covers; a control is found by its own", async () => {
    await settle(OFF);
    sessionServer.ingest({ kind: "agent", id: "liv00001", ts: 1, save: false, session: { hash: "liv00001", turn: 0 }, task: "t", model: "m", maxSteps: 9, config: null }, { tabId: 77, trusted: true, page: { url: X, title: "Vault login" } });
    sessionServer.ingest({ kind: "agent", id: "liv00002", ts: 1, save: false, session: { hash: "liv00002", turn: 0 }, task: "t", model: "m", maxSteps: 9, config: null }, { tabId: 78, trusted: true, page: { url: Y, title: "Open doc" } });
    await settled(covering(X));
    await drained();
    assert.equal(sessionServer.index.get("liv00001").page.title, "Vault login", "the fixture: the index keeps the page's title");
    const hit = await cmd({ type: "sessions.search", query: "vault" });
    assert.equal(hit.data.sessions.some((s) => s.id.hash === "liv00001"), false, "the covered live session is not found by its page's title");
    const ctl = await cmd({ type: "sessions.search", query: "open doc" });
    assert.ok(ctl.data.sessions.some((s) => s.id.hash === "liv00002"), "control: an uncovered live session is found by its page's title");
});

// --- a session brought back from the archive ---

for (const how of ["session.unarchive", "session.resume"]) {
    test(`${how} of an archived session whose page the switch covers sends no row naming it, to any sink, and the index keeps its page masked`, async () => {
        const hash = how === "session.unarchive" ? "arc00031" : "arc00032";
        await archived(hash, 4_000, X, "a narwhal surfaced");
        await settled(covering(X));
        const from = upserts.length;
        const ended = passEnded(`the pass ${how} starts ending`);
        const r = await cmd({ type: how, session: { runtime: localRuntimeId(), hash }, ...(how === "session.resume" ? { target: { kind: "none" } } : {}) });
        assert.ok(sessionServer.index.get(hash), `the fixture: ${how} brought it back (${JSON.stringify(r)})`);
        await ended;
        await drained();   // the pass has ended, and the rows it opened were sent again
        const sent = upserts.slice(from).filter((u) => u.id.hash === hash);
        assert.ok(sent.length > 0, "the row was sent");
        assert.equal(names(sent, [X]), false, "no upsert of the brought-back row names the covered page");
        assert.equal(names([...pub.rows.values()].filter((s) => s.id.hash === hash), [X]), false, "nor does the hub's publisher hold it");
        assert.equal(sessionServer.index.get(hash).page.url, X, "the index keeps its page: nothing is rewritten");
        assert.equal(names(sessionServer.shownList().filter((s) => s.id.hash === hash), [X]), false, "the mask hides it as it leaves");
    });
}

// --- "all tabs" over the archive ---

test("\"all tabs\": an archived row is listed with no page while on, and names it again when off", async () => {
    await archived("arc00041", 5_000, Y, "a tapir in the archive");
    await settle({ all: true, tabs: [], urls: {}, pending: [] });
    const on = await cmd({ type: "sessions.list", archived: true });
    const row = on.data.sessions.find((s) => s.id.hash === "arc00041");
    assert.ok(row, "listed");
    assert.equal(row.page?.url ?? "", "", "no page under all tabs, though the switch holds no URL");
    assert.equal(row.currentPage, undefined);
    assert.equal(row.page?.title, undefined);
    await settle(OFF);
    const off = await cmd({ type: "sessions.list", archived: true });
    assert.equal(off.data.sessions.find((s) => s.id.hash === "arc00041")?.page?.url, Y, "off: the stored row names its page");
});

test("\"all tabs\": an archived row with no page address and a current page (started covered, navigated while off) names neither while on", async () => {
    const Z = "https://fifth.example/after";
    const hash = "arc00061", lastTs = 7_000;
    const summary = { id: { runtime: "local", hash }, kind: "agent", status: "done", task: `task ${hash}`, createdTs: lastTs - 10, lastTs, pendingApprovals: 0, saved: true,
        page: { url: "", tabId: 5 }, currentPage: { url: Z } };
    const events = [
        { kind: "agent", id: hash, ts: lastTs - 10, session: { hash, turn: 0 }, task: `task ${hash}` },
        { kind: "agent-result", id: hash, ts: lastTs, session: { hash, turn: 0 }, summary: "done", steps: 1, hitCap: false },
    ];
    writeSession(adb, await prepareSession({ summary, events, history: { kind: "agent", messages: [{ role: "user", content: "hi" }] }, bytes: 999 }), lastTs + 1);
    await settle(OFF);
    const off = (await cmd({ type: "sessions.list", archived: true })).data.sessions.find((s) => s.id.hash === hash);
    assert.equal(off?.currentPage?.url, Z, "the fixture: with the switch off the row names only its current page");
    assert.equal(off.page?.url, "");
    await settle({ all: true, tabs: [], urls: {}, pending: [] });
    const on = (await cmd({ type: "sessions.list", archived: true })).data.sessions.find((s) => s.id.hash === hash);
    assert.ok(on, "listed");
    assert.equal(names([on], [Z]), false, `no page and no current page under all tabs: ${JSON.stringify(on)}`);
    assert.equal(on.currentPage, undefined);
    await settle(OFF);
});

// --- an archive move while a row is masked ---

/**
 * Save a live session on `tabId` at `url`, cover it with `cover`, wait for the pass, then
 * move it to the archive the way the store's retention does. Returns what the archive stored and what a list shows.
 */
async function moveWhileMasked(hash, tabId, url, cover) {
    await settled(OFF);
    sessionServer.ingest({ kind: "agent", id: hash, ts: 1, save: false, session: { hash, turn: 0 }, task: "t", model: "m", maxSteps: 9, config: null }, { tabId, trusted: true, page: { url, title: url === X ? "Vault login" : "Open doc" } });
    // Ended, so the store does not hold it as running.
    sessionServer.ingest({ kind: "agent-result", id: hash, ts: 2, save: false, session: { hash, turn: 0 }, summary: "done", steps: 1, hitCap: false }, { tabId, trusted: true });
    keepSession(hash);
    await sessionStore.flush();
    await settled(cover);
    assert.equal(sessionServer.shownList().find((s) => s.id.hash === hash).page.url, "", "the fixture: masked while live");
    const put = new Promise((done, fail) => {
        const bound = setTimeout(() => fail(new Error(`${hash} was never moved to the archive`)), 5_000);
        putWaiters.push({ hash, done: () => { clearTimeout(bound); done(); } });
    });
    // Two days on, by the store's clock (it reads Date.now): the session has been idle past a one-day retention.
    const realNow = Date.now;
    Date.now = () => realNow() + 2 * 24 * 60 * 60 * 1000;
    try {
        await chrome.storage.sync.set({ sessionRetentionDays: 1 });
        await put;
    } finally { Date.now = realNow; await chrome.storage.sync.set({ sessionRetentionDays: 0 }); }
    const listed = await cmd({ type: "sessions.list", archived: true });
    return { stored: readArchived(adb, hash).summary, put: puts.filter((p) => p.id.hash === hash).at(-1), shown: listed.data.sessions.find((s) => s.id.hash === hash) };
}

test("an archive move while the row is masked stores the index's page (the archive's own row names it), and the read rule hides it in a list", async () => {
    const { stored, put, shown } = await moveWhileMasked("mov00001", 76, X, covering(X));
    assert.equal(put.page.url, X, "the move sent the archive the index's page, not the hidden shape");
    assert.equal(stored.page.url, X, "the archive's own row names it");
    assert.ok(shown, "listed among the archived");
    assert.equal(names([shown], [X]), false, "a list of the archive hides it: the switch holds its URL");
    assert.equal(sessionServer.index.get("mov00001") ?? null, null, "the fixture: it left the live index");
    // Judged again with the row gone from the index, so the mask no longer holds it: the archive's read rule alone.
    await settled(covering(X));
    const again = await cmd({ type: "sessions.list", archived: true });
    assert.equal(names(again.data.sessions.filter((s) => s.id.hash === "mov00001"), [X]), false, "hidden by the archive's read rule, the mask aside");
    await settle(OFF);
    const off = await cmd({ type: "sessions.list", archived: true });
    assert.equal(off.data.sessions.find((s) => s.id.hash === "mov00001")?.page?.url, X, "off: it names its page");
});

test("the stated limit: a row hidden only because its TAB is covered (\"this tab\" holding another URL) names its page once archived", async () => {
    // Tab 77 is covered and holds X's hash; the row on it names Y. Live it is hidden by its tab; archived, it has no tab
    // and is judged by the URL it names, which the switch does not hold.
    const { stored } = await moveWhileMasked("mov00002", 77, Y, covering(X));
    assert.equal(stored.page.url, Y);
    // The mask the last pass installed still holds the hash until a pass runs without the row in the index (an archived
    // row goes through the same send-time mask): the next pass, the same switch judged again.
    await settled(covering(X));
    const listed = await cmd({ type: "sessions.list", archived: true });
    assert.equal(listed.data.sessions.find((s) => s.id.hash === "mov00002")?.page?.url, Y, "listed from the archive naming its page, while the switch still covers its old tab");
    await settle(OFF);
});

// --- the switch as the archive is read ---

test("an archived row is judged by a switch holding only a pending hash (a covered URL not yet bound to a tab)", async () => {
    await archived("arc00041", 5_000, X, "a tapir in the margin");
    await archived("arc00042", 5_001, Y, "a tapir in the index");
    await settle({ all: false, tabs: [], urls: {}, pending: [hashOf(X)] });
    const listed = await cmd({ type: "sessions.list", archived: true });
    const by = Object.fromEntries(listed.data.sessions.map((s) => [s.id.hash, s]));
    assert.ok(by.arc00041, "the session is listed");
    assert.equal(names([by.arc00041], [X]), false, "a URL the switch holds as pending is covered");
    assert.equal(by.arc00042?.page?.url, Y, "control: an archived row on another page keeps it");
    const found = await cmd({ type: "sessions.search", query: "tapir" });
    assert.deepEqual(found.data.sessions.map((s) => s.id.hash), ["arc00042"], "and a search leaves the pending-covered one out");
});

test("a list judged while the switch changes is judged again by the switch in force: a row covered meanwhile names no page", async () => {
    const OPEN = "https://third.example/doc";
    // The newest archived row, so the list judges it first. Its current page is one no switch here holds, so only its
    // page (judged by the held digest) can cover it: judged by the switch that was, it would name X.
    await archived("arc00051", 9_000, X, "an okapi", "https://fourth.example/elsewhere");
    sessionServer.ingest({ kind: "agent", id: "liv00051", ts: 1, save: false, session: { hash: "liv00051", turn: 0 }, task: "t", model: "m", maxSteps: 9, config: null }, { tabId: 91, trusted: true, page: { url: OPEN, title: "Open doc" } });
    const first = sentNaming("liv00051", OPEN);
    await settle(covering(Y));   // a switch holding a hash, so judging a row digests its URL; X is not covered yet
    await first;                 // that switch's pass is over
    const release = hold();
    const listing = cmd({ type: "sessions.list", archived: true });
    await within(release.taken, "the list judging the newest archived row");
    // The switch changes while that judge waits: its pass ends, and the rows open again, before the judge goes on.
    const reopened = sentNaming("liv00051", OPEN);
    await chrome.storage.local.set({ [P.PRIVACY_KEY]: covering(X) });
    await reopened;
    release();
    const listed = await listing;
    const row = listed.data.sessions.find((s) => s.id.hash === "arc00051");
    assert.ok(row, "the session is listed");
    assert.equal(names([row], [X]), false, "judged again with the switch in force: the row covered meanwhile names no page");
});
