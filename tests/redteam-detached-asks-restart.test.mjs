// redteam-detached-asks-restart.test.mjs — the restart side of the detached-task ask surface at main c8d0bc98: a
// stored ask already settled allowed is never re-settled or reverted by a fresh worker (docs/spec/ASYNC_CALLS.md,
// "After a worker eviction"). Against the built bundle (tests/helpers.js loadBackground) with a seeded IndexedDB: the
// saved session as an evicted worker left it.
// The sweep rows (a stored pending ask settled on restart, R12, R14, R15, the taskEnd mapping and the row-less Approve)
// come with part 2; they fail at c8d0bc98 because the sweep is absent there.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { loadBackground } = require("./helpers");
const { IDBFactory } = require("fake-indexeddb");
const { indexedDbBackend } = await import("../src/session/session-store.ts");

const T = { timeout: 20000 };
const PAGE = { url: "chrome-extension://test/chat.html" };
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "" };
const ASK_ID = "a0123456789abcdef01234567";
const NOW = 1_000_000;
const KEY = (hash) => `ml_tasks:${hash}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ev = (hash, kind, over = {}) => ({ kind, id: hash, ts: 1, save: false, session: { hash, turn: 0 }, ...over });
const start = (hash) => ev(hash, "agent", { task: "work on it", model: "m", maxSteps: 5, config: null });
/** A pending task ask as the worker stores it: the card's fields with `task` and `expiresAt`. */
const taskAsk = (hash, state) => ev(hash, "agent-task-ask", {
    ts: 2,
    ask: { id: ASK_ID, kind: "fetch", facts: { url: "https://api.example/" }, state, raisedAt: NOW, expiresAt: NOW + 300_000,
        task: { id: "t000001", step: 4, localStep: 4, detachedAt: NOW - 500 }, ...(state === "pending" ? {} : { answeredAt: NOW + 10 }) },
});
/** A running task row in the stored v1 shape. */
const runningRow = (id, tool, ref, over = {}) => ({ v: 1, id, tool, startedMs: Date.now() - 5_000, leaseMs: 1, expectMs: null, status: "running", result: null, text: null, delivered: false, code: null, ref, step: 4, ...over });

/** A saved session in the store, as an evicted worker left it: the given events and a waiting summary. */
async function seedSession(idb, hash, events, over = {}) {
    const be = indexedDbBackend(idb);
    const now = Date.now();
    const summary = { id: { runtime: "local", hash }, kind: "agent", status: "waiting", createdTs: now, lastTs: now, pendingApprovals: 1, saved: true, ...over };
    await be.append({ hash, summary, lastTs: now, createdTs: now, bytes: 10, count: events.length }, 0, events);
}
/** Opens a page connected to the sessions index and waits for `hash` to be listed. */
async function openOn(bg, hash) {
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    let listed = false;
    for (let i = 0; i < 150 && !listed; i++) {
        await sleep(20);
        listed = port.messages.some((m) => m.type === "index" && JSON.stringify(m.update).includes(hash));
    }
    return { port, listed };
}
let subN = 0;
/** The events served for `hash` on one fresh subscription: the stored ones, then whatever the ring holds beyond. */
async function servedEvents(port, hash) {
    const sub = ++subN;
    port.send({ type: "events", sub, hash });
    const mine = () => port.messages.filter((m) => m.type === "stream" && m.sub === sub && m.message?.type === "event").map((m) => m.message.event);
    for (let i = 0; i < 20 && !mine().some((e) => !e.kind?.startsWith("session-")); i++) await sleep(20);
    await sleep(150);
    return mine();
}
const asksOf = (events, id = ASK_ID) => events.filter((e) => e.kind === "agent-task-ask" && e.ask?.id === id);

// --- a settled ask is never re-settled or reverted ---

test("a stored ask already settled allowed is never re-settled or reverted by a fresh worker", T, async () => {
    const idb = new IDBFactory();
    const hash = "rt000005";
    await seedSession(idb, hash, [start(hash), taskAsk(hash, "allowed")], { pendingApprovals: 0, status: "done" });
    const bg = loadBackground({ config, indexedDB: idb, session: { [KEY(hash)]: [runningRow("t000001", "sh", { kind: "sh" })] } });
    const { port, listed } = await openOn(bg, hash);
    assert.equal(listed, true, "positive control: listed");
    await sleep(600);
    const events = await servedEvents(port, hash);
    const mine = asksOf(events);
    assert.equal(mine.length, 1, "exactly the one stored event, no second settle");
    assert.deepEqual([mine[0].ask.state, mine[0].ask.taskEnd], ["allowed", undefined], "the settled ask is as it was");
});
