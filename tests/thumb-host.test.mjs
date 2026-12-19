// thumb-host.test.mjs — the thumbnail host's bounded queue (thumb-host.ts): one draw in flight, `queueMax` waiting, the next answered busy.
import { test } from "node:test";
import assert from "node:assert/strict";

import { createThumbHost } from "../src/session/thumb-host.ts";

/** Await `p`, but fail by NAME after `ms`: a draw that was queued instead of refused never settles while the worker is held. */
const within = (p, name, ms = 2000) => {
    let t;
    return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${name}: still pending after ${ms} ms`)), ms); })]).finally(() => clearTimeout(t));
};
const tick = () => new Promise((r) => setImmediate(r));
const req = () => ({ bytes: new ArrayBuffer(4), width: 1, height: 1 });

// --- the queue bound ---

test("thumb host: with one in flight and exactly queueMax waiting, the next draw is refused busy at once", async () => {
    const releases = [];
    const sends = [];
    const host = createThumbHost({
        send: (r) => { sends.push(r); return new Promise((res) => releases.push(() => res({ thumb: { image: "I", width: 1, height: 1 } }))); },
        kill: () => {}, timeoutMs: 60_000, queueMax: 2,
    });
    const first = host.draw(req());
    await tick();
    assert.equal(sends.length, 1, "one in flight");
    const w1 = host.draw(req()), w2 = host.draw(req());
    assert.equal(host.waiting, 2, "exactly queueMax waiting");
    assert.deepEqual(await within(host.draw(req()), "the draw past the bound must be refused at once"), { refused: "busy" }, "the draw past the bound is busy");
    assert.equal(sends.length, 1, "a busy draw reached no worker");
    // positive control: the queued draws still run once released
    releases.shift()();
    assert.equal((await first).image, "I");
    await tick();
    releases.shift()();
    assert.equal((await w1).image, "I");
    await tick();
    releases.shift()();
    assert.equal((await w2).image, "I");
});
