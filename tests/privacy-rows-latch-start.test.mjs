// privacy-rows-latch-start.test.mjs — a worker whose START pass fails (docs/spec/PRIVACY_MODE.md, "Session rows"): the
// rows it restored leave with no page until a later pass ends well. Its own file, because the start runs once, at the
// import of sw-sessions.ts. The rest of the latch: tests/privacy-rows-latch-sw.test.mjs, tests/rows-latch.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { IDBFactory, IDBKeyRange } = require("fake-indexeddb");

// --- a mocked chrome, a stored row, and a withhold that fails while the start runs ---

globalThis.indexedDB = new IDBFactory();
globalThis.IDBKeyRange = IDBKeyRange;
const SALT = "0123456789abcdef0123456789abcdef0123";
const SITE = "https://vault.example/account?id=1", OPEN = "https://open.example/doc";
const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");
// "this tab" holding SITE's URL, by hash, on a tab no row names: the restored row is covered by its URL.
const L = { privacyModeSalt: SALT, privacyMode: { all: false, tabs: [9], urls: { 9: hashOf(SITE) }, pending: [] } };
const S = { privacyModeSession: true };
const pick = (m, k) => (k == null ? { ...m } : typeof k === "string" ? (k in m ? { [k]: structuredClone(m[k]) } : {}) : Array.isArray(k) ? Object.fromEntries(k.filter((x) => x in m).map((x) => [x, structuredClone(m[x])])) : Object.fromEntries(Object.entries(k).map(([n, d]) => [n, n in m ? structuredClone(m[n]) : d])));
const area = (m) => ({ get: async (k) => pick(m, k), set: async (o) => { Object.assign(m, structuredClone(o)); }, remove: async (k) => { for (const x of [].concat(k)) delete m[x]; }, getKeys: async () => Object.keys(m) });
const ev = () => ({ addListener() {} });
globalThis.chrome = {
    runtime: { id: "test", getURL: (p) => `chrome-extension://test/${p}`, onMessage: ev(), sendMessage: () => Promise.resolve(undefined), lastError: undefined, getManifest: () => ({ version: "0" }) },
    storage: { local: area(L), sync: area({}), session: area(S), onChanged: ev() },
    tabs: { query: async () => [], get: async () => { throw new Error("No tab with id"); }, onRemoved: ev(), onReplaced: ev(), onCreated: ev(), onUpdated: ev() },
};

const { SessionStore, indexedDbBackend } = await import("../src/session/session-store.ts");
const { SessionIndex } = await import("../src/session/session-index.ts");
const row = (hash, url) => ({ id: { runtime: "local", hash }, kind: "agent", status: "done", task: "t", createdTs: 1, lastTs: Date.now(), pendingApprovals: 0, saved: true, page: { url, title: "Page" } });
// What a worker evicted mid-pass left: a stored row still naming the page the switch now covers, and a control.
const seed = new SessionStore(indexedDbBackend());
await seed.restoreSession(row("stf00001", SITE), [], null, Date.now());
await seed.restoreSession(row("stf00002", OPEN), [], null, Date.now());
let failing = true;
const realWithhold = SessionIndex.prototype.withholdPages;
SessionIndex.prototype.withholdPages = function (hash) { if (failing) throw new Error("the start pass failed"); return realWithhold.call(this, hash); };

const { sessionServer, sessionsLoaded } = await import("../src/sw/sw-sessions.ts");
await sessionsLoaded;

// --- the start pass fails ---

test("a worker whose start pass fails sends its restored rows with no page; a later trigger's pass that ends well opens them", async () => {
    const held = sessionServer.index.get("stf00001");
    assert.equal(held?.page?.url, SITE, "the fixture: restored, and not withheld (the pass failed)");
    const shown = Object.fromEntries(sessionServer.shownList().map((r) => [r.id.hash, r]));
    assert.equal(shown.stf00001.page.url, "", "the covered row leaves closed");
    assert.equal(shown.stf00002.page.url, "", "closed for every row: no pass has judged the switch");
    failing = false;
    const opened = new Promise((done, fail) => {
        const bound = setTimeout(() => fail(new Error("the rows never opened")), 5_000);
        const stop = sessionServer.watch({ index: (u) => { if (u.type === "upsert" && u.session.id.hash === "stf00002" && u.session.page?.url === OPEN) { clearTimeout(bound); stop(); done(); } }, stream: () => {} });
    });
    sessionServer.shownList();   // a row sent while closed: the trigger that retries the pass
    await opened;
    assert.equal(sessionServer.index.get("stf00001").page.url, "", "the pass that ended well withheld the covered row");
    assert.equal(sessionServer.shownList().find((r) => r.id.hash === "stf00002").page.url, OPEN, "the control names its page");
});
