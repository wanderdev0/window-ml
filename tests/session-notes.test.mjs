// session-notes.test.mjs — the worker's one-line notes about a session (`agent-note`) in the session index: who may
// write one, what it changes (nothing but the transcript), and what it never does (make a session, name a site).
import test from "node:test";
import assert from "node:assert/strict";
import { SessionIndex } from "../src/session/session-index.ts";
import { SessionServer } from "../src/session/session-server.ts";

const H = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
const WORKER = { trusted: true, tabId: 7 };
const base = (kind, over = {}) => ({ kind, id: H, ts: 1000, save: false, session: { hash: H, turn: 0 }, ...over });
const note = (over = {}) => base("agent-note", { ts: 5000, text: "Not saved: 2 events.", ...over });

/** An index with a clock the test moves and one run in it. */
function world() {
    const clock = { now: 1000 };
    const index = new SessionIndex({ runtime: "local", spawn: "w1", now: () => clock.now });
    assert.equal(index.ingest(base("agent", { task: "look" }), WORKER).accepted, true);
    return { index, clock, notes: () => index.heldEvents(H).events.filter((e) => e.kind === "agent-note") };
}

// --- who may write one ---

test("the worker's note enters the session's events, from a source that hosts nothing too", () => {
    const { index, notes } = world();
    assert.equal(index.ingest(note(), { trusted: true, hosts: false }).accepted, true);
    assert.deepEqual(notes().map((e) => e.text), ["Not saved: 2 events."]);
});

test("a page's note is refused, from the tab that owns the session too", () => {
    const { index, notes } = world();
    assert.deepEqual(index.ingest(note(), { trusted: false, tabId: 7 }), { accepted: false, reason: "invalid" });
    assert.equal(notes().length, 0);
});

test("a note with no text is refused from the worker as well", () => {
    const { index, notes } = world();
    for (const bad of [{ text: undefined }, { text: "" }, { text: "  " }, { text: 4 }, { text: { a: 1 } }]) {
        assert.deepEqual(index.ingest(note(bad), WORKER), { accepted: false, reason: "invalid" }, JSON.stringify(bad));
    }
    assert.equal(notes().length, 0);
});

test("a note keeps its line and loses the site it names, in what a client is sent too", () => {
    const { index, notes } = world();
    const given = note({ site: "https://a.example" });
    const out = index.ingest(given, WORKER);
    assert.equal(out.accepted, true);
    assert.equal("site" in out.event, false);
    assert.deepEqual(notes().map((e) => [e.text, "site" in e]), [["Not saved: 2 events.", false]]);
    assert.equal(given.site, "https://a.example", "the writer's own copy is untouched");
});

// --- what it changes ---

test("a note never makes a session", () => {
    const index = new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1000 });
    assert.deepEqual(index.ingest(note(), WORKER), { accepted: false, reason: "invalid" });
    assert.equal(index.get(H) ?? null, null);
});

test("a note moves nothing on the row: not the status of a finished run, not its last activity", () => {
    const { index, clock } = world();
    index.ingest(base("agent-result", { ts: 2000, result: "done", steps: 1 }), WORKER);
    const before = structuredClone(index.get(H));
    clock.now = 900_000;
    const out = index.ingest(note(), WORKER);
    assert.equal(out.accepted, true);
    assert.equal(out.summary, null, "no client is sent the row again for it");
    assert.deepEqual(index.get(H), before);
});

test("a note replayed is written once; the same words at another time are another note", () => {
    const { index, notes } = world();
    index.ingest(note(), WORKER);
    assert.deepEqual(index.ingest(note(), WORKER), { accepted: false, reason: "duplicate" });
    assert.equal(index.ingest(note({ ts: 6000 }), WORKER).accepted, true);
    assert.equal(notes().length, 2);
});

test("a client that subscribes, and one that catches up, are both given the note in its place", () => {
    const { index } = world();
    const first = index.backfill(H);
    const at = first.at(-1);
    index.ingest(note(), WORKER);
    index.ingest(base("agent-result", { ts: 6000, result: "done", steps: 1 }), WORKER);
    const kinds = (msgs) => msgs.filter((m) => m.type === "event").map((m) => m.event.kind);
    assert.deepEqual(kinds(index.backfill(H)), ["agent", "agent-note", "agent-result"]);
    assert.deepEqual(kinds(index.backfill(H, { epoch: at.epoch, cursor: at.cursor })), ["agent-note", "agent-result"]);
});

test("the session server passes each event through `event` as it is sent, to a sink and to a page, and keeps its own copy", () => {
    const { index } = world();
    const server = new SessionServer(index, { runtime: () => ({ id: "local" }), command: async () => ({ ok: true, data: {} }), event: (e) => (e.kind === "agent-note" ? { ...e, text: "masked" } : e) });
    const sunk = [], posted = [];
    let listen;
    server.watch({ index() {}, stream: (_hash, m) => sunk.push(m) });
    server.attach({ postMessage: (m) => posted.push(m), onMessage: { addListener: (f) => { listen = f; } }, onDisconnect: { addListener() {} }, disconnect() {} });
    listen({ type: "events", sub: 1, hash: H });
    server.ingest(note(), WORKER);
    listen({ type: "events", sub: 2, hash: H });
    const said = (msgs) => msgs.filter((m) => m.type === "event" && m.event.kind === "agent-note").map((m) => m.event.text);
    assert.deepEqual(said(sunk), ["masked"], "the sink");
    assert.deepEqual(said(posted.filter((m) => m.type === "stream").map((m) => m.message)), ["masked", "masked"], "live, and in a new subscription");
    assert.equal(index.heldEvents(H).events.at(-1).text, "Not saved: 2 events.", "the index holds it as written");
});
