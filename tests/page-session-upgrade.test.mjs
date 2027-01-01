// page-session-upgrade.test.mjs — what the code that files a page's sessions under its origin's key (pageSessionKey)
// reads of what the code before it wrote: a page's raw record, a page-built run's row with no origin, and a store row
// the old unarchive merged two sessions into. Each fixture is written as the old code wrote it (docs/dev/state.md,
// "A page's sessions: its origin's namespace", Upgrade).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { SessionStore, indexedDbBackend } from "../src/session/session-store.ts";
import { SessionIndex } from "../src/session/session-index.ts";
import { WORKER_RUN_REFUSED } from "../src/sw/page-session-map.ts";
import { parseRoute, formatRoute } from "../src/chat/route.ts";
import { parseSessionKey } from "../src/session/session-host.ts";

const require = createRequire(import.meta.url);
const { loadBackground, runIdOf } = require("./helpers");
const { IDBFactory, IDBKeyRange } = require("fake-indexeddb");
const R1 = runIdOf("r1");
globalThis.IDBKeyRange = IDBKeyRange;

const T = { timeout: 15_000 };
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "" };
const PAGE = { url: "chrome-extension://test/chat.html" };
const SITE = "https://site7.example/";
const tab = (id, url = SITE) => ({ tab: { id, url, title: "Site" }, url });
const flush = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const summary = (hash, over = {}) => ({ id: { runtime: "local", hash }, kind: "agent", status: "done", createdTs: 1000, lastTs: 2000, pendingApprovals: 0, saved: true, ...over });
const ev = (hash, kind, n, over = {}) => ({ kind, id: hash, ts: 1000 + n, save: true, session: { hash, turn: 0 }, ...over });

/** Rows as the person's list (an extension page's sessions port) has them. */
function personList(bg) {
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    return () => {
        const map = new Map();
        for (const m of port.messages) {
            if (m.type !== "index") continue;
            const u = m.update;
            if (u.type === "snapshot") { map.clear(); for (const s of u.sessions) map.set(s.id.hash, s); }
            else if (u.type === "upsert") map.set(u.session.id.hash, u.session);
        }
        return map;
    };
}

/** Rows written by the old code: saved, with no `origin`, under the hash the page named. */
async function writeOldRows(idb, rows) {
    const store = new SessionStore(indexedDbBackend(idb), { flushMs: 5 });
    await store.open();
    for (const [row, events] of rows) for (const e of events) store.put(row, e);
    await store.flush();
}

test("UPGRADE: a page's record from before stays in the person's list, and the page that wrote it reads nothing", T, async () => {
    const idb = new IDBFactory();
    const session = { hash: "c1", messages: [{ role: "user", content: "hi" }], model: "m", save: true };
    await writeOldRows(idb, [[summary("c1", { kind: "chat", page: { url: SITE } }), [ev("c1", "chat", 0, { request: { model: "m", messages: session.messages }, config: {} })]]]);
    const bg = loadBackground({ config, indexedDB: idb, local: { ml_session_c1: session } });
    const rows = personList(bg);
    await flush();
    assert.ok(rows().has("c1"), "the person still has it");
    assert.equal(rows().get("c1").origin, undefined, "an old row carries no origin, so no page is ever handed it");
    const got = await bg.send({ type: "GET_SESSION", payload: { hash: "c1" } }, tab(7));
    assert.equal(got.error, undefined);
    assert.equal(got.data, null, "ml.resumeChat('c1') on the page that wrote it reads its own key, which is empty");
    assert.deepEqual(bg.localStore.ml_session_c1, session, "the old record is not moved or removed");
});

test("UPGRADE: a page-built run's row from before has no origin, so the page's next turn is refused with the one answer", T, async () => {
    const idb = new IDBFactory();
    await writeOldRows(idb, [[summary(R1, { page: { url: SITE } }), [ev(R1, "agent", 0, { task: "look it up", model: "m", maxSteps: 5, config: null })]]]);
    const bg = loadBackground({ config, indexedDB: idb });
    const rows = personList(bg);
    await flush();
    assert.ok(rows().has(R1));
    const res = await bg.send({ type: "START_RUN", payload: { runId: R1, task: "again", systemPrompt: "S", tools: [], model: "m", think: null, maxSteps: 5, surface: "off" } }, tab(7));
    assert.equal(res.error, WORKER_RUN_REFUSED, "what the page reads, the one answer every refusal of a run id gives: no adoption path");
    assert.equal(rows().get(R1).status, "done", "the person's row is unchanged");
});

test("UPGRADE: a store row the old unarchive merged two sessions into reads without a crash, and is not repaired", T, async () => {
    // Defect (b), as it left a store: an archived agent run restored under an id an unsaved live chat held, then the
    // chat's own events appended when it was saved. The new code refuses to make one; one already made is read as it is.
    const idb = new IDBFactory();
    const merged = summary("m1");
    await writeOldRows(idb, [[merged, [
        ev("m1", "agent", 0, { task: "archived run", model: "m", maxSteps: 5, config: null }),
        ev("m1", "agent-result", 1, { summary: "done", steps: 1, hitCap: false }),
        ev("m1", "chat", 2, { request: { model: "m", messages: [{ role: "user", content: "live chat" }] }, config: {} }),
    ]]]);
    const store = new SessionStore(indexedDbBackend(idb), { flushMs: 5 });
    const listed = await store.open();
    const row = listed.find((r) => r.hash === "m1");
    assert.ok(row, "listed");
    const events = await store.read("m1");
    assert.deepEqual(events.map((e) => e.kind), ["agent", "agent-result", "chat"], "both sessions' events, in the order written: not split or dropped");
    const idx = new SessionIndex({ runtime: "local" });
    assert.equal(idx.restore([{ summary: row.summary, count: row.count }]).length, 1);
    assert.equal(idx.get("m1").kind, "agent");
});

test("UPGRADE: a chat-page address kept from before (#/s/local:<raw hash>) still opens its session: the row stays under the raw hash", () => {
    // Nothing is migrated: a page's session from before keeps the raw hash the old code filed it under, so an address,
    // a pin or a bookmark naming it reaches the same row. Only sessions made after the upgrade are named local:pg_….
    const idx = new SessionIndex({ runtime: "local" });
    idx.restore([{ summary: summary("oldaddr01", { kind: "chat", page: { url: SITE } }), count: 0 }]);
    for (const address of ["#/s/local%3Aoldaddr01", "#s=local%3Aoldaddr01"]) {
        const id = parseSessionKey(parseRoute(address).session);
        assert.deepEqual(id, { runtime: "local", hash: "oldaddr01" }, address);
        assert.equal(idx.get(id.hash)?.id.hash, "oldaddr01", `${address} names no row`);
    }
    assert.equal(formatRoute({ session: "local:oldaddr01" }), "#/s/local%3Aoldaddr01", "the address the chat page writes for it is the one kept");
});
