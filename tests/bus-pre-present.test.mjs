// bus-pre-present.test.mjs — a page's events before the sidebar shell's first `present`: the bounded hold (bus.ts) and the order they reach the isolated world in.

import { test } from "node:test";
import assert from "node:assert";

import helpers from "./helpers.js";

// bus.ts opens the page channel at load (its hello) and hands the far port over on window's event: keep that port, so this
// file is the isolated world, posting the shell's handshake and reading what the bus sends.
let iso = null;
const received = [];
globalThis.window = { addEventListener() {}, postMessage() {}, dispatchEvent(e) { iso = e.ports?.[0] ?? iso; return true; } };
globalThis.MessageChannel = helpers.FakeMessageChannel;
globalThis.MessageEvent = helpers.FakeMessageEvent;
// The hold reads the clock bus.ts kept at load: a skew set before the import lets a row move past the 5 s bound.
const realNow = Date.now;
let skew = 0;
Date.now = () => realNow() + skew;
const { emitDebug, enterAgentRun, exitAgentRun, makePrePresentHold, PRE_PRESENT_MAX, PRE_PRESENT_BYTES, PRE_PRESENT_MS } = await import("../src/bus.ts");
iso.onmessage = (e) => { if (e.data?.__mlDebug) received.push(e.data.__mlDebug); };

const settle = () => new Promise((r) => setImmediate(r));
const shell = async (d) => { iso.postMessage({ __mlSidebar: d }); await settle(); };
const chat = (hash) => ({ kind: "chat", id: `c-${hash}`, ts: 1, save: false, session: { hash, turn: 0 }, messages: [{ role: "user", content: "what is a service worker?" }], model: "m" });
const chatResult = (hash) => ({ kind: "chat-result", id: `c-${hash}`, ts: 2, save: false, session: { hash, turn: 0 }, content: "an answer", sources: null, structured: false, model: "m", extend: null, reasoning: null, usage: null });

/** A hold on a hand-driven clock, its one expiry kept to fire by hand. */
function handHold(bounds) {
    let t = 1000, expire = null;
    const h = makePrePresentHold(() => t, (f) => { expire = f; }, bounds);
    return { h, advance: (ms) => { t += ms; }, expire: () => expire() };
}

// --- through the bus: an event before `present` reaches the isolated world once, in order, and only after `present` ---

test("a chat started before present reaches the isolated world after the handshake, before its result, each once; nothing goes out before present", async () => {
    await settle();
    emitDebug(chat("early"));
    enterAgentRun();
    try { emitDebug(chat("subcall")); emitDebug(chatResult("subcall")); } finally { exitAgentRun(); }
    await settle();
    assert.deepEqual(received, [], "an event went out before the shell said present");

    await shell("present");
    skew = PRE_PRESENT_MS + 1000;   // the hold expires between present and ready: what present took is in the ring already
    emitDebug(chatResult("early"));
    await settle();
    assert.deepEqual(received, [], "the overlay is not live before ready: nothing goes out between present and ready");

    await shell("ready");
    assert.deepEqual(received.map((e) => `${e.kind}:${e.session.hash}`), ["chat:early", "chat-result:early"], "the held start comes first, then its result; an in-run sub-call is never held");

    await shell("present");
    await shell("ready");
    assert.equal(received.length, 2, "a second handshake re-sent a held event");
    skew = 0;
});

test("after gone, a new handshake has no second hold: what a page emits before that present is not kept", async () => {
    received.length = 0;
    await shell("gone");
    emitDebug(chat("after-gone"));
    await shell("present");
    await shell("ready");
    assert.deepEqual(received, [], "an event emitted after gone and before the next present was held");
    emitDebug(chat("live"));
    await settle();
    assert.deepEqual(received.map((e) => e.session.hash), ["live"], "the live path after the new handshake");
});

// --- the hold's bounds: count, bytes, time; the oldest kept; dropped at expiry; closed for good once taken or dropped ---

test("the bounds are the stated rule: 32 events, 256 KiB, 5 s", () => {
    assert.deepEqual([PRE_PRESENT_MAX, PRE_PRESENT_BYTES, PRE_PRESENT_MS], [32, 256 * 1024, 5000]);
});

test("the hold keeps the oldest events up to its count: the next one and every later one are not held", () => {
    const { h } = handHold({ max: 3, bytes: 1e9, ms: 5000 });
    for (const x of ["a", "b", "c", "d"]) h.hold(chat(x));
    assert.deepEqual(h.take().map((e) => e.session.hash), ["a", "b", "c"]);
});

test("the hold stops at its bytes: an event that would pass the bound is not held, nor is one after it that would fit", () => {
    const size = JSON.stringify(chat("a")).length;
    const small = { kind: "chat-error", id: "e", ts: 3, session: { hash: "s", turn: 0 }, error: "e" };
    // Room for a, b and the small event on its own: only the latch keeps the small one out once the big one did not fit.
    const { h } = handHold({ max: 99, bytes: size * 2 + JSON.stringify(small).length, ms: 5000 });
    h.hold(chat("a")); h.hold(chat("b"));
    h.hold({ ...chat("big"), messages: [{ role: "user", content: "x".repeat(size) }] });
    h.hold(small);
    assert.deepEqual(h.take().map((e) => e.session.hash), ["a", "b"]);
});

test("the byte bound counts UTF-8 bytes, not UTF-16 units: an event that fits by its length but not by its bytes is not held", () => {
    const wide = { ...chat("wide"), messages: [{ role: "user", content: "é".repeat(100) }] };
    const units = JSON.stringify(wide).length, bytes = new TextEncoder().encode(JSON.stringify(wide)).length;
    assert.equal(bytes, units + 100);
    const { h } = handHold({ max: 99, bytes: units + 50, ms: 5000 });
    h.hold(wide);
    assert.equal(h.size(), 0, "the hold measured UTF-16 units");
    const fits = handHold({ max: 99, bytes, ms: 5000 });
    fits.h.hold(wide);
    assert.equal(fits.h.size(), 1, "an event exactly at the bound was not held");
});

test("the hold expires: its timer drops what it holds, and nothing is held or handed over after", () => {
    const { h, expire } = handHold({ max: 32, bytes: 1e9, ms: 5000 });
    h.hold(chat("a"));
    expire();
    assert.equal(h.size(), 0, "expiry did not drop the held events");
    h.hold(chat("b"));
    assert.deepEqual(h.take(), []);
});

test("past its time with the timer not yet run, the hold drops on the next event and hands nothing over", () => {
    const { h, advance } = handHold({ max: 32, bytes: 1e9, ms: 5000 });
    h.hold(chat("a"));
    advance(5000);
    assert.deepEqual(h.take(), [], "a hold past its 5 s handed events over");
    const b = handHold({ max: 32, bytes: 1e9, ms: 5000 });
    b.h.hold(chat("a"));
    b.advance(5001);
    b.h.hold(chat("b"));
    assert.equal(b.h.size(), 0, "an event past the bound did not drop the hold");
});

test("once taken or dropped the hold is closed for good: nothing more is held", () => {
    const t = handHold({ max: 32, bytes: 1e9, ms: 5000 });
    t.h.hold(chat("a"));
    assert.equal(t.h.take().length, 1);
    t.h.hold(chat("b"));
    assert.deepEqual(t.h.take(), [], "a taken hold held again");
    const d = handHold({ max: 32, bytes: 1e9, ms: 5000 });
    d.h.hold(chat("a"));
    d.h.drop();
    d.h.hold(chat("b"));
    assert.deepEqual(d.h.take(), [], "a dropped hold held again");
});

test("an event that cannot be serialised is not held", () => {
    const { h } = handHold({ max: 32, bytes: 1e9, ms: 5000 });
    h.hold({ ...chat("a"), big: 1n });
    h.hold(chat("b"));
    assert.deepEqual(h.take().map((e) => e.session.hash), ["b"]);
});

// --- the hold against builtins a page replaces after load ---

test("a JSON.parse replaced after load does not build the held copy: what is delivered is what was measured", () => {
    const real = JSON.parse;
    const { h } = handHold({ max: 32, bytes: 1e9, ms: 5000 });
    JSON.parse = () => ({ ...chat("swapped"), messages: [{ role: "user", content: "x".repeat(1e6) }] });
    try { h.hold(chat("a")); } finally { JSON.parse = real; }
    const out = h.take();
    assert.deepEqual(out.map((e) => e.session.hash), ["a"], "the held copy came from the page's JSON.parse");
    assert.equal(out[0].messages[0].content, "what is a service worker?");
});

test("an Object.prototype.toJSON that answers undefined makes the hold keep nothing, and it does not throw into the caller", () => {
    const { h } = handHold({ max: 32, bytes: 1e9, ms: 5000 });
    Object.prototype.toJSON = () => undefined;   // eslint-disable-line no-extend-native
    try { assert.doesNotThrow(() => h.hold(chat("a"))); } finally { delete Object.prototype.toJSON; }
    h.hold(chat("b"));
    assert.deepEqual(h.take().map((e) => e.session.hash), ["b"]);
});
