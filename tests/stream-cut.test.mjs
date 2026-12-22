// stream-cut.test.mjs — a model's stream whose connection breaks after the response began fails as a StreamCut, named
// for where it failed; a cancel keeps its own error (sw-llm.ts `cutAwareReader`).
import { test } from "node:test";
import assert from "node:assert";
import { cutAwareReader, StreamCut, streamCutMessage } from "../src/sw/sw-llm.ts";
import { isBackendUnreachable } from "../src/contract/contract-server.ts";

/** A reader that hands out `chunks`, then rejects with `fail`. */
const readerOf = (chunks, fail) => {
    let i = 0;
    return { read: async () => { if (i < chunks.length) return { done: false, value: chunks[i++] }; throw fail; } };
};

// --- the cut: classed by where it failed, not by the browser's text ---

test("a read that fails after bytes arrived is a StreamCut that counts them", async () => {
    const r = cutAwareReader(readerOf([new Uint8Array(5), new Uint8Array(7)], new TypeError("network error")));
    assert.equal((await r.read()).value.byteLength, 5);
    await r.read();
    const err = await r.read().then(() => null, (e) => e);
    assert.ok(err instanceof StreamCut);
    assert.equal(err.bytes, 12);
    assert.equal(err.message, streamCutMessage(12));
});

test("the cut's sentence keeps `network error` (the bench's transport class) and is not read as an unreachable server", () => {
    const m = streamCutMessage(0);
    assert.match(m, /network error/);
    assert.match(m, /cut mid-answer/);
    assert.equal(isBackendUnreachable(m), false, "the server answered: a cut is not unreachability");
});

test("a cancel is not a cut: an aborted signal or an AbortError keeps its own error", async () => {
    const ctl = new AbortController(); ctl.abort();
    const fail = new TypeError("network error");
    assert.equal(await cutAwareReader(readerOf([], fail), ctl.signal).read().then(() => null, (e) => e), fail);
    const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
    assert.equal(await cutAwareReader(readerOf([], abort)).read().then(() => null, (e) => e), abort);
});

test("a stream that ends normally passes through untouched", async () => {
    let i = 0;
    const r = cutAwareReader({ read: async () => (i++ ? { done: true, value: undefined } : { done: false, value: new Uint8Array(3) }) });
    assert.equal((await r.read()).value.byteLength, 3);
    assert.equal((await r.read()).done, true);
});
