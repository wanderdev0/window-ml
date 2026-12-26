// harness-replay.test.mjs — replay.mjs: which times a replay takes, REPLAY from the environment, and what the fixed clock leaves live.

import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import vm from "node:vm";
import { startPageServer } from "../examples/cross-page/serve.mjs";
import { fixNewDate, replayFromEnv, replayTime, REPLAY_NOW } from "./e2e/replay.mjs";

// --- the time a replay names ---

test("replay is off by default, takes true or an ISO time with a zone, and refuses anything else", () => {
    for (const off of [undefined, null, false]) assert.equal(replayTime(off), null);
    assert.equal(replayTime(true), Date.parse(REPLAY_NOW));
    assert.equal(replayTime("2026-03-01T09:30:00+01:00"), Date.UTC(2026, 2, 1, 8, 30));
    for (const bad of ["", "yes", "2026-03-01", "2026-03-01T09:30:00", "2026-13-01T00:00:00Z", 5, {}]) assert.throws(() => replayTime(bad), /replay must be true or an ISO time/, String(bad));
});

test("REPLAY: unset, empty and 0 are a live run, 1 the default time, else the time; a bad one throws", () => {
    for (const env of [{}, { REPLAY: "" }, { REPLAY: "0" }]) assert.equal(replayFromEnv(env), null);
    assert.equal(replayFromEnv({ REPLAY: "1" }), true);
    assert.equal(replayFromEnv({ REPLAY: "2026-03-01T09:30:00Z" }), "2026-03-01T09:30:00Z");
    assert.throws(() => replayFromEnv({ REPLAY: "true" }), /replay must be/);
});

// --- the fixed clock ---

test("only a bare new Date() and Date() are fixed: Date.now() runs on, and dates keep their type", () => {
    const realm = vm.createContext({});
    const ms = Date.parse(REPLAY_NOW);
    vm.runInContext(`(${fixNewDate})(${ms})`, realm);
    const get = (/** @type {string} */ src) => vm.runInContext(src, realm);
    assert.equal(get("new Date().toISOString()"), REPLAY_NOW);
    assert.equal(get("Date.parse(Date())"), ms);
    assert.ok(Math.abs(get("Date.now()") - Date.now()) < 60_000);
    assert.equal(get("new Date(0).getTime()"), 0);
    assert.equal(get("new Date(2020, 1, 2).getMonth()"), 1);
    assert.equal(get("new Date() instanceof Date"), true);
    assert.equal(get("class D extends Date {}; new D() instanceof D && new D().getTime()"), ms);
});

// --- the page server on a taken port ---

/** Listen on `port` (0: any free one), and close again; resolves the port, rejects when it is taken. */
const listenOnce = (/** @type {number} */ port) => new Promise((resolve, reject) => {
    const srv = net.createServer().once("error", reject);
    srv.listen(port, "127.0.0.1", () => { const at = /** @type {net.AddressInfo} */ (srv.address()).port; srv.close(() => resolve(at)); });
});

test("startPageServer rejects on a taken port, either one, and leaves nothing listening", async () => {
    const held = await startPageServer({});
    const outer = Number(new URL(held.url).port), cross = Number(new URL(held.crossOrigin).port);
    try {
        // The cross-domain server is up by the time the taken `port` is found, so its port is the one that could stay held.
        const crossPort = await listenOnce(0);
        await assert.rejects(startPageServer({ port: outer, crossPort }), { code: "EADDRINUSE" });
        assert.equal(await listenOnce(crossPort), crossPort);
        await assert.rejects(startPageServer({ crossPort: cross }), { code: "EADDRINUSE" });
    } finally { await held.stop(); }
});
