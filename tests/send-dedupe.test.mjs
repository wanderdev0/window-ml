// The runtime's dedupe table for `idempotencyKey` (src/session/send-dedupe.ts; docs/spec/DRAFTS.md G6 item 5,
// SESSION_CONTRACT.md "Retrying is safe"): a repeat is answered with the first result and never run twice.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
    createSendDedupe, DEDUPE_MS, MAX_KEYS_PER_PRINCIPAL, MAX_KEY_CHARS, LOCAL_PRINCIPAL, FIRST_TRY_CUT_OFF, MAY_HAVE_RUN,
} from "../src/session/send-dedupe.ts";
import { SessionServer } from "../src/session/session-server.ts";
import { SessionIndex } from "../src/session/session-index.ts";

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
const LOCAL = { via: "this browser" };
const send = (key, hash = "h1", text = "hello") => ({ type: "session.send", session: { runtime: "rt", hash }, text, idempotencyKey: key });
const chatStart = (key, text = "hi") => ({ type: "chat.start", runtime: "rt", text, idempotencyKey: key });
const agentStart = (key) => ({ type: "agent.start", runtime: "rt", task: "do it", target: { kind: "new-tab" }, idempotencyKey: key });
/** A handler that counts its runs and answers each with its run number. */
function counter(answer) {
    let n = 0;
    const next = async () => { n++; return answer ? answer(n) : { ok: true, data: { run: n } }; };
    return { next, runs: () => n };
}
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

// --- a repeat is answered, not run ---

test("a repeat with the same key from the same principal gets the first result and runs nothing", async () => {
    const run = createSendDedupe(memStore());
    const c = counter();
    const first = await run(send("k1"), HUB_A, c.next);
    const again = await run(send("k1"), HUB_A, c.next);
    assert.deepEqual(first, { ok: true, data: { run: 1 } });
    assert.deepEqual(again, first);
    assert.equal(c.runs(), 1);
});

test("each deduped type is deduped: session.send, chat.start and agent.start", async () => {
    for (const make of [send, chatStart, agentStart]) {
        const run = createSendDedupe(memStore());
        const c = counter();
        await run(make("k"), HUB_A, c.next);
        await run(make("k"), HUB_A, c.next);
        assert.equal(c.runs(), 1, make("k").type);
    }
});

test("this browser's own pages are a principal too: a local repeat is answered", async () => {
    const store = memStore();
    const run = createSendDedupe(store);
    const c = counter();
    await run(chatStart("k"), LOCAL, c.next);
    await run(chatStart("k"), LOCAL, c.next);
    assert.equal(c.runs(), 1);
    assert.ok(store.peek()[LOCAL_PRINCIPAL], "kept under the local principal");
});

// --- in flight ---

test("a repeat that arrives while the first is still running waits for its result and does not run a second time", async () => {
    const run = createSendDedupe(memStore());
    const gate = deferred();
    let runs = 0;
    const next = async () => { runs++; await gate.promise; return { ok: true, data: { run: runs } }; };
    const a = run(send("k"), HUB_A, next);
    const b = run(send("k"), HUB_A, next);
    const c = run(send("k"), HUB_A, next);
    await new Promise((r) => setImmediate(r));
    gate.resolve();
    const [ra, rb, rc] = await Promise.all([a, b, c]);
    assert.equal(runs, 1);
    assert.deepEqual(rb, ra);
    assert.deepEqual(rc, ra);
});

test("the in-flight entry is in the store BEFORE the command runs", async () => {
    const store = memStore();
    const run = createSendDedupe(store);
    let seen;
    await run(send("k"), HUB_A, async () => { seen = structuredClone(store.peek()); return { ok: true, data: {} }; });
    const e = seen[HUB_A.principal][0];
    assert.equal(e.key, "k");
    assert.equal(e.result, undefined, "in flight: no result yet");
});

// --- a worker eviction ---

test("after a worker eviction (a new table over the same store) a repeat still gets the first result", async () => {
    const store = memStore();
    const c = counter();
    await createSendDedupe(store)(send("k"), HUB_A, c.next);
    const again = await createSendDedupe(store)(send("k"), HUB_A, c.next);
    assert.equal(c.runs(), 1);
    assert.deepEqual(again, { ok: true, data: { run: 1 } });
});

test("a first try cut off by an eviction mid-run is not run again: the repeat is told `aborted` (may have been delivered)", async () => {
    const store = memStore();
    const never = deferred();
    void createSendDedupe(store)(send("k"), HUB_A, () => never.promise);   // the worker dies with this pending
    await new Promise((r) => setImmediate(r));
    const c = counter();
    const r = await createSendDedupe(store)(send("k"), HUB_A, c.next);
    assert.equal(c.runs(), 0);
    assert.deepEqual(r, { ok: false, error: { code: "aborted", message: FIRST_TRY_CUT_OFF } });
});

// --- which answers are remembered ---

/** EVERY error code of the command result type, classed: may it have taken effect (remembered, never re-run)? */
const CLASSED = {
    unsupported: false, forbidden: false, "not-found": false, invalid: false, conflict: false, unavailable: false, failed: false,
    aborted: true,
};

test("every code of the command result type is classed, here and in the module, and they agree", () => {
    // Read from the type's own source, so a new code with no class fails here rather than being sampled past.
    const host = readFileSync(new URL("../src/session/session-host.ts", import.meta.url), "utf8");
    const m = /export interface CommandError \{[\s\S]*?\n\s*code: ([^;]+);/.exec(host);
    assert.ok(m, "CommandError's code union found");
    const codes = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]).sort();
    assert.ok(codes.length >= 8, codes.join());
    assert.deepEqual(Object.keys(CLASSED).sort(), codes, "the test classes every code");
    assert.deepEqual(Object.keys(MAY_HAVE_RUN).sort(), codes, "the module classes every code");
    for (const c of codes) assert.equal(MAY_HAVE_RUN[c], CLASSED[c], c);
});

test("each code does what its class says: remembered codes answer the repeat, the others let the retry run", async () => {
    for (const [code, remembered] of Object.entries(CLASSED)) {
        const run = createSendDedupe(memStore());
        const c = counter((n) => (n === 1 ? { ok: false, error: { code, message: "no" } } : { ok: true, data: { run: n } }));
        await run(send("k"), HUB_A, c.next);
        const second = await run(send("k"), HUB_A, c.next);
        assert.equal(c.runs(), remembered ? 1 : 2, code);
        assert.deepEqual(second, remembered ? { ok: false, error: { code, message: "no" } } : { ok: true, data: { run: 2 } }, code);
    }
});

test("an error code no class names (a newer runtime's) is read as may-have-run: never re-run", async () => {
    const run = createSendDedupe(memStore());
    const c = counter(() => ({ ok: false, error: { code: "from-the-future", message: "?" } }));
    await run(send("k"), HUB_A, c.next);
    await run(send("k"), HUB_A, c.next);
    assert.equal(c.runs(), 1);
});

test("an answer saying the command did not run is not remembered: a retry with the same key runs", async () => {
    for (const code of Object.keys(CLASSED).filter((k) => !CLASSED[k])) {
        const store = memStore();
        const run = createSendDedupe(store);
        const c = counter((n) => (n === 1 ? { ok: false, error: { code, message: "no" } } : { ok: true, data: { run: n } }));
        await run(send("k"), HUB_A, c.next);
        const second = await run(send("k"), HUB_A, c.next);
        assert.equal(c.runs(), 2, code);
        assert.deepEqual(second, { ok: true, data: { run: 2 } }, code);
    }
});

test("`aborted` may have been delivered, so it IS remembered and the repeat gets it", async () => {
    const run = createSendDedupe(memStore());
    const c = counter(() => ({ ok: false, error: { code: "aborted", message: "cut" } }));
    await run(send("k"), HUB_A, c.next);
    const again = await run(send("k"), HUB_A, c.next);
    assert.equal(c.runs(), 1);
    assert.equal(again.error.code, "aborted");
});

test("a handler that throws leaves no entry: the throw reaches the caller, and a retry runs", async () => {
    const store = memStore();
    const run = createSendDedupe(store);
    let n = 0;
    const next = async () => { n++; if (n === 1) throw new Error("boom"); return { ok: true, data: {} }; };
    await assert.rejects(run(send("k"), HUB_A, next), /boom/);
    await run(send("k"), HUB_A, next);
    assert.equal(n, 2);
});

// --- the window ---

test("a key is forgotten after the window: the same key runs again", async () => {
    let t = 1_000_000;
    const run = createSendDedupe(memStore(), () => t);
    const c = counter();
    await run(send("k"), HUB_A, c.next);
    t += DEDUPE_MS - 1;
    await run(send("k"), HUB_A, c.next);
    assert.equal(c.runs(), 1, "inside the window");
    t += 2;
    await run(send("k"), HUB_A, c.next);
    assert.equal(c.runs(), 2, "past it");
    assert.ok(DEDUPE_MS >= 10 * 60_000, "the contract asks for at least ten minutes");
});

test("an entry stamped in the future (the runtime's clock went back) is dropped, not kept forever", async () => {
    let t = 5_000_000;
    const store = memStore();
    const run = createSendDedupe(store, () => t);
    await run(send("k"), HUB_A, counter().next);
    t -= 60_000;
    const c = counter();
    await run(send("k"), HUB_A, c.next);
    assert.equal(c.runs(), 1);
});

// --- principals ---

test("the same key from another principal is another command: it runs", async () => {
    const run = createSendDedupe(memStore());
    const c = counter();
    await run(send("k"), HUB_A, c.next);
    const b = await run(send("k"), HUB_B, c.next);
    const local = await run(send("k"), LOCAL, c.next);
    assert.equal(c.runs(), 3);
    assert.deepEqual(b, { ok: true, data: { run: 2 } }, "B never gets A's result");
    assert.deepEqual(local, { ok: true, data: { run: 3 } });
});

test("one principal's keys never evict another's: A sending past the cap leaves B's key answered", async () => {
    const run = createSendDedupe(memStore());
    const c = counter();
    await run(send("b-key"), HUB_B, c.next);
    for (let i = 0; i < MAX_KEYS_PER_PRINCIPAL * 2; i++) await run(send(`a${i}`), HUB_A, c.next);
    const before = c.runs();
    await run(send("b-key"), HUB_B, c.next);
    assert.equal(c.runs(), before, "B's key still remembered");
    await run(send("a0"), HUB_A, c.next);
    assert.equal(c.runs(), before + 1, "A's own oldest went");
});

test("the table holds at most the cap per principal", async () => {
    const store = memStore();
    const run = createSendDedupe(store);
    for (let i = 0; i < MAX_KEYS_PER_PRINCIPAL + 10; i++) await run(send(`a${i}`), HUB_A, counter().next);
    assert.equal(store.peek()[HUB_A.principal].length, MAX_KEYS_PER_PRINCIPAL);
});

test("a hub command whose transport named no principal is not de-duplicated (nothing to key it by)", async () => {
    const store = memStore();
    const run = createSendDedupe(store);
    const c = counter();
    await run(send("k"), { via: "hub" }, c.next);
    await run(send("k"), { via: "hub" }, c.next);
    assert.equal(c.runs(), 2);
    assert.equal(store.peek(), undefined);
});

test("a page's command through the local session server reaches the handler with NO sender: it cannot name a principal", async () => {
    // The local port's handler takes the command alone (session-server.ts `CommandHandler`), so the worker's
    // `runCommand` uses THIS_BROWSER; nothing a page posts beside or inside the command becomes `from`.
    const calls = [];
    const server = new SessionServer(new SessionIndex({ runtime: "local", spawn: "w1" }), {
        runtime: () => ({ id: "local" }),
        command: async (...args) => { calls.push(args); return { ok: true, data: {} }; },
    });
    const posted = [];
    let listen;
    server.attach({ postMessage: (m) => posted.push(m), onMessage: { addListener: (fn) => { listen = fn; } }, onDisconnect: { addListener: () => {} }, disconnect: () => {} });
    const forged = { via: "hub", principal: HUB_B.principal, scopes: ["admin"] };
    listen({ type: "cmd", id: 1, command: { ...send("k"), principal: HUB_B.principal, from: forged }, from: forged, principal: HUB_B.principal });
    for (let i = 0; i < 5 && !calls.length; i++) await new Promise((r) => setImmediate(r));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].length, 1, "the handler is handed the command and nothing else");
});

test("only the hub runtime builds a hub sender, and its principal is the seal's verified sender", () => {
    // Source pins: a `via: "hub"` sender is made in one place, from `opened.from`; the worker's way in from the hub and
    // the one other caller of `runSessionCommand` are the only paths that hand a sender on.
    const src = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
    const hub = src("hub/runtime/hub-runtime.ts");
    assert.match(hub, /via: "hub", scopes: granted, principal: hex\(opened\.from\)/);
    assert.doesNotMatch(src("session/session-server.ts"), /principal/);
    assert.match(src("sw/sw-hub.ts"), /command: \(c, from\) => runSessionCommand\(c, from\)/);
    assert.match(src("sw/bring-here.ts"), /runSessionCommand\([^;]*\{ \.\.\.THIS_BROWSER, site \}\)/);
    for (const f of ["sw/sw-sessions.ts", "background.ts", "content.ts", "page-relay.ts", "injected.ts"]) {
        assert.doesNotMatch(src(f), /via: "hub"/, f);
    }
});

test("the principal comes from the transport, never from the command: a command naming one is keyed by its sender", async () => {
    const run = createSendDedupe(memStore());
    const c = counter();
    await run({ ...send("k"), principal: HUB_B.principal }, HUB_A, c.next);
    await run(send("k"), HUB_B, c.next);
    assert.equal(c.runs(), 2, "B's command is not answered with A's result");
});

// --- binding to type and session ---

test("a key is bound to its command type: the same key on another type is a new command", async () => {
    const run = createSendDedupe(memStore());
    const c = counter();
    await run(send("k"), HUB_A, c.next);
    await run(agentStart("k"), HUB_A, c.next);
    await run(chatStart("k"), HUB_A, c.next);
    assert.equal(c.runs(), 3);
});

test("a key is bound to its session: the same key into another session is a new command", async () => {
    const run = createSendDedupe(memStore());
    const c = counter();
    await run(send("k", "h1"), HUB_A, c.next);
    const other = await run(send("k", "h2"), HUB_A, c.next);
    assert.equal(c.runs(), 2);
    assert.deepEqual(other, { ok: true, data: { run: 2 } });
    await run(send("k", "h1"), HUB_A, c.next);
    assert.equal(c.runs(), 2, "the first session's repeat still answered");
});

// --- what is not read as a key ---

test("no key, a non-string key, an empty or over-long key, or another command type: run every time, nothing stored", async () => {
    const store = memStore();
    const run = createSendDedupe(store);
    const cases = [
        send(undefined), send(""), send("x".repeat(MAX_KEY_CHARS + 1)), { ...send("k"), idempotencyKey: 7 },
        { ...send("k"), idempotencyKey: { toString: () => "k" } },
        { type: "session.cancel", session: { runtime: "rt", hash: "h1" }, idempotencyKey: "k" },
        { type: "session.resume", session: { runtime: "rt", hash: "h1" }, target: { kind: "new-tab" }, idempotencyKey: "k" },
    ];
    for (const cmd of cases) {
        const c = counter();
        await run(cmd, HUB_A, c.next);
        await run(cmd, HUB_A, c.next);
        assert.equal(c.runs(), 2, JSON.stringify(cmd).slice(0, 80));
    }
    assert.equal(store.peek(), undefined);
    const c = counter();
    await run(send("x".repeat(MAX_KEY_CHARS)), HUB_A, c.next);
    await run(send("x".repeat(MAX_KEY_CHARS)), HUB_A, c.next);
    assert.equal(c.runs(), 1, "a key of exactly the longest length is a key");
});

// --- what the table holds ---

test("the table never holds the message: no text, images or files of the command are in it", async () => {
    const store = memStore();
    const run = createSendDedupe(store);
    const secret = "my-secret-words-7c1f";
    await run({ ...send("k", "h1", secret), images: ["data:image/png;base64,SECRETIMG"], files: [{ name: "secret.txt", data: "U0VDUkVU" }] }, HUB_A, counter().next);
    await run({ ...chatStart("k2", secret) }, HUB_A, counter().next);
    await run({ ...agentStart("k3"), task: secret }, HUB_A, counter().next);
    const kept = JSON.stringify(store.peek());
    for (const s of [secret, "SECRETIMG", "secret.txt", "U0VDUkVU"]) assert.ok(!kept.includes(s), s);
});

test("the module logs nothing: no console call in its source", () => {
    const src = readFileSync(new URL("../src/session/send-dedupe.ts", import.meta.url), "utf8");
    assert.doesNotMatch(src, /console\./);
});

// --- a store that fails ---

test("a store that throws on read and write never fails the command, and this worker still dedupes", async () => {
    const run = createSendDedupe({ get: async () => { throw new Error("no read"); }, set: async () => { throw new Error("no write"); } });
    const gate = deferred();
    let runs = 0;
    const next = async () => { runs++; await gate.promise; return { ok: true, data: {} }; };
    const a = run(send("k"), HUB_A, next);
    const b = run(send("k"), HUB_A, next);
    await new Promise((r) => setImmediate(r));
    gate.resolve();
    assert.deepEqual(await a, { ok: true, data: {} });
    assert.deepEqual(await b, { ok: true, data: {} });
    assert.equal(runs, 1);
});

test("a stored table of the wrong shape is read as empty, not thrown on", async () => {
    for (const bad of [null, 7, "x", [], { [HUB_A.principal]: "not a list" }, { [HUB_A.principal]: [null, { at: "x" }] }]) {
        const run = createSendDedupe({ get: async () => bad, set: async () => {} });
        const c = counter();
        const r = await run(send("k"), HUB_A, c.next);
        assert.equal(c.runs(), 1);
        assert.equal(r.ok, true);
    }
});
