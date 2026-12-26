// files-delete-journal.test.mjs — the journal of attached files the person deleted (src/sw/sw-file-deletes.ts): its write is the delete, and what a stored payload is read as while an entry is open.
// Spec: docs/spec/FILE_MANAGE.md, "The order of a delete".

import { test } from "node:test";
import assert from "node:assert/strict";
import { resetStateRegistry } from "../src/state-registry.ts";

let n = 0;
/** A fresh worker's journal over `stored`, the browser's storage.local; `hold` and `fail` act on its writes, `failRead` on its reads. */
async function worker(stored = {}) {
    const ctl = { stored, fail: false, failRead: false, hold: null, sets: 0 };
    const local = {
        get: async (keys) => { if (ctl.failRead) throw new Error("storage"); return structuredClone(Object.fromEntries(keys.filter((k) => k in stored).map((k) => [k, stored[k]]))); },
        set: async (o) => { ctl.sets++; if (ctl.hold) await ctl.hold; if (ctl.fail) throw new Error("full"); Object.assign(stored, structuredClone(o)); },
    };
    resetStateRegistry();   // it refuses the second copy of the module
    const j = await import(`../src/sw/sw-file-deletes.ts?worker=${++n}`);
    globalThis.chrome = { storage: { local } };
    await j.fileDeletesReady();
    return { ...j, ctl };
}
const rec = (id, over = {}) => ({ id, name: `${id}.txt`, size: 3, turn: 1, at: 5, by: "person", ...over });
const entry = (session, id) => ({ session, record: rec(id), keys: [`v${id}`] });
const file = (id) => ({ id, name: `${id}.txt`, bytes: 3, turn: 1, data: `v${id}`, doc: `v${id}` });
const payload = (...ids) => ({ task: "t", builtBy: "worker", files: ids.map(file) });
const names = (p) => ({ files: (p.files ?? []).map((f) => f.id), gone: (p.deletedFiles ?? []).map((d) => d.id) });

// --- the write is the delete ---

test("nothing has changed until the journal write lands, and the copies in memory change before any reader runs", async () => {
    const w = await worker();
    let release; w.ctl.hold = new Promise((r) => { release = r; });
    const p = payload("a", "b");
    let inMemory = p;
    const done = w.openFileDelete(entry("s", "a"), () => { inMemory = w.withoutFile(inMemory, rec("a")); });
    const seen = [];
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(names(inMemory), { files: ["a", "b"], gone: [] });
    assert.deepEqual(names(w.withDeletes("s", p)), { files: ["a", "b"], gone: [] }, "a stored payload read meanwhile is as it was");
    release();
    await done.then(() => seen.push(names(inMemory)));
    assert.deepEqual(seen, [{ files: ["b"], gone: ["a"] }]);
    assert.deepEqual(names(w.withDeletes("s", p)), { files: ["b"], gone: ["a"] });
    assert.deepEqual(w.ctl.stored[w.FILE_DELETES_KEY], [entry("s", "a")]);
});

test("a failed journal write rejects, changes nothing, and the next delete works", async () => {
    const w = await worker();
    w.ctl.fail = true;
    let landed = 0;
    await assert.rejects(w.openFileDelete(entry("s", "a"), () => landed++), /full/);
    assert.equal(landed, 0);
    assert.deepEqual(w.openFileDeletes(), []);
    assert.deepEqual(names(w.withDeletes("s", payload("a"))), { files: ["a"], gone: [] });
    w.ctl.fail = false;
    await w.openFileDelete(entry("s", "b"), () => landed++);
    assert.equal(landed, 1);
    assert.deepEqual(w.openFileDeletes(), [entry("s", "b")]);
});

test("deletes asked for at once are all kept", async () => {
    const w = await worker();
    await Promise.all(["a", "b", "c"].map((id) => w.openFileDelete(entry("s", id), () => {})));
    assert.deepEqual(w.ctl.stored[w.FILE_DELETES_KEY].map((e) => e.record.id), ["a", "b", "c"]);
});

test("one entry past the most that may be open is refused with nothing written, and one more fits once an entry closes", async () => {
    const w = await worker();
    const all = Array.from({ length: w.FILE_DELETES_MAX }, (_, i) => entry("s", `f${i}`));
    for (const e of all) await w.openFileDelete(e, () => {});
    const sets = w.ctl.sets;
    await assert.rejects(w.openFileDelete(entry("s", "over"), () => assert.fail("landed")), /too many/);
    assert.equal(w.ctl.sets, sets);
    await w.closeFileDelete(all[0]);
    await w.openFileDelete(entry("s", "over"), () => {});
    assert.equal(w.openFileDeletes().length, w.FILE_DELETES_MAX);
});

// --- the next worker ---

test("an entry left open is applied to a payload the next worker reads, by the file's id and its session alone", async () => {
    const first = await worker();
    await first.openFileDelete(entry("s", "a"), () => {});
    const w = await worker(first.ctl.stored);
    assert.deepEqual(w.openFileDeletes(), [entry("s", "a")]);
    assert.deepEqual(names(w.withDeletes("s", payload("a", "b"))), { files: ["b"], gone: ["a"] });
    assert.deepEqual(names(w.withDeletes("other", payload("a"))), { files: ["a"], gone: [] });
    const sameName = { ...payload(), files: [{ ...file("z"), name: "a.txt" }] };
    assert.deepEqual(names(w.withDeletes("s", sameName)).files, ["z"], "a file of the same name stays");
    const once = w.withDeletes("s", payload("a", "b"));
    assert.deepEqual(w.withDeletes("s", once), once, "applied twice, nothing more changes");
});

test("a finished entry is out of storage: this worker still applies it to a payload read before it finished, the next keeps what a restore brings", async () => {
    const w = await worker();
    const e = entry("s", "a");
    await w.openFileDelete(e, () => {});
    await w.closeFileDelete(e);
    assert.deepEqual(w.ctl.stored[w.FILE_DELETES_KEY], []);
    assert.deepEqual(names(w.withDeletes("s", payload("a"))), { files: [], gone: ["a"] });
    const next = await worker(w.ctl.stored);
    assert.deepEqual(names(next.withDeletes("s", payload("a"))), { files: ["a"], gone: [] });
});

test("a journal that could not be read refuses a delete instead of writing over it, and is read again at the next ask", async () => {
    const stored = { ml_file_deletes: [entry("s", "a")] };
    const w = await worker({});
    resetStateRegistry();
    const j = await import(`../src/sw/sw-file-deletes.ts?worker=${++n}`);
    w.ctl.failRead = true;
    Object.assign(w.ctl.stored, stored);
    assert.equal(await j.fileDeletesReady(), false);
    await assert.rejects(j.openFileDelete(entry("s", "b"), () => assert.fail("landed")), /could not be read/);
    assert.deepEqual(w.ctl.stored.ml_file_deletes, [entry("s", "a")]);
    w.ctl.failRead = false;
    assert.equal(await j.fileDeletesReady(), true);
    assert.deepEqual(j.openFileDeletes(), [entry("s", "a")]);
});

test("a stored entry of another shape is dropped, and the rest are kept", async () => {
    const w = await worker({ ml_file_deletes: [null, 3, { session: "s" }, { session: "s", record: rec("x"), keys: [1] }, entry("s", "a")] });
    assert.deepEqual(w.openFileDeletes(), [entry("s", "a")]);
});

// --- the session goes ---

test("deleting a session takes its entries, open and finished, names their keys, and leaves another session's", async () => {
    const w = await worker();
    await w.openFileDelete(entry("s", "a"), () => {});
    await w.openFileDelete(entry("s", "b"), () => {});
    await w.openFileDelete(entry("other", "c"), () => {});
    await w.closeFileDelete(entry("s", "b"));
    assert.deepEqual(await w.forgetFileDeletes("s"), ["va"]);
    assert.deepEqual(w.ctl.stored[w.FILE_DELETES_KEY], [entry("other", "c")]);
    assert.deepEqual(names(w.withDeletes("s", payload("a", "b"))), { files: ["a", "b"], gone: [] }, "a session restored later under that id keeps its files");
});
