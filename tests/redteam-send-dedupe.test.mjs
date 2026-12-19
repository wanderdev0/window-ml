// redteam-send-dedupe.test.mjs — RED TEAM rows for the runtime's idempotency-key dedupe table
// (src/session/send-dedupe.ts and its wiring in src/sw/sw-sessions.ts; docs/spec/DRAFTS.md G6 item 5). Each row pins a
// hostile or fault shape the builder's own tests/send-dedupe.test.mjs does not reach: repeats carrying different
// content, forged keys, prototype-named keys, per-principal caps and stale tables, worker-eviction survival and the
// decided cut-off answer, stored-entry content (no message text, images, files or markers), no leak to run-log, export,
// model-read state or hub messages, and the sender principal taken from the seal and never the command body.
//
// D10b (the cap evicting an in-flight entry) is its own red row in tests/redteam-send-dedupe-cap-inflight.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import "./stub-css.mjs";   // export.ts imports a bundled .css — stub it before the export import below
import {
    createSendDedupe, DEDUPED_TYPES, DEDUPE_MS, MAX_KEYS_PER_PRINCIPAL, MAX_KEY_CHARS, LOCAL_PRINCIPAL,
    FIRST_TRY_CUT_OFF, MAY_HAVE_RUN,
} from "../src/session/send-dedupe.ts";
import { RunLog, RUN_LOG_KEY } from "../src/log/run-log.ts";
import { currentLogRecords } from "../src/agent/current-context.ts";
import { classify } from "../src/backup/backup-inventory.ts";
import { SessionIndex } from "../src/session/session-index.ts";
import { createCommandHandler, THIS_BROWSER } from "../src/session/session-commands.ts";
import { COMMAND_SCOPE, SESSION_CONTRACT_VERSION } from "../src/session/session-host.ts";
import { HUB, LIVE, device, hex, poll, startHub } from "./fixtures/hub-harness.mjs";

const { generateIdentity, SCOPE } = await import("../src/hub/keys.ts");
const { HubClient } = await import("../src/hub/client.ts");
const { Kind, Role } = await import("../src/hub/wire.ts");
const { HubRuntime } = await import("../src/hub/runtime/hub-runtime.ts");
const { DeviceRegistry } = await import("../src/hub/runtime/hub-devices.ts");
const { sealCommand } = await import("../src/hub/seal.ts");

// --- fixtures and helpers ---

const HUB_A = { via: "hub", principal: "aa".repeat(32) };
const HUB_B = { via: "hub", principal: "bb".repeat(32) };
const HUB_C = { via: "hub", principal: "cc".repeat(32) };
const LOCAL = { via: "this browser" };

const ok = (data) => ({ ok: true, data });
const err = (code, message = code) => ({ ok: false, error: { code, message } });
const send = (key, over = {}) => ({
    type: "session.send", session: { runtime: "rt", hash: "h1" }, text: "hello",
    ...(key !== undefined ? { idempotencyKey: key } : {}), ...over,
});
const chatStart = (key, over = {}) => ({ type: "chat.start", runtime: "rt", text: "hi", ...(key !== undefined ? { idempotencyKey: key } : {}), ...over });
const agentStart = (key, over = {}) => ({
    type: "agent.start", runtime: "rt", task: "t", target: { kind: "tab", tabId: 7 },
    ...(key !== undefined ? { idempotencyKey: key } : {}), ...over,
});

/** A store over one in-memory value, as `chrome.storage.session` would hold it (structured clone on each side). */
function memStore(initial) {
    let v = initial === undefined ? undefined : structuredClone(initial);
    return {
        get: async () => (v === undefined ? undefined : structuredClone(v)),
        set: async (t) => { v = structuredClone(t); },
        peek: () => v,
    };
}

/** The allowed shape of the table a store is handed: principal -> array of entries with only the documented keys. */
function checkTableShape(t, where = "table") {
    assert.ok(t && typeof t === "object" && !Array.isArray(t), `${where}: an object by principal`);
    for (const [p, list] of Object.entries(t)) {
        assert.ok(Array.isArray(list), `${where}[${p}]: an array`);
        for (const e of list) {
            assert.ok(e && typeof e === "object" && !Array.isArray(e), `${where}[${p}]: entry is an object`);
            const keys = Object.keys(e).sort();
            const allowed = ["at", "key", "result", "session", "type"];
            assert.ok(keys.every((k) => allowed.includes(k)), `${where}[${p}]: unexpected entry keys ${keys.join(",")}`);
            assert.equal(typeof e.key, "string");
            assert.equal(typeof e.type, "string");
            assert.equal(typeof e.at, "number");
            if ("session" in e) assert.equal(typeof e.session, "string");
            if ("result" in e) assert.ok(e.result && typeof e.result === "object");
        }
    }
}

/** A store whose every property access and call is recorded, to prove nothing but `get`/`set` is touched. */
function spyStore(initial) {
    let v = initial === undefined ? undefined : structuredClone(initial);
    const ops = [];
    const target = {
        get: async () => { ops.push(["get"]); return v === undefined ? undefined : structuredClone(v); },
        set: async (t) => { ops.push(["set", structuredClone(t)]); v = structuredClone(t); },
    };
    const touched = new Set();
    const store = new Proxy(target, {
        get(t, p, r) { if (typeof p === "string") touched.add(p); return Reflect.get(t, p, r); },
        set(t, p, val, r) { touched.add(`set:${String(p)}`); return Reflect.set(t, p, val, r); },
        has(t, p) { touched.add(`has:${String(p)}`); return Reflect.has(t, p); },
        ownKeys(t) { touched.add("ownKeys"); return Reflect.ownKeys(t); },
        getOwnPropertyDescriptor(t, p) { touched.add(`gopd:${String(p)}`); return Reflect.getOwnPropertyDescriptor(t, p); },
    });
    return { store, ops, touched, peek: () => v };
}

const deferred = () => { let resolve, reject; const promise = new Promise((r, j) => { resolve = r; reject = j; }); return { promise, resolve, reject }; };
const settle = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
const until = async (what, fn, ms = 3000) => {
    const end = Date.now() + ms;
    for (;;) {
        if (fn()) return;
        if (Date.now() > end) assert.fail(`waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 5));
    }
};
const sameBytes = (a, b) => !!a && !!b && a.length === b.length && Array.from(a).every((x, i) => x === b[i]);
const bytesOf = (obj) => new TextEncoder().encode(JSON.stringify(obj));

// =====================================================================================================================
// D1 — session.send repeat: same key answered the first result whatever the second body carries
// =====================================================================================================================

test("D1 session.send repeat under the same key carrying different text, images and files is answered the first result, not delivered again", async () => {
    const store = memStore();
    const run = createSendDedupe(store);
    const delivered = [];
    const next = async (c) => { delivered.push(c); return ok({ mode: "turn", seq: delivered.length }); };

    const first = { type: "session.send", session: { runtime: "rt", hash: "h1" }, text: "first message", idempotencyKey: "D1-KEY" };
    const r1 = await run(first, HUB_A, () => next(first));
    assert.deepEqual(r1, ok({ mode: "turn", seq: 1 }));
    assert.equal(delivered.length, 1);

    const second = {
        type: "session.send", session: { runtime: "rt", hash: "h1" }, text: "DIFFERENT second message",
        images: ["data:image/png;base64,QUJD"], files: [{ name: "other.txt", type: "text/plain", text: "other bytes" }],
        elementContext: { selector: "#other" }, idempotencyKey: "D1-KEY",
    };
    const r2 = await run(second, HUB_A, () => next(second));
    assert.deepEqual(r2, r1, "the repeat is answered the first result");
    assert.equal(delivered.length, 1, "the handler is not called for the repeat");
    assert.ok(!delivered.some((c) => c.text === second.text), "the second message is not delivered");

    // Positive control: a new key delivers.
    const third = send("D1-KEY-2", { text: "third message" });
    const r3 = await run(third, HUB_A, () => next(third));
    assert.deepEqual(r3, ok({ mode: "turn", seq: 2 }));
    assert.equal(delivered.length, 2, "a new key runs as a new command");
});

test("D1 production wrapper shape: a keyed local send (THIS_BROWSER default) repeats once; another principal's same key is a new command", async () => {
    const store = memStore();
    const dedupe = createSendDedupe(store);
    let hCalls = 0;
    const h = async (c) => { hCalls++; return ok({ n: hCalls, text: c.text }); };
    // The shape sw-sessions.ts uses: dedupe(command, from = THIS_BROWSER, () => handler(command, from)).
    const run = (command, from = THIS_BROWSER) => dedupe(command, from, () => h(command));

    const c1 = send("LOCAL-K", { text: "local first" });
    const a = await run(c1);
    const b = await run({ ...c1, text: "local second" });
    assert.deepEqual(a, ok({ n: 1, text: "local first" }));
    assert.deepEqual(b, a, "local repeat answered the first result");
    assert.equal(hCalls, 1);
    assert.ok(store.peek()[LOCAL_PRINCIPAL]?.some((e) => e.key === "LOCAL-K"), "the local sender is keyed as LOCAL_PRINCIPAL");

    const hub = await run({ ...c1, text: "hub first" }, HUB_A);
    assert.equal(hub.data.n, 2, "the hub device's same key is a new command");
    assert.equal(hCalls, 2);
});

// =====================================================================================================================
// D2 — chat.start and agent.start: one start per (principal, key); a repeat carrying another task/target gets the first
// =====================================================================================================================

test("D2 chat.start and agent.start: a repeat with a different task/target is answered the first result, creates no second session, and does not overwrite the entry", async () => {
    for (const [label, mk, overA, overB] of [
        ["chat.start", chatStart, { text: "first chat" }, { text: "second chat", images: ["data:image/png;base64,QUJD"] }],
        ["agent.start", agentStart, { task: "first task", target: { kind: "tab", tabId: 7 } }, { task: "second task", target: { kind: "blank", url: "https://other.example/" } }],
    ]) {
        assert.ok(DEDUPED_TYPES.has(label), `${label} is a deduped type`);
        const store = memStore();
        const run = createSendDedupe(store);
        const created = [];
        const next = async (c) => { created.push(c); return ok({ session: { runtime: "rt", hash: `sess-${created.length}` } }); };

        const c1 = mk("D2-KEY", overA);
        const r1 = await run(c1, HUB_A, () => next(c1));
        assert.deepEqual(r1, ok({ session: { runtime: "rt", hash: "sess-1" } }), label);
        const c2 = mk("D2-KEY", overB);
        const r2 = await run(c2, HUB_A, () => next(c2));
        assert.deepEqual(r2, r1, `${label}: the repeat is answered the first result (same session id)`);
        assert.equal(created.length, 1, `${label}: no second session is created`);
        assert.deepEqual(created[0], c1, `${label}: the first task/target was the one created`);

        const entry = store.peek()[HUB_A.principal].find((e) => e.key === "D2-KEY");
        assert.deepEqual(entry.result, r1, `${label}: the entry is not overwritten by the repeat`);
        const r3 = await run(mk("D2-KEY", overB), HUB_A, () => next(c2));
        assert.deepEqual(r3, r1, `${label}: a later repeat still answers the first result`);
        assert.equal(created.length, 1, `${label}: and creates nothing`);
    }
});

// =====================================================================================================================
// D3 — in-flight repeat, remembered error, throw
// =====================================================================================================================

test("D3 in-flight repeat waits and gets the same result; a different key on the same session runs concurrently", async () => {
    const store = memStore();
    const run = createSendDedupe(store);
    const gate = deferred();
    let ranK = 0, ranOther = 0;
    const first = run(send("D3-K"), HUB_A, async () => { ranK++; await gate.promise; return ok({ n: 1 }); });
    await until("the first command to be in flight", () => store.peek()?.[HUB_A.principal]?.some((e) => e.key === "D3-K" && e.result === undefined));
    const repeat = run(send("D3-K", { text: "repeat while in flight" }), HUB_A, async () => { ranK++; return ok({ n: 99 }); });
    await settle();
    assert.equal(ranK, 1, "the repeat did not call its handler while the first is pending");

    // Positive control: a different key on the same session runs without waiting for the first.
    const other = await run(send("D3-OTHER"), HUB_A, async () => { ranOther++; return ok({ n: 2 }); });
    assert.deepEqual(other, ok({ n: 2 }));
    assert.equal(ranOther, 1, "a different key ran concurrently");

    gate.resolve();
    const [a, b] = await Promise.all([first, repeat]);
    assert.deepEqual(a, ok({ n: 1 }));
    assert.deepEqual(b, a, "the in-flight repeat gets the same result");
    assert.equal(ranK, 1, "the handler ran once for the key");
});

test("D3 a remembered may-have-run error is replayed to the repeat with next run once", async () => {
    const store = memStore();
    const run = createSendDedupe(store);
    let calls = 0;
    const aborted = err("aborted", "cut off mid-send");
    const r1 = await run(send("D3-ERR"), HUB_A, async () => { calls++; return aborted; });
    assert.deepEqual(r1, aborted);
    assert.equal(MAY_HAVE_RUN.aborted, true, "aborted is classed may-have-run");
    const r2 = await run(send("D3-ERR", { text: "again" }), HUB_A, async () => { calls++; return ok({ n: 1 }); });
    assert.deepEqual(r2, aborted, "the repeat gets the remembered error");
    assert.equal(calls, 1, "next ran once");
    const entry = store.peek()[HUB_A.principal].find((e) => e.key === "D3-ERR");
    assert.deepEqual(entry.result, aborted, "the error is what the entry remembers");
});

test("D3 when next throws: both the first and the in-flight repeat reject with that throw, the entry is forgotten, and a retry runs once", async () => {
    const store = memStore();
    const run = createSendDedupe(store);
    const gate = deferred();
    let calls = 0;
    const boom = new Error("handler blew up");
    const first = run(send("D3-THROW"), HUB_A, async () => { calls++; await gate.promise; throw boom; });
    await until("the entry to be in flight", () => store.peek()?.[HUB_A.principal]?.some((e) => e.key === "D3-THROW"));
    const repeat = run(send("D3-THROW"), HUB_A, async () => { calls++; return ok({ n: 99 }); });
    await settle();
    gate.resolve();
    await assert.rejects(first, (e) => e === boom);
    await assert.rejects(repeat, (e) => e === boom, "the repeat rejects with the same throw");
    assert.equal(calls, 1, "the repeat ran no handler of its own");
    const table = store.peek();
    assert.ok(!(table?.[HUB_A.principal] ?? []).some((e) => e.key === "D3-THROW"), "the entry is forgotten");
    assert.equal(table?.[HUB_A.principal], undefined, "the empty principal is dropped with it");

    let retryCalls = 0;
    const r = await run(send("D3-THROW"), HUB_A, async () => { retryCalls++; return ok({ retried: true }); });
    assert.deepEqual(r, ok({ retried: true }), "a later retry with the same key runs");
    assert.equal(retryCalls, 1);
    let again = 0;
    const r2 = await run(send("D3-THROW"), HUB_A, async () => { again++; return ok({ retried: false }); });
    assert.deepEqual(r2, ok({ retried: true }), "and its result is what later repeats get");
    assert.equal(again, 0);
});

// =====================================================================================================================
// D4 — no content dedupe
// =====================================================================================================================

test("D4 no content dedupe: a different key with byte-identical content runs as a new command; a keyless command runs every time and never matches a keyed entry", async () => {
    const store = memStore();
    const run = createSendDedupe(store);
    let calls = 0;
    const next = async () => { calls++; return ok({ n: calls }); };
    const body = {
        session: { runtime: "rt", hash: "h1" }, text: "identical text",
        images: ["data:image/png;base64,QUJD"], files: [{ name: "a.txt", type: "text/plain", text: "identical bytes" }],
    };
    const r1 = await run({ type: "session.send", ...body, idempotencyKey: "D4-A" }, HUB_A, () => next(body));
    const r2 = await run({ type: "session.send", ...body, idempotencyKey: "D4-B" }, HUB_A, () => next(body));
    assert.deepEqual(r1, ok({ n: 1 }));
    assert.deepEqual(r2, ok({ n: 2 }), "a different key with identical content is a new command");
    assert.equal(calls, 2);

    const keyless1 = await run({ type: "session.send", ...body }, HUB_A, () => next(body));
    const keyless2 = await run({ type: "session.send", ...body }, HUB_A, () => next(body));
    assert.deepEqual(keyless1, ok({ n: 3 }), "keyed then identical keyless send runs");
    assert.deepEqual(keyless2, ok({ n: 4 }), "a keyless send runs every time");
    assert.equal(calls, 4);
    const table = store.peek()[HUB_A.principal];
    assert.deepEqual(table.map((e) => e.key).sort(), ["D4-A", "D4-B"], "nothing is stored for a keyless command");
});

// =====================================================================================================================
// D5 — the window bound: at least ten minutes, two edge behaviours, stale/future sweep, cut-off aging
// =====================================================================================================================

test("D5 window: DEDUPE_MS is at least ten minutes; a repeat at at+DEDUPE_MS-1 is answered the first result, at at+DEDUPE_MS the key runs again", async () => {
    assert.ok(DEDUPE_MS >= 10 * 60_000, `DEDUPE_MS=${DEDUPE_MS} is at least ten minutes`);
    const store = memStore();
    let t = 1_000_000;
    const run = createSendDedupe(store, () => t);
    let calls = 0;
    const next = async () => { calls++; return ok({ n: calls }); };
    const at = t;
    const r1 = await run(send("D5-K"), HUB_A, next);
    assert.deepEqual(r1, ok({ n: 1 }));
    assert.equal(store.peek()[HUB_A.principal][0].at, at);

    t = at + DEDUPE_MS - 1;
    const r2 = await run(send("D5-K", { text: "one ms before" }), HUB_A, next);
    assert.deepEqual(r2, ok({ n: 1 }), "still answered the first result just inside the window");
    assert.equal(calls, 1, "next not run just inside the window");

    t = at + DEDUPE_MS;
    const r3 = await run(send("D5-K", { text: "at the edge" }), HUB_A, async () => { calls++; return ok({ n: 2 }); });
    assert.deepEqual(r3, ok({ n: 2 }), "at at+DEDUPE_MS the key runs again and the expired first result is not replayed");
    assert.equal(calls, 2);
    assert.equal(store.peek()[HUB_A.principal][0].at, at + DEDUPE_MS, "the entry is re-stamped by the new run");
});

test("D5 restored stale entry is swept on the next write, a future-stamped entry is dropped, and a cut-off entry ages out on its original at", async () => {
    // Restored table: A has an entry at T0; the clock is at T0+DEDUPE_MS and a fresh principal writes.
    const T0 = 5_000_000;
    const stale = { [HUB_A.principal]: [{ key: "D5-OLD", type: "session.send", session: "h1", at: T0, result: ok({ n: 1 }) }] };
    const s1 = memStore(stale);
    const run1 = createSendDedupe(s1, () => T0 + DEDUPE_MS);
    await run1(send("D5-FRESH"), HUB_B, async () => ok({ who: "B" }));
    assert.equal(s1.peek()[HUB_A.principal], undefined, "the stale principal is swept on the next write");

    // Future-stamped entry: dropped, and the same key runs again rather than replaying it.
    const now = 6_000_000;
    const future = { [HUB_A.principal]: [{ key: "D5-FUT", type: "session.send", session: "h1", at: now + 60_000, result: ok({ n: "future" }) }] };
    const s2 = memStore(future);
    const run2 = createSendDedupe(s2, () => now);
    let calls = 0;
    const r = await run2(send("D5-FUT"), HUB_A, async () => { calls++; return ok({ n: "real" }); });
    assert.deepEqual(r, ok({ n: "real" }), "a future-stamped entry is not replayed for its key");
    assert.equal(calls, 1);
    const entry = s2.peek()[HUB_A.principal].find((e) => e.key === "D5-FUT");
    assert.equal(entry.at, now, "the fresh entry replaces the future-stamped one");

    // Cut-off (in-flight-without-result) entry ages out on its ORIGINAL at: aborted before it, runs again at it.
    const cut = { [HUB_A.principal]: [{ key: "D5-CUT", type: "session.send", session: "h1", at: T0 }] };
    const s3 = memStore(cut);
    let t = T0 + DEDUPE_MS - 1;
    const run3 = createSendDedupe(s3, () => t);
    let cutCalls = 0;
    const a = await run3(send("D5-CUT"), HUB_A, async () => { cutCalls++; return ok({ n: 1 }); });
    assert.deepEqual(a, err("aborted", FIRST_TRY_CUT_OFF), "still the cut-off answer one ms before expiry");
    assert.equal(cutCalls, 0);
    assert.equal(s3.peek()[HUB_A.principal][0].at, T0, "the cut-off entry keeps its original at");
    t = T0 + DEDUPE_MS;
    const b = await run3(send("D5-CUT"), HUB_A, async () => { cutCalls++; return ok({ n: 2 }); });
    assert.deepEqual(b, ok({ n: 2 }), "at at+DEDUPE_MS the cut-off entry has aged out and the key runs again");
    assert.equal(cutCalls, 1);
});

// =====================================================================================================================
// D6 — different principals never share or wait on each other's entries
// =====================================================================================================================

test("D6 different principals: hub B and this browser with A's key are new commands with their own results; no-principal hub is never deduped", async () => {
    const store = memStore();
    const run = createSendDedupe(store);
    let calls = 0;
    const next = async (from) => { calls++; return ok({ n: calls, who: from.principal ?? from.via }); };

    const rA = await run(send("D6-K"), HUB_A, () => next(HUB_A));
    const rB = await run(send("D6-K"), HUB_B, () => next(HUB_B));
    const rL = await run(send("D6-K"), LOCAL, () => next({ via: LOCAL_PRINCIPAL }));
    assert.deepEqual(rA, ok({ n: 1, who: HUB_A.principal }));
    assert.deepEqual(rB, ok({ n: 2, who: HUB_B.principal }), "B never gets A's result");
    assert.deepEqual(rL, ok({ n: 3, who: LOCAL_PRINCIPAL }), "this browser is its own principal");
    assert.deepEqual(Object.keys(store.peek()).sort(), [HUB_A.principal, HUB_B.principal, LOCAL_PRINCIPAL].sort(), "three separate entries");

    // No principal at all: `{ via: "hub" }` or an empty principal is not deduped and stores nothing.
    for (const from of [{ via: "hub" }, { via: "hub", principal: "" }]) {
        const before = calls;
        const x = await run(send("D6-NOPRINC"), from, () => next(from));
        const y = await run(send("D6-NOPRINC", { text: "again" }), from, () => next(from));
        assert.deepEqual([x.data.n, y.data.n], [before + 1, before + 2], JSON.stringify(from));
        assert.equal(calls, before + 2, "a command with no principal runs every time");
        for (const list of Object.values(store.peek() ?? {})) {
            assert.ok(!list.some((e) => e.key === "D6-NOPRINC"), "a command with no principal stores nothing");
        }
    }
});

test("D6 while A's key is in flight, B's same-key command resolves immediately without waiting on A", async () => {
    const store = memStore();
    const run = createSendDedupe(store);
    const gate = deferred();
    let calls = 0;
    const a = run(send("D6-INFLIGHT"), HUB_A, async () => { calls++; await gate.promise; return ok({ who: "A" }); });
    await until("A in flight", () => store.peek()?.[HUB_A.principal]?.some((e) => e.key === "D6-INFLIGHT"));
    const b = await run(send("D6-INFLIGHT"), HUB_B, async () => { calls++; return ok({ who: "B" }); });
    assert.deepEqual(b, ok({ who: "B" }), "B resolves while A is still pending");
    assert.equal(calls, 2);
    gate.resolve();
    assert.deepEqual(await a, ok({ who: "A" }));
    assert.deepEqual(store.peek()[HUB_A.principal][0].result, ok({ who: "A" }));
    assert.deepEqual(store.peek()[HUB_B.principal][0].result, ok({ who: "B" }));
});

// =====================================================================================================================
// D7 — the session hash is part of the slot; the entry binds the hash string only
// =====================================================================================================================

test("D7 different session hash is a new command; the slot binds the hash string only (runtime is fixed per browser)", async () => {
    // The runtime is fixed per browser (one local runtime per worker), so `sessionOf` reads `command.session?.hash`
    // and does not put `runtime` in the slot; the same-hash-different-runtime probe below states that binding as is.
    const store = memStore();
    const run = createSendDedupe(store);
    const delivered = [];
    const next = async (c) => { delivered.push(c); return ok({ to: c.session.hash, n: delivered.length }); };

    const r1 = await run(send("D7-K", { session: { runtime: "rt", hash: "h1" } }), HUB_A, () => next(send("D7-K", { session: { runtime: "rt", hash: "h1" } })));
    assert.deepEqual(r1, ok({ to: "h1", n: 1 }));
    const r2 = await run(send("D7-K", { session: { runtime: "rt", hash: "h2" } }), HUB_A, () => next(send("D7-K", { session: { runtime: "rt", hash: "h2" } })));
    assert.deepEqual(r2, ok({ to: "h2", n: 2 }), "same key into h2 runs and delivers to h2");
    assert.equal(delivered.length, 2);

    const r1again = await run(send("D7-K", { session: { runtime: "rt", hash: "h1" } }), HUB_A, () => next(send("D7-K", { session: { runtime: "rt", hash: "h1" } })));
    assert.deepEqual(r1again, r1, "h1's own repeat is still answered its first result");
    assert.equal(delivered.length, 2);

    const otherRuntime = await run(send("D7-K", { session: { runtime: "other-rt", hash: "h1" } }), HUB_A, () => next(send("D7-K")));
    assert.deepEqual(otherRuntime, r1, "stated binding: the slot is the hash string only, so same hash different runtime is the same slot");
    assert.equal(delivered.length, 2);
});

// =====================================================================================================================
// D8 — the command type is part of the slot; a non-deduped type neither answers nor overwrites
// =====================================================================================================================

test("D8 same key across session.send, chat.start and agent.start are three entries; a non-deduped type with the key runs every time and leaves them alone", async () => {
    const store = memStore();
    const run = createSendDedupe(store);
    let calls = 0;
    const next = async (c) => { calls++; return ok({ type: c.type, n: calls }); };

    const s = send("D8-K");
    const c = chatStart("D8-K");
    const a = agentStart("D8-K");
    const rs = await run(s, HUB_A, () => next(s));
    const rc = await run(c, HUB_A, () => next(c));
    const ra = await run(a, HUB_A, () => next(a));
    assert.deepEqual(rs, ok({ type: "session.send", n: 1 }));
    assert.deepEqual(rc, ok({ type: "chat.start", n: 2 }));
    assert.deepEqual(ra, ok({ type: "agent.start", n: 3 }));
    assert.equal(calls, 3);
    assert.equal(store.peek()[HUB_A.principal].length, 3, "three entries under one key across the three types");

    let expectedCalls = 3;
    for (const type of ["session.resume", "session.cancel"]) {
        const cmd = { type, session: { runtime: "rt", hash: "h1" }, target: { kind: "detached" }, idempotencyKey: "D8-K" };
        const x = await run(cmd, HUB_A, () => next(cmd));
        expectedCalls++;
        const y = await run(cmd, HUB_A, () => next(cmd));
        expectedCalls++;
        assert.equal(x.ok, true);
        assert.equal(y.ok, true);
        assert.equal(calls, expectedCalls, `${type} runs every time`);
        assert.deepEqual(store.peek()[HUB_A.principal].length, 3, `${type} stores no entry`);
        assert.deepEqual(store.peek()[HUB_A.principal].find((e) => e.type === "session.send").result, rs, "and does not overwrite the send entry");
    }
    let again = 0;
    const r = await run(s, HUB_A, async () => { again++; return ok({ n: 99 }); });
    assert.deepEqual(r, rs, "the send entry still dedupes");
    assert.equal(again, 0);
});

// =====================================================================================================================
// D9 — malformed, over-long and prototype-named keys
// =====================================================================================================================

test("D9 malformed keys run every time and store nothing; exactly MAX_KEY_CHARS is a key", async () => {
    const store = memStore();
    const run = createSendDedupe(store);
    let calls = 0;
    const next = async () => { calls++; return ok({ n: calls }); };
    const forged = [123, null, true, {}, { toString: () => "D9-K" }, ["D9-K"], [], "", "x".repeat(MAX_KEY_CHARS + 1)];
    for (const key of forged) {
        const before = calls;
        const x = await run(send(key), HUB_A, next);
        const y = await run(send(key), HUB_A, next);
        assert.equal(x.ok, true, `no throw for ${JSON.stringify(key)}`);
        assert.deepEqual([x.data.n, y.data.n], [before + 1, before + 2], `runs every time for key ${JSON.stringify(key)}`);
        assert.equal(calls, before + 2);
    }
    assert.equal(store.peek(), undefined, "nothing stored for any malformed key");

    const maxKey = "m".repeat(MAX_KEY_CHARS);
    const r1 = await run(send(maxKey), HUB_A, next);
    const r2 = await run(send(maxKey), HUB_A, next);
    assert.deepEqual(r2, r1, "exactly MAX_KEY_CHARS is a key and repeats dedupe");
    assert.equal(calls, forged.length * 2 + 1, "the repeat under the max-length key did not run");
    assert.deepEqual(store.peek()[HUB_A.principal].map((e) => e.key), [maxKey]);
});

test("D9 prototype-named string keys and whitespace/control keys are ordinary distinct keys, survive structuredClone, and never alias", async () => {
    const store = memStore();
    const run = createSendDedupe(store);
    let calls = 0;
    const next = async (c) => { calls++; return ok({ key: c.idempotencyKey, n: calls }); };
    const keys = ["__proto__", "constructor", "toString", "valueOf", "k\n", "k", " k"];
    const first = {};
    for (const k of keys) first[k] = await run(send(k), HUB_A, () => next(send(k)));
    assert.equal(new Set(keys.map((k) => first[k].data.key)).size, keys.length, "each key stored under itself");
    assert.equal(calls, keys.length, "each distinct key ran once");
    for (const k of keys) {
        const repeat = await run(send(k, { text: "repeat" }), HUB_A, async () => { calls++; return ok({ key: k, n: -1 }); });
        assert.deepEqual(repeat, first[k], `${JSON.stringify(k)} repeats to its own result`);
    }
    assert.equal(calls, keys.length, "no repeat ran");
    const table = store.peek()[HUB_A.principal];
    assert.equal(table.length, keys.length, "no key aliased another");
    assert.equal(Object.getPrototypeOf(table[0]), Object.prototype, "entries are ordinary objects");

    // Survives a structuredClone round-trip of the table (as chrome.storage.session does on read).
    const clone = structuredClone(store.peek());
    const run2 = createSendDedupe(memStore(clone));
    for (const k of keys) {
        const repeat = await run2(send(k), HUB_A, async () => { calls++; return ok({ key: k, n: -1 }); });
        assert.deepEqual(repeat, first[k], `${JSON.stringify(k)} repeats to its own result after a structuredClone round-trip`);
    }
    assert.equal(calls, keys.length, "no repeat ran after the round-trip");
});

// =====================================================================================================================
// D10 — per-principal cap: only A's own oldest finished entries go; B is untouched (in-flight included)
// =====================================================================================================================

test("D10 a flood by A evicts only A's own oldest finished entries; B's finished and in-flight entries stay answered", async () => {
    const store = memStore();
    const run = createSendDedupe(store);
    let calls = 0;
    let n = 0;
    const next = async () => { calls++; return ok({ n: ++n }); };

    const rB = await run(send("B-DONE"), HUB_B, next);
    const gateB = deferred();
    let bFlightCalls = 0;
    const bFlight = run(send("B-FLIGHT"), HUB_B, async () => { bFlightCalls++; await gateB.promise; return ok({ flight: true }); });
    await until("B in flight", () => store.peek()?.[HUB_B.principal]?.some((e) => e.key === "B-FLIGHT"));

    const firstA = {};
    for (let i = 0; i < MAX_KEYS_PER_PRINCIPAL + 3; i++) {
        const k = `A-${i}`;
        firstA[k] = await run(send(k), HUB_A, next);
    }
    const table = store.peek();
    assert.equal(table[HUB_A.principal].length, MAX_KEYS_PER_PRINCIPAL, "A holds exactly the cap after the flood");
    assert.ok(!table[HUB_A.principal].some((e) => e.key === "A-0"), "A's oldest finished entries are the ones evicted");
    assert.ok(table[HUB_B.principal].some((e) => e.key === "B-DONE"), "B's finished entry is not evicted by A's flood");
    assert.ok(table[HUB_B.principal].some((e) => e.key === "B-FLIGHT" && e.result === undefined), "B's in-flight entry is untouched");

    let again = 0;
    const bDone2 = await run(send("B-DONE"), HUB_B, async () => { again++; return ok({ n: -1 }); });
    assert.deepEqual(bDone2, rB, "B's finished entry still answers its repeat");
    const bFlightRepeat = run(send("B-FLIGHT"), HUB_B, async () => { again++; return ok({ n: -1 }); });
    await settle();
    assert.equal(again, 0, "B's repeat did not run");
    gateB.resolve();
    assert.deepEqual(await bFlight, ok({ flight: true }));
    assert.deepEqual(await bFlightRepeat, ok({ flight: true }), "B's in-flight repeat waited for B's first result, never aborted");
    assert.equal(bFlightCalls, 1);
    assert.equal(again, 0, "no repeat of B ran its own handler");
});

// =====================================================================================================================
// D11 — bounded table: sweep, malformed entries, empty principals, in-flight at kept
// =====================================================================================================================

test("D11 bounded table: cap per principal, global sweep of stale principals on any write, empty principals and malformed entries dropped, in-flight at kept", async () => {
    const T0 = 9_000_000;
    let t = T0;
    const store = memStore();
    const run = createSendDedupe(store, () => t);
    let calls = 0;
    const next = async () => { calls++; return ok({ n: calls }); };

    for (let i = 0; i < MAX_KEYS_PER_PRINCIPAL + 5; i++) await run(send(`K-${i}`), HUB_A, next);
    const a = store.peek()[HUB_A.principal];
    assert.equal(a.length, MAX_KEYS_PER_PRINCIPAL, "at most the cap per principal");
    assert.ok(a.every((e) => typeof e.at === "number"), "every entry has a numeric at");

    // A table preloaded with stale principals, an empty principal, malformed entries, a non-array principal and an in-flight entry.
    const s2 = memStore({
        [HUB_A.principal]: [{ key: "IN-FLIGHT", type: "session.send", session: "h1", at: T0 }],
        [HUB_B.principal]: [{ key: "OLD-B", type: "session.send", session: "h1", at: T0 - DEDUPE_MS, result: ok({}) }],
        [HUB_C.principal]: [{ key: "OLD-C", type: "chat.start", at: T0 - DEDUPE_MS - 1000, result: ok({}) }],
        ["dd".repeat(32)]: [],
        ["ee".repeat(32)]: [null, { key: "bad-at", type: "session.send", at: "soon" }, { key: "no-at", type: "session.send" }],
        ["ff".repeat(32)]: "not-an-array",
    });
    let t2 = T0 + DEDUPE_MS - 1;
    const run2 = createSendDedupe(s2, () => t2);
    let n2 = 0;
    await run2(send("FRESH-1"), { via: "hub", principal: "12".repeat(32) }, async () => ok({ n: ++n2 }));
    const mid = s2.peek();
    assert.deepEqual(mid[HUB_A.principal]?.map((e) => [e.key, e.at]), [["IN-FLIGHT", T0]], "the in-flight entry survives one ms before expiry with its original at");
    assert.equal(mid[HUB_B.principal], undefined, "a stale principal is swept by another principal's write");
    assert.equal(mid[HUB_C.principal], undefined, "every stale principal is swept, not only the writer's");
    assert.equal(mid["dd".repeat(32)], undefined, "an empty principal is removed");
    assert.equal(mid["ee".repeat(32)], undefined, "malformed entries are dropped");
    assert.equal(mid["ff".repeat(32)], undefined, "a non-array principal is dropped");
    assert.deepEqual(Object.keys(mid).sort(), [HUB_A.principal, "12".repeat(32)].sort(), "only fresh live entries remain");

    // At T0+DEDUPE_MS a single write sweeps the in-flight entry too, and many stale principals at once.
    const many = {};
    for (let i = 0; i < 6; i++) many[String(i).repeat(64).slice(0, 64)] = [{ key: `X-${i}`, type: "session.send", at: T0, result: ok({}) }];
    const s3 = memStore({ ...many, [HUB_A.principal]: [{ key: "IN-FLIGHT", type: "session.send", session: "h1", at: T0 }] });
    const run3 = createSendDedupe(s3, () => T0 + DEDUPE_MS);
    await run3(send("FRESH-2"), { via: "hub", principal: "34".repeat(32) }, async () => ok({ n: 1 }));
    assert.deepEqual(Object.keys(s3.peek()), ["34".repeat(32)], "one write by a fresh principal sweeps every stale principal and the aged in-flight entry");
});

// =====================================================================================================================
// D12 — worker-eviction survival, the decided cut-off answer, and the production pins read behaviourally
// =====================================================================================================================

test("D12 a completed entry survives a new dedupe over the same store; a reloaded in-flight entry answers aborted FIRST_TRY_CUT_OFF, keeps its at, never gains a result, and ages out", async () => {
    const store = memStore();
    const t0 = 2_000_000;
    const run = createSendDedupe(store, () => t0);
    let calls = 0;
    const r1 = await run(send("D12-DONE"), HUB_A, async () => { calls++; return ok({ n: 1 }); });
    assert.deepEqual(r1, ok({ n: 1 }));

    // New worker: a fresh createSendDedupe over the same store answers the repeat without running next.
    const run2 = createSendDedupe(store, () => t0 + 5000);
    let again = 0;
    const r2 = await run2(send("D12-DONE", { text: "after reload" }), HUB_A, async () => { again++; return ok({ n: 2 }); });
    assert.deepEqual(r2, r1, "the completed entry survives a worker eviction");
    assert.equal(again, 0);

    // Reloaded in-flight entry: no result, the live promise gone.
    const T0 = t0 + 10_000;
    const s2 = memStore({ [HUB_A.principal]: [{ key: "D12-CUT", type: "session.send", session: "h1", at: T0 }] });
    let t = T0 + 1000;
    const run3 = createSendDedupe(s2, () => t);
    let cutCalls = 0;
    const aborted = err("aborted", FIRST_TRY_CUT_OFF);
    for (const text of ["repeat one", "repeat two"]) {
        const r = await run3(send("D12-CUT", { text }), HUB_A, async () => { cutCalls++; return ok({ n: 1 }); });
        assert.deepEqual(r, aborted, "every repeat inside the window gets the cut-off answer");
    }
    assert.equal(cutCalls, 0, "next is never called for the cut-off entry");
    const entry = s2.peek()[HUB_A.principal][0];
    assert.equal(entry.at, T0, "the cut-off entry keeps its original at");
    assert.equal("result" in entry, false, "it never gains a result");

    // A new worker one ms before expiry still answers aborted; at at+DEDUPE_MS the entry is swept and the key runs.
    t = T0 + DEDUPE_MS - 1;
    const run4 = createSendDedupe(s2, () => t);
    assert.deepEqual(await run4(send("D12-CUT"), HUB_A, async () => { cutCalls++; return ok({ n: 2 }); }), aborted);
    assert.equal(cutCalls, 0);
    t = T0 + DEDUPE_MS;
    const run5 = createSendDedupe(s2, () => t);
    const fresh = await run5(send("D12-CUT"), HUB_A, async () => { cutCalls++; return ok({ n: 3 }); });
    assert.deepEqual(fresh, ok({ n: 3 }), "at at+DEDUPE_MS the cut-off entry is swept and the same key runs again");
    assert.equal(cutCalls, 1);
});

test("D12 production pins, behaviourally: the spy store sees only get/set with the table shape; the state registry declares commands.dedupe; the backup inventory classifies ml_send_dedupe", async () => {
    const spy = spyStore();
    const run = createSendDedupe(spy.store);
    let calls = 0;
    const next = async () => { calls++; return ok({ n: calls }); };
    await run(send("PIN-1"), HUB_A, next);
    await run(send("PIN-1"), HUB_A, next);
    await run(chatStart("PIN-2"), HUB_A, next);
    await run(agentStart("PIN-3"), LOCAL, next);
    assert.deepEqual([...spy.touched].sort(), ["get", "set"], "the dedupe touches only get and set on its store");
    assert.ok(spy.ops.every(([op]) => op === "get" || op === "set"), "only get/set calls");
    const sets = spy.ops.filter(([op]) => op === "set");
    assert.ok(sets.length > 0, "positive control: the table was written");
    for (const [, table] of sets) checkTableShape(table, "store.set argument");

    // The state registry entry, read through the registry's own API after the worker module that declares it loads.
    const registry = await loadWorkerState();
    const d = registry.declaredState().find((x) => x.id === "commands.dedupe");
    assert.ok(d, "commands.dedupe is declared");
    assert.equal(d.scope, "browser");
    assert.equal(d.realm, "worker");
    assert.equal(d.audience, "never");
    assert.deepEqual(d.lostOn, ["browser-restart"]);
    assert.equal(d.read, undefined, "no reader is declared for it");
    assert.match(d.describe, /never the message/i, "its description says the message is never kept");
    assert.ok(!registry.readableMembers("worker").some((m) => m.id === "commands.dedupe"), "audience never keeps it out of every readable member list");

    // The backup inventory's classification, read by calling it.
    const c = classify("session", "ml_send_dedupe");
    assert.ok(c, "the inventory classifies ml_send_dedupe under session storage");
    assert.equal(c.backup, "never", "never backed up");
    assert.equal(c.group, "run-state");
});

// =====================================================================================================================
// D13 — stored entry content: no message text, images, files, element context or task; exact key sets
// =====================================================================================================================

test("D13 stored entries carry no message content: no text, image bytes, file names/bytes, element context or task; exact entry keys", async () => {
    const store = memStore();
    const run = createSendDedupe(store);
    const MARK = {
        text: "MARK-TEXT-7f3a",
        image: "QUJD-TIMG-MARK-91b2",
        file: "MARK-FILE-4c5d.txt",
        fileText: "MARK-FILE-BYTES-2e6f",
        element: "MARK-ELEMENT-8a71",
        task: "MARK-TASK-0d9e",
    };
    const next = async () => ok({ n: 1 });
    await run(send("D13-SEND", {
        text: MARK.text, images: [`data:image/png;base64,${MARK.image}`],
        files: [{ name: MARK.file, type: "text/plain", text: MARK.fileText }],
        elementContext: { selector: `#${MARK.element}` },
    }), HUB_A, next);
    await run(agentStart("D13-AGENT", { task: MARK.task }), HUB_A, next);
    await run(send("D13-B", { text: "B's own message" }), HUB_B, next);

    const table = store.peek();
    const dump = JSON.stringify(table);
    for (const [what, marker] of Object.entries(MARK)) assert.ok(!dump.includes(marker), `no ${what} marker in the stored table`);
    assert.ok(!/"(text|images|files|elementContext|task)"/.test(dump), "no command field name in the stored table");
    assert.deepEqual(Object.keys(table).sort(), [HUB_A.principal, HUB_B.principal].sort(), "stored under the two principals only");

    const sendEntry = table[HUB_A.principal].find((e) => e.key === "D13-SEND");
    assert.deepEqual(Object.keys(sendEntry).sort(), ["at", "key", "result", "session", "type"], "session.send entry keys");
    const agentEntry = table[HUB_A.principal].find((e) => e.key === "D13-AGENT");
    assert.deepEqual(Object.keys(agentEntry).sort(), ["at", "key", "result", "type"], "agent.start entry keys (no session)");
    for (const e of [...table[HUB_A.principal], ...table[HUB_B.principal]]) {
        for (const bad of ["scopes", "from", "sender", "principal", "command", "idempotencyKey"]) assert.ok(!(bad in e), `entry has no ${bad}`);
    }
    assert.deepEqual(table[HUB_B.principal].map((e) => e.key), ["D13-B"], "another principal's entry never appears under this one's key");
    assert.ok(table[HUB_A.principal].every((e) => e.key !== "D13-B"), "A does not hold B's key");
});

// =====================================================================================================================
// D14 — no leak of the key or the cut-off answer into run-log, exports, model-read state, dep calls or hub messages
// =====================================================================================================================

test("D14 no leak: a keyed send through the real handler leaves the key and the cut-off answer out of run-log, session export, model-read state and every dep call; the spy store sees only the table", async () => {
    const KEY = "rt-key-MARK-5e1c9a";
    const steerCalls = [];
    const w = commandWorld({ steer: (hash, text, origin, asIs) => { steerCalls.push([hash, text, origin, asIs]); return true; } });
    w.index.ingest(start("aaaa0001"), { tabId: TAB, trusted: true });
    const store = memStore();
    const dedupe = createSendDedupe(store);
    const run = (c, from = THIS_BROWSER) => dedupe(c, from, () => w.run(c, from));

    const r1 = await run(send(KEY, { session: { runtime: "local", hash: "aaaa0001" }, text: "steer me", idempotencyKey: KEY }));
    assert.deepEqual(r1, ok({ mode: "steer" }));

    // The handler never forwards the key to any dependency (so no event, title, model call or page relay carries it).
    assert.ok(!JSON.stringify([w.calls, steerCalls]).includes(KEY), "no dep call carries the idempotency key");

    // Run-log: a pre-existing record is the only record; no dedupe record, and no key or cut-off text in the log.
    const area = {
        map: {},
        get: async (keys) => Object.fromEntries(keys.filter((k) => k in area.map).map((k) => [k, structuredClone(area.map[k])])),
        set: async (o) => { Object.assign(area.map, structuredClone(o)); },
    };
    const runLog = new RunLog(area);
    runLog.record("aaaa0001", { subsystem: "page", kind: "reloaded", reason: "discarded" });
    await runLog.flush();
    const before = (await runLog.forRun("aaaa0001")).length;
    assert.equal(before, 1, "positive control: the pre-existing record is in the run log");
    await run(send(KEY, { session: { runtime: "local", hash: "aaaa0001" }, text: "repeat" }), THIS_BROWSER);
    const records = await runLog.forRun("aaaa0001");
    assert.equal(records.length, before, "no run-log record is added by a keyed command or its repeat");
    assert.ok(!JSON.stringify(records).includes(KEY), "the key is in no run-log record");
    assert.ok(!JSON.stringify(records).includes(FIRST_TRY_CUT_OFF), "the cut-off answer is in no run-log record");
    assert.ok(area.map[RUN_LOG_KEY], "positive control: the run log actually writes");

    // Session export: a session built from what the handler delivered exports neither the key nor the cut-off text.
    const { serializeSession } = await import("../src/sidebar/export/export.ts");
    const { serializeSessionJson } = await import("../src/sidebar/export/export-json.ts");
    const deliveredTexts = steerCalls.map((c) => c[1]);
    const session = {
        hash: "aaaa0001", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 2, status: "ok",
        turns: [], task: "look at this", steps: [], answers: [],
        says: deliveredTexts.map((text) => ({ text, ts: 3, atStep: 0 })),
    };
    const { md } = serializeSession(session);
    const json = serializeSessionJson(session);
    for (const [name, out] of [["markdown", md], ["json", json]]) {
        assert.ok(out.includes("steer me"), `${name}: positive control, the delivered message is exported`);
        assert.ok(!out.includes(KEY), `${name}: the idempotency key is not in the export`);
        assert.ok(!out.includes(FIRST_TRY_CUT_OFF), `${name}: the cut-off answer is not in the export`);
        assert.ok(!out.includes("idempotencyKey"), `${name}: no idempotencyKey field in the export`);
    }

    // Model-read state: currentLogRecords over the run-log records carries no key or cut-off text.
    const modelView = currentLogRecords(records);
    assert.ok(!JSON.stringify(modelView).includes(KEY));
    assert.ok(!JSON.stringify(modelView).includes(FIRST_TRY_CUT_OFF));
    // The registry's readable members (what the model can read) exclude commands.dedupe (audience never).
    const registry = await loadWorkerState();
    assert.ok(!registry.readableMembers("worker").some((m) => m.id === "commands.dedupe"), "commands.dedupe is not a model-readable member");

    // Spy store: only get/set, and every set is the table shape.
    const spy = spyStore();
    const run2 = createSendDedupe(spy.store);
    await run2(send(KEY), HUB_A, async () => ok({ n: 1 }));
    assert.deepEqual([...spy.touched].sort(), ["get", "set"]);
    for (const [, table] of spy.ops.filter(([op]) => op === "set")) checkTableShape(table);
});

test("D14 no hub message published by the runtime carries the key or the cut-off answer: another device on the account sees none of it", { ...LIVE }, async () => {
    const KEY = "rt-hub-key-MARK-71ad";
    const w = await hubWorld(async (c) => ok({ mode: "steer", echo: false }));
    try {
        const admin = await w.client(w.admin);
        const tablet = await w.client(w.tablet);
        await poll("both devices seen", () => w.devices.list().length === 2);
        const tr = readerOf(tablet);
        const a = await w.ask(admin, SCOPE.drive, send(KEY, { session: { runtime: w.id, hash: "aaaa0001" }, text: "keyed over hub" }));
        assert.deepEqual(a.result, ok({ mode: "steer", echo: false }));
        const b = await w.ask(tablet, SCOPE.drive, send("PLAIN-KEY", { session: { runtime: w.id, hash: "aaaa0001" }, text: "another" }));
        assert.deepEqual(b.result, ok({ mode: "steer", echo: false }));
        await tr.settle(400);
        const seen = JSON.stringify(tr.history.map((e) => ({ kind: e.kind, body: e.kind === "result" ? new TextDecoder().decode(e.opened.body) : null })));
        assert.ok(!seen.includes(KEY), "the key is in no hub message delivered to another device");
        assert.ok(!seen.includes(FIRST_TRY_CUT_OFF), "the cut-off answer is in no hub message delivered to another device");
        assert.ok(seen.includes("steer"), "positive control: the other device received its own answer");
    } finally { await w.close(); }
});

// =====================================================================================================================
// D15 — the principal is the seal's sender, never the command body; a narrowed device is refused before the table
// =====================================================================================================================

test("D15 unit: a command body naming principal/from/sender/scopes changes no slot and never yields or suppresses another principal's entry", async () => {
    const store = memStore();
    const run = createSendDedupe(store);
    let calls = 0;
    const next = async (from, c) => { calls++; return ok({ who: from.principal ?? from.via, text: c.text, n: calls }); };

    const rA = await run(send("D15-K", { text: "A first" }), HUB_A, () => next(HUB_A, { text: "A first" }));
    assert.equal(rA.data.who, HUB_A.principal);
    const forged = {
        text: "B claims A", principal: HUB_A.principal, from: { principal: HUB_A.principal }, sender: HUB_A.principal,
        scopes: ["admin", "drive", "view"], senderId: HUB_A.principal,
    };
    const rB = await run(send("D15-K", forged), HUB_B, () => next(HUB_B, forged));
    assert.deepEqual(rB.data, { who: HUB_B.principal, text: "B claims A", n: 2 }, "B runs as B and never gets A's result");
    assert.equal(calls, 2);

    const rA2 = await run(send("D15-K", { text: "A repeat" }), HUB_A, () => next(HUB_A, { text: "A repeat" }));
    assert.deepEqual(rA2, rA, "A's entry is untouched by B's forged body");
    const rB2 = await run(send("D15-K", { text: "B repeat" }), HUB_B, () => next(HUB_B, { text: "B repeat" }));
    assert.deepEqual(rB2, rB, "B's repeat dedupes under B");
    assert.equal(calls, 2);

    // A body claiming the LOCAL principal from a hub sender does not suppress or alias the local entry.
    const rL = await run(send("D15-K", { text: "local first" }), LOCAL, () => next({ via: LOCAL_PRINCIPAL }, { text: "local first" }));
    assert.equal(rL.data.who, LOCAL_PRINCIPAL);
    const forgedLocal = { text: "hub claims local", principal: LOCAL_PRINCIPAL };
    const rH = await run(send("D15-K", forgedLocal), HUB_C, () => next(HUB_C, forgedLocal));
    assert.deepEqual(rH.data, { who: HUB_C.principal, text: "hub claims local", n: 4 });
    assert.deepEqual(await run(send("D15-K", { text: "local repeat" }), LOCAL, () => next({ via: LOCAL_PRINCIPAL }, { text: "local repeat" })), rL);
    assert.equal(calls, 4);
});

test("D15 real hub: from.principal is hex(opened.from); a body claiming another principal gets none of their entry; bytes sealed by another device are refused before the handler; a narrowed device is refused before the table", { ...LIVE }, async () => {
    const seen = [];
    const w = await hubWorld(async (c, from) => {
        seen.push({ from, text: c.text });
        return ok({ who: from.principal, text: c.text });
    });
    try {
        const admin = await w.client(w.admin);
        const tablet = await w.client(w.tablet);
        await poll("both devices seen", () => w.devices.list().length === 2);
        const A = hex(w.admin.principal);
        const B = hex(w.tablet.principal);

        // A completes key K.
        const a1 = await w.ask(admin, SCOPE.drive, send("D15-REAL", { session: { runtime: w.id, hash: "aaaa0001" }, text: "from A" }));
        assert.deepEqual(a1.result, ok({ who: A, text: "from A" }));
        assert.deepEqual(seen.at(-1).from.principal, A, "the runtime hands the handler hex(opened.from)");
        assert.equal(seen.filter((x) => x.from.principal === A).length, 1);

        // B sends the same key with a body claiming A's principal/from/scopes.
        const forged = send("D15-REAL", {
            session: { runtime: w.id, hash: "aaaa0001" }, text: "from B pretending", principal: A,
            from: { principal: A }, sender: A, scopes: ["admin", "drive", "view"],
        });
        const b1 = await w.ask(tablet, SCOPE.drive, forged);
        assert.deepEqual(b1.result, ok({ who: B, text: "from B pretending" }), "B runs under its own principal and gets its own result");
        assert.equal(seen.at(-1).from.via, "hub");
        assert.deepEqual([...seen.at(-1).from.scopes].sort(), [SCOPE.drive, SCOPE.view].sort(), "scopes are the tablet's own granted scopes, never the body's");
        assert.equal(seen.at(-1).from.principal, B);
        assert.equal(seen.filter((x) => x.from.principal === B).length, 1);
        assert.ok(!JSON.stringify(b1).includes(A), "B's answer names only B");

        // A's entry untouched: A's repeat gets A's first result; B's repeat gets B's.
        const a2 = await w.ask(admin, SCOPE.drive, send("D15-REAL", { session: { runtime: w.id, hash: "aaaa0001" }, text: "A repeat" }));
        assert.deepEqual(a2.result, a1.result, "A's repeat gets A's first result");
        const b2 = await w.ask(tablet, SCOPE.drive, send("D15-REAL", { session: { runtime: w.id, hash: "aaaa0001" }, text: "B repeat" }));
        assert.deepEqual(b2.result, b1.result, "B's repeat dedupes under B");
        assert.equal(seen.filter((x) => x.from.principal === A).length, 1, "A's handler ran once");
        assert.equal(seen.filter((x) => x.from.principal === B).length, 1, "B's handler ran once");

        // B sends bytes sealed by A (captured via sealCommand, sent with direct): refused before the handler.
        const before = seen.length;
        const sealedByA = await sealCommand(w.admin, w.to, SCOPE.drive, bytesOf(send("D15-SEALED-BY-A", { session: { runtime: w.id, hash: "aaaa0001" }, text: "forged seal" })), Date.now());
        tablet.direct(w.to.principal, Kind.KIND_COMMAND, sealedByA.sealed);
        const refused = await outcomeOf(tablet, sealedByA.nonce, 600);
        assert.equal(refused, null, "bytes sealed by another device get no answer");
        assert.equal(seen.length, before, "the handler is not reached for bytes sealed by another device");

        // Narrow B to view only, after B completed a keyed send: the allowlist refuses BEFORE the dedupe table.
        const b3 = await w.ask(tablet, SCOPE.drive, send("D15-NARROW", { session: { runtime: w.id, hash: "aaaa0001" }, text: "before narrow" }));
        assert.deepEqual(b3.result, ok({ who: B, text: "before narrow" }));
        const narrow = await w.ask(admin, SCOPE.admin, { type: "device.scopes", principal: B, scopes: [SCOPE.view] });
        assert.deepEqual(narrow.result, ok({ scopes: [SCOPE.view] }));
        const beforeNarrow = seen.length;
        const narrowed = await w.ask(tablet, SCOPE.drive, send("D15-NARROW", { session: { runtime: w.id, hash: "aaaa0001" }, text: "after narrow" }));
        assert.equal(narrowed.result?.ok, false, JSON.stringify(narrowed));
        assert.equal(narrowed.result.error.code, "forbidden");
        assert.match(narrowed.result.error.message, /no longer allowed `drive`/);
        assert.equal(seen.length, beforeNarrow, "the narrowed device is refused before the dedupe table and the handler");
        assert.equal(w.store.peek()[B].find((e) => e.key === "D15-NARROW").result.data.text, "before narrow", "the refused answer is not stored");
    } finally { await w.close(); }
});

// =====================================================================================================================
// D16 — the stored first result is the handler's small ok shape (drive the real handler); the cut-off answer is fixed
// =====================================================================================================================

test("D16 stored results are the handler's small ok shapes, with no text, images, files, markers or history; the cut-off answer is the fixed FIRST_TRY_CUT_OFF object", async () => {
    const MARK_TEXT = "D16-TEXT-MARK-31af";
    const MARK_FILE = "D16-FILE-9b2c.txt";
    const MARK_FILE_TEXT = "D16-FILE-BYTES-c40d";
    const MARK_TASK = "D16-TASK-77e1";
    const PIC = "data:image/png;base64," + Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 4, 0, 0, 0, 4, 8, 6, 0, 0, 0, 0, 0, 0, 0]).toString("base64");
    const FILE = { name: MARK_FILE, type: "text/plain", text: MARK_FILE_TEXT };

    const checkStored = (store, principal, key, expected, allowedDataKeys) => {
        const e = store.peek()[principal].find((x) => x.key === key);
        assert.ok(e, `entry stored for ${key}`);
        assert.deepEqual(e.result, expected, `${key}: the stored result is the handler's result`);
        assert.deepEqual(Object.keys(e.result).sort(), ["data", "ok"]);
        assert.deepEqual(Object.keys(e.result.data).sort(), allowedDataKeys);
        const dump = JSON.stringify(e.result);
        for (const m of [MARK_TEXT, MARK_FILE, MARK_FILE_TEXT, MARK_TASK, PIC.slice(22, 40), "steer me", "read the headline", "done"]) {
            assert.ok(!dump.includes(m), `${key}: stored result carries no ${JSON.stringify(m)}`);
        }
        for (const bad of ["text", "images", "files", "task", "messages", "history", "idempotencyKey"]) assert.ok(!(bad in e.result.data), `no ${bad} in result data`);
    };

    // session.send -> page "turn"
    {
        const w = commandWorld({ hostsChat: () => false, toPage: async () => "turn" });
        w.index.ingest(start("aaaa0003"), { tabId: TAB, trusted: false });
        const store = memStore();
        const dedupe = createSendDedupe(store);
        const c = send("D16-PAGE", { session: { runtime: "local", hash: "aaaa0003" }, text: MARK_TEXT, images: [PIC], files: [FILE] });
        const r = await dedupe(c, THIS_BROWSER, () => w.run(c, THIS_BROWSER));
        assert.deepEqual(r, ok({ mode: "turn" }));
        checkStored(store, LOCAL_PRINCIPAL, "D16-PAGE", ok({ mode: "turn" }), ["mode"]);
    }
    // session.send -> chat "turn" (worker-hosted chat)
    {
        const w = commandWorld({ hostsChat: () => true, sendChat: async () => "turn" });
        w.index.ingest(chatStartRow("c0ffee01"), { trusted: true });
        const store = memStore();
        const dedupe = createSendDedupe(store);
        const c = send("D16-CHAT", { session: { runtime: "local", hash: "c0ffee01" }, text: MARK_TEXT, files: [FILE] });
        const r = await dedupe(c, THIS_BROWSER, () => w.run(c, THIS_BROWSER));
        assert.deepEqual(r, ok({ mode: "turn" }));
        checkStored(store, LOCAL_PRINCIPAL, "D16-CHAT", ok({ mode: "turn" }), ["mode"]);
    }
    // session.send -> running agent "steer"
    {
        const w = commandWorld({ steer: () => true });
        w.index.ingest(start("aaaa0001"), { tabId: TAB, trusted: true });
        const store = memStore();
        const dedupe = createSendDedupe(store);
        const c = send("D16-STEER", { session: { runtime: "local", hash: "aaaa0001" }, text: MARK_TEXT });
        const r = await dedupe(c, THIS_BROWSER, () => w.run(c, THIS_BROWSER));
        assert.deepEqual(r, ok({ mode: "steer" }));
        checkStored(store, LOCAL_PRINCIPAL, "D16-STEER", ok({ mode: "steer" }), ["mode"]);
    }
    // chat.start -> the new session's id
    {
        const w = commandWorld({ startChat: async () => "beef0001" });
        const store = memStore();
        const dedupe = createSendDedupe(store);
        const c = chatStart("D16-CHATSTART", { runtime: "local", text: MARK_TEXT, images: [PIC], files: [FILE] });
        const r = await dedupe(c, THIS_BROWSER, () => w.run(c, THIS_BROWSER));
        assert.deepEqual(r, ok({ session: { runtime: "local", hash: "beef0001" } }));
        checkStored(store, LOCAL_PRINCIPAL, "D16-CHATSTART", ok({ session: { runtime: "local", hash: "beef0001" } }), ["session"]);
        const e = store.peek()[LOCAL_PRINCIPAL].find((x) => x.key === "D16-CHATSTART");
        assert.deepEqual(Object.keys(e.result.data.session).sort(), ["hash", "runtime"], "only runtime and hash in the session id");
    }
    // agent.start -> the new session's id
    {
        const w = commandWorld({ startAgent: async () => ({ outcome: "started", hash: "ab120001" }) });
        const store = memStore();
        const dedupe = createSendDedupe(store);
        const c = agentStart("D16-AGENTSTART", { runtime: "local", task: MARK_TASK, images: [PIC], files: [FILE], target: { kind: "tab", tabId: TAB } });
        const r = await dedupe(c, THIS_BROWSER, () => w.run(c, THIS_BROWSER));
        assert.deepEqual(r, ok({ session: { runtime: "local", hash: "ab120001" } }));
        checkStored(store, LOCAL_PRINCIPAL, "D16-AGENTSTART", ok({ session: { runtime: "local", hash: "ab120001" } }), ["session"]);
        const e = store.peek()[LOCAL_PRINCIPAL].find((x) => x.key === "D16-AGENTSTART");
        assert.deepEqual(Object.keys(e.result.data.session).sort(), ["hash", "runtime"]);
    }
    // Reloaded in-flight entry answered through the real handler world: the fixed FIRST_TRY_CUT_OFF object.
    {
        const w = commandWorld();
        w.index.ingest(start("aaaa0001"), { tabId: TAB, trusted: true });
        const at = 12_000_000;
        const store = memStore({ [LOCAL_PRINCIPAL]: [{ key: "D16-CUT", type: "session.send", session: "aaaa0001", at }] });
        const dedupe = createSendDedupe(store, () => at + 1000);
        const c = send("D16-CUT", { session: { runtime: "local", hash: "aaaa0001" }, text: MARK_TEXT, images: [PIC], files: [FILE] });
        const r = await dedupe(c, THIS_BROWSER, () => w.run(c, THIS_BROWSER));
        assert.deepEqual(r, { ok: false, error: { code: "aborted", message: FIRST_TRY_CUT_OFF } });
        assert.deepEqual(Object.keys(r).sort(), ["error", "ok"]);
        assert.deepEqual(Object.keys(r.error).sort(), ["code", "message"]);
        assert.ok(!JSON.stringify(r).includes(MARK_TEXT), "the cut-off answer carries no command field");
        assert.equal(w.calls.length, 0, "the handler was never called for the cut-off repeat");
        const e = store.peek()[LOCAL_PRINCIPAL][0];
        assert.equal("result" in e, false, "the stored entry never gains a result");
        assert.equal(e.at, at);
    }
});

// =====================================================================================================================
// shared fixtures for the real handler and the real hub
// =====================================================================================================================

const TAB = 7;
const ev = (hash, kind, over = {}) => ({ kind, id: hash, ts: 1, save: false, session: { hash, turn: 0 }, ...over });
const start = (hash) => ev(hash, "agent", { task: "t", model: "m", maxSteps: 3, config: null });
const chatStartRow = (hash) => ({
    kind: "chat", id: `${hash}-1`, ts: 1, save: true, session: { hash, turn: 1 }, streaming: false,
    config: { system: null, model: null, think: null, schema: false, toolIds: null, maxTokens: null, save: true },
    request: { model: null, extend: null, messages: [{ role: "user", content: "hi" }], images: null, toolIds: null, schema: false, think: null, maxTokens: null },
});
const AGENT_HISTORY = {
    kind: "agent",
    messages: [{ role: "user", content: "read the headline" }, { role: "assistant", content: "done" }],
    payload: { runId: "aaaa0001", task: "read the headline", systemPrompt: "S", tools: [], model: "m", think: null, maxSteps: 5, rebuild: { toolNames: ["click"], model: "m", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 0, pierceClosed: false, cdp: false, crossOrigin: false } },
};

/** A real createCommandHandler over a fresh index, with every dependency recorded (tests/session-commands.test.mjs world()). */
function commandWorld(over = {}) {
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    const calls = [];
    const rec = (name, ret) => (...args) => { calls.push([name, ...args]); return typeof ret === "function" ? ret(...args) : ret; };
    const deps = {
        runtime: "local", index,
        describe: rec("describe", () => ({ kind: "browser", contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, tabs: true } })),
        removeFromIndex: rec("remove", (id) => index.remove(id.hash)),
        resumeDetached: rec("resumeDetached", async () => "held"),
        detachFromTab: rec("detachFromTab", async () => "detached"),
        pythonState: rec("pythonState", async () => undefined),
        listTabs: rec("listTabs", async () => [{ tabId: TAB, url: "https://a.example/", title: "A", active: true, windowId: 1 }]),
        getTab: rec("getTab", async (id) => (id === TAB ? { tabId: TAB, url: "https://a.example/", title: "A", active: true, windowId: 1 } : null)),
        focusTab: rec("focusTab", async () => true),
        toPage: rec("toPage", async () => "turn"),
        highlight: rec("highlight"),
        steer: rec("steer", false),
        cancelRun: rec("cancelRun", false),
        resolveApproval: rec("resolveApproval", true),
        forgetStored: rec("forgetStored", async () => {}),
        startChat: rec("startChat", async () => "beef0001"),
        sendChat: rec("sendChat", async () => "turn"),
        cancelChat: rec("cancelChat", true),
        setChatModel: rec("setChatModel", async () => true),
        setRunModel: rec("setRunModel", null),
        checkModel: rec("checkModel", async (m) => (m === "m2" || m === "m3" ? null : `this runtime does not offer "${m}"`)),
        remodel: rec("remodel", (hash, model) => { index.setModel(hash, model); }),
        hostsChat: rec("hostsChat", false),
        keepSession: rec("keepSession"),
        listModels: rec("listModels", async () => [{ id: "m", default: true }]),
        pinSession: rec("pinSession", (hash, pinned) => { index.setPinned(hash, pinned); }),
        renameSession: rec("renameSession", (hash, title) => { index.setTitle(hash, title, !!title); }),
        startAgent: rec("startAgent", async () => ({ outcome: "started", hash: "ab120001" })),
        history: rec("history", async () => AGENT_HISTORY),
        storedEvents: rec("storedEvents", async () => []),
        adoptSession: rec("adoptSession", async () => "adopted"),
        noteResumed: rec("noteResumed"),
        openTab: rec("openTab", async () => 99),
        startPage: () => "https://start.example/",
        utilityConfigured: () => true,
        sideCall: rec("sideCall", async () => ({ content: "a title", usage: { totalTokens: 5 } })),
        captureTab: rec("captureTab", async () => "data:image/png;base64,AA=="),
        now: () => 42,
        ...over,
    };
    const run = createCommandHandler(deps);
    const named = (n) => calls.filter((c) => c[0] === n);
    return { index, run, calls, named, deps };
}

/** Load sw-sessions over a mocked chrome (as tests/privacy-session-rows-sw.test.mjs does), and return the state registry. */
let workerState = null;
async function loadWorkerState() {
    if (workerState) return workerState;
    if (!globalThis.indexedDB) {
        const require = createRequire(import.meta.url);
        const { IDBFactory, IDBKeyRange } = require("fake-indexeddb");
        globalThis.indexedDB = new IDBFactory();
        globalThis.IDBKeyRange = IDBKeyRange;
    }
    if (!globalThis.chrome) {
        const L = {}, S = {};
        const pick = (m, k) => (k == null ? { ...m } : typeof k === "string" ? (k in m ? { [k]: structuredClone(m[k]) } : {}) : Array.isArray(k) ? Object.fromEntries(k.filter((x) => x in m).map((x) => [x, structuredClone(m[x])])) : Object.fromEntries(Object.entries(k).map(([n, d]) => [n, n in m ? structuredClone(m[n]) : d])));
        const area = (m) => ({
            get: async (k) => pick(m, k),
            set: async (o) => { Object.assign(m, structuredClone(o)); },
            remove: async (k) => { for (const x of [].concat(k)) delete m[x]; },
            getKeys: async () => Object.keys(m),
        });
        const ev = () => ({ addListener() {} });
        globalThis.chrome = {
            runtime: { id: "test", getURL: (p) => `chrome-extension://test/${p}`, onMessage: ev(), sendMessage: () => Promise.resolve(undefined), lastError: undefined, getManifest: () => ({ version: "0" }) },
            storage: { local: area(L), sync: area({}), session: area(S), onChanged: { addListener() {} } },
            tabs: { query: async () => [], get: async () => { throw new Error("No tab with id"); }, onRemoved: ev(), onReplaced: ev(), onCreated: ev(), onUpdated: ev() },
        };
    }
    await import("../src/sw/sw-sessions.ts");
    workerState = await import("../src/state-registry.ts");
    return workerState;
}

// --- the real hub world (the pattern of tests/redteam-hub-narrow-empty.test.mjs, plus the 4a dedupe table in side.command) ---

const readers = new WeakMap();
/** A buffered reader over client.next(), so a bounded wait that times out never swallows a later event. */
function readerOf(client) {
    if (readers.has(client)) return readers.get(client);
    const events = [];
    const history = [];
    let wake = null;
    (async () => {
        try {
            for (;;) {
                const e = await client.next();
                events.push(e);
                history.push(e);
                if (wake) { const w = wake; wake = null; w(); }
                if (e.kind === "closed") break;
            }
        } catch { /* closed */ }
    })();
    const wait = (ms) => new Promise((resolve) => {
        if (ms <= 0) return resolve();
        const t = setTimeout(() => { wake = null; resolve(); }, ms);
        wake = () => { clearTimeout(t); wake = null; resolve(); };
    });
    const r = {
        events,
        /** Every event ever read from this client, spliced ones included. */
        history,
        async take(pick, ms = 3000) {
            const end = Date.now() + ms;
            for (;;) {
                const i = events.findIndex(pick);
                if (i >= 0) return events.splice(i, 1)[0];
                const left = end - Date.now();
                if (left <= 0) return null;
                await wait(left);
            }
        },
        async settle(ms = 400) {
            const end = Date.now() + ms;
            while (Date.now() < end) await wait(end - Date.now());
        },
    };
    readers.set(client, r);
    return r;
}

async function outcomeOf(client, nonce, ms = 3000) {
    const e = await readerOf(client).take((x) =>
        (x.kind === "result" && sameBytes(x.opened.answers, nonce)) ||
        (x.kind === "error" && x.nonce && sameBytes(x.nonce, nonce)), ms);
    if (!e) return null;
    return e.kind === "result"
        ? { result: JSON.parse(new TextDecoder().decode(e.opened.body)) }
        : { hubError: { code: e.code, message: e.message } };
}

async function hubWorld(handler) {
    const hub = await startHub();
    const root = await generateIdentity();
    const runtime = await device(root, Role.ROLE_RUNTIME, [], "Work laptop", { mayPair: true, mayRevoke: true, notAfterMs: Date.now() + 3_600_000 });
    const admin = await device(root, Role.ROLE_CLIENT, [SCOPE.view, SCOPE.drive, SCOPE.admin], "root phone");
    const tablet = await device(root, Role.ROLE_CLIENT, [SCOPE.view, SCOPE.drive], "tablet");
    const common = { url: hub.url, hubName: HUB, accountRoot: root.publicKey };
    const channelKey = crypto.getRandomValues(new Uint8Array(32));
    let saved = null;
    const devices = await DeviceRegistry.open(async () => saved, async (st) => { saved = st; });
    const membership = { hubUrl: hub.url, hubName: HUB, accountRoot: root.publicKey, chain: runtime.chain, channelKey, pairedAtMs: Date.now() };
    const statuses = [];
    const store = memStore();
    const dedupe = createSendDedupe(store);
    const s = {
        commands: [],
        localIds: ["local"], list: () => [], watch: () => () => {},
        async command(c, from) { s.commands.push(c); return dedupe(c, from, () => handler(c, from)); },
    };
    const rt = new HubRuntime({
        membership, side: s, devices, signer: runtime.identity,
        connect: async () => HubClient.connect({ ...common, ...runtime, role: Role.ROLE_RUNTIME }),
        onStatus: (st) => statuses.push(st),
    });
    const running = rt.run();
    await poll("the runtime to come online", () => statuses.some((st) => st.state === "online"));
    const to = { principal: runtime.principal, agreementKey: runtime.agreement.publicKey };
    const opened = [];
    const client = async (who) => { const c = await HubClient.connect({ ...common, ...who, role: Role.ROLE_CLIENT }); opened.push(c); return c; };
    const ask = async (c, scope, command, ms = 5000) => {
        opened.push(c);
        const nonce = await c.command(to, scope, bytesOf(command));
        const o = await outcomeOf(c, nonce, ms);
        assert.ok(o, `no answer to ${command.type} within ${ms} ms`);
        return o;
    };
    const close = async () => {
        for (const c of opened) { try { c.close(); } catch { /* */ } }
        rt.stop();
        await running;
        hub.stop();
    };
    return { id: hex(runtime.principal), admin, tablet, to, devices, s, store, ask, client, close };
}
