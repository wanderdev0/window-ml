// redteam-send-dedupe-cap-inflight.test.mjs — the dedupe table's per-principal count bound must never evict an entry
// that has no result yet: an in-flight entry is the only record that a send is being performed. With
// MAX_KEYS_PER_PRINCIPAL entries all in flight for one principal, the next keyed command from that principal is
// refused `unavailable` (a code MAY_HAVE_RUN reads as did-not-run), `next` is not called and nothing is stored; each
// of the in-flight entries fills in its result on completion, and a repeat of the first key after completion is
// answered its first result. Coordinator ruling, 2026-12-19: the count bound drops the oldest FINISHED answer only.
//
// Red on 80f039ed1: the 65th command evicts key 1's in-flight entry, runs its own `next`, and when key 1 finishes its
// fill-in finds nothing (`src/session/send-dedupe.ts`, "evicted meanwhile: nothing to fill in"), so a repeat of key 1
// runs the send a second time inside the window.
import test from "node:test";
import assert from "node:assert/strict";
import { createSendDedupe, MAX_KEYS_PER_PRINCIPAL, MAY_HAVE_RUN } from "../src/session/send-dedupe.ts";

/** A store over one in-memory value, as `chrome.storage.session` would hold it (structured clone on each side). */
function memStore() {
    let v;
    return {
        get: async () => (v === undefined ? undefined : structuredClone(v)),
        set: async (t) => { v = structuredClone(t); },
        peek: () => v,
    };
}
const HUB_A = { via: "hub", principal: "aa".repeat(32) };
const HUB_B = { via: "hub", principal: "bb".repeat(32) };
const send = (key, hash = "h1", text = "hello") => ({ type: "session.send", session: { runtime: "rt", hash }, text, idempotencyKey: key });
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
/** Wait (bounded) for a predicate, so a queued table write is never raced. */
const until = async (what, fn, ms = 3000) => {
    const end = Date.now() + ms;
    for (;;) {
        if (fn()) return;
        if (Date.now() > end) assert.fail(`waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 5));
    }
};

test("64 keys in flight: the 65th is refused unavailable and runs nothing, all 64 fill in, and the first key's repeat is answered", async () => {
    const store = memStore();
    const run = createSendDedupe(store);
    const gates = Array.from({ length: MAX_KEYS_PER_PRINCIPAL }, () => deferred());
    let ran = 0;
    const first = gates.map((g, i) => run(send(`k${i}`), HUB_A, async () => { ran++; await g.promise; return { ok: true, data: { run: i } }; }));
    await until("all 64 in-flight commands to reach their handler and the table", () => ran === MAX_KEYS_PER_PRINCIPAL && store.peek()?.[HUB_A.principal]?.length === MAX_KEYS_PER_PRINCIPAL);
    assert.equal(ran, MAX_KEYS_PER_PRINCIPAL, "positive control: all 64 in-flight commands reached their handler");
    assert.equal(store.peek()[HUB_A.principal].length, MAX_KEYS_PER_PRINCIPAL, "positive control: the table holds all 64");

    let ran65 = 0;
    const r65 = await run(send("k64"), HUB_A, async () => { ran65++; return { ok: true, data: { run: 64 } }; });
    assert.equal(ran65, 0, "the 65th key's handler never runs while all 64 entries are in flight");
    assert.equal(r65.ok, false, JSON.stringify(r65));
    assert.equal(r65.error.code, "unavailable");
    assert.equal(MAY_HAVE_RUN.unavailable, false, "the refusal reads as did-not-run, so its retry may run");
    const table = store.peek()[HUB_A.principal];
    assert.equal(table.length, MAX_KEYS_PER_PRINCIPAL, "the table still holds exactly the cap");
    assert.deepEqual(table.map((e) => e.key).sort(), gates.map((_, i) => `k${i}`).sort(), "the 65th stored nothing and evicted nobody");

    for (const g of gates) g.resolve();
    await Promise.all(first);
    await until("every in-flight entry to fill in its result", () => store.peek()[HUB_A.principal].every((e) => e.result !== undefined));
    const filled = store.peek()[HUB_A.principal];
    assert.equal(filled.length, MAX_KEYS_PER_PRINCIPAL);
    for (let i = 0; i < MAX_KEYS_PER_PRINCIPAL; i++) {
        const e = filled.find((x) => x.key === `k${i}`);
        assert.deepEqual(e?.result, { ok: true, data: { run: i } }, `k${i} filled in its result on completion`);
    }
    let again = 0;
    const r = await run(send("k0"), HUB_A, async () => { again++; return { ok: true, data: { run: 999 } }; });
    assert.equal(again, 0, "a repeat of the first key runs nothing");
    assert.deepEqual(r, { ok: true, data: { run: 0 } }, "and is answered its first result");
    assert.equal(ran + ran65 + again, MAX_KEYS_PER_PRINCIPAL, "the handler ran once per key in total");
});

test("a full principal leaves another principal unaffected: B's keyed send runs and is stored while A holds all 64 in flight", async () => {
    const store = memStore();
    const run = createSendDedupe(store);
    const gates = Array.from({ length: MAX_KEYS_PER_PRINCIPAL }, () => deferred());
    const first = gates.map((g, i) => run(send(`a${i}`), HUB_A, async () => { await g.promise; return { ok: true, data: { run: i } }; }));
    await until("A's table to hold all 64 in-flight entries", () => store.peek()?.[HUB_A.principal]?.length === MAX_KEYS_PER_PRINCIPAL);
    let ranB = 0;
    const rB = await run(send("b1"), HUB_B, async () => { ranB++; return { ok: true, data: { who: "B" } }; });
    assert.equal(ranB, 1, "B's command runs while A is full");
    assert.deepEqual(rB, { ok: true, data: { who: "B" } });
    assert.equal(store.peek()[HUB_B.principal].length, 1);
    assert.equal(store.peek()[HUB_A.principal].length, MAX_KEYS_PER_PRINCIPAL);
    let again = 0;
    const rB2 = await run(send("b1"), HUB_B, async () => { again++; return { ok: true, data: { who: "again" } }; });
    assert.equal(again, 0, "B's repeat is answered its first result");
    assert.deepEqual(rB2, { ok: true, data: { who: "B" } });
    for (const g of gates) g.resolve();
    await Promise.all(first);
});

test("positive control: 63 entries in flight and one finished, the 65th evicts the finished entry and runs", async () => {
    const store = memStore();
    const run = createSendDedupe(store);
    const done = await run(send("done"), HUB_A, async () => ({ ok: true, data: { run: "done" } }));
    assert.equal(done.ok, true, "positive control: one finished entry in the table");
    assert.equal(store.peek()[HUB_A.principal].length, 1);
    const gates = Array.from({ length: MAX_KEYS_PER_PRINCIPAL - 1 }, () => deferred());
    const first = gates.map((g, i) => run(send(`f${i}`), HUB_A, async () => { await g.promise; return { ok: true, data: { run: i } }; }));
    await until("the table to be at the cap", () => store.peek()?.[HUB_A.principal]?.length === MAX_KEYS_PER_PRINCIPAL);
    assert.equal(store.peek()[HUB_A.principal].length, MAX_KEYS_PER_PRINCIPAL, "positive control: the table is at the cap");
    let ran65 = 0;
    const r65 = await run(send("new"), HUB_A, async () => { ran65++; return { ok: true, data: { run: 65 } }; });
    assert.equal(ran65, 1, "with a finished entry to evict, the next key runs");
    assert.deepEqual(r65, { ok: true, data: { run: 65 } });
    const table = store.peek()[HUB_A.principal];
    assert.equal(table.length, MAX_KEYS_PER_PRINCIPAL);
    assert.ok(!table.some((e) => e.key === "done"), "the finished entry was the one evicted");
    assert.ok(table.some((e) => e.key === "new" && e.result), "the new entry is stored with its result");
    for (const g of gates) g.resolve();
    await Promise.all(first);
});
