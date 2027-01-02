// snapshot-host.test.mjs — saved Python states on disk: written whole, believed only once checked, deleted with a record (src/python/snapshot-host.ts).

// The image's memory is a few bytes here: no worker runs. tests/snapshot-worker.test.mjs is the worker's half.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";
import { AgentFiles, PYTHON_STATE } from "../src/session/agent-files.ts";
import { SnapshotStore, libraryGone } from "../src/python/snapshot-host.ts";
import { SNAPSHOT_KEY_DB, readMark, writeMark } from "../src/python/snapshot-key.ts";

const BUILD = { core: "b1", wasm: "aa", lock: "bb", code: "cc" }, BROWSER = { version: "151.0.1.2", os: "macOS 15", arch: "arm" };
const LIB = { name: "mylib", sha256: "1".repeat(64), names: ["a", "b"] };
const image = (loads = []) => ({ state: { heap: 1 }, seed: 5, loads, notes: { ns: "run-1", cells: 2, dialect: true, completer: false } });
const given = (over = {}) => ({ image: image(over.loads), packed: new Blob([new Uint8Array(over.bytes ?? 64).fill(7)]), outside: false, bridged: false, ...over });

let files, notes, clock, at;
/** The store of one browser and one build of the extension, over the same databases. */
const store = (over = {}) => new SnapshotStore({ files, build: async () => at.build, browser: async () => at.browser, note: (session, n) => notes.push([session, n]), now: () => clock, ...over });
beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    clock = 1000; notes = []; at = { build: BUILD, browser: BROWSER };
    files = new AgentFiles({ now: () => clock });
});
const put = async (session = "s1", over = {}, st = store()) => st.save(session, await st.begin(session), given(over), () => false);
const there = async (session = "s1") => (await files.system(session)).length === 1;
const reasons = () => notes.map(([, n]) => [n.kind, n.reason]);

// --- save and read back ---

test("what was saved is what is read: the record, the memory, and clean until a cell comes", async () => {
    assert.equal(await put("s1", { outside: true, loads: [{ kind: "library", ...LIB }] }), true);
    const o = await store().openFor("s1", [LIB]);
    assert.deepEqual([o.record.session, o.record.takenAt, o.record.outside, o.record.bridged, o.record.image.seed], ["s1", 1000, true, false, 5]);
    assert.deepEqual([...o.packed], Array(64).fill(7));
    assert.equal(o.clean, true);
    await store().cellComes("s1");
    assert.equal((await store().openFor("s1", [LIB])).clean, false);
    assert.equal(await store().openFor("s2", []), null);
    assert.deepEqual(notes, []);
});

test("a second save replaces the first and is clean again; one cut off leaves the first, no longer clean", async () => {
    await put();
    await store().cellComes("s1");
    clock = 2000;
    await put();
    let o = await store().openFor("s1", []);
    assert.deepEqual([o.record.takenAt, o.clean], [2000, true]);
    await store().cellComes("s1");
    clock = 3000;
    const cut = store({ files: { system: (s) => files.system(s), blob: (k) => files.blob(k), systemDelete: (...a) => files.systemDelete(...a), systemPut: async () => { throw new Error("cut off"); } } });
    await assert.rejects(put("s1", {}, cut));
    o = await store().openFor("s1", []);
    assert.deepEqual([o.record.takenAt, o.clean], [2000, false]);
});

// --- a save that is not made ---

test("a delete while it is being written wins, and so does a run that went away", async () => {
    await put();
    const st = store(), was = await st.begin("s1");
    await files.systemDelete("s1", PYTHON_STATE);
    assert.equal(await st.save("s1", was, given(), () => false), false);
    assert.equal(await there(), false);
    assert.equal(await st.save("s1", null, given(), () => true), false);
    assert.equal(await there(), false);
    assert.deepEqual(reasons(), [["snapshot-skip", "given-up"], ["snapshot-skip", "given-up"]]);
});

test("a browser that leaves out a value gives no image, and restores none", async () => {
    at.browser = null;
    assert.equal(await put(), false);
    assert.deepEqual(reasons(), [["snapshot-skip", "browser"]]);
    at.browser = BROWSER;
    await put();
    at.browser = null;
    assert.equal(await store().openFor("s1", []), null);
    assert.deepEqual(reasons()[1], ["snapshot-refused", "browser"]);
});

// --- the total ---

test("past the total the oldest image goes first, never the session's own, each with a record", async () => {
    await put("old"); clock = 2000; await put("mid"); clock = 3000; await put("new");
    const one = (await files.system("old"))[0].size;
    notes = []; clock = 4000;
    await put("new", {}, store({ max: one * 2 + 10 }));
    assert.deepEqual([await there("old"), await there("mid"), await there("new")], [false, true, true]);
    assert.deepEqual(notes, [["old", { kind: "snapshot-evict", reason: "budget", session: "old", bytes: one }]]);
    assert.equal(await readMark("old"), undefined);
});

// --- refused, and deleted ---

/** Put other bytes in place of the stored file. */
const replace = async (change) => {
    const [n] = await files.system("s1"), b = new Uint8Array(await (await files.blob(n.blob)).arrayBuffer());
    await files.systemPut("s1", PYTHON_STATE, new Blob([change(b)]), n.version);
};
const flip = (i) => (b) => { b[i < 0 ? b.length + i : i] ^= 1; return b; };
for (const [what, reason, change] of [
    ["a byte of the memory changed", "mac", () => replace(flip(-1))],
    ["a byte of the record changed", "mac", () => replace(flip(30))],
    ["the outside mark turned off in the record", "mac", () => replace((b) => new TextEncoder().encode(new TextDecoder("latin1").decode(b).replace('"outside":true,', '"outside":false')))],
    ["cut short", "mac", () => replace((b) => b.subarray(0, b.length - 1))],
    ["nothing in it", "mac", () => replace(() => new Uint8Array())],
    ["another session's file", "mac", async () => { await put("s2"); const [n] = await files.system("s2"), b = new Uint8Array(await (await files.blob(n.blob)).arrayBuffer()); await replace(() => b); }],
    ["the key lost", "mac", () => new Promise((r) => { indexedDB.deleteDatabase(SNAPSHOT_KEY_DB).onsuccess = r; })],
    ...Object.keys(BUILD).map((k) => [`another ${k}`, "build", () => { at.build = { ...BUILD, [k]: "other" }; }]),
    ["a build that says more than the image does", "build", () => { at.build = { ...BUILD, more: "x" }; }],
    ["a build of which nothing is known", "build", () => { at.build = {}; }],
    ...Object.keys(BROWSER).map((k) => [`another browser ${k}`, "browser", () => { at.browser = { ...BROWSER, [k]: "other" }; }]),
    ["a restore that never finished", "restore-unfinished", async () => { const o = await store().openFor("s1", []); await store().restoring("s1", o, true); }],
]) test(`${what}: refused as ${reason}, deleted, one record`, async () => {
    await put("s1", { outside: true });
    await change();
    assert.equal(await store().openFor("s1", []), null);
    assert.equal(await there(), false);
    assert.deepEqual(reasons(), [["snapshot-refused", reason]]);
});

for (const [field, over] of [["build", { build: async () => undefined }], ["browser", { browser: async () => ({}) }]])
    test(`UPGRADE: an image written by a build that recorded no ${field} is refused as ${field}, never read as a match`, async () => {
        const old = store(over);
        assert.equal(await old.save("s1", await old.begin("s1"), given(), () => false), true);
        assert.equal(await store().openFor("s1", []), null);
        assert.equal(await there(), false);
        assert.deepEqual(reasons(), [["snapshot-refused", field]]);
    });

test("a restore that did finish leaves the image as it was, clean or not", async () => {
    await put();
    for (const clean of [true, false]) {
        if (!clean) await store().cellComes("s1");
        const o = await store().openFor("s1", []);
        await store().restoring("s1", o, true);
        await store().restoring("s1", o, false);
        assert.equal((await store().openFor("s1", [])).clean, clean);
    }
});

test("a library of the image that the person no longer approves as it was refuses it, named; another approved since does not", async () => {
    const other = { name: "other", sha256: "2".repeat(64), names: [] }, loads = [{ kind: "library", ...LIB }];
    assert.equal(libraryGone(loads, [other, { ...LIB, names: ["b", "a"] }]), null);
    for (const now of [[], [other], [{ ...LIB, names: ["a"] }], [{ ...LIB, names: ["a", "b", "c"] }], [{ ...LIB, sha256: "3".repeat(64) }]]) {
        notes = [];
        await put("s1", { loads });
        assert.equal(await store().openFor("s1", now), null);
        assert.deepEqual(notes.map(([, n]) => [n.reason, n.library]), [["loads", "mylib"]]);
        assert.equal(await there(), false);
    }
});

// --- the age mark ---

for (const [what, plant] of [["missing", null], ["naming another image", { state: "clean", tag: "00" }], ["of an unknown value", { state: "fresh", tag: "00" }]]) test(`a mark ${what} is not clean`, async () => {
    await put();
    if (plant) await writeMark("s1", plant);
    else { const { dropMark } = await import("../src/python/snapshot-key.ts"); await dropMark("s1"); }
    assert.equal((await store().openFor("s1", [])).clean, false);
});

test("a mark that cannot be written deletes the image", async () => {
    await put();
    const real = globalThis.indexedDB;
    globalThis.indexedDB = { open: (name, v) => { if (name === SNAPSHOT_KEY_DB) throw new Error("no store"); return real.open(name, v); } };
    try { await store().cellComes("s1"); } finally { globalThis.indexedDB = real; }
    assert.equal(await there(), false);
});
