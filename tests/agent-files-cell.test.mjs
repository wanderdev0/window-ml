// AGENT FILES, A CELL'S SCOPE (src/session/agent-files.ts; FILE_ATTACHMENTS.md, "A cell's edits as diffs"): the before rows a
// scoped commit leaves, the byte bounds on what they keep, the shared mark, the drops, the v1 -> v2 upgrade and a blocked
// upgrade. On fake-indexeddb with a fresh factory per test; the blob store is counted through a second connection.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { AgentFiles, AgentFilesError, BEFORE_FILE_MAX, BEFORE_CELL_MAX } from "../src/session/agent-files.ts";

const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
const T = { timeout: 15000 };
const DB = "t";

/** A store on its own factory; every commit hides nothing. */
function setup(o = {}) {
    const idb = new IDBFactory();
    const store = new AgentFiles({ idb, dbName: DB, now: () => 1000, ...o });
    const commit = store.commit.bind(store);
    store.commit = (s, ops, opts) => commit(s, ops, { hidden: () => false, ...opts });
    return { store, idb };
}
const put = (path, s) => ({ op: "put", path, data: new Blob([s]) });
const bigBlob = (n, ch = "x") => new Blob([ch.repeat(n)]);

/** How many records one object store of the store's database holds, read through a second connection. */
async function count(idb, name) {
    const db = await new Promise((res, rej) => { const r = idb.open(DB); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    try {
        return await new Promise((res, rej) => { const r = db.transaction(name).objectStore(name).count(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    } finally { db.close(); }
}
const blobs = (idb) => count(idb, "blobs");
const byPath = (rows) => Object.fromEntries(rows.map((r) => [r.path, r]));

// --- first touch: put, unlink, rename ---

test("a put over an existing file records its before side (existed, size, version) and keeps the old bytes", T, async () => {
    const { store } = setup();
    await store.commit("s", [put("f", "old text")]);
    const old = await store.node("s", "f");
    await store.commit("s", [put("f", "new!")], { scopes: ["A"] });
    const rows = await store.cellRead("s", "A");
    assert.equal(rows.length, 1);
    const r = rows[0];
    assert.equal(r.path, "f");
    assert.equal(r.before.existed, true);
    assert.equal(r.before.size, 8);
    assert.equal(r.before.version, old.version);
    assert.equal(await r.before.blob.text(), "old text");
    assert.equal(r.after.existed, true);
    assert.equal(r.after.size, 4);
    assert.equal(await r.after.blob.text(), "new!");
    assert.equal(r.shared, false);
});

test("a put of a new path records a before side that did not exist", T, async () => {
    const { store } = setup();
    await store.commit("s", [put("n", "fresh")], { scopes: ["A"] });
    const [r] = await store.cellRead("s", "A");
    assert.equal(r.path, "n");
    assert.equal(r.before.existed, false);
    assert.equal(r.before.size, 0);
    assert.equal(r.before.blob, undefined);
    assert.equal(r.after.existed, true);
    assert.equal(r.after.size, 5);
});

test("an unlink records the file as it was, kept, and an after side that does not exist", T, async () => {
    const { store, idb } = setup();
    await store.commit("s", [put("gone", "bye bye")]);
    const before = await blobs(idb);
    await store.commit("s", [{ op: "unlink", path: "gone" }], { scopes: ["A"] });
    const [r] = await store.cellRead("s", "A");
    assert.equal(r.path, "gone");
    assert.equal(r.before.existed, true);
    assert.equal(await r.before.blob.text(), "bye bye");
    assert.equal(r.after.existed, false);
    assert.equal(r.after.size, 0);
    assert.equal(await blobs(idb), before, "the unlinked file's blob is kept for the cell, not deleted");
});

test("a rename records both paths: the source as it was and gone, the destination as it was and now holding the file", T, async () => {
    const { store } = setup();
    await store.commit("s", [put("from", "moving")]);
    await store.commit("s", [{ op: "rename", from: "from", to: "to" }], { scopes: ["A"] });
    const m = byPath(await store.cellRead("s", "A"));
    assert.deepEqual(Object.keys(m).sort(), ["from", "to"]);
    assert.equal(m.from.before.existed, true);
    assert.equal(m.from.before.size, 6);
    assert.equal(await m.from.before.blob.text(), "moving", "the original is still stored under the new path");
    assert.equal(m.from.after.existed, false);
    assert.equal(m.to.before.existed, false);
    assert.equal(m.to.after.existed, true);
    assert.equal(m.to.after.size, 6);
});

test("a rename over an existing file keeps the overwritten file's bytes as the destination's before side", T, async () => {
    const { store } = setup();
    await store.commit("s", [put("a", "AAAA"), put("b", "bbbbbb")]);
    await store.commit("s", [{ op: "rename", from: "a", to: "b" }], { scopes: ["A"] });
    const m = byPath(await store.cellRead("s", "A"));
    assert.equal(m.b.before.existed, true);
    assert.equal(await m.b.before.blob.text(), "bbbbbb");
    assert.equal(await m.b.after.blob.text(), "AAAA");
});

test("the first touch in a scope is the before side: a second write of the path in the cell leaves it, and drops the intermediate blob", T, async () => {
    const { store, idb } = setup();
    await store.commit("s", [put("f", "original")]);
    await store.commit("s", [put("f", "middle")], { scopes: ["A"] });
    await store.commit("s", [put("f", "last")], { scopes: ["A"] });
    const rows = await store.cellRead("s", "A");
    assert.equal(rows.length, 1);
    assert.equal(await rows[0].before.blob.text(), "original");
    assert.equal(await rows[0].after.blob.text(), "last");
    assert.equal(await blobs(idb), 2, "the file as it is and the kept original; the middle version is gone");
});

test("a commit with a scope touches only what it names: a mkdir and an untouched file leave no row", T, async () => {
    const { store } = setup();
    await store.commit("s", [put("keep", "same")]);
    await store.commit("s", [{ op: "mkdir", path: "d" }, put("d/x", "y")], { scopes: ["A"] });
    assert.deepEqual((await store.cellRead("s", "A")).map((r) => r.path), ["d/x"]);
});

test("rows are per session: another session's scope of the same id reads nothing", T, async () => {
    const { store } = setup();
    await store.commit("s", [put("f", "x")], { scopes: ["A"] });
    assert.equal((await store.cellRead("s", "A")).length, 1);
    assert.deepEqual(await store.cellRead("other", "A"), []);
});

test("a folder renamed in one cell: every file under it shows as gone at the old path and new at the new one", T, async () => {
    const { store } = setup();
    await store.commit("s", [{ op: "mkdir", path: "d" }, put("d/a", "aa"), put("d/b", "bbb")]);
    await store.commit("s", [{ op: "rename", from: "d", to: "e" }], { scopes: ["A"] });
    const m = byPath(await store.cellRead("s", "A"));
    assert.deepEqual(Object.keys(m).sort(), ["d/a", "d/b", "e/a", "e/b"]);
    for (const [p, size] of [["a", 2], ["b", 3]]) {
        assert.equal(m[`d/${p}`].before.existed, true);
        assert.equal(m[`d/${p}`].before.size, size);
        assert.equal(m[`d/${p}`].after.existed, false);
        assert.equal(m[`e/${p}`].before.existed, false);
        assert.equal(m[`e/${p}`].after.existed, true);
        assert.equal(m[`e/${p}`].after.size, size);
    }
});

// --- what is kept: BEFORE_FILE_MAX and BEFORE_CELL_MAX ---

test("a replaced file at BEFORE_FILE_MAX is kept; one byte over is not: its row is stat-only and its blob is deleted", T, async () => {
    const { store, idb } = setup();
    await store.commit("s", [{ op: "put", path: "fits", data: bigBlob(BEFORE_FILE_MAX) }, { op: "put", path: "over", data: bigBlob(BEFORE_FILE_MAX + 1) }]);
    assert.equal(await blobs(idb), 2);
    await store.commit("s", [put("fits", "a"), put("over", "b")], { scopes: ["A"] });
    const m = byPath(await store.cellRead("s", "A"));
    assert.equal(m.fits.before.size, BEFORE_FILE_MAX);
    assert.ok(m.fits.before.blob, "kept");
    assert.equal(m.over.before.existed, true);
    assert.equal(m.over.before.size, BEFORE_FILE_MAX + 1);
    assert.ok(m.over.before.version);
    assert.equal(m.over.before.blob, undefined, "over the file cap: stat only");
    assert.equal(await blobs(idb), 3, "2 new files + the one kept copy; the over-cap original was deleted");
});

test("an unlinked file over BEFORE_FILE_MAX is deleted as without a cell and its row is stat-only", T, async () => {
    const { store, idb } = setup();
    await store.commit("s", [{ op: "put", path: "big", data: bigBlob(BEFORE_FILE_MAX + 5) }]);
    await store.commit("s", [{ op: "unlink", path: "big" }], { scopes: ["A"] });
    const [r] = await store.cellRead("s", "A");
    assert.equal(r.before.existed, true);
    assert.equal(r.before.size, BEFORE_FILE_MAX + 5);
    assert.equal(r.before.blob, undefined);
    assert.equal(await blobs(idb), 0);
});

test("a cell keeps at most BEFORE_CELL_MAX of before copies across its files: the files past the total are stat-only", T, async () => {
    const { store, idb } = setup();
    const MiB = 1024 * 1024;
    const n = BEFORE_CELL_MAX / MiB + 1;   // one more than fits
    await store.commit("s", Array.from({ length: n }, (_, i) => ({ op: "put", path: `f${i}`, data: bigBlob(MiB, String(i)) })));
    await store.commit("s", Array.from({ length: n }, (_, i) => put(`f${i}`, "new")), { scopes: ["A"] });
    const rows = await store.cellRead("s", "A");
    assert.equal(rows.length, n);
    const kept = rows.filter((r) => r.before.blob);
    assert.equal(kept.length, n - 1);
    assert.equal(kept.reduce((t, r) => t + r.before.size, 0), BEFORE_CELL_MAX);
    const stat = rows.filter((r) => !r.before.blob);
    assert.equal(stat.length, 1);
    assert.equal(stat[0].before.size, MiB, "its size is still reported");
    assert.equal(await blobs(idb), n + (n - 1), "the new files and the kept copies only");
});

test("the cell total is per scope: another scope keeps its own copies up to the bound", T, async () => {
    const { store } = setup();
    const MiB = 1024 * 1024;
    const n = BEFORE_CELL_MAX / MiB;
    await store.commit("s", Array.from({ length: 2 * n }, (_, i) => ({ op: "put", path: `f${i}`, data: bigBlob(MiB, "z") })));
    await store.commit("s", Array.from({ length: n }, (_, i) => put(`f${i}`, "a")), { scopes: ["A"] });
    await store.commit("s", Array.from({ length: n }, (_, i) => put(`f${n + i}`, "b")), { scopes: ["B"] });
    for (const sc of ["A", "B"]) assert.equal((await store.cellRead("s", sc)).filter((r) => r.before.blob).length, n, sc);
});

// --- shared ---

test("a path a second scope touches is shared in both scopes; a path only one touched is not", T, async () => {
    const { store } = setup();
    await store.commit("s", [put("both", "0"), put("onlyA", "0"), put("onlyB", "0")]);
    await store.commit("s", [put("both", "A"), put("onlyA", "A")], { scopes: ["A"] });
    await store.commit("s", [put("both", "B"), put("onlyB", "B")], { scopes: ["B"] });
    const a = byPath(await store.cellRead("s", "A")), b = byPath(await store.cellRead("s", "B"));
    assert.equal(a.both.shared, true);
    assert.equal(b.both.shared, true);
    assert.equal(a.onlyA.shared, false);
    assert.equal(b.onlyB.shared, false);
});

test("a path a commit with no scope touches while a scope has it is shared; an unscoped write before the scope's first touch is not", T, async () => {
    const { store } = setup();
    await store.commit("s", [put("early", "0"), put("late", "0")]);
    await store.commit("s", [put("early", "pre")]);   // before the cell: just the file's state
    await store.commit("s", [put("early", "A"), put("late", "A")], { scopes: ["A"] });
    await store.commit("s", [put("late", "ext")]);   // while the cell is open
    const m = byPath(await store.cellRead("s", "A"));
    assert.equal(m.early.shared, false);
    assert.equal(m.late.shared, true);
});

test("an unscoped unlink or rename of a path a scope touched marks it shared", T, async () => {
    const { store } = setup();
    await store.commit("s", [put("u", "0"), put("r", "0")]);
    await store.commit("s", [put("u", "A"), put("r", "A")], { scopes: ["A"] });
    await store.commit("s", [{ op: "unlink", path: "u" }, { op: "rename", from: "r", to: "r2" }]);
    const m = byPath(await store.cellRead("s", "A"));
    assert.equal(m.u.shared, true);
    assert.equal(m.r.shared, true);
});

test("two scopes in one commit: every row of the commit is shared, in both scopes", T, async () => {
    const { store } = setup();
    await store.commit("s", [put("x", "0")]);
    await store.commit("s", [put("x", "1"), put("y", "1")], { scopes: ["A", "B"] });
    for (const sc of ["A", "B"]) {
        const rows = await store.cellRead("s", sc);
        assert.deepEqual(rows.map((r) => r.path).sort(), ["x", "y"], sc);
        assert.ok(rows.every((r) => r.shared), sc);
    }
});

// --- an aborted commit ---

test("CONTROL (passes on the stubs): an aborted scoped commit leaves the old file readable, no kept copy and no row", T, async () => {
    const { store, idb } = setup();
    await store.commit("s", [put("f", "old")]);
    const was = await store.node("s", "f");
    const n = await blobs(idb);
    await assert.rejects(store.commit("s", [put("f", "new"), { op: "unlink", path: "missing" }], { scopes: ["A"] }), (e) => e instanceof AgentFilesError && e.code === "ENOENT");
    const now = await store.node("s", "f");
    assert.equal(now.version, was.version);
    assert.equal(await (await store.blob(now.blob)).text(), "old", "old or new, never neither");
    assert.equal(await blobs(idb), n, "no kept copy and no half-written new blob");
    assert.deepEqual(await store.cellRead("s", "A"), []);
});

test("an aborted scoped commit after a successful one in the same scope leaves the first commit's row and the file as that commit left it", T, async () => {
    const { store, idb } = setup();
    await store.commit("s", [put("f", "v0")]);
    await store.commit("s", [put("f", "v1")], { scopes: ["A"] });
    await assert.rejects(store.commit("s", [put("f", "v2"), { op: "unlink", path: "missing" }], { scopes: ["A"] }));
    const rows = await store.cellRead("s", "A");
    assert.equal(rows.length, 1, "the first commit's row stands");
    assert.equal(await rows[0].before.blob.text(), "v0");
    assert.equal(await rows[0].after.blob.text(), "v1");
    assert.equal(await blobs(idb), 2);
});

// --- drops ---

test("cellDrop removes the scope's rows and its kept copies in one go, and leaves another scope's alone", T, async () => {
    const { store, idb } = setup();
    await store.commit("s", [put("a", "AAA"), put("b", "BBB")]);
    await store.commit("s", [put("a", "a2")], { scopes: ["A"] });
    await store.commit("s", [put("b", "b2")], { scopes: ["B"] });
    assert.equal(await blobs(idb), 4);
    assert.equal((await store.cellRead("s", "A")).length, 1, "the row is there before the drop");
    await store.cellDrop("s", "A");
    assert.deepEqual(await store.cellRead("s", "A"), []);
    assert.equal(await blobs(idb), 3, "A's kept copy is gone");
    assert.equal((await store.cellRead("s", "B")).length, 1);
    const n = await store.node("s", "a");
    assert.equal(await (await store.blob(n.blob)).text(), "a2", "the files themselves stand");
});

test("a cellDrop of a scope with no rows does nothing", T, async () => {
    const { store } = setup();
    await store.commit("s", [put("a", "x")]);
    await store.cellDrop("s", "nope");
    assert.equal((await store.all("s")).length, 1);
});

test("cellDropAll removes every scope's rows and kept copies, across sessions, and says how many rows went", T, async () => {
    const { store, idb } = setup();
    await store.commit("s", [put("a", "AAA"), put("b", "BBB")]);
    await store.commit("t", [put("c", "CCC")]);
    await store.commit("s", [put("a", "1"), put("b", "2")], { scopes: ["A"] });
    await store.commit("t", [put("c", "3")], { scopes: ["B"] });
    assert.equal(await blobs(idb), 6);
    assert.equal(await store.cellDropAll(), 3);
    assert.deepEqual(await store.cellRead("s", "A"), []);
    assert.deepEqual(await store.cellRead("t", "B"), []);
    assert.equal(await blobs(idb), 3, "only the three current files' blobs remain");
    assert.equal(await store.cellDropAll(), 0, "nothing left to drop");
});

test("forgetSessionSized drops that session's rows and kept copies, and no other session's", T, async () => {
    const { store, idb } = setup();
    await store.commit("s", [put("a", "AAA")]);
    await store.commit("t", [put("c", "CCC")]);
    await store.commit("s", [put("a", "1")], { scopes: ["A"] });
    await store.commit("t", [put("c", "3")], { scopes: ["B"] });
    assert.equal((await store.cellRead("s", "A")).length, 1);
    await store.forgetSessionSized("s");
    assert.deepEqual(await store.cellRead("s", "A"), []);
    assert.equal(await blobs(idb), 2, "t's file and t's kept copy");
    assert.equal((await store.cellRead("t", "B")).length, 1);
    await store.forgetSession("t");
    assert.equal(await blobs(idb), 0);
    assert.equal(await count(idb, "cells") + await count(idb, "before"), 0, "no row of either new store is left");
});

// --- a hide predicate that throws at the drop ---

test("a hide predicate that throws at the drop fails closed: the row is `nocopy`, keeps no bytes, and adds nothing to the cell's total", T, async () => {
    const { store } = setup();
    const MiB = 1024 * 1024;
    const n = BEFORE_CELL_MAX / MiB;   // the visible files alone fill the cell's total exactly; one kept byte more costs one of them its copy
    const names = Array.from({ length: n }, (_, i) => `m${i}`);
    await store.commit("s", [...names, "boom"].map((p, i) => ({ op: "put", path: p, data: bigBlob(MiB, String(i % 10)) })));
    // The guard's ask of a path answers false; the drop's second ask of `boom` throws.
    const asked = new Map();
    const hidden = (p) => { const k = (asked.get(p) ?? 0) + 1; asked.set(p, k); if (p === "boom" && k > 1) throw new Error("hide rule unreadable"); return false; };
    await store.commit("s", [...names, "boom"].map((p) => put(p, "new")), { scopes: ["A"], hidden });
    assert.ok(asked.get("boom") > 1, "the fixture: the predicate was asked again at the drop");
    const rows = byPath(await store.cellRead("s", "A"));
    assert.equal(rows.boom.before.nocopy, true);
    assert.equal(rows.boom.before.blob, undefined, "no before copy kept");
    for (const p of names) assert.ok(rows[p].before.blob, `${p} keeps its copy: the throwing path charged no bytes`);
});

// --- the upgrade ---

/** A version-1 database exactly as the code before this change wrote it: three stores, no cells, no before. */
async function writeV1(idb, files) {
    const db = await new Promise((res, rej) => {
        const r = idb.open(DB, 1);
        r.onupgradeneeded = () => {
            const d = r.result;
            const nodes = d.createObjectStore("nodes", { keyPath: ["session", "path"] });
            nodes.createIndex("session", "session");
            nodes.createIndex("parent", ["session", "parent"]);
            d.createObjectStore("blobs");
            d.createObjectStore("lost", { autoIncrement: true }).createIndex("session", "session");
        };
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
    });
    const tx = db.transaction(["nodes", "blobs"], "readwrite");
    for (const [path, text, i] of files) {
        tx.objectStore("blobs").put(new Blob([text]), `b${i}`);
        tx.objectStore("nodes").put({ session: "s", path, parent: "", kind: "file", size: text.length, mtimeMs: 5, birthtimeMs: 5, version: `w${i}`, blob: `b${i}` });
    }
    await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
    return db;
}

test("UPGRADE: a database the version-1 code wrote opens under the new store at version 3 with every file readable and no cell rows", T, async () => {
    const idb = new IDBFactory();
    (await writeV1(idb, [["a.txt", "alpha", 1], ["b.txt", "bravo!", 2]])).close();
    const store = new AgentFiles({ idb, dbName: DB });
    for (const [p, text, v] of [["a.txt", "alpha", "w1"], ["b.txt", "bravo!", "w2"]]) {
        const n = await store.node("s", p);
        assert.equal(n.version, v);
        assert.equal(await (await store.blob(n.blob)).text(), text);
    }
    assert.deepEqual(await store.cellRead("s", "any"), []);
    const db = await new Promise((res, rej) => { const r = idb.open(DB); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    try {
        assert.equal(db.version, 3);
        assert.ok(db.objectStoreNames.contains("cells"), "cells store");
        assert.ok(db.objectStoreNames.contains("before"), "before store");
        assert.ok(db.objectStoreNames.contains("system"), "system store");
        for (const s of ["nodes", "blobs", "lost"]) assert.ok(db.objectStoreNames.contains(s), s);
    } finally { db.close(); }
    await store.commit("s", [put("a.txt", "changed")], { hidden: () => false, scopes: ["A"] });
    assert.equal(await (await store.cellRead("s", "A"))[0].before.blob.text(), "alpha");
});

test("BLOCKED upgrade: an older connection that never closes makes the open reject within blockedMs, and nothing hangs", T, async () => {
    const idb = new IDBFactory();
    const held = await writeV1(idb, [["a.txt", "alpha", 1]]);   // held open, no onversionchange handler
    const store = new AgentFiles({ idb, dbName: DB, blockedMs: 50 });
    const t0 = Date.now();
    const outcome = await Promise.race([
        store.node("s", "a.txt").then(() => "opened", (e) => `rejected:${e?.message ?? e}`),
        new Promise((res) => setTimeout(() => res("hung"), 3000)),
    ]);
    held.close();
    try { (await store.db).close(); } catch { /* the open never completed */ }
    assert.match(outcome, /^rejected/, `the open must reject, got ${outcome}`);
    assert.ok(Date.now() - t0 < 2500, "and soon");
});

test("a connection the store holds closes on versionchange, so a newer opener is not blocked by it", T, async () => {
    const { store, idb } = setup();
    await store.commit("s", [put("f", "x")]);   // the store's connection is open
    let req;
    try {
        const outcome = await Promise.race([
            new Promise((res) => { req = idb.open(DB, 99); req.onupgradeneeded = () => {}; req.onblocked = () => res("blocked"); req.onsuccess = () => res("opened"); req.onerror = () => res("error"); }),
            new Promise((res) => { const t = setTimeout(() => res("hung"), 2000); t.unref?.(); }),
        ]);
        assert.equal(outcome, "opened");
    } finally {
        // A blocked request keeps retrying until every older connection closes: close them, so a red row ends.
        try { (await store.db).close(); } catch { /* not open */ }
        try { req?.result?.close?.(); } catch { /* still pending */ }
    }
});
