// hide-snapshot.test.mjs — the tests' snapshot helper (tests/hide-snapshot.mjs): a sync rule only, an async one refused
// before any store is built, and a thenable answer hidden at the store.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { snapshotOf } from "./hide-snapshot.mjs";
import { AgentFiles, AgentFilesError } from "../src/session/agent-files.ts";

const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");

// --- what the helper takes ---

test("snapshotOf refuses an async rule at the call, before any store is built", () => {
    assert.throws(() => snapshotOf(async () => false), TypeError);
    assert.throws(() => snapshotOf(async function named() { return false; }), TypeError);
    assert.throws(() => snapshotOf(undefined), TypeError);
});

test("a plain rule's thenable answer counts as hidden at the store: EACCES, nothing lands", async () => {
    const at = snapshotOf(() => Promise.resolve(false));
    const pred = await at("s1");
    const store = new AgentFiles({ idb: new IDBFactory(), dbName: "t" });
    await assert.rejects(store.commit("s1", [{ op: "put", path: "a.txt", data: new Blob(["a"]) }], { hidden: (p) => pred(`agent/${p}`) }), (e) => e instanceof AgentFilesError && e.code === "EACCES" && e.path === "a.txt");
    assert.deepEqual(await store.all("s1"), []);
});

test("a sync rule answers by volume path, per session", async () => {
    const at = snapshotOf((s, p) => s === "s1" && p === "agent/x");
    assert.equal((await at("s1"))("agent/x"), true);
    assert.equal((await at("s1"))("agent/y"), false);
    assert.equal((await at("s2"))("agent/x"), false);
});
