// SAVED SESSIONS (src/session-store.ts): what gets written, when, and which sessions are dropped when the budget is
// full. The IndexedDB backend is replaced by a map, so the policy is tested without a database.
import test from "node:test";
import assert from "node:assert/strict";
import init from "@sqlite.org/sqlite-wasm";
import { fileSession, migrate, prepareSession, readArchived, wasmDb } from "../src/archive/db.ts";
import { SessionStore, carryNsDropped, planEviction, planExpiry, sizeOf, storedBytes, STORE_BUDGET_BYTES } from "../src/session/session-store.ts";

const T = { timeout: 5000 };

const summary = (hash, over = {}) => ({ id: { runtime: "local", hash }, kind: "chat", status: "done", createdTs: 1000, lastTs: 1000, pendingApprovals: 0, saved: true, ...over });
const ev = (hash, n, over = {}) => ({ kind: "chat-result", id: `${hash}-${n}`, ts: 1000 + n, save: true, session: { hash, turn: n }, content: `answer ${n}`, sources: null, structured: false, model: "m", extend: null, reasoning: null, usage: null, ...over });

/** A backend in memory, counting its calls so batching is visible. */
function backend() {
    const rows = new Map(), events = new Map(), history = new Map(), meta = new Map();
    const calls = { append: 0, remove: 0, rows: 0, puts: 0, writes: [] };
    const be = {
        failNext: false,
        /** every append fails while set: a full disk or a quota */
        failAll: false,
        rows: async () => { calls.rows++; return [...rows.values()]; },
        append: async (row, from, list, hw) => {
            calls.append++;
            if (be.failNext || be.failAll) { be.failNext = false; throw new Error("disk full"); }
            rows.set(row.hash, row);
            if (hw) {
                calls.writes.push({ hash: row.hash, puts: hw.puts.map(([p]) => p), cut: hw.cut, meta: hw.meta });
                const hist = history.get(row.hash) ?? [];
                if (hw.cut != null) hist.length = Math.min(hist.length, hw.cut);
                for (const [pos, m] of hw.puts) { hist[pos] = m; calls.puts++; }
                history.set(row.hash, hist);
                if (hw.meta) meta.set(row.hash, carryNsDropped(meta.get(row.hash), hw.meta));
            }
            const have = events.get(row.hash) ?? [];
            list.forEach((e, i) => { have[from + i] = e; });
            events.set(row.hash, have);
        },
        events: async (hash) => [...(events.get(hash) ?? [])],
        historyRange: async (hash, from, to) => (history.get(hash) ?? []).slice(from, to),
        runMeta: async (hash) => meta.get(hash) ?? null,
        noteNsDropped: async (hash, record) => { const old = meta.get(hash); if (old?.kind !== "chat") meta.set(hash, { ...(old ?? { kind: "agent" }), nsDropped: record }); },
        remove: async (hashes) => { calls.remove++; for (const h of hashes) { rows.delete(h); events.delete(h); history.delete(h); meta.delete(h); } },
        _rows: rows, _events: events, _history: history, _meta: meta, calls,
    };
    return be;
}

test("events are written in batches, and read back in the order they arrived", T, async () => {
    const be = backend();
    const store = new SessionStore(be, { flushMs: 5 });
    for (let n = 0; n < 6; n++) store.put(summary("aaaa0001"), ev("aaaa0001", n));
    await store.flush();

    // One append for six events: a transaction each would spend more time in the database than in the model.
    assert.equal(be.calls.append, 1);
    const read = await store.read("aaaa0001");
    assert.deepEqual(read.map((e) => e.content), ["answer 0", "answer 1", "answer 2", "answer 3", "answer 4", "answer 5"]);
    assert.equal(be._rows.get("aaaa0001").count, 6);
});

test("a second batch continues where the first stopped", T, async () => {
    const be = backend();
    const store = new SessionStore(be, { flushMs: 5 });
    store.put(summary("aaaa0001"), ev("aaaa0001", 0));
    await store.flush();
    store.put(summary("aaaa0001"), ev("aaaa0001", 1));
    await store.flush();
    assert.deepEqual((await store.read("aaaa0001")).map((e) => e.content), ["answer 0", "answer 1"]);
});

test("a read sees what is still queued, so a transcript is never missing its newest turn", T, async () => {
    const be = backend();
    const store = new SessionStore(be, { flushMs: 60_000 });   // nothing will flush on its own
    store.put(summary("aaaa0001"), ev("aaaa0001", 0));
    await store.flush();
    store.put(summary("aaaa0001"), ev("aaaa0001", 1));
    assert.deepEqual((await store.read("aaaa0001")).map((e) => e.content), ["answer 0", "answer 1"]);
});

test("a restarted worker lists what it saved, newest first", T, async () => {
    const be = backend();
    const first = new SessionStore(be, { flushMs: 5 });
    first.put(summary("aaaa0001", { lastTs: 1000 }), ev("aaaa0001", 1));
    first.put(summary("bbbb0002", { lastTs: 5000 }), ev("bbbb0002", 5));
    await first.flush();

    const second = new SessionStore(be, { flushMs: 5 });   // a new worker, with nothing in memory
    const rows = await second.open();
    assert.deepEqual(rows.map((r) => r.hash), ["bbbb0002", "aaaa0001"]);
    assert.equal(second.has("aaaa0001"), true);
    assert.deepEqual((await second.read("bbbb0002")).map((e) => e.content), ["answer 5"]);
});

test("the oldest sessions are dropped when the budget is full, and a running one is never dropped", T, async () => {
    const be = backend();
    const store = new SessionStore(be, { flushMs: 5, budgetBytes: 900 });
    const big = "x".repeat(400);
    store.put(summary("old00001", { lastTs: 1000 }), ev("old00001", 1, { content: big }));
    store.put(summary("mid00002", { lastTs: 2000 }), ev("mid00002", 2, { content: big }));
    // Still running, and older than the one above: it survives anyway, because its events are still arriving.
    store.put(summary("run00003", { lastTs: 1500, status: "running" }), ev("run00003", 3, { content: big }));
    await store.flush();

    // Three rows of ~604 bytes against a 900-byte budget: the oldest goes, the running one is skipped rather than
    // dropped, so the next oldest goes too, and one row is left.
    assert.equal(store.has("old00001"), false, "the oldest went");
    assert.equal(store.has("mid00002"), false, "and the next oldest, since the budget still did not fit");
    assert.equal(store.has("run00003"), true, "the running one stayed, though it was older than the one dropped after it");
    assert.deepEqual(await store.read("old00001"), [], "and an evicted session's events went with it");
});

test("a session a page has open is protected too", T, async () => {
    const be = backend();
    const open = ["old00001"];
    const store = new SessionStore(be, { flushMs: 5, budgetBytes: 900, protect: () => open });
    const big = "x".repeat(400);
    store.put(summary("old00001", { lastTs: 1000 }), ev("old00001", 1, { content: big }));
    store.put(summary("mid00002", { lastTs: 2000 }), ev("mid00002", 2, { content: big }));
    store.put(summary("new00003", { lastTs: 3000 }), ev("new00003", 3, { content: big }));
    await store.flush();
    assert.equal(store.has("old00001"), true, "open, so kept even though it is the oldest");
    assert.equal(store.has("mid00002"), false, "the oldest one that is not protected went instead");
});

test("forgetting a session removes its events, and a write queued before it does not bring it back", T, async () => {
    const be = backend();
    const store = new SessionStore(be, { flushMs: 60_000 });
    store.put(summary("aaaa0001"), ev("aaaa0001", 0));
    await store.flush();
    store.put(summary("aaaa0001"), ev("aaaa0001", 1));   // queued, not written
    await store.forget(["aaaa0001"]);
    await store.flush();
    assert.equal(store.has("aaaa0001"), false);
    assert.deepEqual(await store.read("aaaa0001"), []);
    // And the BACKEND is clean, not just the store's view of it. Asserting only `has`/`read` let a mutation that
    // wrote the queued batch back under a fresh row pass: the store had forgotten the session while the database
    // kept its events for good, which is a leak nothing would ever have surfaced.
    assert.equal(be._rows.has("aaaa0001"), false, "no row left behind");
    assert.equal(be._events.has("aaaa0001"), false, "and no orphaned events");
});

test("planEviction: count and bytes both bound it, and it drops no more than it must", () => {
    const row = (hash, lastTs, bytes) => ({ hash, summary: summary(hash), lastTs, createdTs: lastTs, bytes, count: 1 });
    const rows = [row("a", 1, 100), row("b", 2, 100), row("c", 3, 100)];

    assert.deepEqual(planEviction(rows, { budgetBytes: 1000, maxSessions: 500 }), [], "nothing to do");
    assert.deepEqual(planEviction(rows, { budgetBytes: 250 }), ["a"], "one is enough");
    assert.deepEqual(planEviction(rows, { budgetBytes: 150 }), ["a", "b"]);
    assert.deepEqual(planEviction(rows, { maxSessions: 2 }), ["a"], "the count alone can force one out");
    assert.deepEqual(planEviction(rows, { budgetBytes: 250, protect: ["a"] }), ["b"], "protected is skipped, not counted");
    // An incoming write is charged before it lands, so a big one makes room for itself.
    assert.deepEqual(planEviction(rows, { budgetBytes: 300, incoming: 200 }), ["a", "b"]);
});

test("planEviction: a pinned session counts toward the budget and is never what pays for it", () => {
    const row = (hash, lastTs, bytes, over = {}) => ({ hash, summary: summary(hash, over), lastTs, createdTs: lastTs, bytes, count: 1 });
    const rows = [row("a", 1, 100, { pinned: true }), row("b", 2, 100), row("c", 3, 100)];
    assert.deepEqual(planEviction(rows, { budgetBytes: 250 }), ["b"], "the oldest UNPINNED goes");
    assert.deepEqual(planEviction(rows, { maxSessions: 1 }), ["b", "c"]);
    // When only pins are left, the budget is exceeded rather than a pin dropped. The runtime bounds the pins.
    assert.deepEqual(planEviction([row("a", 1, 500, { pinned: true })], { budgetBytes: 100 }), []);
});

test("putSummary writes a pin with no event behind it, and a restarted store reads it back", T, async () => {
    const be = backend();
    const store = new SessionStore(be, { flushMs: 5 });
    store.put(summary("aaaa0001"), ev("aaaa0001", 0));
    await store.flush();
    store.putSummary(summary("aaaa0001", { pinned: true }));
    await store.flush();
    const again = new SessionStore(be, { flushMs: 5 });
    const [r] = await again.open();
    assert.equal(r.summary.pinned, true);
    assert.equal(r.count, 1, "the pin wrote a row, not an event");

    // A session pinned before anything of it was written still comes back; an unsaved summary is not a row.
    store.putSummary(summary("aaaa0002", { pinned: true }));
    store.putSummary(summary("aaaa0003", { saved: false, pinned: true }));
    await store.flush();
    assert.deepEqual([...be._rows.keys()].sort(), ["aaaa0001", "aaaa0002"]);
});

test("sizeOf survives an event that cannot be serialized", () => {
    const circular = { kind: "chat" };
    circular.self = circular;
    assert.equal(sizeOf(circular), 1024);
    assert.ok(sizeOf({ kind: "chat", content: "hello" }) > 10);
    assert.ok(STORE_BUDGET_BYTES > 0);
});

test("a history is what a session would be CONTINUED from, and the newest one is the only one kept", T, async () => {
    const be = backend();
    const store = new SessionStore(be, { flushMs: 5 });
    store.put(summary("aaaa0001"), ev("aaaa0001", 0));
    store.putHistory("aaaa0001", { kind: "agent", messages: [{ role: "user", content: "first" }] });
    store.putHistory("aaaa0001", { kind: "agent", messages: [{ role: "user", content: "first" }, { role: "assistant", content: "second" }] });
    await store.flush();

    // A history is the whole of it, not an append: the newest replaces the last.
    const h = await store.history("aaaa0001");
    assert.deepEqual(h.messages.map((m) => m.content), ["first", "second"]);
    assert.equal(be._rows.get("aaaa0001").historyCount, 2, "and it reached the disk");
    assert.equal(be._rows.get("aaaa0001").history, undefined, "as records, not as a field of the row");
    assert.deepEqual(be._history.get("aaaa0001").map((m) => m.content), ["first", "second"]);

    // A worker that restarted can continue what it saved.
    const next = new SessionStore(be, { flushMs: 5 });
    await next.open();
    assert.deepEqual((await next.history("aaaa0001")).messages.length, 2);
    assert.equal(await next.history("nosuch01"), null);
});

test("a history written between turns reaches the disk without an event to carry it", T, async () => {
    const be = backend();
    const store = new SessionStore(be, { flushMs: 5 });
    store.put(summary("aaaa0001"), ev("aaaa0001", 0));
    await store.flush();
    const appends = be.calls.append;

    // No new events, only a history. A session's newest turn would otherwise be readable and not continuable
    // until something else happened to it.
    store.putHistory("aaaa0001", { kind: "chat", session: { hash: "aaaa0001", messages: [{ role: "user", content: "hi" }], save: true } });
    await store.flush();
    assert.equal(be.calls.append, appends + 1);
    assert.equal(be._meta.get("aaaa0001").kind, "chat");
    assert.equal((await store.history("aaaa0001")).kind, "chat");
    assert.equal(be._rows.get("aaaa0001").count, 1, "and it did not invent an event");
});

test("a history for a session this store does not keep is dropped", T, async () => {
    const be = backend();
    const store = new SessionStore(be, { flushMs: 5 });
    store.putHistory("ffff0001", { kind: "agent", messages: [] });
    await store.flush();
    assert.equal(await store.history("ffff0001"), null);
    assert.equal(be._rows.size, 0, "an ephemeral session does not become saved by having a history");
});

test("an eviction is reported, so whatever lists sessions stops listing one whose history has gone", T, async () => {
    // The store is the one authority on whether a saved session exists. It used to evict without telling anyone, so a
    // session stayed in the list after its history had left the disk.
    const be = backend();
    const told = [];
    const store = new SessionStore(be, { flushMs: 5, maxSessions: 2, onEvict: (h) => told.push(...h) });
    for (const [i, h] of ["aaaa0001", "aaaa0002", "aaaa0003"].entries()) {
        store.put(summary(h, { lastTs: 100 + i }), ev(h, 0));
        await store.flush();
    }
    assert.deepEqual(told, ["aaaa0001"], "the oldest, and only it");
    assert.equal(await store.history("aaaa0001"), null, "and it really is gone");

    // A write that evicts nothing reports nothing: a listener is not told about a non-event.
    const before = told.length;
    store.put(summary("aaaa0003", { lastTs: 200 }), ev("aaaa0003", 1));
    await store.flush();
    assert.equal(told.length, before);
});

const DAY = 24 * 60 * 60 * 1000;

test("planExpiry: idle past the limit goes, whatever the budget; pins, protected sessions and 0 keep it", () => {
    const row = (hash, lastTs, over = {}) => ({ hash, summary: summary(hash, over), lastTs, createdTs: 0, bytes: 1, count: 1 });
    const now = 100 * DAY;
    const rows = [row("old", now - 31 * DAY), row("pinned", now - 90 * DAY, { pinned: true }), row("open", now - 60 * DAY), row("fresh", now - 29 * DAY)];
    assert.deepEqual(planExpiry(rows, { now, retainMs: 30 * DAY, protect: ["open"] }), ["old"]);
    assert.deepEqual(planExpiry(rows, { now, retainMs: 0 }), [], "0 keeps every session");
    // Measured from the LAST activity: a session started long ago and used yesterday is not old.
    assert.deepEqual(planExpiry([{ ...row("used", now - DAY), createdTs: 0 }], { now, retainMs: 30 * DAY }), []);
});

test("the store expires on a sweep and on a write, and records each drop with its reason", T, async () => {
    const be = backend();
    let now = 10 * DAY;
    let retain = 0;
    const records = [];
    const removed = [];
    const store = new SessionStore(be, { flushMs: 5, now: () => now, retainMs: () => retain, onEvicted: (e) => records.push(e), onEvict: (h) => removed.push(...h), maxSessions: 2 });
    store.put(summary("aaaa0001", { lastTs: 1 * DAY }), ev("aaaa0001", 0, { ts: 1 * DAY }));
    store.put(summary("aaaa0002", { lastTs: 9 * DAY }), ev("aaaa0002", 0, { ts: 9 * DAY }));
    await store.flush();
    assert.deepEqual(await store.sweep(), [], "retention off");

    retain = 5 * DAY;
    assert.deepEqual(await store.sweep(), ["aaaa0001"]);
    assert.deepEqual(records, [{ hash: "aaaa0001", reason: "retention", outcome: "deleted", bytes: records[0].bytes, idleMs: 9 * DAY }]);
    assert.deepEqual(removed, ["aaaa0001"], "whatever lists sessions hears of it");

    // The count cap is the other reason, and says so.
    now = 9.5 * DAY;
    store.put(summary("aaaa0003", { lastTs: now }), ev("aaaa0003", 0, { ts: now }));
    store.put(summary("aaaa0004", { lastTs: now }), ev("aaaa0004", 0, { ts: now }));
    await store.flush();
    assert.deepEqual(records.slice(1).map((r) => [r.hash, r.reason]), [["aaaa0002", "budget"]]);

    // An idle worker's next write expires too, not only a sweep.
    now = 20 * DAY;
    store.put(summary("aaaa0005", { lastTs: now }), ev("aaaa0005", 0, { ts: now }));
    await store.flush();
    assert.deepEqual(records.slice(2).map((r) => [r.hash, r.reason]).sort(), [["aaaa0003", "retention"], ["aaaa0004", "retention"]]);
});

test("a session keeps a running breakdown from its first event, and one saved before that stays unmeasured", T, async () => {
    const be = backend();
    const store = new SessionStore(be, { flushMs: 5 });
    store.put(summary("aaaa0001"), ev("aaaa0001", 0));
    store.put(summary("aaaa0001"), ev("aaaa0001", 1));
    await store.flush();
    // A row written by an older build: events on disk, no breakdown.
    await be.append({ hash: "aaaa0002", summary: summary("aaaa0002"), lastTs: 1, createdTs: 1, bytes: 777, count: 3 }, 0, []);
    const again = new SessionStore(be, { flushMs: 5 });
    again.put(summary("aaaa0002"), ev("aaaa0002", 3));
    await again.flush();
    const snap = await again.snapshot();
    const row1 = (await be.rows()).find((r) => r.hash === "aaaa0001");
    assert.equal(row1.split.total, row1.bytes, "measured from the start: the breakdown is all of it");
    assert.equal((await be.rows()).find((r) => r.hash === "aaaa0002").split, undefined, "not measured from its first event");
    assert.ok(snap.unmeasured >= 777);
    assert.deepEqual((await again.largest(1)).map((r) => r.hash), [row1.bytes > 777 + JSON.stringify(ev("aaaa0002", 3)).length ? "aaaa0001" : "aaaa0002"]);
});

test("with the archive on, an evicted session is MOVED; a failed move keeps it and is not retried for an hour", T, async () => {
    const be = backend();
    let now = 10 * DAY, fail = false;
    const moved = [], records = [];
    const store = new SessionStore(be, {
        flushMs: 5, now: () => now, retainMs: () => 5 * DAY, onEvicted: (e) => records.push(e),
        archive: { enabled: () => true, move: async (row, events) => { if (fail) throw new Error("no OPFS here"); moved.push([row.hash, events.length]); } },
    });
    store.put(summary("aaaa0001", { lastTs: 1 * DAY }), ev("aaaa0001", 0, { ts: 1 * DAY }));
    store.put(summary("aaaa0001", { lastTs: 1 * DAY }), ev("aaaa0001", 1, { ts: 1 * DAY }));
    store.put(summary("aaaa0002", { lastTs: 2 * DAY }), ev("aaaa0002", 0, { ts: 2 * DAY }));
    fail = true;
    await store.flush();
    assert.equal(store.has("aaaa0001"), true, "kept: deleting what was meant to be archived cannot be undone");
    assert.deepEqual(records.map((r) => [r.hash, r.outcome]), [["aaaa0001", "kept"], ["aaaa0002", "kept"]]);
    assert.match(records[0].error, /no OPFS/);

    await store.sweep();
    assert.equal(records.length, 2, "not retried, and not logged again, within the hour");

    fail = false;
    now += 61 * 60 * 1000;
    await store.sweep();
    assert.deepEqual(moved, [["aaaa0001", 2], ["aaaa0002", 1]], "every event goes with it");
    assert.deepEqual(records.slice(2).map((r) => [r.hash, r.outcome]), [["aaaa0001", "archived"], ["aaaa0002", "archived"]]);
    assert.equal(store.has("aaaa0001"), false);
});

// --- an archive move holds every event before the live copy is deleted ---

/** A store whose session of three events is past its time; `gate(name)` holds the named step until it is released. */
async function expiring(opts = {}) {
    const be = backend(), held = new Map(), archived = new Map(), records = [];
    const gate = (name) => { let go; const reached = new Promise((at) => { held.set(name, { at, wait: new Promise((r) => { go = r; }) }); }); return { reached, go: () => { held.delete(name); go(); } }; };
    const pass = async (name) => { const h = held.get(name); if (h) { h.at(); await h.wait; } };
    const clock = { now: 2 * DAY };
    const { append } = be;
    be.append = async (...a) => { await pass("append"); return append(...a); };
    const store = new SessionStore(be, {
        flushMs: 60_000, now: () => clock.now, retainMs: () => 5 * DAY, onEvicted: (e) => records.push(e), onEvict: opts.onEvict, protect: opts.protect,
        archive: { enabled: () => true, move: async (row, events, history) => { await pass("move"); await pass(`move ${row.hash}`); if (opts.file) return opts.file(row, events, history); archived.set(row.hash, { n: events.map((e) => e.content), history }); }, takeBack: async (hash) => { archived.delete(hash); } },
    });
    const put = (n) => store.put(summary("aaaa0001", { lastTs: 1 * DAY }), ev("aaaa0001", n, { ts: 1 * DAY }));
    for (const n of [0, 1, 2]) put(n);
    await store.flush();
    /** the events that survive somewhere, and where */
    const kept = async () => (store.has("aaaa0001") ? { live: (await store.read("aaaa0001")).map((e) => e.content) } : { archived: archived.get("aaaa0001")?.n });
    return { store, be, clock, put, gate, archived, records, kept };
}
const ANSWERS = (n) => Array.from({ length: n }, (_, i) => `answer ${i}`);

test("a sweep started while a write is under way archives the events of that write before the live copy goes", T, async () => {
    const w = await expiring();
    const g = w.gate("append");
    w.put(3); w.put(4);
    const writing = w.store.flush();
    await g.reached;
    w.clock.now = 10 * DAY;
    const swept = w.store.sweep();
    await new Promise((r) => setTimeout(r, 20));
    g.go();
    await Promise.all([writing, swept]);
    assert.deepEqual(await w.kept(), { archived: ANSWERS(5) });
});

// What can reach a session while the archive takes it: each stays live and whole, with no copy left in the archive.
const MEANWHILE = {
    "an event": [(w) => w.put(3), (w) => w.kept().then((k) => assert.deepEqual(k, { live: ANSWERS(4) }))],
    "a history": [(w) => w.store.putHistory("aaaa0001", agentH([msg(7)])), async (w) => assert.deepEqual(await w.store.history("aaaa0001"), agentH([msg(7)]))],
    "a pin": [(w) => w.store.putSummary(summary("aaaa0001", { lastTs: 1 * DAY, pinned: true })), async (w) => assert.equal((await w.store.open()).find((r) => r.hash === "aaaa0001").summary.pinned, true)],
};
for (const [what, [act, holds]] of Object.entries(MEANWHILE)) test(`${what} that arrives while its session is being archived keeps it live, and the archive's copy is taken back`, T, async () => {
    const w = await expiring();
    w.clock.now = 10 * DAY;
    const g = w.gate("move");
    const swept = w.store.sweep();
    await g.reached;
    act(w);
    g.go();
    assert.deepEqual(await swept, []);
    assert.equal(w.store.has("aaaa0001"), true);
    assert.equal(w.archived.has("aaaa0001"), false, "one session is not in both places");
    assert.deepEqual(w.records, [], "nothing was evicted, and nothing failed");
    await holds(w);
});

test("a folder set while its session is being archived keeps it live, and the archive's copy is taken back", T, async () => {
    const w = await expiring(), folder = { root: "r1", name: "aaaa0001" };
    w.clock.now = 10 * DAY;
    const g = w.gate("move");
    const swept = w.store.sweep();
    await g.reached;
    await w.store.setFolder("aaaa0001", folder);
    g.go();
    assert.deepEqual(await swept, []);
    assert.deepEqual([w.archived.has("aaaa0001"), await w.store.folder("aaaa0001")], [false, folder]);
});

test("a session opened while it is being archived stays live, and the archive's copy is taken back", T, async () => {
    const open = [], w = await expiring({ protect: () => open });
    w.clock.now = 10 * DAY;
    const g = w.gate("move");
    const swept = w.store.sweep();
    await g.reached;
    open.push("aaaa0001");
    g.go();
    assert.deepEqual(await swept, []);
    assert.deepEqual([w.archived.has("aaaa0001"), await w.kept()], [false, { live: ANSWERS(3) }]);
});

// Two sessions due in one sweep: the second waits while the first is moved, and is judged again when its turn comes.
const SECOND = "bbbb0002";
/** {@link expiring} with a second session of two events, due after the first; the sweep stands inside the first one's move. */
async function twoDue(opts) {
    const w = await expiring(opts);
    const putB = (n) => w.store.put(summary(SECOND, { lastTs: 1.5 * DAY }), ev(SECOND, n, { ts: 1.5 * DAY }));
    putB(0); putB(1);
    await w.store.flush();
    w.clock.now = 10 * DAY;
    const g = w.gate("move aaaa0001");
    const swept = w.store.sweep();
    await g.reached;
    return { ...w, putB, swept, go: g.go };
}
const OPENED = [];
const WAITING = {
    deleted: [(w) => w.store.forget([SECOND]), null],
    "given an event": [(w) => w.putB(2), ANSWERS(3)],
    opened: [() => { OPENED.push(SECOND); }, ANSWERS(2)],
};
for (const [what, [act, live]] of Object.entries(WAITING)) test(`a session ${what} while an earlier one is being archived is not moved`, T, async () => {
    OPENED.length = 0;
    const w = await twoDue({ protect: () => OPENED });
    await act(w);
    w.go();
    assert.deepEqual(await w.swept, ["aaaa0001"]);
    assert.equal(w.archived.has(SECOND), false);
    assert.deepEqual(w.store.has(SECOND) ? (await w.store.read(SECOND)).map((e) => e.content) : null, live);
    assert.deepEqual(w.records.map((r) => [r.hash, r.outcome]), [["aaaa0001", "archived"]]);
});

test("an archived session leaves the list at once, and one that begins again under its id while another is moved never replaces what the archive holds", T, async () => {
    const db = wasmDb(new (await init()).oo1.DB(":memory:"));
    migrate(db);
    const left = [];
    const w = await twoDue({
        onEvict: (hashes) => left.push(...hashes),
        file: async (row, events, history) => { if (!fileSession(db, await prepareSession({ summary: row.summary, events, history, bytes: row.bytes }), 5000)) throw new Error("not whole"); },
    });
    const g = w.gate(`move ${SECOND}`);
    w.go();
    await g.reached;
    assert.deepEqual(left, ["aaaa0001"], "told before the second session's move ends");
    assert.equal(w.store.has("aaaa0001"), false);
    w.put(3);
    g.go();
    assert.deepEqual(await w.swept, ["aaaa0001", SECOND]);
    const live = async () => (await w.store.read("aaaa0001")).map((e) => e.content);
    assert.deepEqual(await live(), ["answer 3"], "what came after the move is still here straight after the sweep");
    await w.store.flush();
    assert.deepEqual(await w.store.sweep(), []);
    assert.deepEqual(w.records.at(-1).outcome, "kept");
    assert.deepEqual([readArchived(db, "aaaa0001").events.map((e) => e.content), await live()], [ANSWERS(3), ["answer 3"]]);
});

test("a session brought back from the archive and continued is archived again, over the copy a failed removal left there", T, async () => {
    const db = wasmDb(new (await init()).oo1.DB(":memory:"));
    migrate(db);
    const w = await expiring({ file: async (row, events, history) => { if (!fileSession(db, await prepareSession({ summary: row.summary, events, history, bytes: row.bytes }), 5000)) throw new Error("not whole"); } });
    w.clock.now = 10 * DAY;
    assert.deepEqual(await w.store.sweep(), ["aaaa0001"]);
    const back = readArchived(db, "aaaa0001");
    await w.store.restoreSession(back.summary, back.events, back.history, w.clock.now);
    w.put(3);
    await w.store.flush();
    w.clock.now = 20 * DAY;
    assert.deepEqual(await w.store.sweep(), ["aaaa0001"]);
    assert.deepEqual(readArchived(db, "aaaa0001").events.map((e) => e.content), ANSWERS(4));
    assert.deepEqual(w.records.map((r) => r.outcome), ["archived", "archived"]);
});

test("a session deleted while it is being archived is not left in the archive", T, async () => {
    const w = await expiring();
    w.clock.now = 10 * DAY;
    const g = w.gate("move");
    const swept = w.store.sweep();
    await g.reached;
    await w.store.forget(["aaaa0001"]);
    g.go();
    assert.deepEqual(await swept, []);
    assert.deepEqual([w.store.has("aaaa0001"), w.archived.has("aaaa0001")], [false, false]);
});

test("a session kept because it changed is archived whole by the next sweep", T, async () => {
    const w = await expiring();
    w.clock.now = 10 * DAY;
    const g = w.gate("move");
    const swept = w.store.sweep();
    await g.reached;
    w.put(3);
    g.go();
    await swept;
    await w.store.flush();
    await w.store.sweep();
    assert.deepEqual(await w.kept(), { archived: ANSWERS(4) });
});

test("a worker that stops after the archive has the session and before the live copy goes: the next start has it whole, and moves it again", T, async () => {
    const w = await expiring();
    w.clock.now = 10 * DAY;
    w.be.remove = () => new Promise(() => { /* the worker is gone */ });
    void w.store.sweep();
    for (let i = 0; i < 100 && !w.archived.has("aaaa0001"); i++) await new Promise((r) => setTimeout(r, 1));
    assert.deepEqual(w.archived.get("aaaa0001").n, ANSWERS(3));

    const rows = w.be._rows, moved = [];
    w.be.remove = async (hashes) => { for (const h of hashes) { rows.delete(h); w.be._events.delete(h); } };
    const next = new SessionStore(w.be, { flushMs: 60_000, now: () => w.clock.now, retainMs: () => 5 * DAY, archive: { enabled: () => true, move: async (row, events) => { moved.push([row.hash, events.map((e) => e.content)]); } } });
    assert.deepEqual((await next.open()).map((r) => r.hash), ["aaaa0001"]);
    assert.deepEqual((await next.read("aaaa0001")).map((e) => e.content), ANSWERS(3), "the live copy is whole");
    assert.deepEqual(await next.sweep(), ["aaaa0001"]);
    assert.deepEqual(moved, [["aaaa0001", ANSWERS(3)]], "written over the first copy, which the archive replaces");
    assert.equal(rows.size, 0);
});

test("a move started by a write, and sweeps asked for during it, all end", T, async () => {
    const w = await expiring();
    w.clock.now = 10 * DAY;
    w.put(3);
    await Promise.all([w.store.flush(), w.store.sweep(), w.store.sweep(), w.store.flush()]);
    assert.deepEqual(await w.kept(), { archived: ANSWERS(4) });
});

test("a session brought back from the archive is written whole, and not archived again by the next sweep", T, async () => {
    const be = backend();
    const now = 100 * DAY;
    const moved = [];
    const store = new SessionStore(be, { flushMs: 5, now: () => now, retainMs: () => 5 * DAY, archive: { enabled: () => true, move: async (row) => { moved.push(row.hash); } } });
    const old = summary("abcd0001", { lastTs: 10 * DAY, pinned: undefined });
    await store.restoreSession(old, [ev("abcd0001", 0), ev("abcd0001", 1)], { kind: "agent", messages: [] }, now);
    assert.equal((await store.read("abcd0001")).length, 2);
    assert.deepEqual(await store.history("abcd0001"), { kind: "agent", messages: [] });
    await store.sweep();
    assert.deepEqual(moved, [], "idle for 90 days by its summary, but just brought back");
    // Nothing happens when it is already here.
    await store.restoreSession(old, [ev("abcd0001", 9)], null, now);
    assert.equal((await store.read("abcd0001")).length, 2);
});

test("a step or a result is written on the next tick; only streamed deltas wait for the batch", T, async () => {
    const be = backend();
    const store = new SessionStore(be, { flushMs: 60_000 });
    const delta = (n) => ({ kind: "agent-stream", id: "aaaa0001", ts: n, session: { hash: "aaaa0001", turn: 0 }, step: 1, content: `d${n}` });
    store.put(summary("aaaa0001"), delta(1));
    store.put(summary("aaaa0001"), delta(2));
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(be.calls.append ?? 0, 0, "deltas wait for company");

    // A chat's whole turn: the worker may be stopped a moment later, so it must not sit in memory for the batch.
    store.put(summary("aaaa0001"), ev("aaaa0001", 3));
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(be.calls.append, 1, "written without anyone flushing, the deltas before it included");
    assert.equal(be._rows.get("aaaa0001").count, 3);

    store.putHistory("aaaa0001", { kind: "chat", session: { messages: [] } });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(be._rows.get("aaaa0001").form, 2, "a history too: without it the chat cannot be continued");
    assert.ok(be._meta.get("aaaa0001"), "its runmeta record reached the disk");
});

test("a chat turn's live previews wait for the batch, as an agent's do", T, async () => {
    const be = backend();
    const store = new SessionStore(be, { flushMs: 60_000 });
    const preview = (n) => ({ kind: "chat-stream", id: "aaaa0001-1", ts: n, save: false, session: { hash: "aaaa0001", turn: 1 }, content: `d${n}` });
    store.put(summary("aaaa0001"), preview(1));
    store.put(summary("aaaa0001"), preview(2));
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(be.calls.append ?? 0, 0, "a streaming chat does not write a transaction per preview");
});

// --- what counts as activity, for the order and the expiry ---

test("a worker's note, or a detached cell's names, is kept with an idle session and does not count as activity: its place and its expiry stay", T, async () => {
    const DAY = 86_400_000, be = backend();
    let now = 2000;
    const store = new SessionStore(be, { flushMs: 60_000, now: () => now, retainMs: () => 30 * DAY });
    store.put(summary("idle0001"), ev("idle0001", 0));
    store.put(summary("newer001", { lastTs: 5000 }), ev("newer001", 0));
    await store.flush();
    // Twenty days on the worker says one line about the idle session. The index leaves its `lastTs` where it was.
    now = 20 * DAY;
    store.put(summary("idle0001"), { kind: "agent-note", id: "idle0001", ts: now, save: true, session: { hash: "idle0001", turn: 0 }, text: "NOTE late" });
    await store.flush();
    assert.deepEqual((await store.read("idle0001")).map((e) => e.kind), ["chat-result", "agent-note"], "the note itself is stored");
    const rows = [...be._rows.values()];
    assert.equal(be._rows.get("idle0001").lastTs, 1000);
    assert.deepEqual(planEviction(rows, { maxSessions: 1 }), ["idle0001"], "still the oldest, so the first to go");
    assert.deepEqual(planExpiry(rows, { now: 30 * DAY + 3000, retainMs: 30 * DAY }), ["idle0001"], "expires from its last activity, not from the note");
    // Nor is the record of which names a detached cell set: its step was final before.
    store.put(summary("idle0001"), { kind: "agent-step-names", id: "idle0001", ts: now, save: false, session: { hash: "idle0001", turn: 0 }, step: 1, names: { ns: "n", order: 0, set: ["x"], gone: [] } });
    await store.flush();
    assert.equal((await store.read("idle0001")).at(-1).kind, "agent-step-names", "the record itself is stored");
    assert.equal(be._rows.get("idle0001").lastTs, 1000);
    // The rule is about these two only: any other event of the session is activity.
    store.put(summary("idle0001"), ev("idle0001", 1, { ts: now }));
    await store.flush();
    assert.equal(be._rows.get("idle0001").lastTs, now);
});

// --- the history as records (SESSION_HISTORY_STORE.md slice 2) ---

const msg = (n, content = `m${n}`) => ({ role: n % 2 ? "assistant" : "user", content });
const agentH = (messages, extra = {}) => ({ kind: "agent", messages: [...messages], ...extra });

test("history writes are O(changed): 50 checkpoints of 2 appended messages put each position once", T, async () => {
    const be = backend();
    const store = new SessionStore(be, { flushMs: 60_000 });
    const messages = [];
    const payload = { goal: "same" };
    store.put(summary("aaaa0001", { status: "running" }), ev("aaaa0001", 0));
    for (let i = 0; i < 50; i++) {
        messages.push(msg(messages.length), msg(messages.length));
        store.putHistory("aaaa0001", agentH(messages, { payload }));
        await store.flush();
    }
    assert.equal(messages.length, 100);
    assert.equal(be.calls.puts, 100, "every position was put exactly once across all appends, not once per checkpoint");
    assert.equal(be.calls.writes.filter((w) => w.meta).length, 1, "runmeta written once while its payload is unchanged");
    assert.equal((await store.history("aaaa0001")).messages.length, 100);
    assert.equal(be._rows.get("aaaa0001").historyCount, 100);
});

test("a replaced message is put again, alone; a new object with the same content is not", T, async () => {
    const be = backend();
    const store = new SessionStore(be, { flushMs: 60_000 });
    const m = [msg(0), msg(1), msg(2)];
    store.put(summary("aaaa0001", { status: "running" }), ev("aaaa0001", 0));
    store.putHistory("aaaa0001", agentH(m));
    await store.flush();
    be.calls.writes.length = 0;

    store.putHistory("aaaa0001", agentH([m[0], { role: "assistant", content: "replaced" }, m[2]]));
    await store.flush();
    assert.deepEqual(be.calls.writes.map((w) => w.puts), [[1]], "only the replaced position");
    assert.equal((await store.history("aaaa0001")).messages[1].content, "replaced");

    be.calls.writes.length = 0;
    store.putHistory("aaaa0001", agentH([m[0], { ...(await store.history("aaaa0001")).messages[1] }, m[2]]));
    await store.flush();
    assert.deepEqual(be.calls.writes.map((w) => w.puts), [[]], "same content in a new object: nothing to put");
});

test("a same-length change is put again, and a message that cannot be serialized always is", T, async () => {
    // The print is what decides a position whose object is new: a change of the same length must not be read as
    // the same message, and a message with no print (JSON.stringify throws) must never match one.
    const be = backend();
    const store = new SessionStore(be, { flushMs: 60_000 });
    const odd = { role: "user", content: "x", n: 1n };
    store.put(summary("aaaa0001", { status: "running" }), ev("aaaa0001", 0));
    store.putHistory("aaaa0001", agentH([{ role: "user", content: "abcd" }, odd]));
    await store.flush();
    be.calls.writes.length = 0;
    store.putHistory("aaaa0001", agentH([{ role: "user", content: "abce" }, { ...odd }]));
    await store.flush();
    assert.deepEqual(be.calls.writes.map((w) => w.puts), [[0, 1]], "both positions: a same-length change, and one with no print");
});

test("a shorter history deletes the tail, and the shorter one is what reads back", T, async () => {
    const be = backend();
    const store = new SessionStore(be, { flushMs: 60_000 });
    const m = [msg(0), msg(1), msg(2), msg(3)];
    store.put(summary("aaaa0001", { status: "running" }), ev("aaaa0001", 0));
    store.putHistory("aaaa0001", agentH(m));
    await store.flush();
    be.calls.writes.length = 0;
    store.putHistory("aaaa0001", agentH(m.slice(0, 2)));
    await store.flush();
    assert.equal(be.calls.writes[0].cut, 2);
    assert.deepEqual(be.calls.writes[0].puts, []);
    assert.deepEqual((await store.history("aaaa0001")).messages, m.slice(0, 2));
    assert.equal(be._history.get("aaaa0001").length, 2, "and nothing stale is left on disk");
    assert.equal(be._rows.get("aaaa0001").historyCount, 2);
});

test("checkImmutable: a message mutated in place after it was written is reported, naming the position", T, async () => {
    const be = backend();
    const errors = [];
    const store = new SessionStore(be, { flushMs: 60_000, checkImmutable: true, onError: (e) => errors.push(e) });
    const m = [msg(0), msg(1), msg(2)];
    store.put(summary("aaaa0001", { status: "running" }), ev("aaaa0001", 0));
    store.putHistory("aaaa0001", agentH(m));
    await store.flush();
    assert.deepEqual(errors, [], "an honest writer is not reported");

    m[1].content = "mutated in place";
    store.putHistory("aaaa0001", agentH(m));
    await store.flush();
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /position 1\b/);
});

test("once a session settles, the next history write puts every position again", T, async () => {
    const be = backend();
    const store = new SessionStore(be, { flushMs: 60_000 });
    const m = [msg(0), msg(1), msg(2)];
    store.put(summary("aaaa0001", { status: "running" }), ev("aaaa0001", 0));
    store.putHistory("aaaa0001", agentH(m));
    await store.flush();
    // The settling write itself: the row is no longer live afterwards, so nothing is remembered.
    store.put(summary("aaaa0001", { status: "done" }), ev("aaaa0001", 1));
    store.putHistory("aaaa0001", agentH([...m, msg(3)]));
    await store.flush();
    be.calls.writes.length = 0;

    store.putHistory("aaaa0001", agentH([...m, msg(3)]));
    await store.flush();
    assert.deepEqual(be.calls.writes.map((w) => w.puts), [[0, 1, 2, 3]], "all four, though the same objects");
    assert.equal(be.calls.writes[0].cut, 4);
});

test("the budget counts the history: a row whose historyBytes pushes it over is evicted, a protected one never", () => {
    const row = (hash, lastTs, bytes, historyBytes, over = {}) => ({ hash, summary: summary(hash, over), lastTs, createdTs: lastTs, bytes, count: 1, form: 2, historyBytes });
    const rows = [row("a", 1, 100, 400), row("b", 2, 100, 0), row("c", 3, 100, 0)];
    assert.deepEqual(planEviction(rows, { budgetBytes: 700 }), [], "700 stored, 700 budget");
    assert.deepEqual(planEviction(rows, { budgetBytes: 699 }), ["a"], "the history alone is what put it over");
    assert.deepEqual(planEviction(rows, { budgetBytes: 699, protect: ["a"] }), ["b"], "protected is skipped");
    assert.deepEqual(planEviction([row("a", 1, 100, 5000, { pinned: true })], { budgetBytes: 100 }), [], "a pin is never evicted");
    assert.equal(storedBytes(rows[0]), 500);
});

test("a failed write is reported, rolls the row back, and the next write starts the history over", T, async () => {
    const be = backend();
    const failures = [];
    const store = new SessionStore(be, { flushMs: 60_000, onWriteFailed: (f) => failures.push(f) });
    const m = [msg(0), msg(1)];
    store.put(summary("aaaa0001", { status: "running" }), ev("aaaa0001", 0));
    store.putHistory("aaaa0001", agentH(m));
    await store.flush();
    const rowBefore = { ...be._rows.get("aaaa0001") };

    m.push(msg(2), msg(3));
    store.put(summary("aaaa0001", { status: "running" }), ev("aaaa0001", 1));
    store.putHistory("aaaa0001", agentH(m));
    be.failNext = true;
    await store.flush();
    assert.equal(failures.length, 1);
    assert.equal(failures[0].hash, "aaaa0001");
    assert.equal(failures[0].events, 1);
    assert.equal(failures[0].positions, 2);
    assert.match(failures[0].error, /disk full/);
    assert.equal((await store.open()).find((r) => r.hash === "aaaa0001").count, 1, "the row's count is back to what is stored");
    assert.deepEqual(be._rows.get("aaaa0001"), rowBefore, "and nothing reached the disk");

    be.calls.writes.length = 0;
    store.put(summary("aaaa0001", { status: "running" }), ev("aaaa0001", 2));
    await store.flush();
    assert.deepEqual(be.calls.writes.map((w) => w.puts), [[0, 1, 2, 3]], "the whole history again, since nothing is trusted");
    assert.equal(be.calls.writes[0].cut, 4);
    assert.deepEqual((await store.history("aaaa0001")).messages, m, "the newest history");
    assert.equal(be._rows.get("aaaa0001").count, 2, "the event after the failed batch continues at the right seq");
    assert.deepEqual([...be._events.get("aaaa0001").keys()], [0, 1]);
    assert.equal(be._events.get("aaaa0001")[1].content, "answer 2");
});

test("a failure that persists is reported once per session until a write succeeds, though the report is itself a write", T, async () => {
    // The worker says a failure on the session by ingesting a note, which puts an event and flushes at once
    // (sw-sessions.ts, noteUnsaved). Reported on every failure, an always-failing disk fails, reports and fails again
    // without end: 171 failed appends in 200 ms before the bound.
    const be = backend();
    const failures = [];
    let store;
    let seq = 1;
    store = new SessionStore(be, { flushMs: 60_000, onWriteFailed: (f) => { failures.push(f); store.put(summary(f.hash, { status: "running" }), ev(f.hash, seq++)); } });
    store.put(summary("aaaa0001", { status: "running" }), ev("aaaa0001", 0));
    store.put(summary("aaaa0002", { status: "running" }), ev("aaaa0002", 0));
    be.failAll = true;
    await store.flush();
    await new Promise((r) => setTimeout(r, 200));
    await store.flush();
    assert.deepEqual(failures.map((f) => f.hash).sort(), ["aaaa0001", "aaaa0002"], "each session reported once");
    assert.ok(be.calls.append <= 4, `the write and its note's write, per session: ${be.calls.append} appends`);

    // Still failing, the run's own next event is not reported again.
    store.put(summary("aaaa0001", { status: "running" }), ev("aaaa0001", seq++));
    await store.flush();
    assert.equal(failures.length, 2);

    // A write that succeeds re-arms the report for that session only.
    be.failAll = false;
    store.put(summary("aaaa0001", { status: "running" }), ev("aaaa0001", seq++));
    await store.flush();
    be.failAll = true;
    store.put(summary("aaaa0001", { status: "running" }), ev("aaaa0001", seq++));
    store.put(summary("aaaa0002", { status: "running" }), ev("aaaa0002", seq++));
    await store.flush();
    await new Promise((r) => setTimeout(r, 50));
    await store.flush();
    assert.equal(failures.filter((f) => f.hash === "aaaa0001").length, 2, "reported again after its success");
    assert.equal(failures.filter((f) => f.hash === "aaaa0002").length, 1, "the other session, never written since, is not");
});

test("a chat history round-trips: messages from `history`, everything else from `runmeta`", T, async () => {
    const be = backend();
    const store = new SessionStore(be, { flushMs: 60_000 });
    const session = { hash: "aaaa0001", messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }], model: "m1", save: true };
    store.put(summary("aaaa0001"), ev("aaaa0001", 0));
    store.putHistory("aaaa0001", { kind: "chat", session });
    await store.flush();
    assert.deepEqual(be._meta.get("aaaa0001"), { kind: "chat", session: { hash: "aaaa0001", model: "m1", save: true } }, "no messages in runmeta");
    assert.deepEqual(be._history.get("aaaa0001"), session.messages);
    assert.deepEqual(await store.history("aaaa0001"), { kind: "chat", session });
    const again = new SessionStore(be, { flushMs: 60_000 });
    await again.open();
    assert.deepEqual(await again.history("aaaa0001"), { kind: "chat", session }, "and after a restart");
});

test("an archive move is handed the session's history as its third argument", T, async () => {
    const be = backend();
    let now = 10 * DAY;
    const got = [];
    const store = new SessionStore(be, { flushMs: 5, now: () => now, retainMs: () => 5 * DAY, archive: { enabled: () => true, move: async (row, events, history) => { got.push([row.hash, events.length, history]); } } });
    store.put(summary("aaaa0001", { lastTs: 1 * DAY }), ev("aaaa0001", 0, { ts: 1 * DAY }));
    store.putHistory("aaaa0001", agentH([msg(0), msg(1)]));
    store.put(summary("aaaa0002", { lastTs: 1 * DAY }), ev("aaaa0002", 0, { ts: 1 * DAY }));
    await store.flush();
    await store.sweep();
    assert.deepEqual(got.sort((a, b) => a[0].localeCompare(b[0])), [["aaaa0001", 1, agentH([msg(0), msg(1)])], ["aaaa0002", 1, null]]);
});
