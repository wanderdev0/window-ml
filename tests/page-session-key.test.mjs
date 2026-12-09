// page-session-key.test.mjs — a page's session hash is filed under its origin's key: the key's shape, the mapping of a
// page's event, which hash a tab is handed back, and the order a tab's events are indexed in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pageSessionKey, pageSessionKeyCached, mapPageEvent, PAGE_KEY_PREFIX } from "../src/session/page-session-key.ts";
import { pageHashFor, inTabOrder, afterTabEvents } from "../src/sw/page-session-map.ts";
import { HASH_RE, shortHash } from "../src/contract/contract-run.ts";
import { SessionIndex } from "../src/session/session-index.ts";

const A = "https://a.example";
const B = "https://b.example";

// --- the key ---

test("a page's key is pg_ and 43 base64url characters, inside HASH_RE, and never a worker-made id", async () => {
    for (const hash of ["a", "0".repeat(64), "ABC_def-1", shortHash()]) {
        const key = await pageSessionKey(A, hash);
        assert.match(key, /^pg_[A-Za-z0-9_-]{43}$/);
        assert.ok(HASH_RE.test(key), key);
    }
    for (let i = 0; i < 50; i++) assert.ok(!shortHash().startsWith(PAGE_KEY_PREFIX), "shortHash mints lowercase hex, never a _");
});

test("the same hash on two origins is two keys; the same origin and hash is one key, cached or not", async () => {
    const h = "deadbeef";
    assert.notEqual(await pageSessionKey(A, h), await pageSessionKey(B, h));
    assert.equal(await pageSessionKey(A, h), await pageSessionKey(A, h));
    assert.equal(await pageSessionKeyCached(A, h), await pageSessionKey(A, h));
    // The separator is a newline, which no origin holds: an origin and a hash cannot be re-split into another pair.
    assert.notEqual(await pageSessionKey("https://a.example", "bc"), await pageSessionKey("https://a.exampleb", "c"));
});

test("the tests' CommonJS pageKey (helpers.js) is the worker's pageSessionKey", async () => {
    const { pageKey } = createRequire(import.meta.url)("./helpers");
    for (const [o, h] of [[A, "c1"], [B, "0".repeat(64)], ["https://x.example:8443", "ABC_def-1"]]) assert.equal(pageKey(o, h), await pageSessionKey(o, h));
});

test("the e2e harness's pageSessionKeyOf, which the chat-page specs find a page's row by, is the worker's pageSessionKey", async () => {
    const { pageSessionKeyOf } = await import("./e2e/harness.mjs");
    for (const [o, h] of [[A, "c1"], ["http://127.0.0.1:41234", "0123456789abcdef0123456789abcdef"], ["https://x.example:8443", "ABC_def-1"]]) assert.equal(pageSessionKeyOf(o, h), await pageSessionKey(o, h));
});

// --- a page's event ---

test("a page's event is filed under its origin's key: session.hash, an id naming the session, and forkOf", async () => {
    const ev = { kind: "chat", id: "c1", ts: 1, session: { hash: "c1", forkOf: "p1", turn: 0 }, other: "kept" };
    const { event, rawHash } = await mapPageEvent(ev, A);
    assert.equal(rawHash, "c1");
    assert.equal(event.session.hash, await pageSessionKey(A, "c1"));
    assert.equal(event.id, await pageSessionKey(A, "c1"));
    assert.equal(event.session.forkOf, await pageSessionKey(A, "p1"), "a fork's parent is looked up in the same origin's namespace");
    assert.equal(event.other, "kept");
    assert.equal(event.session.turn, 0);
    assert.equal(ev.session.hash, "c1", "the caller's event, relayed to the panel as the page sent it, is not changed");
    const step = await mapPageEvent({ kind: "chat-stream", id: "msg-7", session: { hash: "c1" } }, A);
    assert.equal(step.event.id, "msg-7", "an id that is not the session is the event's own");
});

test("an event naming no well-formed hash is returned as it is, for the index to refuse", async () => {
    for (const ev of [null, {}, { session: {} }, { session: { hash: 7 } }, { session: { hash: "" } }, { session: { hash: "x".repeat(65) } }, { session: { hash: "folder:abc" } }]) {
        const out = await mapPageEvent(ev, A);
        assert.equal(out.event, ev);
        assert.equal(out.rawHash, undefined);
    }
});

// --- which hash a tab is handed ---

test("pageHashFor names a session to a tab only on the origin that made it, and fails closed", async () => {
    const key = await pageSessionKey(A, "c1");
    const rows = new Map([
        [key, { origin: A, rawHash: "c1" }],
        ["run1", { origin: A }],                              // a worker-hosted run a page on A built
        ["mine", {}],                                         // the person's session, or a row older than the field
        ["pg_noraw", { origin: A }],                          // a key whose row lost its raw hash: named as nothing
    ]);
    const rowOf = (h) => rows.get(h);
    assert.equal(await pageHashFor(A, key, rowOf), "c1", "the page's own name for its own session");
    assert.equal(await pageHashFor(B, key, rowOf), undefined, "another origin's tab is handed nothing");
    assert.equal(await pageHashFor(A, "run1", rowOf), "run1");
    assert.equal(await pageHashFor(B, "run1", rowOf), undefined);
    assert.equal(await pageHashFor(A, "mine", rowOf), undefined, "a row with no origin is never named");
    assert.equal(await pageHashFor(A, "pg_noraw", rowOf), undefined);
    assert.equal(await pageHashFor(A, "c1", rowOf), "c1", "the raw hash, when the tab's origin has a session under it");
    assert.equal(await pageHashFor(B, "c1", rowOf), undefined);
    assert.equal(await pageHashFor(A, "nobody", rowOf), undefined);
    assert.equal(await pageHashFor(undefined, key, rowOf), undefined, "a tab with no web origin is handed nothing");
});

test("pageHashFor reads the builder record when the index holds no row (an unsaved chat after an eviction), on its origin only", async () => {
    const key = await pageSessionKey(A, "c9");
    const none = () => undefined;
    const builderOf = async (h) => (h === key ? { origin: A, rawHash: "c9" } : undefined);
    assert.equal(await pageHashFor(A, key, none, builderOf), "c9");
    assert.equal(await pageHashFor(A, "c9", none, builderOf), "c9", "the raw hash, named by the tab's own panel");
    assert.equal(await pageHashFor(B, key, none, builderOf), undefined);
    assert.equal(await pageHashFor(B, "c9", none, builderOf), undefined);
    assert.equal(await pageHashFor(A, key, none, async () => ({ origin: A })), undefined, "a record with no raw hash names nothing");
});

// --- a tab's order ---

test("a tab's events are indexed in the order it sent them, and one that throws ends only itself", async () => {
    const seen = [];
    const slow = (n, ms) => () => new Promise((r) => setTimeout(() => { seen.push(n); r(); }, ms));
    inTabOrder(7, slow(1, 20));
    inTabOrder(7, () => { throw new Error("one event's failure"); });
    inTabOrder(7, slow(2, 1));
    await inTabOrder(7, () => { seen.push(3); });
    assert.deepEqual(seen, [1, 2, 3]);
});

test("what ends a tab's sessions waits for the events it sent before, and runs at once when none are pending", async () => {
    const seen = [];
    inTabOrder(11, () => new Promise((r) => setTimeout(() => { seen.push("start mapped"); r(); }, 10)));
    afterTabEvents(11, () => seen.push("tab gone"));
    assert.deepEqual(seen, [], "the tab's start is still being mapped, so its end waits");
    await inTabOrder(11, () => {});
    assert.deepEqual(seen, ["start mapped", "tab gone"]);
    afterTabEvents(12, () => seen.push("idle tab gone"));
    assert.equal(seen.at(-1), "idle tab gone", "nothing pending: synchronous, as before the namespace");
});

// --- the index ---

test("one raw id from two origins is two rows, each with its origin and the page's own hash, and neither can write the other", async () => {
    const idx = new SessionIndex({ runtime: "local" });
    for (const [origin, tabId] of [[A, 1], [B, 2]]) {
        const { event, rawHash } = await mapPageEvent({ kind: "chat", id: "same", ts: 1, session: { hash: "same", turn: 0 } }, origin);
        assert.equal(idx.ingest(event, { tabId, trusted: false, origin, rawHash }).accepted, true, origin);
    }
    const ka = await pageSessionKey(A, "same"), kb = await pageSessionKey(B, "same");
    assert.equal(idx.get(ka).origin, A);
    assert.equal(idx.get(ka).rawHash, "same");
    assert.equal(idx.get(kb).origin, B);
    assert.equal(idx.get("same"), null, "nothing is filed under the raw id");
});

test("one tab that navigated from A to B files its next session under B's key, not into A's row", async () => {
    const idx = new SessionIndex({ runtime: "local" });
    const first = await mapPageEvent({ kind: "chat", id: "nav1", ts: 1, session: { hash: "nav1", turn: 0 } }, A);
    idx.ingest(first.event, { tabId: 5, trusted: false, origin: A, rawHash: "nav1" });
    const after = await mapPageEvent({ kind: "chat", id: "nav1", ts: 2, session: { hash: "nav1", turn: 0 } }, B);
    assert.equal(idx.ingest(after.event, { tabId: 5, trusted: false, origin: B, rawHash: "nav1" }).accepted, true);
    assert.equal(idx.get(await pageSessionKey(A, "nav1")).origin, A, "A's row is A's still");
    assert.equal(idx.get(await pageSessionKey(B, "nav1")).origin, B);
});

test("a row's origin and raw hash survive a worker restart (the index's restore keeps them)", async () => {
    const idx = new SessionIndex({ runtime: "local" });
    const key = await pageSessionKey(A, "kept1");
    const now = Date.now();
    idx.restore([{ summary: { id: { runtime: "local", hash: key }, kind: "chat", status: "done", createdTs: now, lastTs: now, pendingApprovals: 0, saved: true, origin: A, rawHash: "kept1" }, count: 0 }]);
    assert.equal(idx.get(key).origin, A);
    assert.equal(idx.get(key).rawHash, "kept1");
});
