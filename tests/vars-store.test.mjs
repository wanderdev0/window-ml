// The names of `ml.vars` over the value store (src/pointers/vars-store.ts): what one commit does, what lets a value go,
// the two limits of a run, and a database an older build wrote.
import { test } from "node:test";
import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";
import { ValueStore, ValueMissing, IDLE_MS } from "../src/pointers/value-store.ts";
import { VarsStore, VarsFull, VARS_NAMES, VARS_RUN_BYTES, VARS_STAGED_MS } from "../src/pointers/vars-store.ts";

const HOUR = 3_600_000;
const make = (o = {}) => {
    let now = HOUR, budget = o.budget ?? 1e12;
    const values = new ValueStore({ idb: o.idb ?? new IDBFactory(), budgetBytes: () => budget, now: () => now });
    const vars = new VarsStore(values, () => now);
    let id = 0;
    const set = async (run, name, text) => vars.applyOps(run, [{ op: "set", name, key: await vars.stage(run, new Blob([text]), "json"), kind: "json" }], `c${++id}`);
    const get = async (run, name) => { const n = (await vars.list(run)).names.find((x) => x.name === name); return n && (await vars.read(n)).text(); };
    return { values, vars, set, get, tick: (ms) => { now += ms; }, budget: (b) => { budget = b; } };
};
const names = async (vars, run) => (await vars.list(run)).names.map((n) => n.name);
const count = async (values, store) => { const db = await values.open(); return new Promise((res, rej) => { const r = db.transaction(store).objectStore(store).count(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); };

// --- a name and its value ---

test("a name set again answers the new value, and the old bytes are gone at once", async () => {
    const s = make();
    await s.set("r1", "rows", "one");
    await s.set("r1", "rows", "two");
    assert.equal(await s.get("r1", "rows"), "two");
    assert.equal(await count(s.values, "rows"), 1);
    assert.equal(await count(s.values, "blobs"), 1);
});

test("two names on the same bytes: deleting one leaves the other readable", async () => {
    const s = make();
    await s.set("r1", "a", "same");
    await s.set("r1", "b", "same");
    assert.equal(await count(s.values, "blobs"), 1);
    await s.vars.applyOps("r1", [{ op: "delete", name: "a" }], "d");
    assert.equal(await s.get("r1", "a"), undefined);
    assert.equal(await s.get("r1", "b"), "same");
});

test("two sets of one name at once leave one whole value and no row without a name", async () => {
    const s = make();
    await Promise.all([s.set("r1", "x", "first"), s.set("r1", "x", "second")]);
    assert.ok(["first", "second"].includes(await s.get("r1", "x")));
    assert.equal(await count(s.values, "rows"), 1);
});

test("names are exact strings, listed by code unit, `__proto__` like any other", async () => {
    const s = make();
    for (const n of ["b", "a", "B", "__proto__", "é", "e\u0301"]) await s.set("r1", n, n);
    assert.deepEqual(await names(s.vars, "r1"), ["B", "__proto__", "a", "b", "e\u0301", "é"]);
    assert.equal(await s.get("r1", "__proto__"), "__proto__");
});

// --- a commit is whole, and applied once ---

test("a commit with a row that is gone applies nothing of it", async () => {
    const s = make();
    await s.set("r1", "old", "1");
    const key = await s.vars.stage("r1", new Blob(["2"]), "json");
    await assert.rejects(s.vars.applyOps("r1", [{ op: "set", name: "new", key, kind: "json" }, { op: "delete", name: "old" }, { op: "set", name: "lost", key: "v0", kind: "json" }], "c"), ValueMissing);
    assert.deepEqual(await names(s.vars, "r1"), ["old"]);
    assert.equal(await s.vars.applied("r1", "c"), false);
});

test("the same commit id a second time changes nothing, and `applied` knows it", async () => {
    const s = make();
    const key = await s.vars.stage("r1", new Blob(["1"]), "json");
    const ops = [{ op: "set", name: "x", key, kind: "json" }];
    await s.vars.applyOps("r1", ops, "c");
    await s.vars.applyOps("r1", [{ op: "delete", name: "x" }], "d");
    await s.vars.applyOps("r1", ops, "c");
    assert.deepEqual(await names(s.vars, "r1"), []);
    assert.equal(await s.vars.applied("r1", "c"), true);
    assert.equal(await s.vars.applied("r2", "c"), false, "another run's commit is not known by its id");
});

test("a name set and deleted in one commit leaves no row", async () => {
    const s = make();
    const key = await s.vars.stage("r1", new Blob(["1"]), "json");
    await s.vars.applyOps("r1", [{ op: "set", name: "x", key, kind: "json" }, { op: "delete", name: "x" }], "c");
    assert.equal(await count(s.values, "rows"), 0);
    assert.equal(await count(s.values, "blobs"), 0);
});

// --- one run and another ---

test("a run cannot name, drop or see a row another run staged", async () => {
    const s = make();
    const key = await s.vars.stage("r1", new Blob(["mine"]), "json");
    await assert.rejects(s.vars.applyOps("r2", [{ op: "set", name: "x", key, kind: "json" }], "c"), ValueMissing);
    await s.vars.drop("r2", [key]);
    await s.vars.applyOps("r1", [{ op: "set", name: "x", key, kind: "json" }], "c");
    assert.equal(await s.get("r1", "x"), "mine");
    assert.deepEqual(await names(s.vars, "r2"), []);
});

test("a value of the store that is not a var cannot be given a name", async () => {
    const s = make();
    const { key } = await s.values.put(new Blob(["a\n1"]), { format: "csv", session: "r1" });
    await assert.rejects(s.vars.applyOps("r1", [{ op: "set", name: "x", key, kind: "json" }], "c"), ValueMissing);
    await s.vars.drop("r1", [key]);
    await s.vars.forget("r1");
    assert.equal((await s.values.get(key)).row.key, key, "and neither drop nor forget takes it");
});

// --- the limits ---

test(`a run holds ${VARS_NAMES} names; one more is refused, and setting one it has is not`, async () => {
    const s = make();
    const ops = [];
    for (let i = 0; i < VARS_NAMES; i++) ops.push({ op: "set", name: `n${i}`, key: await s.vars.stage("r1", new Blob(["v"]), "json"), kind: "json" });
    await s.vars.applyOps("r1", ops, "all");
    await assert.rejects(s.set("r1", "extra", "v"), (e) => e instanceof VarsFull && e.limit === "names" && e.wanted === VARS_NAMES + 1);
    await s.set("r1", "n0", "again");
    assert.equal(await s.get("r1", "n0"), "again");
});

test("a run holds 64 MiB: a shared blob counts whole for each name, an overwritten value does not count", async () => {
    const s = make();
    const half = new Blob([new Uint8Array(VARS_RUN_BYTES / 2)]);
    const put = async (name, id) => s.vars.applyOps("r1", [{ op: "set", name, key: await s.vars.stage("r1", half, "bytes"), kind: "bytes" }], id);
    await put("a", "1");
    await put("b", "2");
    await assert.rejects(put("c", "3"), (e) => e instanceof VarsFull && e.limit === "bytes" && e.wanted === VARS_RUN_BYTES * 1.5);
    await put("b", "4");
    assert.deepEqual(await names(s.vars, "r1"), ["a", "b"]);
});

test("an evicted value leaves its name, marked as not held, and frees the run's bytes", async () => {
    const s = make();
    await s.set("r1", "x", "gone soon");
    s.tick(IDLE_MS);
    await s.values.sweep();
    const [x] = (await s.vars.list("r1")).names;
    assert.equal(x.held, false);
    assert.equal((await s.vars.whyGone(x.key)).reason, "idle");
    await assert.rejects(s.vars.read(x), ValueMissing);
    await s.set("r1", "x", "back");
    assert.equal(await s.get("r1", "x"), "back");
});

// --- when a run's names go ---

test("letting go of a session's pointers keeps its names; forgetting the run deletes them, its staged rows and its marks", async () => {
    const s = make();
    await s.set("r1", "x", "1");
    await s.set("r2", "x", "2");
    await s.vars.stage("r1", new Blob(["staged"]), "json");
    await s.vars.markRestored("r1");
    assert.deepEqual(await s.values.releaseSession("r1"), []);
    assert.equal(await s.get("r1", "x"), "1");
    assert.deepEqual((await s.vars.runs()).sort(), ["r1", "r2"]);
    assert.equal(await s.vars.forget("r1"), 1);
    assert.deepEqual(await s.vars.list("r1"), { names: [], restored: false });
    assert.equal(await s.get("r2", "x"), "2");
    assert.equal(await count(s.values, "rows"), 1);
    assert.deepEqual(await s.vars.runs(), ["r2"]);
});

test("a dropped staged row goes and a named one does not; the sweep takes only staged rows past their hour", async () => {
    const s = make();
    await s.set("r1", "x", "1");
    const [x] = (await s.vars.list("r1")).names;
    const a = await s.vars.stage("r1", new Blob(["a"]), "json");
    await s.vars.drop("r1", [a, x.key]);
    assert.equal(await count(s.values, "rows"), 1);
    await s.vars.stage("r1", new Blob(["b"]), "json");
    s.tick(VARS_STAGED_MS - 1);
    assert.equal(await s.vars.sweep(), 0);
    s.tick(1);
    assert.equal(await s.vars.sweep(), 1);
    assert.equal(await s.get("r1", "x"), "1");
});

test("a restored run says so, and keeps saying it after a set", async () => {
    const s = make();
    await s.vars.markRestored("r1");
    await s.set("r1", "x", "1");
    const { names: n, restored } = await s.vars.list("r1");
    assert.deepEqual([n.length, restored], [1, true]);
});

// --- the upgrade from version 2 ---

test("upgrade: a version 2 database keeps every value, claimed, shared and held, and has no names", async () => {
    const idb = new IDBFactory();
    const db = await new Promise((res, rej) => {
        const req = idb.open("ml-values", 2);
        req.onupgradeneeded = () => {
            const rows = req.result.createObjectStore("rows", { keyPath: "key" });
            rows.createIndex("session", "sessions", { multiEntry: true });
            rows.createIndex("blob", "blob");
            req.result.createObjectStore("blobs");
            req.result.createObjectStore("tombstones", { keyPath: "key" });
        };
        req.onsuccess = () => res(req.result);
        req.onerror = () => rej(req.error);
    });
    const row = (key, sessions, extra = {}) => ({ key, sessions, bytes: 3, blob: "h1", format: "text", createdAt: HOUR, lastReadAt: HOUR, ...extra });
    const tx = db.transaction(["rows", "blobs", "tombstones"], "readwrite");
    tx.objectStore("blobs").put(new Blob(["old"]), "h1");
    for (const r of [row("claimed", ["r1"]), row("shared", ["r1", "r2"]), row("held", ["r1"], { held: true })]) tx.objectStore("rows").put(r);
    tx.objectStore("tombstones").put({ key: "gone", reason: "idle", at: HOUR, bytes: 1 });
    await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
    db.close();

    const s = make({ idb });
    for (const k of ["claimed", "shared", "held"]) assert.equal(await (await s.values.get(k)).blob.text(), "old", k);
    await assert.rejects(s.values.get("gone"), /unread for a day/);
    assert.deepEqual(await s.vars.list("r1"), { names: [], restored: false });
    await s.set("r1", "x", "new");
    assert.equal(await s.get("r1", "x"), "new");
    assert.deepEqual((await s.values.releaseSession("r1")).map((e) => e.key).sort(), ["claimed", "held"], "the old rows are released as before; the name is not");
});
